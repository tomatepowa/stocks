//! Commandes fournisseurs : ce qu'il y a à commander, création (une commande par fournisseur), suivi et
//! livraisons attendues. Les règles (statuts, lignes figées, reçu) sont dans la base.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::response::Response;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::formes;
use crate::socle::{entier, reponse, Contexte, Erreur, Nombre, Oui, Params, Saisie};
use crate::Etat;

/// `GET /api/achats?magasin_id=…&etablissement_id=…[&fournisseur_id=…][&q=…][&catalogue=oui][&compte=oui][&jours=…][&periode=…]` :
/// plan de réapprovisionnement de ce magasin et de ceux qu'il remplit avec lui (frigo, coffre…). Sans `catalogue`,
/// seulement les articles à commander. Chaque article vient avec son stock, ce qui est déjà en commande, sa consommation
/// moyenne par jour, sa couverture en jours, sa disponibilité ANSM et les prix en vigueur de ses fournisseurs (avec leur
/// délai, leurs jours à couvrir et la disponibilité de leur produit). Quantités en unités de stock.
///
/// Besoin, selon la méthode de l'article dans le magasin (`article_magasin.methode` ; vide : les seuils s'il y en a,
/// sinon la consommation) :
/// - seuils : sous le point de commande (ou le mini), jusqu'au maxi ;
/// - consommation : quand le stock et ce qui est commandé ne couvrent plus délai + sécurité, de quoi couvrir
///   délai + jours à couvrir + sécurité. Jours à couvrir : `jours`, sinon l'article dans le magasin, le fournisseur, le
///   réglage général. Le fournisseur retenu d'office : le premier dont le produit n'est ni en rupture ni arrêté.
/// `jours` imposés : tout article qui a une consommation se compte sur elle, même réglé aux seuils (`a_seuils`) ; sans
/// consommation, il garde ses seuils.
///
/// `compte` : seulement leur nombre. `panier=1,2,3` : articles déjà dans le panier, toujours montrés (sauf recherche).
#[utoipa::path(
    get, path = "/api/achats", tag = "Achats",
    params(("magasin_id" = i64, Query), ("etablissement_id" = i64, Query), ("fournisseur_id" = Option<i64>, Query), ("q" = Option<String>, Query), ("catalogue" = Option<Oui>, Query), ("compte" = Option<Oui>, Query), ("jours" = Option<i64>, Query), ("periode" = Option<i64>, Query), ("panier" = Option<String>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn a_commander(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let magasin = params.entier("magasin_id").ok_or_else(|| Erreur::invalide("Choisissez le magasin à livrer"))?;
    let etab = params.entier("etablissement_id").ok_or_else(|| Erreur::invalide("Choisissez l'établissement qui commande"))?;
    let fournisseur = params.entier("fournisseur_id");
    let q = params.texte("q");
    let catalogue = params.oui("catalogue");
    let limite: i64 = if params.oui("compte") { 0 } else { 500 };
    let jours = params.entier("jours").filter(|j| (1..=1826).contains(j)).map(|j| j as i32);
    let periode = params.entier("periode").filter(|j| (7..=730).contains(j)).map(|j| j as i32);
    let panier: Vec<i64> = params
        .brut("panier")
        .map(|v| v.split(',').filter_map(|x| x.trim().parse().ok()).collect())
        .unwrap_or_default();
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            r"with mag as (select magasins_commandes_ensemble($1) as id),
            regle as (select coalesce($9::int, parametre_texte('reappro_periode_jours')::int, 90) as periode,
                             coalesce(parametre_texte('reappro_couverture_jours')::int, 30) as couverture,
                             coalesce(parametre_texte('reappro_securite_jours')::int, 7) as securite),
            offre as (
                select distinct on (f.article_id, f.fournisseur_id) f.*, x.delai_livraison, x.couverture_jours as couverture_four,
                       d.statut as dispo_statut, d.libelle as dispo_libelle, d.lien as dispo_lien, d.debut as dispo_debut, d.cip13 as dispo_cip13
                  from article_fournisseur f join fournisseur x on x.id = f.fournisseur_id and x.actif
                  join reference r on r.id = f.reference_id
                  left join lateral disponibilite_bdpm(r.cis, r.cip13) d on true
                 where f.actif and (f.etablissement_id is null or f.etablissement_id = $2)
                   and current_date between coalesce(f.date_debut, '-infinity') and coalesce(f.date_fin, 'infinity')
                 order by f.article_id, f.fournisseur_id, f.etablissement_id is null, f.rang, f.id),
            -- Fournisseur retenu d'office : son produit n'est ni en rupture ni arrêté, puis le rang de son prix.
            premiere as (select distinct on (article_id) * from offre
                          order by article_id, coalesce(dispo_statut in (1, 3), false), rang, id),
            -- Un lot périmé ne compte pas comme disponible, ni ce qui est en dépôt ou en prêt : il n'est pas à nous.
            st as (select article_id, sum(quantite) as q from stock
                    where magasin_id in (select id from mag) and regime = 'propre' and (peremption is null or peremption >= current_date) group by 1),
            seuil as (select article_id, sum(stock_mini) as mini, sum(point_commande) as point,
                             sum(coalesce(point_commande, stock_mini)) as declenche,
                             sum(coalesce(stock_maxi, point_commande, stock_mini)) as cible, sum(stock_maxi) as maxi,
                             max(methode) as methode, max(couverture_jours) as couverture, max(securite_jours) as securite
                        from article_magasin where actif and magasin_id in (select id from mag) group by 1),
            cde as (select l.article_id, sum(commande_reste(l)) as q
                      from commande_ligne l join commande k on k.id = l.commande_id
                     where k.statut in ('brouillon', 'validee', 'partielle') and k.magasin_id in (select id from mag) group by 1),
            conso as (select * from consommations(array(select id from mag), (select periode from regle))),
            base as (
                select a.id, a.code, a.designation, a.liste, a.unite_stock as unite,
                       coalesce(st.q, 0) as stock, coalesce(cde.q, 0) as en_commande, coalesce(conso.quantite, 0) as sorties,
                       coalesce(conso.jours, (select periode from regle)) as jours_conso,
                       coalesce(conso.quantite / conso.jours, 0) as conso_jour,
                       seuil.mini, seuil.maxi, seuil.point, seuil.declenche as s_declenche, seuil.cible as s_cible,
                       coalesce(seuil.methode, case when seuil.declenche is not null or seuil.maxi is not null then 'seuils' else 'consommation' end) as methode_reglee,
                       seuil.couverture as couverture_article,
                       coalesce(seuil.securite, (select securite from regle)) as securite,
                       coalesce($8::int, seuil.couverture, p1.couverture_four, (select couverture from regle)) as couverture_visee,
                       coalesce(p1.delai_livraison, 0) as delai
                  from article a
                  join nature n on n.code = a.nature
                  join magasin m on m.id = $1 and m.type = case when n.circuit = 'economat' then 'economat' else 'pui' end
                  left join st on st.article_id = a.id
                  left join seuil on seuil.article_id = a.id
                  left join cde on cde.article_id = a.id
                  left join conso on conso.article_id = a.id
                  left join premiere p1 on p1.article_id = a.id
                 where a.actif and refus_statut(a.id, 'commandable') is null and article_utilisable(a.id, $2)
                   and ($3::bigint is null or exists (select 1 from offre o where o.article_id = a.id and o.fournisseur_id = $3)
                        or (a.id = any($7) and $4::text is null))
                   and ($4::text is null or sans_accent(concat_ws(' ', a.code, a.designation, a.dci,
                        (select string_agg(concat_ws(' ', r.laboratoire, r.cip13), ' ') from reference r where r.article_id = a.id and r.actif),
                        (select string_agg(b.valeur, ' ') from code_barre b where b.article_id = a.id and b.actif),
                        (select string_agg(o.reference_fournisseur, ' ') from offre o where o.article_id = a.id))) like '%' || sans_accent($4) || '%')),
            -- Jours imposés à l'écran : ils l'emportent sur les seuils, dès qu'il y a une consommation.
            methode as (
                select b.*, case when $8::int is not null and b.conso_jour > 0 then 'consommation' else b.methode_reglee end as methode
                  from base b),
            calcul as (
                select b.*, b.stock + b.en_commande as dispo,
                       -- Jours imposés à l'écran : tout ce qui ne tient pas ces jours-là est à commander.
                       case when b.methode = 'seuils' then b.s_declenche
                            when $8::int is not null then b.conso_jour * (b.delai + b.couverture_visee + b.securite)
                            else b.conso_jour * (b.delai + b.securite) end as declenche,
                       case when b.methode = 'seuils' then b.s_cible else b.conso_jour * (b.delai + b.couverture_visee + b.securite) end as cible
                  from methode b),
            lignes as (
                select c.*,
                       case when c.conso_jour > 0 then round((c.dispo / c.conso_jour)::numeric, 1) end as couverture,
                       case when c.dispo <= c.declenche and c.cible > c.dispo
                                 and (c.methode = 'seuils' or c.conso_jour > 0)
                            then round((c.cible - c.dispo)::numeric, 3) else 0 end as besoin,
                       -- Place jusqu'à la cible : de quoi anticiper pour atteindre un franco.
                       greatest(round((c.cible - c.dispo)::numeric, 3), 0) as place
                  from calcul c),
            -- Liste trop longue : ce qui est à commander passe d'abord, le plus urgent en tête.
            choisies as (select * from lignes where $5 or besoin > 0 or id = any($7)
                          order by id = any($7) or besoin > 0 desc, couverture nulls last, designation, id limit $6)
            select json_build_object(
                'total', (select count(*) from lignes where $5 or besoin > 0 or id = any($7)),
                'regle', (select json_build_object('periode', periode, 'couverture', coalesce($8::int, couverture), 'securite', securite,
                                                   'couverture_generale', couverture, 'jours_imposes', $8::int is not null) from regle),
                -- Commandes déjà en préparation pour ce magasin : le panier peut les compléter (franco, minimum).
                'brouillons', (select coalesce(json_agg(json_build_object(
                        'id', k.id, 'code', k.code, 'fournisseur_id', k.fournisseur_id,
                        'lignes', (select count(*) from commande_ligne x where x.commande_id = k.id),
                        'montant', (select coalesce(round(sum(x.quantite * x.prix_unitaire), 2), 0) from commande_ligne x where x.commande_id = k.id),
                        'stupefiants', exists (select 1 from commande_ligne x join article y on y.id = x.article_id
                                                where x.commande_id = k.id and y.liste in ('stupefiant', 'assimile_stupefiant')))
                        order by k.id desc), '[]')
                     from commande k where k.statut = 'brouillon' and k.magasin_id = $1 and k.etablissement_id = $2),
                'lignes', (select coalesce(json_agg(json_build_object(
                    'id', l.id, 'code', l.code, 'designation', l.designation, 'unite', l.unite,
                    'stupefiant', l.liste in ('stupefiant', 'assimile_stupefiant'),
                    'stock', l.stock, 'en_commande', l.en_commande, 'sorties', l.sorties, 'jours_conso', l.jours_conso,
                    'conso_jour', round(l.conso_jour::numeric, 3), 'couverture', l.couverture,
                    'methode', l.methode, 'a_seuils', l.methode_reglee = 'seuils', 'securite', l.securite, 'couverture_article', l.couverture_article,
                    'delai', l.delai, 'couverture_visee', l.couverture_visee,
                    'mini', l.mini, 'maxi', l.maxi, 'point', l.point, 'besoin', l.besoin, 'place', l.place,
                    'cible', round(l.cible::numeric, 3), 'declenche', round(l.declenche::numeric, 3),
                    'disponibilite', (select to_json(d) from disponibilite_article(l.id) d),
                    -- Produit que son fournisseur laisse en dépôt ici : l'acheter reste possible, mais se signale.
                    'depots', (select json_agg(json_build_object('convention', k.code, 'convention_id', k.id, 'fournisseur', f.raison_sociale,
                            'fournisseur_id', f.id, 'depot', s.ecart + s.convenu, 'convenu', s.convenu) order by k.code)
                         from suivi_depot s join convention_depot k on k.id = s.convention_id join fournisseur f on f.id = k.fournisseur_id
                        where s.article_id = l.id and s.magasin_id in (select id from mag)),
                    'lot', tracabilite_effective(l.id, $2, 'lot_entree'),
                    'serie', tracabilite_effective(l.id, $2, 'serie_entree'),
                    'peremption', tracabilite_effective(l.id, $2, 'peremption_entree'),
                    'lot_ou_serie', (select n.tracabilite_minimale = 'lot_ou_serie' from article a join nature n on n.code = a.nature where a.id = l.id),
                    'offres', (select coalesce(json_agg(json_build_object(
                            'fournisseur_id', o.fournisseur_id, 'fournisseur', f.raison_sociale,
                            'minimum', f.minimum_commande, 'franco', f.franco_port,
                            'delai', o.delai_livraison, 'couverture', o.couverture_four,
                            'reference', o.reference_fournisseur, 'prix', o.prix_unitaire_ht, 'tarif_id', o.id, 'tarif_commun', o.etablissement_id is null,
                            'conditionnement_id', k.id, 'conditionnement', k.libelle, 'contenance', coalesce(k.quantite, 1),
                            'niveau', k.niveau, 'forme', fc.libelle, 'formes', coalesce(fc.pluriel, fc.libelle),
                            -- Niveaux du produit qu'on peut commander, au tarif du niveau s'il en a un (sinon celui de l'offre).
                            'niveaux', (select coalesce(json_agg(json_build_object(
                                    'conditionnement_id', kn.id, 'conditionnement', kn.libelle, 'contenance', kn.quantite, 'niveau', kn.niveau,
                                    'forme', fn.libelle, 'formes', coalesce(fn.pluriel, fn.libelle), 'reference', pn.reference_fournisseur,
                                    'prix', pn.prix_unitaire_ht, 'tarif_id', pn.id, 'tarif_commun', pn.etablissement_id is null) order by kn.niveau), '[]')
                                  from conditionnement kn left join forme_conditionnement fn on fn.id = kn.forme_id
                                  left join lateral prix_en_vigueur(o.article_id, o.fournisseur_id, $2, kn.id) pn on true
                                 where kn.reference_id = o.reference_id and (kn.actif or kn.id = o.conditionnement_id)),
                            'disponibilite', case when o.dispo_statut is not null then json_build_object('statut', o.dispo_statut,
                                'libelle', o.dispo_libelle, 'lien', o.dispo_lien, 'debut', o.dispo_debut, 'cip13', o.dispo_cip13) end)
                            order by coalesce(o.dispo_statut in (1, 3), false), o.rang, f.raison_sociale), '[]')
                         from offre o join fournisseur f on f.id = o.fournisseur_id
                         left join conditionnement k on k.id = o.conditionnement_id  -- pas de boîte : vendu à l'unité
                         left join forme_conditionnement fc on fc.id = k.forme_id
                        where o.article_id = l.id))
                    order by l.id = any($7) or l.besoin > 0 desc, l.couverture nulls last, l.designation, l.id), '[]') from choisies l))::text",
            &[&magasin, &etab, &fournisseur, &q, &catalogue, &limite, &panier, &jours, &periode],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Commandes {
    #[serde(deserialize_with = "entier")]
    magasin_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    etablissement_id: Option<i64>,
    /// Commande en préparation à compléter, au lieu d'en créer.
    #[serde(deserialize_with = "entier")]
    commande_id: Option<i64>,
    valider: bool,
    /// Fournisseur → sa commande en préparation, à compléter.
    ajouter: BTreeMap<String, i64>,
    lignes: Vec<LigneCommandee>,
}

#[derive(Default, Deserialize, Serialize, ToSchema)]
#[serde(default)]
pub struct LigneCommandee {
    #[serde(deserialize_with = "entier")]
    article_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    fournisseur_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    conditionnement_id: Option<i64>,
    /// De conditionnements (sans conditionnement : d'unités de stock).
    nombre: Option<Nombre>,
    /// Par unité de stock ; absent : le tarif du fournisseur.
    prix_unitaire: Option<Nombre>,
}

/// `POST /api/commandes` `{ magasin_id, etablissement_id, valider, lignes: [{ article_id, fournisseur_id,
/// conditionnement_id, nombre, prix_unitaire }] }` (prix vide : celui du fournisseur) : une commande par fournisseur (stupéfiants à part si c'est le réglage).
/// `commande_id` : complète cette commande en préparation au lieu d'en créer ; un article déjà présent voit sa
/// quantité augmentée. `ajouter: { "<fournisseur_id>": commande_id }` : les lignes de ce fournisseur complètent sa
/// commande en préparation (franco, minimum) au lieu d'en ouvrir une autre. Tout passe ou rien.
#[utoipa::path(
    post, path = "/api/commandes", tag = "Achats", request_body = Commandes,
    responses((status = 201, body = Vec<formes::CommandeCreee>)),
)]
pub async fn creer(State(etat): State<Arc<Etat>>, ctx: Contexte, Saisie(corps): Saisie<Commandes>) -> Result<Response, Erreur> {
    if corps.lignes.is_empty() {
        return Err(Erreur::invalide("Aucun article à commander"));
    }
    let existante = corps.commande_id;

    let mut c = etat.pool.get().await?;
    let tx = ctx.transaction(&mut c).await?;
    let a_part: bool = tx
        .query_one("select coalesce(parametre_texte('commande_stupefiants_a_part'), 'non') = 'oui'", &[])
        .await?
        .get(0);
    let mut groupes: BTreeMap<(i64, bool), Vec<&LigneCommandee>> = BTreeMap::new();
    for l in &corps.lignes {
        let article = l.article_id.ok_or_else(|| Erreur::invalide("Article manquant sur une ligne"))?;
        let cle = match existante {
            Some(_) => (0, false),
            None => {
                let f = l.fournisseur_id.ok_or_else(|| Erreur::invalide("Fournisseur manquant sur une ligne"))?;
                let stup: bool = tx
                    .query_one("select coalesce(bool_or(liste in ('stupefiant', 'assimile_stupefiant')), false) from article where id = $1", &[&article])
                    .await?
                    .get(0);
                (f, a_part && stup)
            }
        };
        groupes.entry(cle).or_default().push(l);
    }
    let mut crees = Vec::new();
    for ((fournisseur, stup), lignes) in groupes {
        // Commande en préparation de ce fournisseur à compléter (stupéfiants à part : seulement si elle est du même genre).
        let jointe: Option<i64> = match corps.ajouter.get(&fournisseur.to_string()).copied() {
            Some(k) if existante.is_none() => {
                let r = tx
                    .query_opt(
                        "select k.code, k.statut = 'brouillon',
                                exists (select 1 from commande_ligne x join article y on y.id = x.article_id
                                         where x.commande_id = k.id and y.liste in ('stupefiant', 'assimile_stupefiant')),
                                exists (select 1 from commande_ligne x join article y on y.id = x.article_id
                                         where x.commande_id = k.id and y.liste is distinct from 'stupefiant' and y.liste is distinct from 'assimile_stupefiant')
                           from commande k where k.id = $1 and k.fournisseur_id = $2 and k.magasin_id = $3 and k.etablissement_id = $4
                            for update",
                        &[&k, &fournisseur, &corps.magasin_id, &corps.etablissement_id],
                    )
                    .await?
                    .ok_or_else(|| Erreur::invalide("Commande à compléter introuvable chez ce fournisseur pour ce magasin"))?;
                let (code, prepa, a_stup, a_autres): (String, bool, bool, bool) = (r.get(0), r.get(1), r.get(2), r.get(3));
                if !prepa {
                    return Err(Erreur::invalide(format!("La commande {code} n'est plus en préparation : rechargez la page")));
                }
                (!a_part || if stup { !a_autres } else { !a_stup }).then_some(k)
            }
            _ => None,
        };
        let commande: i64 = match existante.or(jointe) {
            Some(k) => k,
            None => {
                let magasin = corps.magasin_id.ok_or_else(|| Erreur::invalide("Choisissez le magasin à livrer"))?;
                let etab = corps.etablissement_id.ok_or_else(|| Erreur::invalide("Choisissez l'établissement qui commande"))?;
                tx.query_one(
                    "insert into commande (fournisseur_id, etablissement_id, magasin_id) values ($1, $2, $3) returning id",
                    &[&fournisseur, &etab, &magasin],
                )
                .await?
                .get(0)
            }
        };
        for l in lignes {
            let nombre = l.nombre.as_ref().ok_or_else(|| Erreur::invalide("Quantité manquante sur une ligne"))?.to_string();
            let prix = l.prix_unitaire.as_ref().map(Nombre::to_string);
            tx.execute(
                "insert into commande_ligne (commande_id, article_id, conditionnement_id, nombre, prix_unitaire)
                 values ($1, $2, $3, $4::text::numeric, $5::text::numeric)
                 on conflict (commande_id, article_id) do update
                    -- Deux niveaux différents : comptés dans le plus petit (5 boîtes + 1 carton de 10 = 15 boîtes).
                    set nombre = (commande_ligne.quantite + excluded.quantite) / least(commande_ligne.contenance, excluded.contenance),
                        conditionnement_id = case when excluded.contenance < commande_ligne.contenance
                                                       or excluded.reference_id is distinct from commande_ligne.reference_id  -- autre produit : refusé
                                                  then excluded.conditionnement_id else commande_ligne.conditionnement_id end,
                        prix_unitaire = coalesce($5::text::numeric, commande_ligne.prix_unitaire)",
                &[&commande, &l.article_id, &l.conditionnement_id, &nombre, &prix],
            )
            .await?;
        }
        if corps.valider {
            tx.execute("update commande set statut = 'validee' where id = $1", &[&commande]).await?;
        }
        crees.push(commande);
    }
    let t: String = tx
        .query_one(
            "select json_agg(json_build_object('id', c.id, 'code', c.code, 'statut', c.statut,
                    'fournisseur', f.code || ' – ' || f.raison_sociale,
                    'lignes', (select count(*) from commande_ligne l where l.commande_id = c.id),
                    'montant', (select round(sum(l.quantite * l.prix_unitaire), 2) from commande_ligne l where l.commande_id = c.id))
                    order by f.raison_sociale, c.id)::text
               from commande c join fournisseur f on f.id = c.fournisseur_id where c.id = any($1)",
            &[&crees],
        )
        .await?
        .get(0);
    tx.commit().await?;
    Ok(reponse::cree(t))
}

