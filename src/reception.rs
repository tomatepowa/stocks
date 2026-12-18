//! Réception d'un colis : plusieurs articles d'un même fournisseur, un même bon de livraison, reçus
//! dans un magasin par défaut ou, ligne par ligne, dans un autre (frigo, économat…). Toutes les lignes passent ensemble ou aucune (une seule transaction) :
//! un colis n'est jamais à moitié saisi.

use std::sync::Arc;

use axum::extract::State;
use axum::response::Response;
use deadpool_postgres::Transaction;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;

use crate::formes;
use crate::socle::{champs, entier, hors_base, reponse, Contexte, Erreur, Nombre, Params, Saisie};
use crate::Etat;

/// Un colis : son en-tête vaut pour toutes ses lignes, sauf ce qu'une ligne précise.
#[derive(Default, Deserialize, Serialize, ToSchema)]
#[serde(default)]
pub struct Reception {
    #[serde(deserialize_with = "entier")]
    magasin_destination_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    fournisseur_id: Option<i64>,
    /// N° du bon de livraison.
    document: Option<String>,
    /// `propre` (achat), `depot` ou `pret` ; absent : celui que donne la convention de dépôt du fournisseur.
    regime: Option<String>,
    /// Établissement à qui appartient la marchandise.
    #[serde(deserialize_with = "entier")]
    proprietaire_destination_id: Option<i64>,
    motif: Option<String>,
    /// Prêt : date prévue de l'intervention, obligatoire.
    #[serde(skip_serializing_if = "hors_base")]
    intervention_le: Option<String>,
    /// Prêt : chirurgien, intervention ; jamais d'identité de patient.
    #[serde(skip_serializing_if = "hors_base")]
    commentaire: Option<String>,
    #[serde(skip_serializing_if = "hors_base")]
    lignes: Vec<LigneRecue>,
    /// Lignes de commande dont le reste n'arrivera pas : elles ne sont plus attendues.
    #[serde(skip_serializing_if = "hors_base")]
    solder: Vec<i64>,
}

/// Ligne d'un colis : une quantité en unités de stock, ou un nombre de conditionnements.
#[derive(Default, Deserialize, Serialize, ToSchema)]
#[serde(default)]
pub struct LigneRecue {
    #[serde(deserialize_with = "entier")]
    article_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    reference_id: Option<i64>,
    quantite: Option<Nombre>,
    #[serde(deserialize_with = "entier")]
    conditionnement_id: Option<i64>,
    nombre: Option<Nombre>,
    lot: Option<String>,
    gtin: Option<String>,
    iud: Option<String>,
    numero_serie: Option<String>,
    peremption: Option<String>,
    /// Par unité de stock.
    prix_unitaire: Option<Nombre>,
    /// Par conditionnement.
    prix_achat: Option<Nombre>,
    #[serde(deserialize_with = "entier")]
    magasin_destination_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    emplacement_destination_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    proprietaire_destination_id: Option<i64>,
    /// Ligne de commande que cette ligne du colis sert.
    #[serde(deserialize_with = "entier")]
    commande_ligne_id: Option<i64>,
}

/// Enregistre une ligne (un mouvement). Refusée, la transaction est abandonnée : le message dit laquelle.
async fn inserer(tx: &Transaction<'_>, m: Map<String, Value>, n: usize) -> Result<Value, Erreur> {
    let cols: Vec<&str> = m.keys().map(String::as_str).collect();
    let sql = format!(
        "insert into mouvement as t ({cols}) select {rcols} from json_populate_record(null::mouvement, $1::text::json) r
         returning (row_to_json(t)::jsonb || jsonb_build_object('_article',
             (select a.code || ' – ' || a.designation from article a where a.id = t.article_id),
             '_unite', (select a.unite_stock from article a where a.id = t.article_id),
             '_reception', (select r.code from reception r where r.id = t.reception_id),
             '_magasin', (select m.code || coalesce(' – ' || m.libelle, '') from magasin m where m.id = t.magasin_destination_id)))::text",
        cols = cols.join(", "),
        rcols = cols.iter().map(|c| format!("r.{c}")).collect::<Vec<_>>().join(", "),
    );
    // Nom de l'article, lu avant d'écrire : une transaction refusée ne répond plus, et demander une autre connexion en gardant
    // celle-ci bloquerait le serveur dès que tous ses postes le font ensemble (cas REC11).
    let article = m.get("article_id").and_then(Value::as_i64);
    let nom: Option<String> =
        tx.query_opt("select code || ' – ' || designation from article where id = $1", &[&article]).await?.map(|r| r.get(0));
    match tx.query_one(&sql, &[&Value::Object(m).to_string()]).await {
        Ok(r) => Ok(serde_json::from_str(&r.get::<_, String>(0)).unwrap_or_default()),
        Err(e) => {
            let quoi = nom.map(|a| format!(" ({a})")).unwrap_or_default();
            Err(Erreur::from(e).preciser(|msg| format!("Ligne {n}{quoi} : {msg}. Rien n'a été enregistré.")))
        }
    }
}

