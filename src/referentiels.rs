//! Référentiels externes : comparer un article aux fiches des centrales, reprendre des champs,
//! chercher dans un catalogue, importer un catalogue.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::response::Response;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use utoipa::ToSchema;

use crate::schema;
use crate::formes;
use crate::socle::{entier, reponse, Contexte, Corps, Erreur, Params, Saisie};
use crate::Etat;

fn champs_externes() -> Vec<&'static str> {
    schema::trouver("article").map(|e| e.champs.iter().filter(|c| c.externe).map(|c| c.col).collect()).unwrap_or_default()
}

/// `GET /api/article/{id}/sources` : pour chaque source active, le code de l'article chez elle et
/// sa fiche du catalogue ; la provenance des champs déjà repris.
#[utoipa::path(get, path = "/api/article/{id}/sources", tag = "Centrales", params(("id" = i64, Path)), responses((status = 200, body = Value)))]
pub async fn sources(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let texte: String = c
        .query_one(
            "select json_build_object(
                'sources', (select coalesce(json_agg(json_build_object(
                        'source_id', s.id, 'source', s.libelle, 'type', s.type,
                        'lien_id', l.id, 'code_externe', l.code_externe,
                        'designation', p.designation, 'donnees', p.donnees, 'importe_le', p.importe_le)
                        order by s.libelle), '[]')
                    from source_externe s
                    left join article_code_externe l on l.source_id = s.id and l.article_id = $1
                    left join catalogue_produit p on p.source_id = s.id and p.code_externe = l.code_externe
                    where s.actif),
                'provenance', (select coalesce(json_object_agg(p.champ, json_build_object(
                        'source', s.libelle, 'code_externe', p.code_externe, 'le', p.le, 'utilisateur', p.utilisateur)), '{}')
                    from article_provenance p join source_externe s on s.id = p.source_id
                    where p.article_id = $1)
            )::text",
            &[&id],
        )
        .await?
        .get(0);
    Ok(reponse::json(texte))
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Reprise {
    /// Champ de l'article → source où le prendre.
    choix: BTreeMap<String, i64>,
}

/// `POST /api/article/{id}/reprendre` `{"choix": {"champ": source_id, …}}` : copie dans l'article
/// la valeur de chaque champ chez la source choisie, et note la provenance.
#[utoipa::path(
    post, path = "/api/article/{id}/reprendre", tag = "Centrales", params(("id" = i64, Path)), request_body = Reprise,
    responses((status = 200, body = formes::Fiche)),
)]
pub async fn reprendre(
    State(etat): State<Arc<Etat>>,
    ctx: Contexte,
    Path(id): Path<i64>,
    Saisie(Reprise { choix }): Saisie<Reprise>,
) -> Result<Response, Erreur> {
    let externes = champs_externes();
    if choix.is_empty() {
        return Err(Erreur::invalide("Aucun champ choisi"));
    }
    let mut par_source: BTreeMap<i64, Vec<String>> = BTreeMap::new();
    for (champ, source) in choix {
        if !externes.contains(&champ.as_str()) {
            return Err(Erreur::invalide(format!("Le champ « {champ} » ne se reprend pas d'une source")));
        }
        par_source.entry(source).or_default().push(champ);
    }

    let mut c = etat.pool.get().await?;
    let tx = ctx.transaction(&mut c).await?;

    // Valeurs à reprendre, et provenance (source, code externe) de chacune.
    let mut valeurs = Map::new();
    let mut origine: Vec<(String, i64, String)> = Vec::new();
    for (source, champs) in &par_source {
        let ligne = tx
            .query_opt(
                "select l.code_externe, p.donnees::text from article_code_externe l
                 join catalogue_produit p on p.source_id = l.source_id and p.code_externe = l.code_externe
                 where l.article_id = $1 and l.source_id = $2",
                &[&id, source],
            )
            .await?
            .ok_or_else(|| Erreur::invalide("L'article n'est pas lié à cette source, ou sa fiche n'est pas au catalogue"))?;
        let code: String = ligne.get(0);
        let donnees: Value = serde_json::from_str(&ligne.get::<_, String>(1)).unwrap_or(Value::Null);
        for champ in champs {
            let v = donnees.get(champ).cloned().ok_or_else(|| Erreur::invalide(format!("La source n'a pas de valeur pour « {champ} »")))?;
            valeurs.insert(champ.clone(), v);
            origine.push((champ.clone(), *source, code.clone()));
        }
    }

    let cols: Vec<&str> = valeurs.keys().map(|k| k.as_str()).collect();
    let sql = format!(
        "update article as t set ({cols}) = (select {rcols} from json_populate_record(null::article, $1::text::json) r)
         where t.id = $2 returning row_to_json(t)::text",
        cols = cols.join(", "),
        rcols = cols.iter().map(|c| format!("r.{c}")).collect::<Vec<_>>().join(", "),
    );
    let corps_maj = Value::Object(valeurs.clone()).to_string();
    let article: String = tx
        .query_opt(&sql, &[&corps_maj, &id])
        .await?
        .ok_or_else(|| Erreur::introuvable("Article inconnu"))?
        .get(0);
    for (champ, source, code) in &origine {
        let valeur = valeurs[champ].to_string();
        tx.execute(
            "insert into article_provenance (article_id, champ, source_id, code_externe, valeur)
             values ($1, $2, $3, $4, $5::text::jsonb)
             on conflict (article_id, champ) do update set source_id = excluded.source_id,
                code_externe = excluded.code_externe, valeur = excluded.valeur, le = now(),
                utilisateur = excluded.utilisateur",
            &[&id, champ, source, code, &valeur],
        )
        .await?;
    }
    tx.commit().await?;
    Ok(reponse::json(article))
}

