//! Commandes fournisseurs : ce qu'il y a à commander, création (une commande par fournisseur), suivi et
//! livraisons attendues. Les règles (statuts, lignes figées, reçu) sont dans la base.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::Json;
use serde_json::{json, Value};

use crate::crud::{json_brut, Erreur};
use crate::Etat;

fn refus(msg: impl Into<String>) -> Erreur {
    Erreur(StatusCode::BAD_REQUEST, msg.into())
}

fn entier(params: &HashMap<String, String>, cle: &str) -> Option<i64> {
    params.get(cle).and_then(|v| v.trim().parse().ok())
}

/// `GET /api/achats?magasin_id=…&etablissement_id=…[&fournisseur_id=…][&q=…][&catalogue=oui][&compte=oui]` : articles à
/// commander pour ce magasin et ceux qu'il remplit avec lui (frigo, coffre…). Sans `catalogue`, seulement ceux
/// sous leur seuil. Chaque article vient avec son stock, ce qui est déjà en commande, ses sorties des 30
/// derniers jours et les prix en vigueur de ses fournisseurs. Quantités en unités de stock. `compte` : seulement leur nombre.
/// `panier=1,2,3` : articles déjà dans le panier, toujours montrés (sauf recherche), quels que soient le fournisseur et le besoin.
pub async fn a_commander(
    State(etat): State<Arc<Etat>>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Response, Erreur> {
    let magasin = entier(&params, "magasin_id").ok_or_else(|| refus("Choisissez le magasin à livrer"))?;
    let etab = entier(&params, "etablissement_id").ok_or_else(|| refus("Choisissez l'établissement qui commande"))?;
    let fournisseur = entier(&params, "fournisseur_id");
    let q = params.get("q").map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let catalogue = params.get("catalogue").is_some_and(|v| v == "oui");
    let limite: i64 = if params.get("compte").is_some_and(|v| v == "oui") { 0 } else { 500 };
    let panier: Vec<i64> = params
        .get("panier")
        .map(|v| v.split(',').filter_map(|x| x.trim().parse().ok()).collect())
        .unwrap_or_default();
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            r"with mag as (select magasins_commandes_ensemble($1) as id),
            offre as (
                select distinct on (f.article_id, f.fournisseur_id) f.*
                  from article_fournisseur f join fournisseur x on x.id = f.fournisseur_id and x.actif
                 where f.actif and (f.etablissement_id is null or f.etablissement_id = $2)
                   and current_date between coalesce(f.date_debut, '-infinity') and coalesce(f.date_fin, 'infinity')
                 order by f.article_id, f.fournisseur_id, f.etablissement_id is null, f.rang, f.id),
            -- Un lot périmé ne compte pas comme disponible.
            st as (select article_id, sum(quantite) as q from stock
                    where magasin_id in (select id from mag) and (peremption is null or peremption >= current_date) group by 1),
            seuil as (select article_id, sum(stock_mini) as mini, sum(point_commande) as point,
                             sum(coalesce(point_commande, stock_mini)) as declenche,
                             sum(coalesce(stock_maxi, point_commande, stock_mini)) as cible, sum(stock_maxi) as maxi
                        from article_magasin where actif and magasin_id in (select id from mag) group by 1),
            cde as (select l.article_id, sum(commande_reste(l)) as q
                      from commande_ligne l join commande k on k.id = l.commande_id
                     where k.statut in ('brouillon', 'validee', 'partielle') and k.magasin_id in (select id from mag) group by 1),
            conso as (select article_id, sum(case when magasin_source_id in (select id from mag) then quantite else -quantite end) as q
                        from mouvement
                       where le > now() - interval '30 days' and type in ('sortie', 'retour_service', 'transfert')
                         and coalesce(magasin_source_id in (select id from mag), false)
                             <> coalesce(magasin_destination_id in (select id from mag), false)
                       group by 1),
            lignes as (
                select a.id, a.code, a.designation, a.liste, a.unite_stock as unite,
                       coalesce(st.q, 0) as stock, coalesce(cde.q, 0) as en_commande, coalesce(conso.q, 0) as sorties,
                       seuil.mini, seuil.maxi, seuil.point,
                       case when coalesce(st.q, 0) + coalesce(cde.q, 0) <= seuil.declenche
                                 and seuil.cible > coalesce(st.q, 0) + coalesce(cde.q, 0)
                            then seuil.cible - coalesce(st.q, 0) - coalesce(cde.q, 0) else 0 end as besoin,
                       -- Place jusqu'au maxi (ou au point de commande) : de quoi anticiper pour atteindre un franco.
                       greatest(seuil.cible - coalesce(st.q, 0) - coalesce(cde.q, 0), 0) as place, seuil.cible
                  from article a
                  join nature n on n.code = a.nature
                  join magasin m on m.id = $1 and m.type = case when n.circuit = 'economat' then 'economat' else 'pui' end
                  left join st on st.article_id = a.id
                  left join seuil on seuil.article_id = a.id
                  left join cde on cde.article_id = a.id
                  left join conso on conso.article_id = a.id
                 where a.actif and article_utilisable(a.id, $2)
                   and ($3::bigint is null or exists (select 1 from offre o where o.article_id = a.id and o.fournisseur_id = $3)
                        or (a.id = any($7) and $4::text is null))
                   and ($4::text is null or concat_ws(' ', a.code, a.designation, a.dci,
                        (select string_agg(concat_ws(' ', r.laboratoire, r.cip13), ' ') from reference r where r.article_id = a.id and r.actif),
                        (select string_agg(b.valeur, ' ') from code_barre b where b.article_id = a.id and b.actif),
                        (select string_agg(o.reference_fournisseur, ' ') from offre o where o.article_id = a.id)) ilike '%' || $4 || '%')),
            -- Liste trop longue : ce qui est à commander passe d'abord.
            choisies as (select * from lignes where $5 or besoin > 0 or id = any($7)
                          order by id = any($7) or besoin > 0 desc, designation, id limit $6)
            select json_build_object(
                'total', (select count(*) from lignes where $5 or besoin > 0 or id = any($7)),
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
                    'stock', l.stock, 'en_commande', l.en_commande, 'sorties', l.sorties,
                    'mini', l.mini, 'maxi', l.maxi, 'point', l.point, 'besoin', l.besoin, 'place', l.place, 'cible', l.cible,
                    'lot', tracabilite_effective(l.id, $2, 'lot_entree'),
                    'serie', tracabilite_effective(l.id, $2, 'serie_entree'),
                    'peremption', tracabilite_effective(l.id, $2, 'peremption_entree'),
                    'offres', (select coalesce(json_agg(json_build_object(
                            'fournisseur_id', o.fournisseur_id, 'fournisseur', f.raison_sociale,
                            'minimum', f.minimum_commande, 'franco', f.franco_port,
                            'reference', o.reference_fournisseur, 'prix', o.prix_unitaire_ht, 'tarif_id', o.id, 'tarif_commun', o.etablissement_id is null,
                            'conditionnement_id', k.id, 'conditionnement', k.libelle, 'contenance', coalesce(k.quantite, 1),
                            'niveau', k.niveau, 'forme', fc.libelle, 'formes', coalesce(fc.pluriel, fc.libelle))
                            order by o.rang, f.raison_sociale), '[]')
                         from offre o join fournisseur f on f.id = o.fournisseur_id
                         left join conditionnement k on k.id = o.conditionnement_id  -- pas de boîte : vendu à l'unité
                         left join forme_conditionnement fc on fc.id = k.forme_id
                        where o.article_id = l.id))
                    order by l.designation, l.id), '[]') from choisies l))::text",
            &[&magasin, &etab, &fournisseur, &q, &catalogue, &limite, &panier],
        )
        .await?
        .get(0);
    Ok(json_brut(t, StatusCode::OK))
}