/// `POST /api/reception` : reçoit un colis, en une fois. `{ magasin_destination_id, fournisseur_id, document, …, lignes: [{ article_id,
/// quantite | conditionnement_id + nombre, lot, peremption, prix_unitaire | prix_achat, … }] }`.
/// `regime` : `propre` (achat), `depot` ou `pret` ; absent, celui que donne la convention de dépôt du fournisseur. Prêt :
/// `intervention_le` (date prévue, obligatoire) et `commentaire` (chirurgien, intervention ; jamais d'identité de patient).
/// `commande_ligne_id` : ligne de commande que cette ligne du colis sert.
/// `solder` : lignes de commande dont le reste n'arrivera pas ; elles ne sont plus attendues.
/// Rend les mouvements créés, dans l'ordre des lignes. En cas d'erreur, rien n'est enregistré et le
/// message dit quelle ligne est en cause.
#[utoipa::path(
    post, path = "/api/reception", tag = "Mouvements", request_body = Reception,
    responses((status = 201, body = Vec<formes::MouvementCree>)),
)]
pub async fn recevoir(State(etat): State<Arc<Etat>>, ctx: Contexte, Saisie(corps): Saisie<Reception>) -> Result<Response, Erreur> {
    if corps.lignes.is_empty() {
        return Err(Erreur::invalide("Le colis ne contient aucune ligne"));
    }

    let mut c = etat.pool.get().await?;
    let tx = ctx.transaction(&mut c).await?;
    // Le colis a son numéro ; ses lignes s'y rattachent.
    let fournisseur = corps.fournisseur_id.ok_or_else(|| Erreur::invalide("Choisissez le fournisseur"))?;
    let magasin = corps.magasin_destination_id.or(corps.lignes[0].magasin_destination_id)
        .ok_or_else(|| Erreur::invalide("Choisissez le magasin d'arrivée"))?;
    // Régime du colis : achat, dépôt, ou prêt attendu pour une intervention (sa date). Pas précisé : celui que donne la convention
    // de dépôt du fournisseur, si elle couvre tout le colis ou rien.
    let regime = match &corps.regime {
        Some(r) => r.clone(),
        None => regime_propose(&tx, magasin, fournisseur, &corps.lignes).await?,
    };
    if !["propre", "depot", "pret"].contains(&regime.as_str()) {
        return Err(Erreur::invalide("Régime inconnu : achat, dépôt ou prêt"));
    }
    let (intervention, commentaire) = if regime == "pret" { (&corps.intervention_le, &corps.commentaire) } else { (&None, &None) };
    if regime == "pret" && intervention.is_none() {
        return Err(Erreur::invalide("Prêt : indiquez la date prévue de l'intervention"));
    }
    let reception: i64 = tx
        .query_one(
            "insert into reception (fournisseur_id, magasin_id, etablissement_id, document, regime, intervention_le, commentaire)
             values ($1, $2, (select etablissement_id from magasin where id = $2), $3, $4, $5::text::date, $6) returning id",
            &[&fournisseur, &magasin, &corps.document, &regime, intervention, commentaire],
        )
        .await?
        .get(0);
    let mut commun = champs(&corps);
    commun.extend([("type".into(), "reception".into()), ("reception_id".into(), reception.into()), ("regime".into(), regime.into())]);
    let mut crees = Vec::with_capacity(corps.lignes.len());
    for (i, l) in corps.lignes.iter().enumerate() {
        let n = i + 1;
        let mut m = commun.clone();
        m.extend(champs(l));
        if !m.contains_key("article_id") {
            return Err(Erreur::invalide(format!("Ligne {n} : article obligatoire")));
        }
        if !m.contains_key("magasin_destination_id") {
            return Err(Erreur::invalide(format!("Ligne {n} : magasin d'arrivée obligatoire")));
        }
        if !m.contains_key("quantite") && !m.contains_key("nombre") {
            return Err(Erreur::invalide(format!("Ligne {n} : quantité obligatoire")));
        }
        crees.push(inserer(&tx, m, n).await?.to_string());
    }
    if !corps.solder.is_empty() {
        tx.execute("update commande_ligne l set soldee = true where id = any($1) and commande_reste(l) > 0", &[&corps.solder]).await?;
    }
    tx.commit().await?;
    Ok(reponse::cree(format!("[{}]", crees.join(","))))
}

