//! Registre des stupéfiants, déduit des mouvements (qui ne se modifient pas).
//!
//! Périmètre : les magasins de pharmacie d'une PUI, un magasin précis (armoire d'un service…), ou un
//! établissement : son stock (dont il est propriétaire) dans les magasins de sa PUI et dans les siens.
//! Les journées sont celles de Paris.
//! Un mouvement qui entre dans le périmètre est une entrée, un mouvement qui en sort une sortie ;
//! un mouvement entre deux magasins du périmètre est « interne » (entrée et sortie, solde inchangé).

use std::sync::Arc;

use axum::extract::State;
use axum::response::Response;

use crate::socle::{reponse, Erreur, Params};
use crate::Etat;

/// `GET /api/registre?pui_id=…|magasin_id=…|etablissement_id=…&du=AAAA-MM-JJ&au=AAAA-MM-JJ[&article_id=…]` :
/// registre des stupéfiants : en-tête du périmètre, balance par article, lignes de la période avec le solde après chaque mouvement.
#[utoipa::path(
    get, path = "/api/registre", tag = "Rapports",
    params(("pui_id" = Option<i64>, Query), ("magasin_id" = Option<i64>, Query), ("etablissement_id" = Option<i64>, Query), ("du" = String, Query), ("au" = String, Query), ("article_id" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn registre(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let pui = params.entier("pui_id");
    let magasin = params.entier("magasin_id");
    let etab = params.entier("etablissement_id");
    if pui.is_none() && magasin.is_none() && etab.is_none() {
        return Err(Erreur::invalide("Choisissez une PUI, un établissement ou un magasin"));
    }
    let article = params.entier("article_id");
    let du = params.brut("du").unwrap_or_default().to_string();
    let au = params.brut("au").unwrap_or_default().to_string();
    if du.is_empty() || au.is_empty() {
        return Err(Erreur::invalide("Indiquez la période (du, au)"));
    }
    let c = etat.pool.get().await?;
    let texte: String = c
        .query_one(
            "with perimetre as (
                select id from magasin
                 where ($1::bigint is not null and pui_id = $1 and type = 'pui')
                    or ($2::bigint is not null and id = $2)
                    or ($6::bigint is not null and type <> 'economat'
                        and (etablissement_id = $6
                             or (type = 'pui' and pui_id = (select pui_id from etablissement where id = $6))))
            ),
            bornes as (
                select ($4::text::date)::timestamp at time zone 'Europe/Paris' as debut,
                       ($5::text::date + 1)::timestamp at time zone 'Europe/Paris' as fin
            ),
            mvt as (
                select m.*, a.code as article_code, a.designation, a.unite_stock, a.liste,
                       (m.magasin_destination_id in (select id from perimetre)
                        and ($6::bigint is null or m.proprietaire_destination_id = $6)) as vers_perimetre,
                       (m.magasin_source_id in (select id from perimetre)
                        and ($6::bigint is null or m.proprietaire_id = $6)) as depuis_perimetre
                  from mouvement m join article a on a.id = m.article_id
                 where a.liste in ('stupefiant', 'assimile_stupefiant')
                   and ($3::bigint is null or m.article_id = $3)
                   and ((m.magasin_source_id in (select id from perimetre)
                         and ($6::bigint is null or m.proprietaire_id = $6))
                        or (m.magasin_destination_id in (select id from perimetre)
                         and ($6::bigint is null or m.proprietaire_destination_id = $6)))
            ),
            calcul as (
                select mvt.*,
                       case when vers_perimetre then quantite else 0 end as entree,
                       case when depuis_perimetre then quantite else 0 end as sortie,
                       sum(case when vers_perimetre then quantite else 0 end
                           - case when depuis_perimetre then quantite else 0 end)
                           over (partition by article_id order by le, id) as solde_apres
                  from mvt
            ),
            periode as (
                select * from calcul where le >= (select debut from bornes) and le < (select fin from bornes)
            ),
            articles as (
                select a.id, a.code, a.designation, a.unite_stock, a.liste,
                       coalesce((select sum(entree - sortie) from calcul c
                                  where c.article_id = a.id and c.le < (select debut from bornes)), 0) as solde_initial,
                       coalesce((select sum(entree) from periode p where p.article_id = a.id), 0) as entrees,
                       coalesce((select sum(sortie) from periode p where p.article_id = a.id), 0) as sorties,
                       coalesce((select sum(entree - sortie) from calcul c
                                  where c.article_id = a.id and c.le < (select fin from bornes)), 0) as solde_final,
                       coalesce((select sum(s.quantite) from stock s
                                  where s.article_id = a.id and s.magasin_id in (select id from perimetre)
                                    and ($6::bigint is null or s.proprietaire_id = $6)), 0) as stock_physique
                  from article a
                 where a.id in (select article_id from calcul)
            )
            select json_build_object(
                'entete', (select json_build_object(
                        'perimetre', coalesce((select p.code || ' – ' || p.libelle from pui p where p.id = $1),
                                              (select 'Établissement ' || e.code || ' – ' || coalesce(e.nom_usuel, e.raison_sociale)
                                                 from etablissement e where e.id = $6),
                                              (select 'Magasin ' || m.code || ' – ' || m.libelle from magasin m where m.id = $2)),
                        'pharmacien_gerant', (select p.pharmacien_gerant from pui p
                                               where p.id = coalesce($1, (select pui_id from magasin where id = $2),
                                                                     (select pui_id from etablissement where id = $6))),
                        'etablissement', e.raison_sociale, 'adresse', e.adresse, 'code_postal', e.code_postal,
                        'commune', e.commune, 'finess', e.finess_geographique)
                    from etablissement e
                    where e.id = coalesce((select etablissement_siege_id from pui where id = $1), $6,
                                          (select etablissement_id from magasin where id = $2))),
                'articles', (select coalesce(json_agg(articles order by code), '[]') from articles),
                'lignes', (select coalesce(json_agg(json_build_object(
                        'id', p.id, 'le', p.le, 'type', p.type, 'article_id', p.article_id, 'cession', p.cession,
                        'lot', p.lot, 'peremption', p.peremption, 'quantite', p.quantite,
                        'entree', p.entree, 'sortie', p.sortie, 'solde_apres', p.solde_apres,
                        'interne', p.vers_perimetre and p.depuis_perimetre,
                        'origine', (select code || ' – ' || libelle from magasin where id = p.magasin_source_id),
                        'destination', (select code || ' – ' || libelle from magasin where id = p.magasin_destination_id),
                        'fournisseur', (select code || ' – ' || raison_sociale from fournisseur where id = p.fournisseur_id),
                        'uf', (select code || ' – ' || libelle from uf where id = p.uf_id),
                        'sejour', p.sejour, 'prescripteur', p.prescripteur,
                        'motif', nullif(concat_ws(' · ', p.motif, 'Dotation, état ' || p.etat_administration), ''),
                        'document', p.document, 'utilisateur', p.utilisateur, 'hors_regle', p.hors_regle)
                        order by p.article_code, p.le, p.id), '[]') from periode p)
            )::text",
            &[&pui, &magasin, &article, &du, &au, &etab],
        )
        .await?
        .get(0);
    Ok(reponse::json(texte))
}