/// `POST /api/commandes` `{ magasin_id, etablissement_id, valider, lignes: [{ article_id, fournisseur_id,
/// conditionnement_id, nombre, prix_unitaire }] }` (prix vide : celui du fournisseur) : une commande par fournisseur (stupéfiants à part si c'est le réglage).
/// `commande_id` : complète cette commande en préparation au lieu d'en créer ; un article déjà présent voit sa
/// quantité augmentée. `ajouter: { "<fournisseur_id>": commande_id }` : les lignes de ce fournisseur complètent sa
/// commande en préparation (franco, minimum) au lieu d'en ouvrir une autre. Tout passe ou rien.
pub async fn creer(State(etat): State<Arc<Etat>>, Json(corps): Json<Value>) -> Result<Response, Erreur> {
    let id = |v: &Value, k: &str| v.get(k).and_then(Value::as_i64);
    let lignes = corps.get("lignes").and_then(Value::as_array).cloned().unwrap_or_default();
    if lignes.is_empty() {
        return Err(refus("Aucun article à commander"));
    }
    let existante = id(&corps, "commande_id");
    let valider = corps.get("valider").and_then(Value::as_bool).unwrap_or(false);

    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    tx.execute("select set_config('stocks.utilisateur', $1, true)", &[&"poste local"]).await?;
    let a_part: bool = tx
        .query_one("select coalesce(parametre_texte('commande_stupefiants_a_part'), 'non') = 'oui'", &[])
        .await?
        .get(0);
    let mut groupes: BTreeMap<(i64, bool), Vec<&Value>> = BTreeMap::new();
    for l in &lignes {
        let article = id(l, "article_id").ok_or_else(|| refus("Article manquant sur une ligne"))?;
        let cle = match existante {
            Some(_) => (0, false),
            None => {
                let f = id(l, "fournisseur_id").ok_or_else(|| refus("Fournisseur manquant sur une ligne"))?;
                let stup: bool = tx
                    .query_one("select coalesce(bool_or(liste in ('stupefiant', 'assimile_stupefiant')), false) from article where id = $1", &[&article])
                    .await?
                    .get(0);
                (f, a_part && stup)
            }
        };
        groupes.entry(cle).or_default().push(l);
    }
    // Plusieurs commandes d'un coup : un achat groupé les retrouve ensemble.
    let achat: Option<i64> = if existante.is_none() && groupes.len() > 1 {
        let magasin = id(&corps, "magasin_id").ok_or_else(|| refus("Choisissez le magasin à livrer"))?;
        let etab = id(&corps, "etablissement_id").ok_or_else(|| refus("Choisissez l'établissement qui commande"))?;
        Some(
            tx.query_one("insert into achat (etablissement_id, magasin_id) values ($1, $2) returning id", &[&etab, &magasin])
                .await?
                .get(0),
        )
    } else {
        None
    };
    let ajouter = corps.get("ajouter").and_then(Value::as_object);
    let mut crees = Vec::new();
    for ((fournisseur, stup), lignes) in groupes {
        // Commande en préparation de ce fournisseur à compléter (stupéfiants à part : seulement si elle est du même genre).
        let jointe: Option<i64> = match ajouter.and_then(|m| m.get(&fournisseur.to_string())).and_then(Value::as_i64) {
            Some(k) if existante.is_none() => {
                let magasin = id(&corps, "magasin_id");
                let etab = id(&corps, "etablissement_id");
                let r = tx
                    .query_opt(
                        "select k.code, k.statut = 'brouillon',
                                exists (select 1 from commande_ligne x join article y on y.id = x.article_id
                                         where x.commande_id = k.id and y.liste in ('stupefiant', 'assimile_stupefiant')),
                                exists (select 1 from commande_ligne x join article y on y.id = x.article_id
                                         where x.commande_id = k.id and y.liste is distinct from 'stupefiant' and y.liste is distinct from 'assimile_stupefiant')
                           from commande k where k.id = $1 and k.fournisseur_id = $2 and k.magasin_id = $3 and k.etablissement_id = $4
                            for update",
                        &[&k, &fournisseur, &magasin, &etab],
                    )
                    .await?
                    .ok_or_else(|| refus("Commande à compléter introuvable chez ce fournisseur pour ce magasin"))?;
                let (code, prepa, a_stup, a_autres): (String, bool, bool, bool) = (r.get(0), r.get(1), r.get(2), r.get(3));
                if !prepa {
                    return Err(refus(format!("La commande {code} n'est plus en préparation : rechargez la page")));
                }
                (!a_part || if stup { !a_autres } else { !a_stup }).then_some(k)
            }
            _ => None,
        };
        let commande: i64 = match existante.or(jointe) {
            Some(k) => {
                if jointe.is_some() && achat.is_some() {
                    tx.execute("update commande set achat_id = coalesce(achat_id, $2) where id = $1", &[&k, &achat]).await?;
                }
                k
            }
            None => {
                let magasin = id(&corps, "magasin_id").ok_or_else(|| refus("Choisissez le magasin à livrer"))?;
                let etab = id(&corps, "etablissement_id").ok_or_else(|| refus("Choisissez l'établissement qui commande"))?;
                tx.query_one(
                    "insert into commande (fournisseur_id, etablissement_id, magasin_id, achat_id) values ($1, $2, $3, $4) returning id",
                    &[&fournisseur, &etab, &magasin, &achat],
                )
                .await?
                .get(0)
            }
        };
        for l in lignes {
            let decimal = |cle: &str| match l.get(cle) {
                Some(Value::Number(n)) => Some(n.to_string()),
                Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().replace(',', ".")),
                _ => None,
            };
            let nombre = decimal("nombre").ok_or_else(|| refus("Quantité manquante sur une ligne"))?;
            if nombre.parse::<f64>().is_err() {
                return Err(refus(format!("Quantité illisible : {nombre}")));
            }
            let prix = decimal("prix_unitaire");
            if let Some(p) = prix.as_ref().filter(|p| p.parse::<f64>().is_err()) {
                return Err(refus(format!("Prix illisible : {p}")));
            }
            tx.execute(
                "insert into commande_ligne (commande_id, article_id, conditionnement_id, nombre, prix_unitaire)
                 values ($1, $2, $3, $4::text::numeric, $5::text::numeric)
                 on conflict (commande_id, article_id) do update
                    set nombre = case when commande_ligne.conditionnement_id is not distinct from excluded.conditionnement_id
                                      then commande_ligne.nombre + excluded.nombre
                                      else excluded.nombre + commande_ligne.quantite / excluded.contenance end,
                        conditionnement_id = excluded.conditionnement_id,
                        prix_unitaire = coalesce($5::text::numeric, commande_ligne.prix_unitaire)",
                &[&commande, &id(l, "article_id"), &id(l, "conditionnement_id"), &nombre, &prix],
            )
            .await?;
        }
        if valider {
            tx.execute("update commande set statut = 'validee' where id = $1", &[&commande]).await?;
        }
        crees.push(commande);
    }
    let t: String = tx
        .query_one(
            "select json_agg(json_build_object('id', c.id, 'code', c.code, 'statut', c.statut,
                    'achat_id', c.achat_id, 'achat', (select a.code from achat a where a.id = c.achat_id),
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
    Ok(json_brut(t, StatusCode::CREATED))
}