/// Régime d'un colis dont rien ne dit s'il est acheté ou en dépôt : celui de la convention du fournisseur dans ce magasin.
/// Une ligne qui sert une commande est un achat.
async fn regime_propose(tx: &Transaction<'_>, magasin: i64, fournisseur: i64, lignes: &[LigneRecue]) -> Result<String, Erreur> {
    let r = tx
        .query_one(
            "select count(*) filter (where c.fournisseur_id = $2 and x.commande_ligne_id is null), count(*),
                    string_agg(distinct a.code, ', ') filter (where c.fournisseur_id = $2 and x.commande_ligne_id is null)
               from json_populate_recordset(null::mouvement, $3::text::json) x
               left join article a on a.id = x.article_id
               left join convention_depot_ligne l on l.id = convention_du_produit($1, coalesce(x.reference_id,
                    (select k.reference_id from conditionnement k where k.id = x.conditionnement_id),
                    (select min(ac.reference_id) from article_code ac where ac.article_id = x.article_id and ac.cle = cle_code('gtin', x.gtin)
                     having count(distinct ac.reference_id) = 1),
                    reference_retenue(x.article_id)))
               left join convention_depot c on c.id = l.convention_id",
            &[&magasin, &fournisseur, &serde_json::to_string(lignes).unwrap_or_default()],
        )
        .await?;
    let (depot, total): (i64, i64) = (r.get(0), r.get(1));
    match depot {
        0 => Ok("propre".into()),
        n if n == total => Ok("depot".into()),
        _ => Err(Erreur::invalide(format!(
            "Ce colis mêle des produits sous convention de dépôt ({}) et d'autres : faites deux réceptions, ou dites s'il est acheté ou en dépôt",
            r.get::<_, Option<String>>(2).unwrap_or_default()))),
    }
}

/// `GET /api/conventions?magasin_id=…&fournisseur_id=…` : produits que ce fournisseur laisse en dépôt dans ce magasin (sa
/// convention, ou celle du magasin qui l'approvisionne), avec la quantité convenue et ce qui est en dépôt. La réception s'en
/// sert pour proposer le régime du colis.
#[utoipa::path(
    get, path = "/api/conventions", tag = "Mouvements", params(("magasin_id" = i64, Query), ("fournisseur_id" = i64, Query)),
    responses((status = 200, body = Vec<formes::ProduitConvenu>)),
)]
pub async fn conventions(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let (Some(magasin), Some(fournisseur)) = (params.entier("magasin_id"), params.entier("fournisseur_id")) else {
        return Err(Erreur::invalide("Magasin et fournisseur attendus"));
    };
    let c = etat.pool.get().await?;
    let json: String = c
        .query_one(
            "select coalesce(json_agg(json_build_object('article_id', l.article_id, 'reference_id', l.reference_id, 'convention_id', k.id,
                        'convention', k.code, 'convenu', l.quantite, 'depot', coalesce(s.ecart + s.convenu, 0), 'produit', r.code,
                        'retenu', r.id = reference_retenue(l.article_id)) order by r.code), '[]')::text
               from convention_depot k
               join convention_depot_ligne l on l.convention_id = k.id
               join reference r on r.id = l.reference_id
               left join suivi_depot s on s.convention_id = k.id and s.reference_id = l.reference_id
              where k.fournisseur_id = $2 and convention_du_produit($1, l.reference_id) = l.id",
            &[&magasin, &fournisseur],
        )
        .await?
        .get(0);
    Ok(reponse::json(json))
}