/// Une commande et ses lignes (alias `c` : commande), pour la fiche, le bon imprimé et la réception.
const COMMANDE_JSON: &str = "json_build_object(
    'id', c.id, 'code', c.code, 'statut', c.statut, 'cree_le', c.cree_le, 'validee_le', c.validee_le, 'envoyee_le', c.envoyee_le,
    'receptions', (select coalesce(json_agg(r order by r.id), '[]') from (
            select x.id, x.code, x.le::date as le, x.document, count(distinct v.article_id) as articles
              from mouvement v join commande_ligne l on l.id = v.commande_ligne_id join reception x on x.id = v.reception_id
             where l.commande_id = c.id group by x.id) r),
    'retours', (select coalesce(json_agg(r order by r.id), '[]') from (
            select b.id, b.code, b.le::date as le, count(distinct v.article_id) as articles
              from mouvement v join bon b on b.id = v.bon_id
              left join mouvement o on o.id = v.retour_de_id
              join commande_ligne l on l.id = coalesce(v.commande_ligne_id, o.commande_ligne_id)
             where l.commande_id = c.id group by b.id) r),
    'historique', (select coalesce(json_agg(h order by h.le, h.quoi in ('solde', 'attendre'), h.ordre), '[]') from (
            select v.le, v.id as ordre, v.type as quoi, coalesce(x.code, b.code) as document, x.document as bl,
                   l.id as ligne_id, v.quantite, v.nombre, v.contenance, v.lot, v.numero_serie,
                   v.commande_ligne_id is not null as a_remplacer
              from mouvement v
              left join mouvement o on o.id = v.retour_de_id
              join commande_ligne l on l.id = coalesce(v.commande_ligne_id, o.commande_ligne_id)
              left join reception x on x.id = v.reception_id
              left join bon b on b.id = v.bon_id
             where l.commande_id = c.id and v.type in ('reception', 'retour_fournisseur')
            union all
            select j.le, j.id, case when (j.apres->>'soldee')::boolean then 'solde' else 'attendre' end, null, null,
                   j.ligne_id, null, null, null, null, null, false
              from journal j join commande_ligne l on l.id = j.ligne_id
             where j.table_nom = 'commande_ligne' and l.commande_id = c.id and j.operation = 'modification'
               and (j.avant->>'soldee') is distinct from (j.apres->>'soldee')) h),
    'livraison_prevue', c.livraison_prevue,
    'reference_externe', c.reference_externe, 'observations', c.observations,
    'fournisseur_id', c.fournisseur_id,
    'fournisseur', (select row_to_json(f) from fournisseur f where f.id = c.fournisseur_id),
    'magasin_id', c.magasin_id, 'magasin', (select m.code || ' – ' || m.libelle from magasin m where m.id = c.magasin_id),
    'etablissement_id', c.etablissement_id,
    'etablissement', (select row_to_json(e) from etablissement e where e.id = c.etablissement_id),
    'lignes', (select coalesce(json_agg(json_build_object(
            'id', l.id, 'article_id', l.article_id, 'code', a.code, 'designation', a.designation, 'unite', a.unite_stock,
            'reference', l.reference_fournisseur, 'cip13', (select r.cip13 from reference r where r.id = l.reference_id),
            'reference_id', l.reference_id, 'produit', (select coalesce(r.designation, '') || coalesce(' · ' || r.laboratoire, '') from reference r where r.id = l.reference_id),
            'conditionnement_id', l.conditionnement_id, 'conditionnement', k.libelle, 'contenance', l.contenance,
            'niveau', k.niveau, 'forme', fc.libelle, 'formes', coalesce(fc.pluriel, fc.libelle),
            -- Autres niveaux du produit, tant que la commande se prépare.
            'niveaux', case when c.statut = 'brouillon' then (select coalesce(json_agg(json_build_object(
                    'conditionnement_id', kn.id, 'conditionnement', kn.libelle, 'contenance', kn.quantite, 'niveau', kn.niveau) order by kn.niveau), '[]')
                from conditionnement kn where kn.reference_id = l.reference_id and (kn.actif or kn.id = l.conditionnement_id)) end,
            'nombre', l.nombre, 'quantite', l.quantite, 'prix_unitaire', l.prix_unitaire,
            'tarif', t.prix_unitaire_ht, 'tarif_id', t.id, 'tarif_commun', t.etablissement_id is null,
            'stupefiant', coalesce(a.liste in ('stupefiant', 'assimile_stupefiant'), false),
            'recu', commande_recu(l.id), 'reste', commande_reste(l), 'soldee', l.soldee,
            -- Produit que le fournisseur laisse en dépôt dans ce magasin : utile tant que la commande se prépare.
            'depots', case when c.statut = 'brouillon' then (select json_agg(json_build_object('convention', k2.code, 'convention_id', k2.id,
                    'fournisseur', f2.raison_sociale, 'fournisseur_id', f2.id, 'depot', s.ecart + s.convenu, 'convenu', s.convenu) order by k2.code)
                from suivi_depot s join convention_depot k2 on k2.id = s.convention_id join fournisseur f2 on f2.id = k2.fournisseur_id
               where s.article_id = l.article_id and s.magasin_id in (select magasins_commandes_ensemble(c.magasin_id))) end,
            'renvoye_sans', (select coalesce(sum(v.quantite), 0) from mouvement v join mouvement o on o.id = v.retour_de_id
                              where o.commande_ligne_id = l.id and v.commande_ligne_id is null and v.type = 'retour_fournisseur'),
            'valeur_recue', (select sum(v.quantite * v.prix_unitaire) / sum(v.quantite) from mouvement v where v.commande_ligne_id = l.id and v.type = 'reception'),
            'lot', tracabilite_effective(a.id, c.etablissement_id, 'lot_entree'),
            'serie', tracabilite_effective(a.id, c.etablissement_id, 'serie_entree'),
            'peremption', tracabilite_effective(a.id, c.etablissement_id, 'peremption_entree'),
            'lot_ou_serie', (select n.tracabilite_minimale = 'lot_ou_serie' from nature n where n.code = a.nature))
            order by a.designation, l.id), '[]')
        from commande_ligne l join article a on a.id = l.article_id
        left join conditionnement k on k.id = l.conditionnement_id
        left join forme_conditionnement fc on fc.id = k.forme_id
        left join lateral prix_en_vigueur(l.article_id, c.fournisseur_id, c.etablissement_id, l.conditionnement_id) t on true
        where l.commande_id = c.id))";

