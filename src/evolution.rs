//! Évolution du stock dans le temps, remontée depuis le stock actuel en défaisant les mouvements.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::Json;
use serde_json::Value;

use crate::crud::{json_brut, Erreur};
use crate::Etat;

/// Dix ans au plus.
fn duree(v: Option<i64>) -> i32 {
    v.unwrap_or(90).clamp(1, 3660) as i32
}

/// `POST /api/evolution` `{ jours, series: [{ article_id, magasin_id | lieu_id | etablissement_id }] }` : pour chaque
/// série, le stock actuel, les entrées et sorties de chaque journée de la période, et les seuils du magasin ou du
/// lieu. Un transfert entre deux magasins de la série ne compte pas.
pub async fn quantites(State(etat): State<Arc<Etat>>, Json(corps): Json<Value>) -> Result<Response, Erreur> {
    let jours = duree(corps.get("jours").and_then(Value::as_i64));
    let series = corps.get("series").and_then(Value::as_array).cloned().unwrap_or_default();
    if series.len() > 500 {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Trop de courbes demandées à la fois".into()));
    }
    let series = Value::Array(series).to_string();
    let c = etat.pool.get().await?;
    let json: String = c
        .query_one(
            "with s as materialized (
                select x.n, (x.v->>'article_id')::bigint as article,
                       coalesce(x.v->>'magasin_id', x.v->>'lieu_id') is not null as cible,
                       array(select m.id from magasin m
                              where (x.v->>'magasin_id' is null or m.id = (x.v->>'magasin_id')::bigint)
                                and (x.v->>'etablissement_id' is null or m.etablissement_id = (x.v->>'etablissement_id')::bigint)
                                and (x.v->>'lieu_id' is null
                                     or m.id in (select magasins_commandes_ensemble((x.v->>'lieu_id')::bigint)))) as mags
                  from json_array_elements($1::text::json) with ordinality x(v, n)
            )
            select json_build_object('au', current_date, 'series', coalesce(json_agg(json_build_object(
                'stock', (select coalesce(sum(quantite), 0) from stock where article_id = s.article and magasin_id = any(s.mags)),
                'unite', (select unite_stock from article where id = s.article), 'mini', t.mini, 'point', t.point,
                'jours', (select coalesce(json_agg(json_build_array(j.jour, j.entrees, j.sorties)), '[]') from (
                    select m.le::date as jour,
                           coalesce(sum(m.quantite) filter (where m.magasin_destination_id = any(s.mags)), 0) as entrees,
                           coalesce(sum(m.quantite) filter (where m.magasin_source_id = any(s.mags)), 0) as sorties
                      from mouvement m
                     where m.article_id = s.article and m.le >= current_date - $2::int
                       and coalesce(m.magasin_destination_id = any(s.mags), false)
                           <> coalesce(m.magasin_source_id = any(s.mags), false)
                     group by 1) j)) order by s.n), '[]'))::text
              from s
              left join lateral (select sum(stock_mini) as mini, sum(point_commande) as point from article_magasin
                                  where s.cible and actif and article_id = s.article and magasin_id = any(s.mags)) t on true",
            &[&series, &jours],
        )
        .await?
        .get(0);
    Ok(json_brut(json, StatusCode::OK))
}