/// Une commande et ses lignes (alias `c` : commande), pour la fiche, le bon imprimé et la réception.
const COMMANDE_JSON: &str = "json_build_object(
    'id', c.id, 'code', c.code, 'statut', c.statut, 'cree_le', c.cree_le, 'validee_le', c.validee_le, 'envoyee_le', c.envoyee_le,
    'achat', (select json_build_object('id', a.id, 'code', a.code,
            'commandes', (select count(*) from commande k where k.achat_id = a.id)) from achat a where a.id = c.achat_id),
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
            'nombre', l.nombre, 'quantite', l.quantite, 'prix_unitaire', l.prix_unitaire,
            'tarif', t.prix_unitaire_ht, 'tarif_id', t.id, 'tarif_commun', t.etablissement_id is null,
            'stupefiant', coalesce(a.liste in ('stupefiant', 'assimile_stupefiant'), false),
            'recu', commande_recu(l.id), 'reste', commande_reste(l), 'soldee', l.soldee,
            'renvoye_sans', (select coalesce(sum(v.quantite), 0) from mouvement v join mouvement o on o.id = v.retour_de_id
                              where o.commande_ligne_id = l.id and v.commande_ligne_id is null and v.type = 'retour_fournisseur'),
            'valeur_recue', (select sum(v.quantite * v.prix_unitaire) / sum(v.quantite) from mouvement v where v.commande_ligne_id = l.id and v.type = 'reception'),
            'lot', tracabilite_effective(a.id, c.etablissement_id, 'lot_entree'),
            'serie', tracabilite_effective(a.id, c.etablissement_id, 'serie_entree'),
            'peremption', tracabilite_effective(a.id, c.etablissement_id, 'peremption_entree'))
            order by a.designation, l.id), '[]')
        from commande_ligne l join article a on a.id = l.article_id
        left join conditionnement k on k.id = l.conditionnement_id
        left join forme_conditionnement fc on fc.id = k.forme_id
        left join lateral prix_en_vigueur(l.article_id, c.fournisseur_id, c.etablissement_id) t on true
        where l.commande_id = c.id))";

