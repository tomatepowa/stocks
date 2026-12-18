//! Produits en sus : indications possibles d'un produit pour une UF, code noté sur une sortie, et liste des
//! délivrances en sus d'une période (séjour, UCD, indication, quantité, valeur) pour la facturation.

use serde::Deserialize;
use utoipa::ToSchema;

use crate::socle::{Contexte, Droit, Erreur, Params};

/// Rien à demander (`demander` : faux), ou les indications du produit en sus dans les listes de l'activité de l'UF, celles prises en
/// charge d'abord (à la date `le` de la sortie, sinon aujourd'hui), et celles de ses accès dérogatoires en cours.
pub async fn possibles(ctx: &Contexte, params: &Params) -> Result<String, Erreur> {
    let c = ctx.base(Droit::ArticlesLire).await?;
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
    Ok(t)
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct IndicationNotee {
    indication: String,
}

/// Complète ou corrige le code d'une sortie.
pub async fn noter(ctx: &Contexte, id: i64, IndicationNotee { indication: code }: IndicationNotee) -> Result<String, Erreur> {
    let mut c = ctx.base(Droit::FacturationGerer).await?;
    if code.is_empty() {
        return Err(Erreur::invalide("Indiquez le code de l'indication"));
    }
    let tx = ctx.transaction(&mut c).await?;
    let l = tx
        .query_opt("update mouvement set indication = $2 where id = $1 returning json_build_object('id', id, 'indication', indication)::text", &[&id, &code])
        .await?
        .ok_or_else(|| Erreur::introuvable("Ligne introuvable"))?;
    let t: String = l.get(0);
    tx.commit().await?;
    Ok(t)
}

/// Sorties et retours de médicaments en sus de la PUI du magasin, avec les accès dérogatoires et les coûteux de la HAD.
pub async fn delivres(ctx: &Contexte, params: &Params) -> Result<String, Erreur> {
    let c = ctx.base(Droit::FacturationLire).await?;
    let date = |cle: &str| params.brut(cle).filter(|v| !v.is_empty());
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
    Ok(t)
}