/// `POST /api/evolution/pump` `{ jours, series: [{ article_id, etablissement_id }] }` : pour chaque série, le PUMP actuel
/// de l'établissement propriétaire, celui d'avant la période, et le dernier PUMP de chaque journée où il a changé
/// (réception, cession reçue ; noté sur le mouvement par `noter_pump`).
pub async fn pump(State(etat): State<Arc<Etat>>, Json(corps): Json<Value>) -> Result<Response, Erreur> {
    let jours = duree(corps.get("jours").and_then(Value::as_i64));
    let series = corps.get("series").and_then(Value::as_array).cloned().unwrap_or_default();
    if series.len() > 500 {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Trop de courbes demandées à la fois".into()));
    }
    let series = Value::Array(series).to_string();
    let c = etat.pool.get().await?;
    let json: String = c
        .query_one(
            "with s as materialized (
                select x.n, (x.v->>'article_id')::bigint as article, (x.v->>'etablissement_id')::bigint as etab
                  from json_array_elements($1::text::json) with ordinality x(v, n)
            )
            select json_build_object('au', current_date, 'series', coalesce(json_agg(json_build_object(
                'actuel', (select pump from valorisation where article_id = s.article and etablissement_id = s.etab),
                'unite', (select unite_stock from article where id = s.article),
                'avant', (select pump_apres from mouvement where article_id = s.article and proprietaire_pump = s.etab
                             and pump_apres is not null and le < current_date - $2::int order by le desc, id desc limit 1),
                'jours', (select coalesce(json_agg(json_build_array(j.jour, j.pump) order by j.jour), '[]') from (
                    select distinct on (le::date) le::date as jour, pump_apres as pump from mouvement
                     where article_id = s.article and proprietaire_pump = s.etab and pump_apres is not null
                       and le >= current_date - $2::int
                     order by le::date, le desc, id desc) j)) order by s.n), '[]'))::text
              from s",
            &[&series, &jours],
        )
        .await?
        .get(0);
    Ok(json_brut(json, StatusCode::OK))
}