/// `GET /api/commandes/{id}` : la commande avec ses lignes, ce qui est reçu et ce qui reste à livrer.
pub async fn detail(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let l = c
        .query_opt(&format!("select ({COMMANDE_JSON})::text from commande c where c.id = $1"), &[&id])
        .await?
        .ok_or_else(|| Erreur(StatusCode::NOT_FOUND, "Commande inconnue".into()))?;
    Ok(json_brut(l.get(0), StatusCode::OK))
}

/// `GET /api/commandes/attendues` : commandes validées dont il reste à livrer, de la plus ancienne à la plus
/// récente.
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
    Ok(json_brut(t, StatusCode::OK))
}

/// `GET /api/chaine/{document}/{id}` (`commande`, `reception` ou `bon`) : les documents liés entre eux, de la
/// commande à ses réceptions, aux retours au fournisseur et aux réceptions qui les remplacent.
pub async fn chaine(
    State(etat): State<Arc<Etat>>,
    Path((document, id)): Path<(String, i64)>,
) -> Result<Response, Erreur> {
    if !["commande", "reception", "bon"].contains(&document.as_str()) {
        return Err(Erreur(StatusCode::NOT_FOUND, "Document inconnu".into()));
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
                'achats', (select coalesce(json_agg(json_build_object('id', a.id, 'code', a.code, 'le', a.le,
                        'commandes', (select count(*) from commande k where k.achat_id = a.id)) order by a.id), '[]')
                    from achat a where a.id in (select k.achat_id from commande k where k.id in (select id from c))),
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
    Ok(json_brut(t, StatusCode::OK))
}

/// `POST /api/commandes/{id}/{action}` : `valider`, `reprendre` (remettre en préparation), `annuler`, `solder`
/// (ne plus attendre ce qui reste à livrer), `envoyer` (bon parti chez le fournisseur), `pas_envoyee` (pas encore).
pub async fn agir(
    State(etat): State<Arc<Etat>>,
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
        _ => return Err(Erreur(StatusCode::NOT_FOUND, "Action inconnue".into())),
    };
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    tx.execute("select set_config('stocks.utilisateur', $1, true)", &[&"poste local"]).await?;
    if tx.execute(sql, &[&id]).await? == 0 {
        return Err(refus("La commande a changé entre-temps : rechargez la fiche"));
    }
    tx.commit().await?;
    Ok(json_brut(json!({ "ok": true }).to_string(), StatusCode::OK))
}