/// `GET /api/commandes/{id}` : la commande avec ses lignes, ce qui est reçu et ce qui reste à livrer.
#[utoipa::path(get, path = "/api/commandes/{id}", tag = "Achats", params(("id" = i64, Path)), responses((status = 200, body = Value)))]
pub async fn detail(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let l = c
        .query_opt(&format!("select ({COMMANDE_JSON})::text from commande c where c.id = $1"), &[&id])
        .await?
        .ok_or_else(|| Erreur::introuvable("Commande inconnue"))?;
    Ok(reponse::json(l.get::<_, String>(0)))
}

/// `GET /api/commandes/attendues` : commandes validées dont il reste à livrer, de la plus ancienne à la plus
/// récente.
#[utoipa::path(get, path = "/api/commandes/attendues", tag = "Achats", responses((status = 200, body = Vec<Value>)))]
pub async fn attendues(State(etat): State<Arc<Etat>>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            &format!(
                "select coalesce(json_agg({COMMANDE_JSON} order by c.validee_le, c.id), '[]')::text
                   from commande c where c.statut in ('validee', 'partielle')"
            ),
            &[],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `GET /api/chaine/{document}/{id}` (`commande`, `reception` ou `bon`) : les documents liés entre eux, de la
/// commande à ses réceptions, aux retours au fournisseur et aux réceptions qui les remplacent.
#[utoipa::path(
    get, path = "/api/chaine/{document}/{id}", tag = "Achats", params(("document" = String, Path), ("id" = i64, Path)),
    responses((status = 200, body = Value)),
)]
pub async fn chaine(
    State(etat): State<Arc<Etat>>,
    Path((document, id)): Path<(String, i64)>,
) -> Result<Response, Erreur> {
    if !["commande", "reception", "bon"].contains(&document.as_str()) {
        return Err(Erreur::introuvable("Document inconnu"));
    }
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            r"with r0 as (
                select $2::bigint as id where $1::text = 'reception'
                union select o.reception_id from mouvement v join mouvement o on o.id = v.retour_de_id
                 where $1::text = 'bon' and v.bon_id = $2 and o.reception_id is not null),
            c as (
                select $2::bigint as id where $1::text = 'commande'
                union select l.commande_id from mouvement v join commande_ligne l on l.id = v.commande_ligne_id
                 where v.reception_id in (select id from r0) or ($1::text = 'bon' and v.bon_id = $2)),
            cl as (select id from commande_ligne where commande_id in (select id from c)),
            r as (select id from r0
                  union select v.reception_id from mouvement v where v.commande_ligne_id in (select id from cl) and v.reception_id is not null),
            b as (select $2::bigint as id where $1::text = 'bon'
                  union select v.bon_id from mouvement v left join mouvement o on o.id = v.retour_de_id
                   where v.type = 'retour_fournisseur' and v.bon_id is not null
                     and (v.commande_ligne_id in (select id from cl) or o.reception_id in (select id from r)))
            select json_build_object(
                'commandes', (select coalesce(json_agg(json_build_object('id', k.id, 'code', k.code, 'statut', k.statut,
                        'envoyee', k.envoyee_le is not null, 'le', coalesce(k.validee_le, k.cree_le)) order by k.id), '[]')
                    from commande k where k.id in (select id from c)),
                'receptions', (select coalesce(json_agg(json_build_object('id', x.id, 'code', x.code, 'le', x.le, 'document', x.document,
                        'articles', (select count(distinct v.article_id) from mouvement v where v.reception_id = x.id),
                        'remplacement', exists (select 1 from mouvement v join mouvement t on t.commande_ligne_id = v.commande_ligne_id
                                                 and t.type = 'retour_fournisseur' and t.le < x.le where v.reception_id = x.id))
                        order by x.le, x.id), '[]')
                    from reception x where x.id in (select id from r)),
                'retours', (select coalesce(json_agg(json_build_object('id', bb.id, 'code', bb.code, 'le', bb.le, 'type', bb.type,
                        'articles', (select count(distinct v.article_id) from mouvement v where v.bon_id = bb.id),
                        'renvoie', (select coalesce(json_agg(distinct x.code), '[]') from mouvement v join mouvement o on o.id = v.retour_de_id
                                     join reception x on x.id = o.reception_id where v.bon_id = bb.id),
                        'attend', exists (select 1 from mouvement v where v.bon_id = bb.id and v.commande_ligne_id is not null))
                        order by bb.le, bb.id), '[]')
                    from bon bb where bb.id in (select id from b) and bb.type = 'retour_fournisseur'))::text",
            &[&document, &id],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `POST /api/commandes/{id}/{action}` : fait avancer une commande. `valider`, `reprendre` (remettre en préparation), `annuler`, `solder`