/// `GET /api/catalogue?source_id=…&q=…` : 20 fiches du catalogue d'une source dont le code, la
/// désignation ou un code produit (UCD, CIP, GTIN, LPP) correspond.
#[utoipa::path(
    get, path = "/api/catalogue", tag = "Centrales", params(("source_id" = i64, Query), ("q" = Option<String>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn rechercher(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let source: i64 = params.entier("source_id").ok_or_else(|| Erreur::invalide("source_id attendu"))?;
    let q = params.texte("q").unwrap_or_default();
    if q.is_empty() {
        return Ok(reponse::json("[]"));
    }
    let c = etat.pool.get().await?;
    let texte: String = c
        .query_one(
            "select coalesce(json_agg(x), '[]')::text from (
                select code_externe, designation, donnees from catalogue_produit
                where source_id = $1 and (
                    code_externe ilike $2 || '%' or sans_accent(designation) like '%' || sans_accent($2) || '%'
                    or $2 in (donnees ->> 'ucd13', donnees ->> 'ucd7', donnees ->> 'cip13', donnees ->> 'gtin', donnees ->> 'lpp'))
                order by (code_externe = $2 or $2 in (donnees ->> 'ucd13', donnees ->> 'cip13', donnees ->> 'gtin', donnees ->> 'lpp')) desc,
                         designation
                limit 20) x",
            &[&source, &q],
        )
        .await?
        .get(0);
    Ok(reponse::json(texte))
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Catalogue {
    #[serde(deserialize_with = "entier")]
    source_id: Option<i64>,
    fichier: String,
    lignes: Vec<ProduitCatalogue>,
}

/// Fiche du catalogue d'une source.
#[derive(Default, Deserialize, Serialize, ToSchema)]
#[serde(default)]
pub struct ProduitCatalogue {
    code_externe: String,
    designation: Option<String>,
    /// Champs d'article et codes produit (CIP, UCD, LPP, GTIN) ; les autres clés sont ignorées.
    donnees: Map<String, Value>,
    /// Ligne du fichier, gardée telle quelle.
    brut: Value,
}

/// `POST /api/catalogue/import` `{"source_id", "fichier", "lignes": [{code_externe, designation, donnees, brut}]}` :
/// ajoute ou remplace les fiches du catalogue de la source (par code article de la source).
#[utoipa::path(
    post, path = "/api/catalogue/import", tag = "Centrales", request_body = Catalogue,
    responses((status = 200, body = formes::Lignes)),
)]
pub async fn importer(State(etat): State<Arc<Etat>>, ctx: Contexte, Corps(Catalogue { source_id, fichier, lignes }): Corps<Catalogue>) -> Result<Response, Erreur> {
    let source = source_id.ok_or_else(|| Erreur::invalide("source_id attendu"))?;
    let externes = champs_externes();
    // Seuls les champs d'article reprenables sont gardés dans `donnees`.
    let mut propres = Vec::with_capacity(lignes.len());
    for mut l in lignes {
        l.code_externe = l.code_externe.trim().to_string();
        if l.code_externe.is_empty() {
            continue;
        }
        l.donnees.retain(|k, v| {
            let vide = v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty());
            // Les codes produits restent pour retrouver la fiche (ils se reprennent sur une référence, pas sur l'article).
            let code = matches!(k.as_str(), "cip13" | "cip7" | "ucd13" | "ucd7" | "lpp" | "gtin");
            (externes.contains(&k.as_str()) || code) && !vide
        });
        propres.push(l);
    }
    if propres.is_empty() {
        return Err(Erreur::invalide("Aucune ligne avec un code article de la source"));
    }
    let mut c = etat.pool.get().await?;
    let tx = ctx.transaction(&mut c).await?;
    let lot = serde_json::to_string(&propres).unwrap_or_default();
    let n = tx
        .execute(
            "insert into catalogue_produit (source_id, code_externe, designation, donnees, brut)
             select $1, r.code_externe, r.designation, coalesce(r.donnees, '{}'), r.brut
             from json_to_recordset($2::text::json) as r(code_externe text, designation text, donnees jsonb, brut jsonb)
             on conflict (source_id, code_externe) do update set designation = excluded.designation,
                donnees = excluded.donnees, brut = excluded.brut, importe_le = now()",
            &[&source, &lot],
        )
        .await?;
    tx.execute(
        "insert into import_catalogue (source_id, fichier, lignes) values ($1, $2, $3)",
        &[&source, &fichier, &(n as i32)],
    )
    .await?;
    tx.commit().await?;
    Ok(reponse::json(json!({ "lignes": n })))
}

/// `GET /api/catalogue/imports` : derniers imports, avec la taille de chaque catalogue.
#[utoipa::path(get, path = "/api/catalogue/imports", tag = "Centrales", responses((status = 200, body = Vec<Value>)))]
pub async fn imports(State(etat): State<Arc<Etat>>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let texte: String = c
        .query_one(
            "select coalesce(json_agg(x order by x.le desc), '[]')::text from (
                select i.id, s.libelle as source, i.fichier, i.lignes, i.le, i.utilisateur,
                       (select count(*) from catalogue_produit p where p.source_id = i.source_id) as catalogue
                from import_catalogue i join source_externe s on s.id = i.source_id
                order by i.le desc limit 50) x",
            &[],
        )
        .await?
        .get(0);
    Ok(reponse::json(texte))
}
