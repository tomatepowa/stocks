//! Produits en sus : indications possibles d'un produit pour une UF, code noté sur une sortie, et liste des
//! délivrances en sus d'une période (séjour, UCD, indication, quantité, valeur) pour la facturation.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::response::Response;
use serde::Deserialize;
use utoipa::ToSchema;

use crate::formes;
use crate::socle::{reponse, Contexte, Erreur, Oui, Params, Saisie};
use crate::Etat;

/// `GET /api/indications?article_id=…&uf_id=…[&reference_id=…][&le=…]` : rien à demander (`demander` : faux), ou les
/// indications du produit en sus dans les listes de l'activité de l'UF, celles prises en charge d'abord (à la date `le` de
/// la sortie, sinon aujourd'hui), et celles de ses accès dérogatoires en cours. `en_sus` : l'indication est attendue (un
/// produit qui n'a que des accès dérogatoires peut aussi se délivrer dans son AMM). `couteux` (coûteux de la HAD), `dmi`
/// (DMI en sus) : sans indication, mais dont le séjour est nécessaire.
#[utoipa::path(
    get, path = "/api/indications", tag = "Produits en sus",
    params(("article_id" = Option<i64>, Query), ("uf_id" = Option<i64>, Query), ("reference_id" = Option<i64>, Query), ("le" = Option<String>, Query)),
    responses((status = 200, body = formes::IndicationsPossibles)),
)]
pub async fn possibles(State(etat): State<Arc<Etat>>, params: Params) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            "with j as (select coalesce($4::text::date, current_date) as le, (select activite from uf where id = $3) as activite),
                  d as (select j.le, ucd_en_sus($1, $2, j.activite, j.le) as ucd, champs_indication(j.activite) as champs,
                               (select valeur from parametre where cle = 'indication_en_sus') as reglage,
                               ucd_produit($1, $2) as produit, j.activite from j),
                  a as (select coalesce(json_agg(json_build_object('code', r.code, 'libelle', r.libelle) order by r.code), '[]') as ls, count(*) as n
                          from d join ref_acces_derogatoire r on r.ucd7 = d.produit and d.champs <> '{}'
                           and coalesce(r.debut, d.le) <= d.le and coalesce(r.fin, d.le) >= d.le)
             select json_build_object('demander', (d.ucd is not null or a.n > 0) and d.champs <> '{}' and d.reglage <> 'non',
                    'en_sus', d.ucd is not null, 'obligatoire', d.ucd is not null and d.reglage = 'obligatoire',
                    'ucd7', coalesce(d.ucd, d.produit), 'derogatoires', a.ls,
                    'couteux', d.reglage <> 'non' and coalesce(rubrique_en_sus(d.produit, null, d.activite, d.le) = 'couteux', false),
                    'dmi', d.reglage <> 'non' and d.produit is null and lpp_en_sus($1, $2, d.activite, d.le) is not null,
                    'indications', (select coalesce(json_agg(x order by x.tous, not x.en_cours, x.champ desc, x.classe nulls last, x.code), '[]')
                        from (select i.code, i.champ, i.libelle, i.classe, i.inscription, i.debut, i.fin, i.ucd7 = '*' as tous,
                                     i.inscription <> 'non' and coalesce(i.debut, d.le) <= d.le
                                         and (i.fin is null or i.fin >= d.le) as en_cours
                                from ref_indication i where i.champ = any (d.champs) and i.ucd7 in (d.ucd, '*')) x))::text
               from d, a",
            &[&params.entier("article_id"), &params.entier("reference_id"), &params.entier("uf_id"),
              &params.brut("le").filter(|v| !v.is_empty())],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct IndicationNotee {
    indication: String,
}

/// `PUT /api/mouvement/{id}/indication` `{"indication": "I000123"}` : complète ou corrige le code d'une sortie.
#[utoipa::path(
    put, path = "/api/mouvement/{id}/indication", tag = "Produits en sus", params(("id" = i64, Path)), request_body = IndicationNotee,
    responses((status = 200, body = formes::Indication)),
)]
pub async fn noter(State(etat): State<Arc<Etat>>, ctx: Contexte, Path(id): Path<i64>, Saisie(IndicationNotee { indication: code }): Saisie<IndicationNotee>) -> Result<Response, Erreur> {
    if code.is_empty() {
        return Err(Erreur::invalide("Indiquez le code de l'indication"));
    }
    let mut c = etat.pool.get().await?;
    let tx = ctx.transaction(&mut c).await?;
    let l = tx
        .query_opt("update mouvement set indication = $2 where id = $1 returning json_build_object('id', id, 'indication', indication)::text", &[&id, &code])
        .await?
        .ok_or_else(|| Erreur::introuvable("Ligne introuvable"))?;
    let t: String = l.get(0);
    tx.commit().await?;
    Ok(reponse::json(t))
}

/// `GET /api/en_sus?du=…&au=…&magasin_id=…[&manquantes=oui][&compte=oui]` : sorties et retours de médicaments en sus de la
/// PUI du magasin, avec les accès dérogatoires et les coûteux de la HAD. Une sortie est incomplète sans séjour, ou sans
/// indication (un coûteux n'en a pas). `compte` : seulement leur nombre.
#[utoipa::path(
    get, path = "/api/en_sus", tag = "Produits en sus",
    params(("du" = Option<String>, Query), ("au" = Option<String>, Query), ("magasin_id" = Option<i64>, Query), ("manquantes" = Option<Oui>, Query), ("compte" = Option<Oui>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn delivres(State(etat): State<Arc<Etat>>, params: Params) -> Result<Response, Erreur> {
    let date = |cle: &str| params.brut(cle).filter(|v| !v.is_empty());
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            "with l as (
                select m.id, m.le, m.type, b.code as bon, m.sejour, m.prescripteur, m.indication, m.lot, m.quantite, m.valeur_unitaire,
                       m.quantite * m.valeur_unitaire as valeur, m.article_id, a.code, a.designation, a.unite_stock, m.uf_id,
                       f.code || ' – ' || f.libelle as uf, f.activite, m.ucd7, m.lpp, u.ucd13, m.rubrique,
                       coalesce((select min(i.libelle) from ref_indication i where i.code = m.indication and i.ucd7 in (m.ucd7, '*')),
                                (select i.libelle from ref_acces_derogatoire i where i.code = m.indication and i.ucd7 = m.ucd7)) as libelle_indication,
                       m.type = 'sortie' and (m.indication is null and m.rubrique not in ('couteux', 'dmi') or coalesce(btrim(m.sejour), '') = '') as incomplete
                  from delivrance_en_sus m join article a on a.id = m.article_id join uf f on f.id = m.uf_id join bon b on b.id = m.bon_id
                  left join ref_ucd u on u.ucd7 = m.ucd7
                 where m.rubrique is not null
                   and ($1::text is null or m.le >= $1::text::date) and ($2::text is null or m.le < $2::text::date + 1)
                   and ($3::bigint is null or (select pui_id from magasin where id = coalesce(m.magasin_source_id, m.magasin_destination_id))
                                              = (select pui_id from magasin where id = $3))
             )
             select (case when $5 then json_build_object('total', (select count(*) from l where incomplete))
                          else json_build_object('lignes', (select coalesce(json_agg(l order by l.le desc, l.id desc), '[]') from l where incomplete or not $4),
                                                 'incompletes', (select count(*) from l where incomplete)) end)::text",
            &[&date("du"), &date("au"), &params.entier("magasin_id"), &params.oui("manquantes"), &params.oui("compte")],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}