/// (ne plus attendre ce qui reste à livrer), `envoyer` (bon parti chez le fournisseur), `pas_envoyee` (pas encore).
#[utoipa::path(
    post, path = "/api/commandes/{id}/{action}", tag = "Achats", params(("id" = i64, Path), ("action" = String, Path)),
    responses((status = 200, body = formes::Fait)),
)]
pub async fn agir(
    State(etat): State<Arc<Etat>>,
    ctx: Contexte,
    Path((id, action)): Path<(i64, String)>,
) -> Result<Response, Erreur> {
    let sql = match action.as_str() {
        "valider" => "update commande set statut = 'validee' where id = $1 and statut = 'brouillon'",
        "reprendre" => "update commande set statut = 'brouillon' where id = $1 and statut <> 'brouillon'",
        "annuler" => "update commande set statut = 'annulee' where id = $1 and statut <> 'annulee'",
        "envoyer" => "update commande set envoyee_le = now() where id = $1 and statut in ('validee', 'partielle', 'terminee') and envoyee_le is null",
        "pas_envoyee" => "update commande set envoyee_le = null where id = $1 and statut = 'validee' and envoyee_le is not null",
        "solder" => {
            "update commande_ligne l set soldee = true from commande c
              where c.id = l.commande_id and c.id = $1 and c.statut in ('validee', 'partielle') and commande_reste(l) > 0"
        }
        _ => return Err(Erreur::introuvable("Action inconnue")),
    };
    let mut c = etat.pool.get().await?;
    let tx = ctx.transaction(&mut c).await?;
    if tx.execute(sql, &[&id]).await? == 0 {
        return Err(Erreur::invalide("La commande a changé entre-temps : rechargez la fiche"));
    }
    tx.commit().await?;
    Ok(reponse::fait())
}