/// Pose de DMI prêtés.
#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Pose {
    #[serde(deserialize_with = "entier")]
    uf_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    fournisseur_id: Option<i64>,
    /// Magasin par lequel passe une pièce jamais reçue.
    #[serde(deserialize_with = "entier")]
    magasin_id: Option<i64>,
    /// Jour de la pose (aujourd'hui par défaut), jamais à venir.
    le: Option<String>,
    sejour: Option<String>,
    prescripteur: Option<String>,
    document: Option<String>,
    lignes: Vec<LignePosee>,
}

/// Pièce posée : choisie parmi les prêts en attente (`stock_id`), ou telle que scannée.
#[derive(Default, Deserialize, Serialize, ToSchema)]
#[serde(default)]
pub struct LignePosee {
    #[serde(skip_serializing_if = "hors_base", deserialize_with = "entier")]
    stock_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    article_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    reference_id: Option<i64>,
    /// 1 par défaut.
    quantite: Option<Nombre>,
    lot: Option<String>,
    gtin: Option<String>,
    iud: Option<String>,
    numero_serie: Option<String>,
    peremption: Option<String>,
    /// Par unité de stock ; absent : le tarif du fournisseur.
    prix_unitaire: Option<Nombre>,
    indication: Option<String>,
}

/// `POST /api/pose_pret` `{ fournisseur_id, magasin_id, uf_id, sejour, prescripteur, le: "AAAA-MM-JJ", document, lignes: [{
/// stock_id } | { article_id, lot, numero_serie, peremption… }] }` : pose de DMI prêtés par un fournisseur, le jour même ou après
/// (`le` : date de la pose, jamais à venir). `stock_id` : pièce d'un prêt reçu à l'avance ; tout est repris de sa réception. Sinon,
/// une pièce scannée qui attendait en prêt est reconnue à son lot et à son n° de série ; à défaut elle entre en prêt et sort
/// aussitôt (réception créée avec la pose). Achat au tarif du fournisseur (ou au `prix_unitaire` indiqué). Tout ou rien ; rend
/// la réception créée (s'il y en a une), le bon et les sorties.
#[utoipa::path(post, path = "/api/pose_pret", tag = "Mouvements", request_body = Pose, responses((status = 201, body = formes::PoseFaite)))]
pub async fn poser_pret(State(etat): State<Arc<Etat>>, ctx: Contexte, Saisie(corps): Saisie<Pose>) -> Result<Response, Erreur> {
    let uf = corps.uf_id.ok_or_else(|| Erreur::invalide("Choisissez l'UF où le DMI a été posé"))?;
    if corps.lignes.is_empty() {
        return Err(Erreur::invalide("Indiquez le DMI posé"));
    }
    let mut c = etat.pool.get().await?;
    let tx = ctx.transaction(&mut c).await?;
    // Date de la pose : aujourd'hui (à l'heure de la saisie) ou un jour passé (à midi), jamais à venir.
    let le: String = tx
        .query_one(
            "select case when $1::text is null or $1::date = current_date then now() else $1::date + time '12:00' end::text,
                    $1::date > current_date",
            &[&corps.le],
        )
        .await
        .map_err(|_| Erreur::invalide("Date de pose illisible"))
        .and_then(|r| if r.get::<_, Option<bool>>(1) == Some(true) { Err(Erreur::invalide("La date de pose ne peut pas être à venir")) } else { Ok(r.get(0)) })?;
    let mut reception: Option<i64> = None;
    let mut sorties: Vec<Value> = Vec::with_capacity(corps.lignes.len());
    for (i, l) in corps.lignes.iter().enumerate() {
        let n = i + 1;
        let mut pose = champs(l);
        pose.entry("quantite").or_insert(1.into());
        if l.stock_id.is_none() && l.article_id.is_none() {
            return Err(Erreur::invalide(format!("Ligne {n} : article obligatoire")));
        }
        // Pièce d'un prêt en attente : choisie, ou reconnue à son lot et à son n° de série ; l'intervention la plus proche d'abord.
        let (lot, serie) = (l.lot.as_deref().unwrap_or_default(), l.numero_serie.as_deref().unwrap_or_default());
        let attente = tx
            .query_opt(
                "select json_strip_nulls(json_build_object('article_id', s.article_id, 'lot', s.lot, 'numero_serie', s.numero_serie,
                            'peremption', s.peremption, 'magasin_source_id', s.magasin_id, 'emplacement_source_id', s.emplacement_id,
                            'proprietaire_id', s.proprietaire_id, 'deposant_id', s.deposant_id, 'pret_id', s.pret_id,
                            'reference_id', m.reference_id, 'gtin', m.gtin, 'iud', m.iud))::text,
                        r.le::date > $6::text::timestamptz::date, r.code
                   from stock s join reception r on r.id = s.pret_id
                   left join lateral (select v.reference_id, v.gtin, v.iud from mouvement v
                        where v.reception_id = s.pret_id and v.article_id = s.article_id and v.lot is not distinct from s.lot
                          and v.numero_serie is not distinct from s.numero_serie order by v.id limit 1) m on true
                  where s.regime = 'pret' and s.quantite > 0
                    and case when $1::bigint is not null then s.id = $1
                        else s.article_id = $2 and s.deposant_id = $3 and $4 || $5 <> ''
                             and coalesce(s.lot, '') = $4 and coalesce(s.numero_serie, '') = $5
                             and s.magasin_id in (select x.id from magasin x join magasin o on o.id = $7
                                                   where x.etablissement_id = o.etablissement_id) end
                  order by s.magasin_id <> coalesce($7, 0), r.intervention_le, s.id limit 1 for update of s",
                &[&l.stock_id, &l.article_id, &corps.fournisseur_id, &lot, &serie, &le, &corps.magasin_id],
            )
            .await?;
        match attente {
            Some(a) => {
                if a.get::<_, bool>(1) {
                    return Err(Erreur::invalide(format!("Ligne {n} : ce DMI prêté n'était pas encore reçu à cette date ({})", a.get::<_, String>(2))));
                }
                if let Ok(Value::Object(repris)) = serde_json::from_str(a.get(0)) {
                    pose.extend(repris);
                }
            }
            None if l.stock_id.is_some() => return Err(Erreur::invalide(format!("Ligne {n} : ce DMI prêté n'est plus en attente (déjà posé ou rendu)"))),
            None => {
                let fournisseur = corps.fournisseur_id.ok_or_else(|| Erreur::invalide("Choisissez le fournisseur qui a prêté le DMI"))?;
                let magasin = corps.magasin_id.ok_or_else(|| Erreur::invalide("Choisissez le magasin par lequel passe le DMI"))?;
                let recue = match reception {
                    Some(r) => r,
                    None => tx
                        .query_one(
                            "insert into reception (fournisseur_id, magasin_id, etablissement_id, document, regime, le, intervention_le)
                             values ($1, $2, (select etablissement_id from magasin where id = $2), $3, 'pret', $4::text::timestamptz,
                                     $4::text::timestamptz::date) returning id",
                            &[&fournisseur, &magasin, &corps.document, &le],
                        )
                        .await?
                        .get(0),
                };
                reception = Some(recue);
                // Entrée en prêt : le DMI passe par le magasin, sans prix ni valeur.
                let mut entree = pose.clone();
                entree.remove("prix_unitaire");
                entree.remove("indication");
                entree.extend([
                    ("type".into(), "reception".into()), ("reception_id".into(), recue.into()), ("regime".into(), "pret".into()),
                    ("fournisseur_id".into(), fournisseur.into()), ("magasin_destination_id".into(), magasin.into()),
                    ("le".into(), le.clone().into()),
                ]);
                let recu = inserer(&tx, entree, n).await?;
                // Il sort d'où il vient d'entrer (emplacement, établissement propriétaire).
                pose.extend([
                    ("deposant_id".into(), fournisseur.into()), ("pret_id".into(), recue.into()), ("magasin_source_id".into(), magasin.into()),
                ]);
                for (arrivee, depart) in [("emplacement_destination_id", "emplacement_source_id"), ("proprietaire_destination_id", "proprietaire_id")] {
                    if let Some(v) = recu.get(arrivee).filter(|v| !v.is_null()) {
                        pose.insert(depart.into(), v.clone());
                    }
                }
            }
        }
        // Pose : sortie nominative de ce DMI, achetée au tarif du fournisseur.
        pose.extend([
            ("type".into(), "sortie".into()), ("regime".into(), "pret".into()), ("uf_id".into(), uf.into()), ("le".into(), le.clone().into()),
        ]);
        for (k, v) in [("sejour", &corps.sejour), ("prescripteur", &corps.prescripteur)] {
            if let Some(v) = v {
                pose.insert(k.into(), v.as_str().into());
            }
        }
        if let Some(bon) = sorties.first().and_then(|p| p.get("bon_id")) {
            pose.insert("bon_id".into(), bon.clone());
        }
        sorties.push(inserer(&tx, pose, n).await?);
    }
    let r = tx
        .query_one("select (select code from reception where id = $1), (select code from bon where id = $2)",
                   &[&reception, &sorties[0]["bon_id"].as_i64()])
        .await?;
    let (code_rec, code_bon): (Option<String>, String) = (r.get(0), r.get(1));
    tx.commit().await?;
    let rendu = serde_json::json!({ "reception": code_rec, "bon": code_bon, "bon_id": sorties[0]["bon_id"], "sorties": sorties });
    Ok(reponse::cree(rendu))
}

