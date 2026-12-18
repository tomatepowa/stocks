//! Rappel de lot et cessions entre établissements, déduits du stock et des mouvements.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::response::Response;

use crate::socle::{reponse, Erreur, Params};
use crate::Etat;

/// `GET /api/rappel?lot=…[&code=GTIN|CIP|UCD][&article_id=…]` : lots concernés (tous les articles qui
/// portent ce code ou ce GTIN de fabricant), où ils sont encore en stock, et chaque mouvement, dont
/// les délivrances nominatives à retrouver.
#[utoipa::path(
    get, path = "/api/rappel", tag = "Rapports",
    params(("lot" = String, Query), ("code" = Option<String>, Query), ("article_id" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn rappel(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let lot = params.texte("lot")
        .ok_or_else(|| Erreur::invalide("Indiquez le n° de lot rappelé"))?;
    let code = params.texte("code");
    let article = params.entier("article_id");
    let c = etat.pool.get().await?;
    let json: String = c
        .query_one(
            "with lots as (
                select l.*, a.code as article_code, a.designation, a.unite_stock
                  from lot l join article a on a.id = l.article_id
                 where upper(l.lot) = upper($1)
                   and ($3::bigint is null or l.article_id = $3)
                   and ($2::text is null or $2 = l.gtin
                        or exists (select 1 from article_code ac where ac.article_id = l.article_id
                                    and (l.reference_id is null or ac.reference_id is null or ac.reference_id = l.reference_id)
                                    and ac.cle in (cle_code('gtin', $2), cle_code('ucd7', $2), cle_code('ucd13', $2), cle_code('cip7', $2))))
            ),
            stock_lot as (
                select s.*, l.id as lot_ref from stock s
                  join lots l on l.article_id = s.article_id and s.lot = l.lot
                   and (l.peremption is null or s.peremption is not distinct from l.peremption)
                 where s.quantite > 0
            ),
            mvt as (
                select mv.* from mouvement mv
                  join lots l on l.article_id = mv.article_id and mv.lot = l.lot
                   and (l.gtin is null or mv.gtin is null or mv.gtin = l.gtin)
            )
            select json_build_object(
                'lots', (select coalesce(json_agg(json_build_object(
                        'id', l.id, 'article_id', l.article_id, 'article', l.article_code || ' – ' || l.designation,
                        'unite', l.unite_stock, 'lot', l.lot, 'gtin', l.gtin, 'peremption', l.peremption,
                        'reference', (select r.code || coalesce(' – ' || r.laboratoire, '') from reference r where r.id = l.reference_id),
                        'en_stock', (select coalesce(sum(quantite), 0) from stock_lot s where s.lot_ref = l.id),
                        'delivre', (select coalesce(sum(case when type = 'sortie' then quantite else -quantite end), 0)
                                      from mvt where article_id = l.article_id and type in ('sortie', 'retour_service')))
                        order by l.article_code), '[]') from lots l),
                'stock', (select coalesce(json_agg(json_build_object(
                        'id', s.id, 'article_id', s.article_id,
                        'article', (select code || ' – ' || designation from article where id = s.article_id),
                        'magasin_id', s.magasin_id,
                        'magasin', (select code || ' – ' || libelle from magasin where id = s.magasin_id),
                        'etablissement', (select e.code || ' – ' || coalesce(e.nom_usuel, e.raison_sociale)
                                            from magasin m join etablissement e on e.id = m.etablissement_id where m.id = s.magasin_id),
                        'emplacement', (select code from emplacement where id = s.emplacement_id),
                        'proprietaire', (select code || ' – ' || coalesce(nom_usuel, raison_sociale) from etablissement where id = s.proprietaire_id),
                        'lot', s.lot, 'numero_serie', s.numero_serie, 'peremption', s.peremption, 'quantite', s.quantite)
                        order by s.magasin_id), '[]') from stock_lot s),
                'mouvements', (select coalesce(json_agg(json_build_object(
                        'id', m.id, 'le', m.le, 'type', m.type, 'article_id', m.article_id,
                        'article', (select code from article where id = m.article_id),
                        'quantite', m.quantite, 'lot', m.lot, 'numero_serie', m.numero_serie,
                        'origine', (select code || ' – ' || libelle from magasin where id = m.magasin_source_id),
                        'destination', (select code || ' – ' || libelle from magasin where id = m.magasin_destination_id),
                        'fournisseur', (select code || ' – ' || raison_sociale from fournisseur where id = m.fournisseur_id),
                        'uf', (select u.code || ' – ' || u.libelle || ' · ' || e.code from uf u
                                 join etablissement e on e.id = u.etablissement_id where u.id = m.uf_id),
                        'sejour', m.sejour, 'prescripteur', m.prescripteur, 'cession', m.cession, 'document', m.document)
                        order by m.le, m.id), '[]') from mvt m)
            )::text",
            &[&lot, &code, &article],
        )
        .await?
        .get(0);
    Ok(reponse::json(json))
}

/// `GET /api/cessions?du=AAAA-MM-JJ&au=AAAA-MM-JJ[&etablissement_id=…]` : mouvements qui font changer
/// la marchandise d'établissement propriétaire (journées de Paris), valorisés au PUMP du cédant, et
/// la synthèse par couple cédant → cessionnaire (même entité juridique ou non).
#[utoipa::path(
    get, path = "/api/cessions", tag = "Rapports",
    params(("du" = String, Query), ("au" = String, Query), ("etablissement_id" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn cessions(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let du = params.texte("du").ok_or_else(|| Erreur::invalide("Indiquez la période (du, au)"))?;
    let au = params.texte("au").ok_or_else(|| Erreur::invalide("Indiquez la période (du, au)"))?;
    let etab = params.entier("etablissement_id");
    let c = etat.pool.get().await?;
    let json: String = c
        .query_one(
            "with lignes as (
                select m.*,
                       case when m.type = 'retour_service' then u.etablissement_id else m.proprietaire_id end as cedant,
                       case when m.type = 'sortie' then u.etablissement_id else m.proprietaire_destination_id end as cessionnaire,
                       round(m.quantite * coalesce(m.valeur_unitaire, 0), 2) as montant
                  from mouvement m left join uf u on u.id = m.uf_id
                 where m.cession
                   and m.le >= ($1::text::date)::timestamp at time zone 'Europe/Paris'
                   and m.le < ($2::text::date + 1)::timestamp at time zone 'Europe/Paris'
            ),
            choisies as (
                select * from lignes where $3::bigint is null or $3 in (cedant, cessionnaire)
            ),
            nom as (
                select e.id, e.code || ' – ' || coalesce(e.nom_usuel, e.raison_sociale) as libelle,
                       e.entite_juridique_id, j.raison_sociale as ej
                  from etablissement e join entite_juridique j on j.id = e.entite_juridique_id
            )
            select json_build_object(
                'synthese', (select coalesce(json_agg(x order by x.cedant, x.cessionnaire), '[]') from (
                    select a.libelle as cedant, a.ej as ej_cedant, b.libelle as cessionnaire, b.ej as ej_cessionnaire,
                           a.entite_juridique_id = b.entite_juridique_id as meme_ej,
                           count(*) as mouvements, sum(c.montant) as montant
                      from choisies c join nom a on a.id = c.cedant join nom b on b.id = c.cessionnaire
                     group by a.libelle, a.ej, b.libelle, b.ej, a.entite_juridique_id = b.entite_juridique_id) x),
                'lignes', (select coalesce(json_agg(json_build_object(
                        'id', c.id, 'le', c.le, 'type', c.type,
                        'article', (select code || ' – ' || designation from article where id = c.article_id),
                        'lot', c.lot, 'quantite', c.quantite, 'valeur_unitaire', c.valeur_unitaire, 'montant', c.montant,
                        'cedant', (select libelle from nom where id = c.cedant),
                        'cessionnaire', (select libelle from nom where id = c.cessionnaire),
                        'meme_ej', (select a.entite_juridique_id = b.entite_juridique_id from nom a, nom b
                                     where a.id = c.cedant and b.id = c.cessionnaire),
                        'origine', (select code || ' – ' || libelle from magasin where id = c.magasin_source_id),
                        'destination', coalesce((select code || ' – ' || libelle from magasin where id = c.magasin_destination_id),
                                                (select 'UF ' || code || ' – ' || libelle from uf where id = c.uf_id)),
                        'document', c.document)
                        order by c.le, c.id), '[]') from choisies c)
            )::text",
            &[&du, &au, &etab],
        )
        .await?
        .get(0);
    Ok(reponse::json(json))
}

/// `GET /api/vue_stock` : chaque ligne de stock avec son lieu (PUI, établissement, magasin,
/// emplacement), son propriétaire, son article et sa valeur au PUMP du propriétaire. La page la
/// regroupe et la filtre.
#[utoipa::path(get, path = "/api/vue_stock", tag = "Rapports", responses((status = 200, body = Value)))]
pub async fn vue_stock(State(etat): State<Arc<Etat>>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let json: String = c
        .query_one(
            "select coalesce(json_agg(json_build_object(
                    'id', s.id, 'quantite', s.quantite, 'lot', s.lot, 'numero_serie', s.numero_serie, 'peremption', s.peremption,
                    'magasin_id', m.id, 'magasin', m.code, 'magasin_libelle', m.libelle, 'type', m.type, 'role', m.role,
                    'etablissement_id', e.id, 'etablissement', e.code, 'etablissement_nom', coalesce(e.nom_usuel, e.raison_sociale),
                    'pui_id', p.id, 'pui', p.code, 'pui_libelle', p.libelle,
                    'emplacement_id', em.id, 'emplacement', em.code, 'emplacement_libelle', em.libelle,
                    'emplacement_special', (select te.libelle from type_emplacement te where te.code = em.type),
                    'proprietaire_id', pe.id, 'proprietaire', pe.code, 'proprietaire_nom', coalesce(pe.nom_usuel, pe.raison_sociale),
                    'article_id', a.id, 'article', a.code, 'designation', a.designation, 'nature', a.nature, 'liste', a.liste,
                    'unite', a.unite_stock, 'pump', case when s.regime = 'propre' then v.pump end,
                    'regime', s.regime, 'deposant_id', s.deposant_id,
                    'deposant', (select f.code || ' – ' || f.raison_sociale from fournisseur f where f.id = s.deposant_id))
                    order by p.code nulls last, e.code, m.code, em.code nulls first, a.code, s.peremption nulls last), '[]')::text
               from stock s
               join magasin m on m.id = s.magasin_id
               join etablissement e on e.id = m.etablissement_id
               left join pui p on p.id = m.pui_id
               left join emplacement em on em.id = s.emplacement_id
               join etablissement pe on pe.id = s.proprietaire_id
               join article a on a.id = s.article_id
               left join valorisation v on v.etablissement_id = s.proprietaire_id and v.article_id = s.article_id
              where s.quantite > 0",
            &[],
        )
        .await?
        .get(0);
    Ok(reponse::json(json))
}