/// `GET /api/evolution/valeur?jours=…[&nature=…][&proprietaire_id=…][&stup=oui]` : valeur du stock de chaque magasin et
/// ses variations, par tranches de `pas` jours comptées depuis aujourd'hui (0 : la plus récente). Chaque date est
/// valorisée au PUMP qu'avait alors le propriétaire (`pump_apres` des mouvements), à défaut d'historique au PUMP actuel :
/// la valeur varie avec les entrées et sorties, et avec le PUMP.
pub async fn valeur(
    State(etat): State<Arc<Etat>>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Response, Erreur> {
    let lire = |k: &str| params.get(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let jours = duree(lire("jours").and_then(|v| v.parse().ok()));
    let pas = (jours + 119) / 120;
    let proprietaire: Option<i64> = lire("proprietaire_id").and_then(|v| v.parse().ok());
    let stup = lire("stup").is_some_and(|v| v == "oui");
    let c = etat.pool.get().await?;
    let json: String = c
        .query_one(
            "with prix as materialized (
                select v.article_id, v.etablissement_id, v.pump from valorisation v join article a on a.id = v.article_id
                 where ($3::text is null or a.nature = $3) and ($4::bigint is null or v.etablissement_id = $4)
                   and (not $5::boolean or a.liste in ('stupefiant', 'assimile_stupefiant'))
            ),
            flux as materialized (
                select article_id, magasin_source_id, proprietaire_id, magasin_destination_id, proprietaire_destination_id,
                       (current_date - le::date) / $2::int as tranche, sum(quantite) as q
                  from mouvement where le >= current_date - $1::int and regime = 'propre' group by 1, 2, 3, 4, 5, 6
            ),
            -- Entrées moins sorties de chaque magasin, article et propriétaire, par tranche.
            net as materialized (
                select x.magasin_id, x.article_id, x.prop, x.tranche, sum(x.q) as q
                  from (select article_id, magasin_destination_id as magasin_id, proprietaire_destination_id as prop, tranche, q from flux
                         where magasin_destination_id is not null
                        union all
                        select article_id, magasin_source_id, proprietaire_id, tranche, -q from flux
                         where magasin_source_id is not null) x
                  join prix p on p.article_id = x.article_id and p.etablissement_id = x.prop
                 group by 1, 2, 3, 4
            ),
            -- PUMP de chaque article et propriétaire à la fin des tranches où il a changé.
            cours as materialized (
                select distinct on (article_id, prop, tranche) article_id, prop, tranche, pump
                  from (select m.article_id, m.proprietaire_pump as prop, (current_date - m.le::date) / $2::int as tranche,
                               m.pump_apres as pump, m.le, m.id
                          from mouvement m join prix p on p.article_id = m.article_id and p.etablissement_id = m.proprietaire_pump
                         where m.pump_apres is not null and m.le >= current_date - $1::int) c
                 order by article_id, prop, tranche, le desc, id desc
            ),
            -- PUMP d'avant la période ; à défaut d'historique, le PUMP actuel.
            avant as materialized (
                select p.article_id, p.etablissement_id as prop, coalesce(
                    (select m.pump_apres from mouvement m
                      where m.article_id = p.article_id and m.proprietaire_pump = p.etablissement_id
                        and m.pump_apres is not null and m.le < current_date - $1::int order by m.le desc, m.id desc limit 1),
                    p.pump) as pump
                  from prix p
            ),
            cles as (
                select k.magasin_id, k.article_id, k.prop, sum(k.q0) as q0
                  from (select magasin_id, article_id, proprietaire_id as prop, quantite as q0 from stock where regime = 'propre'
                        union all select magasin_id, article_id, prop, 0 from net) k
                  join prix p on p.article_id = k.article_id and p.etablissement_id = k.prop
                 group by 1, 2, 3
            ),
            -- Tranches où la valeur d'une clé change : flux, ou PUMP qui change.
            evenements as (
                select c.magasin_id, c.article_id, c.prop, c.q0, e.tranche, coalesce(n.q, 0) as net
                  from cles c
                  join lateral (select tranche from net where magasin_id = c.magasin_id and article_id = c.article_id and prop = c.prop
                                union select tranche from cours where article_id = c.article_id and prop = c.prop) e on true
                  left join net n on n.magasin_id = c.magasin_id and n.article_id = c.article_id and n.prop = c.prop
                                 and n.tranche = e.tranche
            ),
            -- Quantité au point de la tranche (après en avoir retiré les plus récentes).
            etapes as (
                select *, q0 - coalesce(sum(net) over (partition by magasin_id, article_id, prop order by tranche
                                                        rows between unbounded preceding and 1 preceding), 0) as q
                  from evenements
            ),
            variation as (
                select e.magasin_id, e.tranche,
                       sum(e.q * coalesce(p0.pump, a.pump) - (e.q - e.net) * coalesce(p1.pump, a.pump)) as montant
                  from etapes e
                  join avant a on a.article_id = e.article_id and a.prop = e.prop
                  left join lateral (select pump from cours where article_id = e.article_id and prop = e.prop and tranche >= e.tranche
                                      order by tranche limit 1) p0 on true
                  left join lateral (select pump from cours where article_id = e.article_id and prop = e.prop and tranche > e.tranche
                                      order by tranche limit 1) p1 on true
                 group by 1, 2
            ),
            actuel as (
                select s.magasin_id, sum(s.quantite * p.pump) as montant from stock s
                  join prix p on p.article_id = s.article_id and p.etablissement_id = s.proprietaire_id
                 where s.regime = 'propre' group by 1
            )
            select json_build_object('au', current_date, 'pas', $2::int, 'magasins', coalesce(json_agg(json_build_object(
                'magasin_id', m.id, 'etablissement_id', m.etablissement_id, 'pui_id', m.pui_id, 'type', m.type,
                'valeur', coalesce(a.montant, 0), 'variations', coalesce(v.liste, '[]'))), '[]'))::text
              from magasin m
              left join actuel a on a.magasin_id = m.id
              left join (select magasin_id, json_agg(json_build_array(tranche, montant)) as liste from variation group by 1) v
                     on v.magasin_id = m.id
             where a.magasin_id is not null or v.magasin_id is not null",
            &[&jours, &pas, &lire("nature"), &proprietaire, &stup],
        )
        .await?
        .get(0);
    Ok(json_brut(json, StatusCode::OK))
}