/// Bon préparé depuis le stock : son en-tête vaut pour toutes ses lignes, sauf ce qu'une ligne précise.
#[derive(Default, Deserialize, Serialize, ToSchema)]
#[serde(default)]
pub struct Bon {
    /// `sortie`, `retour_service`, `transfert`, `deplacement`, `retour_fournisseur`, `destruction` ou `inventaire`.
    #[serde(skip_serializing_if = "hors_base")]
    r#type: String,
    /// Bon du jour auquel ajouter ces lignes.
    #[serde(deserialize_with = "entier")]
    bon_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    uf_id: Option<i64>,
    sejour: Option<String>,
    prescripteur: Option<String>,
    #[serde(deserialize_with = "entier")]
    magasin_destination_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    emplacement_destination_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    proprietaire_destination_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    fournisseur_id: Option<i64>,
    motif: Option<String>,
    /// Référence de l'état récapitulatif d'administration (renouvellement d'une dotation de stupéfiants).
    etat_administration: Option<String>,
    #[serde(skip_serializing_if = "hors_base")]
    lignes: Vec<LigneBon>,
}

/// Ligne d'un bon : une quantité en unités de stock, ou un nombre de conditionnements.
#[derive(Default, Deserialize, Serialize, ToSchema)]
#[serde(default)]
pub struct LigneBon {
    /// Inventaire : `inventaire_plus` ou `inventaire_moins`.
    #[serde(skip_serializing_if = "hors_base")]
    r#type: Option<String>,
    #[serde(deserialize_with = "entier")]
    article_id: Option<i64>,
    quantite: Option<Nombre>,
    #[serde(deserialize_with = "entier")]
    conditionnement_id: Option<i64>,
    nombre: Option<Nombre>,
    #[serde(deserialize_with = "entier")]
    magasin_source_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    emplacement_source_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    proprietaire_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    magasin_destination_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    emplacement_destination_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    proprietaire_destination_id: Option<i64>,
    lot: Option<String>,
    gtin: Option<String>,
    #[serde(deserialize_with = "entier")]
    reference_id: Option<i64>,
    numero_serie: Option<String>,
    peremption: Option<String>,
    iud: Option<String>,
    /// Retour au fournisseur : ligne reçue que l'on renvoie.
    #[serde(deserialize_with = "entier")]
    retour_de_id: Option<i64>,
    /// Retour au fournisseur : ligne de commande qui attend un remplacement.
    #[serde(deserialize_with = "entier")]
    commande_ligne_id: Option<i64>,
    indication: Option<String>,
    regime: Option<String>,
    #[serde(deserialize_with = "entier")]
    deposant_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    pret_id: Option<i64>,
    prix_unitaire: Option<Nombre>,
}
const TYPES_BON: &[&str] =
    &["sortie", "retour_service", "transfert", "deplacement", "retour_fournisseur", "destruction", "inventaire"];