/// `GET /api/magasin/{id}/synthese?au=date&jusqua=date` : le magasin en bref, pour l'en-tête de sa fiche : ce qu'il
/// contient (articles, valeur au PUMP de chaque propriétaire), lots périmés à la date `au` ou qui périment avant
/// `jusqua`, articles sous leur stock mini, dernier mouvement, et chaque emplacement avec son type et ses articles.
#[utoipa::path(
    get, path = "/api/magasin/{id}/synthese", tag = "Rapports",
    params(("id" = i64, Path), ("au" = Option<String>, Query), ("jusqua" = Option<String>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn synthese_magasin(
    State(etat): State<Arc<Etat>>,
    Path(id): Path<i64>,
    params: Params,
) -> Result<Response, Erreur> {
    let au = params.texte("au").unwrap_or_default();
    let jusqua = params.texte("jusqua").unwrap_or_default();
    let c = etat.pool.get().await?;
    let json: String = c
        .query_one(
            "with p as (select $1::bigint as m, coalesce(nullif($2, '')::date, current_date) as au,
                               coalesce(nullif($3, '')::date, current_date + 90) as jusqua),
                  s as (select s.* from stock s, p where s.magasin_id = p.m and s.quantite > 0)
             select json_build_object(
                 'articles', (select count(distinct article_id) from s),
                 'valeur', (select coalesce(round(sum(s.quantite * coalesce(v.pump, 0)), 2), 0) from s
                              left join valorisation v on v.etablissement_id = s.proprietaire_id and v.article_id = s.article_id
                             where s.regime = 'propre'),
                 'perimes', (select count(*) from s, p where s.peremption < p.au),
                 'a_perimer', (select count(*) from s, p where s.peremption >= p.au and s.peremption < p.jusqua),
                 'seuils', (select count(*) from article_magasin am, p where am.magasin_id = p.m and am.actif),
                 'sous_mini', (select count(*) from article_magasin am, p
                                where am.magasin_id = p.m and am.actif and am.stock_mini is not null
                                  and coalesce((select sum(quantite) from s where s.article_id = am.article_id), 0) < am.stock_mini),
                 'dernier', (select max(v.le) from mouvement v, p where p.m in (v.magasin_source_id, v.magasin_destination_id)),
                 'sans_emplacement', (select count(distinct article_id) from s where emplacement_id is null),
                 'emplacements', (select coalesce(json_agg(json_build_object('id', e.id, 'code', e.code, 'libelle', e.libelle, 'type', e.type,
                                      'articles', (select count(distinct article_id) from s where s.emplacement_id = e.id))
                                      order by e.type is null, e.code), '[]')
                                    from emplacement e, p where e.magasin_id = p.m and e.actif),
                 'approvisionne', (select count(*) from magasin x, p where x.magasin_source_id = p.m and x.actif)
             )::text",
            &[&id, &au, &jusqua],
        )
        .await?
        .get(0);
    Ok(reponse::json(json))
}