/// `GET /api/ruptures?magasin_id=…&etablissement_id=…[&sans_stock=oui][&tous=oui][&periode=…]` : articles de ce magasin
/// (et de ceux qu'il remplit avec lui) touchés par une rupture, une tension ou un arrêt de commercialisation publiés par
/// l'ANSM, pour le pharmacien. Articles du magasin : suivis par un seuil, en stock, consommés ou en commande ; `tous` :
/// tout le livret de l'établissement. Chacun avec ses produits touchés ou non, son stock, sa consommation par jour, le
/// nombre de jours que tient le stock (avec ce qui est commandé), et les articles du livret que la BDPM dit
/// équivalents et qui restent disponibles. `sans_stock` : aussi les articles suivis ici dont il ne reste rien, sans
/// fiche de l'ANSM. Les plus urgents d'abord : tous les produits touchés par une rupture ou un arrêt, puis le moins de jours.
#[utoipa::path(
    get, path = "/api/ruptures", tag = "Achats",
    params(("magasin_id" = i64, Query), ("etablissement_id" = i64, Query), ("sans_stock" = Option<Oui>, Query), ("tous" = Option<Oui>, Query), ("periode" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn ruptures(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let magasin = params.entier("magasin_id").ok_or_else(|| Erreur::invalide("Choisissez le magasin"))?;
    let etab = params.entier("etablissement_id").ok_or_else(|| Erreur::invalide("Choisissez l'établissement"))?;
    let sans_stock = params.oui("sans_stock");
    let tous = params.oui("tous");
    let periode = params.entier("periode").filter(|j| (7..=730).contains(j)).map(|j| j as i32);
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            r"with mag as (select magasins_commandes_ensemble($1) as id),
            regle as (select coalesce($5::int, parametre_texte('reappro_periode_jours')::int, 90) as periode),
            st as (select article_id, sum(quantite) as q from stock
                    where magasin_id in (select id from mag) and regime <> 'pret' and (peremption is null or peremption >= current_date) group by 1),
            cde as (select l.article_id, sum(commande_reste(l)) as q, min(k.livraison_prevue) as livraison
                      from commande_ligne l join commande k on k.id = l.commande_id
                     where k.statut in ('validee', 'partielle') and k.magasin_id in (select id from mag) and commande_reste(l) > 0 group by 1),
            conso as (select * from consommations(array(select id from mag), (select periode from regle))),
            suivis as (select article_id from article_magasin where actif and magasin_id in (select id from mag)
                       union select article_id from st where q > 0
                       union select article_id from conso where quantite > 0
                       union select article_id from cde),
            candidats as (
                select a.id, a.code, a.designation, a.unite_stock, a.dci, a.liste, a.nature, d.statut, d.libelle, d.debut, d.remise_dispo, d.mise_a_jour, d.lien, d.touches, d.produits
                  from article a
                  join nature n on n.code = a.nature
                  join magasin m on m.id = $1 and m.type = case when n.circuit = 'economat' then 'economat' else 'pui' end
                  left join lateral disponibilite_article(a.id) d on true
                 where a.actif and article_utilisable(a.id, $2)
                   and ($4 or a.id in (select article_id from suivis))
                   and (d.statut is not null
                        or ($3 and a.id in (select article_id from article_magasin where actif and magasin_id in (select id from mag)
                                               and coalesce(point_commande, stock_mini) > 0
                                            union select article_id from conso where quantite > 0)
                            and coalesce((select q from st where st.article_id = a.id), 0) <= 0))),
            lignes as (
                select x.*, coalesce(st.q, 0) as stock, coalesce(cde.q, 0) as en_commande, cde.livraison,
                       coalesce(conso.quantite / conso.jours, 0) as conso_jour,
                       x.statut in (1, 3) and x.touches = x.produits as manque
                  from candidats x
                  left join st on st.article_id = x.id
                  left join cde on cde.article_id = x.id
                  left join conso on conso.article_id = x.id),
            calcul as (
                select l.*, case when l.conso_jour > 0 then floor((l.stock / l.conso_jour)::numeric) end as jours_stock,
                       case when l.conso_jour > 0 then floor(((l.stock + l.en_commande) / l.conso_jour)::numeric) end as jours
                  from lignes l)
            select json_build_object(
                'regle', (select json_build_object('periode', periode) from regle),
                'imports', (select json_object_agg(source, json_build_object('version', version, 'le', importe_le))
                              from ref_import where source in ('ref_disponibilite', 'ref_mitm')),
                'lignes', (select coalesce(json_agg(json_build_object(
                    'id', l.id, 'code', l.code, 'designation', l.designation, 'unite', l.unite_stock, 'dci', l.dci,
                    'stupefiant', coalesce(l.liste in ('stupefiant', 'assimile_stupefiant'), false),
                    'mitm', exists (select from reference r join ref_mitm mi on mi.cis = r.cis where r.article_id = l.id and r.actif),
                    'disponibilite', case when l.statut is not null then json_build_object('statut', l.statut, 'libelle', l.libelle,
                        'debut', l.debut, 'remise_dispo', l.remise_dispo, 'mise_a_jour', l.mise_a_jour, 'lien', l.lien,
                        'touches', l.touches, 'produits', l.produits) end,
                    'manque', coalesce(l.manque, false),
                    'stock', l.stock, 'en_commande', l.en_commande, 'livraison', l.livraison,
                    'conso_jour', round(l.conso_jour::numeric, 3), 'jours_stock', l.jours_stock, 'jours', l.jours,
                    'jusqu_au', case when l.jours is not null then current_date + least(l.jours, 3650)::int end,
                    -- Produits de l'article : touchés ou non, et qui les vend.
                    'produits', (select coalesce(json_agg(json_build_object('id', r.id, 'code', r.code, 'designation', r.designation,
                            'laboratoire', r.laboratoire, 'cip13', r.cip13,
                            'disponibilite', case when d.statut is not null then json_build_object('statut', d.statut, 'libelle', d.libelle,
                                'debut', d.debut, 'mise_a_jour', d.mise_a_jour, 'lien', d.lien, 'cip13', d.cip13) end,
                            'fournisseurs', (select coalesce(json_agg(distinct fo.raison_sociale), '[]') from article_fournisseur af
                                              join fournisseur fo on fo.id = af.fournisseur_id and fo.actif
                                             where af.reference_id = r.id and af.actif and (af.etablissement_id is null or af.etablissement_id = $2)))
                            order by d.statut is not null, r.code), '[]')
                          from reference r left join lateral disponibilite_bdpm(r.cis, r.cip13) d on true
                         where r.article_id = l.id and r.actif and (r.cis is not null or r.cip13 is not null)),
                    -- Articles du livret que la BDPM dit équivalents (même spécialité, même groupe générique, ou mêmes
                    -- substances, dosages et forme), dont un produit n'est ni en rupture ni arrêté.
                    'equivalents', (select coalesce(json_agg(e order by e.rang, e.stock desc, e.designation), '[]') from (
                            select distinct on (a2.id) a2.id, a2.code, a2.designation, a2.unite_stock as unite,
                                   case eq.niveau when 'specialite' then 1 when 'groupe' then 2 else 3 end as rang, eq.niveau,
                                   coalesce((select q from st where st.article_id = a2.id), 0) as stock,
                                   (select json_build_object('statut', d2.statut, 'libelle', d2.libelle) from disponibilite_article(a2.id) d2) as disponibilite
                              from reference r1
                              join reference r2 on r2.actif and r2.article_id <> l.id and r2.cis is not null
                              join article a2 on a2.id = r2.article_id and refus_statut(a2.id, 'delivrable') is null and a2.nature = l.nature
                              cross join lateral (select equivalence_cis(r1.cis, r2.cis) as niveau) eq
                              left join lateral disponibilite_bdpm(r2.cis, r2.cip13) d on true
                             where r1.article_id = l.id and r1.actif and r1.cis is not null and l.statut is not null
                               and eq.niveau is not null and coalesce(d.statut not in (1, 3), true)
                               and article_utilisable(a2.id, $2)
                               and (r2.cis in (select g2.cis from ref_generique g1 join ref_generique g2 on g2.groupe = g1.groupe where g1.cis = r1.cis)
                                    or r2.cis in (select c2.cis from ref_composition c1 join ref_composition c2 on c2.code_substance = c1.code_substance
                                                   where c1.cis = r1.cis))
                             order by a2.id, rang) e))
                    order by l.manque desc, l.statut is null, l.jours nulls last, l.designation, l.id), '[]') from calcul l))::text",
            &[&magasin, &etab, &sans_stock, &tous, &periode],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}