/// `POST /api/bon` `{ type, uf_id | magasin_destination_id | fournisseur_id, motif…, lignes: [{ article_id, quantite,
/// magasin_source_id, lot… }] }` : un bon de plusieurs articles, sous un seul numéro. Tout ou rien.
/// `bon_id` : bon du jour auquel ajouter ces lignes. Inventaire : chaque ligne dit son sens
/// (`type` : `inventaire_plus` ou `inventaire_moins`).
#[utoipa::path(post, path = "/api/bon", tag = "Mouvements", request_body = Bon, responses((status = 201, body = Vec<formes::MouvementCree>)))]
pub async fn preparer(State(etat): State<Arc<Etat>>, ctx: Contexte, Saisie(corps): Saisie<Bon>) -> Result<Response, Erreur> {
    let genre = corps.r#type.as_str();
    if !TYPES_BON.contains(&genre) {
        return Err(Erreur::invalide("Type de bon inconnu"));
    }
    if corps.lignes.is_empty() {
        return Err(Erreur::invalide("Le bon ne contient aucune ligne"));
    }
    let mut c = etat.pool.get().await?;
    let tx = ctx.transaction(&mut c).await?;
    let commun = champs(&corps);
    let mut crees: Vec<Value> = Vec::with_capacity(corps.lignes.len());
    for (i, l) in corps.lignes.iter().enumerate() {
        let sens = match l.r#type.as_deref() {
            Some(t @ ("inventaire_plus" | "inventaire_moins")) if genre == "inventaire" => t,
            _ if genre == "inventaire" => return Err(Erreur::invalide("Ligne d'inventaire sans son sens (en plus ou en moins)")),
            _ => genre,
        };
        let mut m = commun.clone();
        m.extend(champs(l));
        m.insert("type".into(), sens.into());
        // Le premier mouvement ouvre le bon, les suivants s'y ajoutent.
        if let Some(bon) = crees.first().and_then(|p| p.get("bon_id")) {
            m.insert("bon_id".into(), bon.clone());
        }
        crees.push(inserer(&tx, m, i + 1).await?);
    }
    // Numéro du bon, lu après coup : il vient d'être attribué par le premier mouvement.
    let bon: String = tx.query_one("select code from bon where id = $1", &[&crees[0]["bon_id"].as_i64()]).await?.get(0);
    crees[0]["_bon"] = bon.into();
    tx.commit().await?;
    Ok(reponse::cree(Value::Array(crees)))
}