/// `GET /api/achat/{id}` : un achat groupé et ses commandes, chacune avec son avancement, son envoi et son montant.
pub async fn achat(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let l = c
        .query_opt(
            "select json_build_object('id', a.id, 'code', a.code, 'le', a.le, 'utilisateur', a.utilisateur,
                    'magasin_id', a.magasin_id, 'etablissement_id', a.etablissement_id,
                    'commandes', (select coalesce(json_agg(json_build_object(
                            'id', k.id, 'code', k.code, 'statut', k.statut, 'validee_le', k.validee_le, 'envoyee_le', k.envoyee_le,
                            'livraison_prevue', k.livraison_prevue,
                            'fournisseur', f.code || ' – ' || f.raison_sociale, 'fournisseur_id', f.id,
                            'email', f.email, 'telephone', f.telephone,
                            'minimum', f.minimum_commande, 'franco', f.franco_port,
                            'lignes', (select count(*) from commande_ligne l where l.commande_id = k.id),
                            'stupefiants', exists (select 1 from commande_ligne l join article x on x.id = l.article_id
                                                    where l.commande_id = k.id and x.liste in ('stupefiant', 'assimile_stupefiant')),
                            'a_livrer', (select count(*) from commande_ligne l where l.commande_id = k.id and commande_reste(l) > 0),
                            'montant', (select coalesce(round(sum(l.quantite * l.prix_unitaire), 2), 0) from commande_ligne l where l.commande_id = k.id))
                            order by f.raison_sociale, k.id), '[]')
                        from commande k join fournisseur f on f.id = k.fournisseur_id where k.achat_id = a.id))::text
               from achat a where a.id = $1",
            &[&id],
        )
        .await?
        .ok_or_else(|| Erreur(StatusCode::NOT_FOUND, "Achat groupé inconnu".into()))?;
    Ok(json_brut(l.get(0), StatusCode::OK))
}
