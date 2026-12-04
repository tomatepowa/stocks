//! Tarifs d'un fournisseur, tous ses articles ensemble : lecture, changements relus puis appliqués d'un coup, et prix
//! payés qui ne correspondent plus au tarif.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::Json;
use serde_json::{json, Value};

use crate::crud::{json_brut, Erreur};
use crate::Etat;

/// `GET /api/tarifs?fournisseur_id=…` : ses tarifs actifs. `ecarts=oui[&magasin_id=…]` : seulement ceux dont le dernier
/// prix payé (dans ce lieu) diffère, tous fournisseurs confondus si aucun n'est donné. `compte=oui` : leur nombre.
pub async fn lister(
    State(etat): State<Arc<Etat>>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Response, Erreur> {
    let entier = |k: &str| params.get(k).and_then(|v| v.parse::<i64>().ok());
    let oui = |k: &str| params.get(k).is_some_and(|v| v == "oui");
    let (fournisseur, magasin, ecarts) = (entier("fournisseur_id"), entier("magasin_id"), oui("ecarts"));
    if fournisseur.is_none() && !ecarts {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Choisissez le fournisseur".into()));
    }
    let c = etat.pool.get().await?;
    if oui("compte") {
        let n: i64 = c
            .query_one(
                "select count(*) from tarifs_a_verifier($1) v join article_fournisseur f on f.id = v.tarif_id
                  where $2::bigint is null or f.fournisseur_id = $2",
                &[&magasin, &fournisseur],
            )
            .await?
            .get(0);
        return Ok(json_brut(json!({ "total": n }).to_string(), StatusCode::OK));
    }
    let t: String = c
        .query_one(
            "with verif as materialized (select * from tarifs_a_verifier($2))
             select coalesce(json_agg(json_build_object(
                'id', f.id, 'article_id', a.id, 'code', a.code, 'designation', a.designation, 'unite', a.unite_stock,
                'fournisseur_id', f.fournisseur_id, 'fournisseur', x.code || ' – ' || x.raison_sociale, 'reference', f.reference_fournisseur,
                'rang', f.rang, 'prix', f.prix_unitaire_ht, 'date_debut', f.date_debut, 'date_fin', f.date_fin,
                'pour', (select coalesce(e.nom_usuel, e.raison_sociale) from etablissement e where e.id = f.etablissement_id),
                'conditionnement', k.libelle, 'contenance', coalesce(k.quantite, 1),
                'paye', v.prix, 'paye_le', v.le::date, 'reception', (select r.code from reception r where r.id = v.reception_id),
                'autre', (select json_build_object('fournisseur', y.raison_sociale, 'prix', o.prix_unitaire_ht)
                            from article_fournisseur o join fournisseur y on y.id = o.fournisseur_id and y.actif
                           where o.article_id = f.article_id and o.fournisseur_id <> f.fournisseur_id and o.actif and o.prix_unitaire_ht is not null
                             and (o.etablissement_id is null or f.etablissement_id is null or o.etablissement_id = f.etablissement_id)
                             and current_date between coalesce(o.date_debut, '-infinity') and coalesce(o.date_fin, 'infinity')
                           order by o.prix_unitaire_ht limit 1))
                order by a.designation, a.id, f.etablissement_id nulls first), '[]')::text
               from article_fournisseur f
               join article a on a.id = f.article_id and a.actif
               join fournisseur x on x.id = f.fournisseur_id
               left join verif v on v.tarif_id = f.id
               left join conditionnement k on k.id = coalesce(f.conditionnement_id, conditionnement_defaut(f.article_id, f.etablissement_id, f.fournisseur_id, false))
              where f.actif and ($1::bigint is null or f.fournisseur_id = $1) and (not $3 or v.tarif_id is not null)",
            &[&fournisseur, &magasin, &ecarts],
        )
        .await?
        .get(0);
    Ok(json_brut(t, StatusCode::OK))
}

/// `POST /api/tarifs` `{ lignes: […] }`, tout ou rien. Une ligne : `{ id, avant, prix, confirme }` change un tarif (`avant` :
/// prix affiché, refusé s'il a changé entre-temps) ; `{ id, garder: true }` garde le tarif malgré le prix payé ;
/// `{ article_id, fournisseur_id, conditionnement_id, prix }` ajoute un article au fournisseur. Prix par unité de stock.
pub async fn appliquer(State(etat): State<Arc<Etat>>, Json(corps): Json<Value>) -> Result<Response, Erreur> {
    let lignes = corps.get("lignes").and_then(Value::as_array).cloned().unwrap_or_default();
    if lignes.is_empty() {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Aucun tarif à changer".into()));
    }
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    tx.execute("select set_config('stocks.utilisateur', $1, true)", &[&"poste local"]).await?;
    for l in &lignes {
        let id = |k: &str| l.get(k).and_then(Value::as_i64);
        let vrai = |k: &str| l.get(k).and_then(Value::as_bool).unwrap_or(false);
        let prix = |k: &str| l.get(k).and_then(Value::as_f64).map(|n| format!("{n:.4}"));
        let refus = |nom: Option<String>, msg: String| {
            Erreur(StatusCode::BAD_REQUEST, format!("{}{msg}. Rien n'a été enregistré.", nom.map(|n| format!("{n} : ")).unwrap_or_default()))
        };
        let Some(tarif) = id("id") else {
            let prix = prix("prix").ok_or_else(|| refus(None, "Prix manquant".into()))?;
            let (article, fournisseur) = (id("article_id"), id("fournisseur_id"));
            let n = tx
                .execute(
                    "insert into article_fournisseur (article_id, fournisseur_id, conditionnement_id, prix_unitaire_ht, rang)
                     select $1, $2, $3, $4::text::numeric, case when exists (select 1 from article_fournisseur
                             where article_id = $1 and etablissement_id is null and rang = 1 and actif) then 2 else 1 end
                      where not exists (select 1 from article_fournisseur
                             where article_id = $1 and fournisseur_id = $2 and etablissement_id is null and actif)",
                    &[&article, &fournisseur, &id("conditionnement_id"), &prix],
                )
                .await?;
            if n == 0 {
                return Err(refus(None, "Un article ajouté a déjà un tarif chez ce fournisseur".into()));
            }
            continue;
        };
        if vrai("garder") {
            tx.execute("update article_fournisseur set verifie_le = now() where id = $1", &[&tarif]).await?;
            continue;
        }
        let nom: Option<String> = tx
            .query_opt("select a.code || ' ' || a.designation from article_fournisseur f join article a on a.id = f.article_id where f.id = $1", &[&tarif])
            .await?
            .map(|r| r.get(0));
        let nouveau = prix("prix").ok_or_else(|| refus(nom.clone(), "prix manquant".into()))?;
        tx.execute("select set_config('stocks.prix_confirme', $1, true)", &[&if vrai("confirme") { "oui" } else { "" }]).await?;
        match tx
            .execute(
                "update article_fournisseur set prix_unitaire_ht = $2::text::numeric
                  where id = $1 and prix_unitaire_ht is not distinct from $3::text::numeric",
                &[&tarif, &nouveau, &prix("avant")],
            )
            .await
        {
            Ok(0) => return Err(refus(nom, "le tarif a changé entre-temps, rechargez la page".into())),
            Ok(_) => {}
            Err(e) => return Err(refus(nom, Erreur::from(e).1)),
        }
    }
    tx.commit().await?;
    Ok(json_brut(json!({ "lignes": lignes.len() }).to_string(), StatusCode::OK))
}