/// `GET /api/reception/lots?article_id=…[&magasin_id=…][&fournisseur_id=…]` : lots déjà connus de l'article, pour ne pas
/// retaper lot et péremption à chaque colis. Les périmés sont écartés. En tête, ceux encore en stock dans le magasin
/// d'arrivée, puis ceux déjà livrés par ce fournisseur, puis les derniers reçus.
#[utoipa::path(
    get, path = "/api/reception/lots", tag = "Mouvements",
    params(("article_id" = i64, Query), ("magasin_id" = Option<i64>, Query), ("fournisseur_id" = Option<i64>, Query)),
    responses((status = 200, body = Vec<formes::LotConnu>)),
)]
pub async fn lots_connus(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let (Some(article), magasin, fournisseur) = (params.entier("article_id"), params.entier("magasin_id"), params.entier("fournisseur_id")) else {
        return Err(Erreur::invalide("Article manquant."));
    };
    let c = etat.pool.get().await?;
    let json: String = c
        .query_one(
            "with l as (
                select l.lot, l.peremption, l.gtin, r.code as produit,
                       coalesce((select sum(s.quantite) from stock s where s.article_id = l.article_id and s.lot = l.lot
                                   and s.magasin_id = $2), 0) as ici,
                       coalesce((select sum(s.quantite) from stock s where s.article_id = l.article_id and s.lot = l.lot
                                   and s.magasin_id is distinct from $2), 0) as ailleurs,
                       (select max(m.le) from mouvement m where m.type = 'reception' and m.article_id = l.article_id
                          and m.lot = l.lot) as recu_le,
                       exists (select 1 from mouvement m where m.type = 'reception' and m.article_id = l.article_id
                          and m.lot = l.lot and m.fournisseur_id = $3) as du_fournisseur
                  from lot l
                  left join reference r on r.id = l.reference_id
                 where l.article_id = $1 and (l.peremption is null or l.peremption >= current_date))
             select coalesce(json_agg(json_build_object('lot', lot, 'peremption', peremption, 'gtin', gtin, 'produit', produit,
                        'ici', ici, 'ailleurs', ailleurs, 'recu_le', recu_le::date, 'du_fournisseur', du_fournisseur)
                    order by ici > 0 desc, du_fournisseur desc, recu_le desc nulls last, peremption desc nulls last), '[]')::text
               from (select * from l order by ici > 0 desc, du_fournisseur desc, recu_le desc nulls last limit 30) l",
            &[&article, &magasin, &fournisseur],
        )
        .await?
        .get(0);
    Ok(reponse::json(json))
}
