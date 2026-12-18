//! Réception d'un colis : plusieurs articles d'un même fournisseur, un même bon de livraison, reçus
//! dans un magasin par défaut ou, ligne par ligne, dans un autre (frigo, économat…). Toutes les lignes passent ensemble ou aucune (une seule transaction) :
//! un colis n'est jamais à moitié saisi.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::Json;
use deadpool_postgres::Transaction;
use serde_json::{Map, Value};

use crate::crud::{json_brut, Erreur};
use crate::Etat;

/// Champs communs à tout le colis (en-tête), repris sur chaque ligne sauf si la ligne les précise.
const EN_TETE: &[&str] = &["magasin_destination_id", "fournisseur_id", "document", "proprietaire_destination_id", "motif", "regime"];

/// Champs propres à une ligne du colis.
const LIGNE: &[&str] = &[
    "article_id", "reference_id", "quantite", "conditionnement_id", "nombre", "lot", "gtin", "iud", "numero_serie", "peremption",
    "prix_unitaire", "prix_achat", "magasin_destination_id", "emplacement_destination_id", "proprietaire_destination_id",
    "commande_ligne_id",
];

/// Une chaîne vide devient nulle, les autres sont rognées.
fn valeur(v: &Value) -> Value {
    match v {
        Value::String(s) if s.trim().is_empty() => Value::Null,
        Value::String(s) => Value::String(s.trim().to_string()),
        v => v.clone(),
    }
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
            let Erreur(statut, msg) = Erreur::from(e);
            let quoi = nom.map(|a| format!(" ({a})")).unwrap_or_default();
            Err(Erreur(statut, format!("Ligne {n}{quoi} : {msg}. Rien n'a été enregistré.")))
        }
    }
}

/// `POST /api/reception` : `{ magasin_destination_id, fournisseur_id, document, …, lignes: [{ article_id,
/// quantite | conditionnement_id + nombre, lot, peremption, prix_unitaire | prix_achat, … }] }`.
/// `regime` : `propre` (achat), `depot` ou `pret` ; absent, celui que donne la convention de dépôt du fournisseur. Prêt :
/// `intervention_le` (date prévue, obligatoire) et `commentaire` (chirurgien, intervention ; jamais d'identité de patient).
/// `commande_ligne_id` : ligne de commande que cette ligne du colis sert.
/// `solder` : lignes de commande dont le reste n'arrivera pas ; elles ne sont plus attendues.
/// Rend les mouvements créés, dans l'ordre des lignes. En cas d'erreur, rien n'est enregistré et le
/// message dit quelle ligne est en cause.
pub async fn recevoir(State(etat): State<Arc<Etat>>, Json(corps): Json<Value>) -> Result<Response, Erreur> {
    let Value::Object(corps) = corps else {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Objet JSON attendu".into()));
    };
    let mut commun = Map::new();
    for k in EN_TETE {
        if let Some(v) = corps.get(*k).map(valeur).filter(|v| !v.is_null()) {
            commun.insert((*k).to_string(), v);
        }
    }
    let lignes = corps.get("lignes").and_then(Value::as_array).cloned().unwrap_or_default();
    if lignes.is_empty() {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Le colis ne contient aucune ligne".into()));
    }

    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    tx.execute("select set_config('stocks.utilisateur', $1, true)", &[&"poste local"]).await?;
    // Le colis a son numéro ; ses lignes s'y rattachent.
    let nombre = |v: Option<&Value>| v.and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()));
    let fournisseur = nombre(commun.get("fournisseur_id"))
        .ok_or_else(|| Erreur(StatusCode::BAD_REQUEST, "Choisissez le fournisseur".into()))?;
    let magasin = nombre(commun.get("magasin_destination_id"))
        .or_else(|| nombre(lignes[0].get("magasin_destination_id")))
        .ok_or_else(|| Erreur(StatusCode::BAD_REQUEST, "Choisissez le magasin d'arrivée".into()))?;
    let document = commun.get("document").and_then(Value::as_str).map(String::from);
    // Régime du colis : achat, dépôt, ou prêt attendu pour une intervention (sa date). Pas précisé : celui que donne la convention
    // de dépôt du fournisseur, si elle couvre tout le colis ou rien.
    let regime = match commun.get("regime").and_then(Value::as_str) {
        Some(r) => r.to_string(),
        None => regime_propose(&tx, magasin, fournisseur, &lignes).await?,
    };
    commun.insert("regime".into(), regime.clone().into());
    if !["propre", "depot", "pret"].contains(&regime.as_str()) {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Régime inconnu : achat, dépôt ou prêt".into()));
    }
    let texte = |k: &str| corps.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let (intervention, commentaire) = if regime == "pret" { (texte("intervention_le"), texte("commentaire")) } else { (None, None) };
    if regime == "pret" && intervention.is_none() {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Prêt : indiquez la date prévue de l'intervention".into()));
    }
    let reception: i64 = tx
        .query_one(
            "insert into reception (fournisseur_id, magasin_id, etablissement_id, document, regime, intervention_le, commentaire)
             values ($1, $2, (select etablissement_id from magasin where id = $2), $3, $4, $5::text::date, $6) returning id",
            &[&fournisseur, &magasin, &document, &regime, &intervention, &commentaire],
        )
        .await?
        .get(0);
    let mut crees = Vec::with_capacity(lignes.len());
    for (i, l) in lignes.iter().enumerate() {
        let n = i + 1;
        let Value::Object(l) = l else {
            return Err(Erreur(StatusCode::BAD_REQUEST, format!("Ligne {n} : objet JSON attendu")));
        };
        let mut m = commun.clone();
        m.insert("type".into(), Value::String("reception".into()));
        m.insert("reception_id".into(), reception.into());
        for k in LIGNE {
            if let Some(v) = l.get(*k).map(valeur).filter(|v| !v.is_null()) {
                m.insert((*k).to_string(), v);
            }
        }
        if !m.contains_key("article_id") {
            return Err(Erreur(StatusCode::BAD_REQUEST, format!("Ligne {n} : article obligatoire")));
        }
        if !m.contains_key("magasin_destination_id") {
            return Err(Erreur(StatusCode::BAD_REQUEST, format!("Ligne {n} : magasin d'arrivée obligatoire")));
        }
        if !m.contains_key("quantite") && !m.contains_key("nombre") {
            return Err(Erreur(StatusCode::BAD_REQUEST, format!("Ligne {n} : quantité obligatoire")));
        }
        crees.push(inserer(&tx, m, n).await?.to_string());
    }
    let solder: Vec<i64> =
        corps.get("solder").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
    if !solder.is_empty() {
        tx.execute("update commande_ligne l set soldee = true where id = any($1) and commande_reste(l) > 0", &[&solder]).await?;
    }
    tx.commit().await?;
    Ok(json_brut(format!("[{}]", crees.join(",")), StatusCode::CREATED))
}

/// Régime d'un colis dont rien ne dit s'il est acheté ou en dépôt : celui de la convention du fournisseur dans ce magasin.
/// Une ligne qui sert une commande est un achat.
async fn regime_propose(tx: &Transaction<'_>, magasin: i64, fournisseur: i64, lignes: &[Value]) -> Result<String, Erreur> {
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
            &[&magasin, &fournisseur, &sans_vides(lignes)],
        )
        .await?;
    let (depot, total): (i64, i64) = (r.get(0), r.get(1));
    match depot {
        0 => Ok("propre".into()),
        n if n == total => Ok("depot".into()),
        _ => Err(Erreur(StatusCode::BAD_REQUEST, format!(
            "Ce colis mêle des produits sous convention de dépôt ({}) et d'autres : faites deux réceptions, ou dites s'il est acheté ou en dépôt",
            r.get::<_, Option<String>>(2).unwrap_or_default()))),
    }
}

/// Les lignes sans leurs chaînes vides, pour que la base les lise (nombres, dates).
fn sans_vides(lignes: &[Value]) -> String {
    let propres: Vec<Value> = lignes
        .iter()
        .filter_map(Value::as_object)
        .map(|l| Value::Object(l.iter().filter(|(k, _)| LIGNE.contains(&k.as_str())).map(|(k, v)| (k.clone(), valeur(v))).collect()))
        .collect();
    Value::Array(propres).to_string()
}

/// `GET /api/conventions?magasin_id=…&fournisseur_id=…` : produits que ce fournisseur laisse en dépôt dans ce magasin (sa
/// convention, ou celle du magasin qui l'approvisionne), avec la quantité convenue et ce qui est en dépôt. La réception s'en
/// sert pour proposer le régime du colis.
pub async fn conventions(
    State(etat): State<Arc<Etat>>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Response, Erreur> {
    let entier = |cle: &str| params.get(cle).and_then(|v| v.trim().parse::<i64>().ok());
    let (Some(magasin), Some(fournisseur)) = (entier("magasin_id"), entier("fournisseur_id")) else {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Magasin et fournisseur attendus".into()));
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
    Ok(json_brut(json, StatusCode::OK))
}

/// Lignes de la pose d'un DMI prêté : le produit posé, tel que scanné.
const LIGNE_POSE: &[&str] =
    &["article_id", "reference_id", "quantite", "lot", "gtin", "iud", "numero_serie", "peremption", "prix_unitaire", "indication"];

/// `POST /api/pose_pret` `{ fournisseur_id, magasin_id, uf_id, sejour, prescripteur, le: "AAAA-MM-JJ", document, lignes: [{
/// stock_id } | { article_id, lot, numero_serie, peremption… }] }` : pose de DMI prêtés par un fournisseur, le jour même ou après
/// (`le` : date de la pose, jamais à venir). `stock_id` : pièce d'un prêt reçu à l'avance ; tout est repris de sa réception. Sinon,
/// une pièce scannée qui attendait en prêt est reconnue à son lot et à son n° de série ; à défaut elle entre en prêt et sort
/// aussitôt (réception créée avec la pose). Achat au tarif du fournisseur (ou au `prix_unitaire` indiqué). Tout ou rien ; rend
/// la réception créée (s'il y en a une), le bon et les sorties.
pub async fn poser_pret(State(etat): State<Arc<Etat>>, Json(corps): Json<Value>) -> Result<Response, Erreur> {
    let refus = |msg: &str| Erreur(StatusCode::BAD_REQUEST, msg.into());
    let entier = |v: Option<&Value>| v.and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()));
    let nombre = |k: &str| entier(corps.get(k));
    let texte = |k: &str| corps.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let uf = nombre("uf_id").ok_or_else(|| refus("Choisissez l'UF où le DMI a été posé"))?;
    let lignes = corps.get("lignes").and_then(Value::as_array).cloned().unwrap_or_default();
    if lignes.is_empty() {
        return Err(refus("Indiquez le DMI posé"));
    }
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    tx.execute("select set_config('stocks.utilisateur', $1, true)", &[&"poste local"]).await?;
    // Date de la pose : aujourd'hui (à l'heure de la saisie) ou un jour passé (à midi), jamais à venir.
    let jour = texte("le");
    let le: String = tx
        .query_one(
            "select case when $1::text is null or $1::date = current_date then now() else $1::date + time '12:00' end::text,
                    $1::date > current_date",
            &[&jour],
        )
        .await
        .map_err(|_| refus("Date de pose illisible"))
        .and_then(|r| if r.get::<_, Option<bool>>(1) == Some(true) { Err(refus("La date de pose ne peut pas être à venir")) } else { Ok(r.get(0)) })?;
    let document = texte("document");
    let mut reception: Option<i64> = None;
    let mut sorties: Vec<Value> = Vec::with_capacity(lignes.len());
    for (i, l) in lignes.iter().enumerate() {
        let n = i + 1;
        let mut pose = Map::new();
        for k in LIGNE_POSE {
            if let Some(v) = l.get(*k).map(valeur).filter(|v| !v.is_null()) {
                pose.insert((*k).to_string(), v);
            }
        }
        pose.entry("quantite").or_insert(1.into());
        let stock = entier(l.get("stock_id"));
        if stock.is_none() && !pose.contains_key("article_id") {
            return Err(refus(&format!("Ligne {n} : article obligatoire")));
        }
        // Pièce d'un prêt en attente : choisie, ou reconnue à son lot et à son n° de série ; l'intervention la plus proche d'abord.
        let serie = pose.get("numero_serie").and_then(Value::as_str).unwrap_or_default().to_string();
        let lot = pose.get("lot").and_then(Value::as_str).unwrap_or_default().to_string();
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
                &[&stock, &entier(pose.get("article_id")), &nombre("fournisseur_id"), &lot, &serie, &le, &nombre("magasin_id")],
            )
            .await?;
        match attente {
            Some(a) => {
                if a.get::<_, bool>(1) {
                    return Err(refus(&format!("Ligne {n} : ce DMI prêté n'était pas encore reçu à cette date ({})", a.get::<_, String>(2))));
                }
                if let Ok(Value::Object(repris)) = serde_json::from_str(a.get(0)) {
                    pose.extend(repris);
                }
            }
            None if stock.is_some() => return Err(refus(&format!("Ligne {n} : ce DMI prêté n'est plus en attente (déjà posé ou rendu)"))),
            None => {
                let fournisseur = nombre("fournisseur_id").ok_or_else(|| refus("Choisissez le fournisseur qui a prêté le DMI"))?;
                let magasin = nombre("magasin_id").ok_or_else(|| refus("Choisissez le magasin par lequel passe le DMI"))?;
                let recue = match reception {
                    Some(r) => r,
                    None => tx
                        .query_one(
                            "insert into reception (fournisseur_id, magasin_id, etablissement_id, document, regime, le, intervention_le)
                             values ($1, $2, (select etablissement_id from magasin where id = $2), $3, 'pret', $4::text::timestamptz,
                                     $4::text::timestamptz::date) returning id",
                            &[&fournisseur, &magasin, &document, &le],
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
        for k in ["sejour", "prescripteur"] {
            if let Some(v) = texte(k) {
                pose.insert(k.into(), v.into());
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
    Ok(json_brut(rendu.to_string(), StatusCode::CREATED))
}

/// En-tête et lignes d'un bon préparé depuis le stock.
const BON: &[&str] = &[
    "bon_id", "uf_id", "sejour", "prescripteur", "magasin_destination_id", "emplacement_destination_id",
    "proprietaire_destination_id", "fournisseur_id", "motif", "etat_administration",
];
const LIGNE_BON: &[&str] = &[
    "article_id", "quantite", "conditionnement_id", "nombre", "magasin_source_id", "emplacement_source_id", "proprietaire_id",
    "magasin_destination_id", "emplacement_destination_id", "proprietaire_destination_id",
    "lot", "gtin", "reference_id", "numero_serie", "peremption", "iud", "retour_de_id", "commande_ligne_id", "indication",
    "regime", "deposant_id", "pret_id", "prix_unitaire",
];
const TYPES_BON: &[&str] =
    &["sortie", "retour_service", "transfert", "deplacement", "retour_fournisseur", "destruction", "inventaire"];

/// `POST /api/bon` `{ type, uf_id | magasin_destination_id | fournisseur_id, motif…, lignes: [{ article_id, quantite,
/// magasin_source_id, lot… }] }` : un bon de plusieurs articles, sous un seul numéro. Tout ou rien.
/// `bon_id` : bon du jour auquel ajouter ces lignes. Inventaire : chaque ligne dit son sens
/// (`type` : `inventaire_plus` ou `inventaire_moins`).
pub async fn preparer(State(etat): State<Arc<Etat>>, Json(corps): Json<Value>) -> Result<Response, Erreur> {
    let refus = |msg: &str| Erreur(StatusCode::BAD_REQUEST, msg.into());
    let genre = corps.get("type").and_then(Value::as_str).unwrap_or_default();
    if !TYPES_BON.contains(&genre) {
        return Err(refus("Type de bon inconnu"));
    }
    let lignes = corps.get("lignes").and_then(Value::as_array).cloned().unwrap_or_default();
    if lignes.is_empty() {
        return Err(refus("Le bon ne contient aucune ligne"));
    }
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    tx.execute("select set_config('stocks.utilisateur', $1, true)", &[&"poste local"]).await?;
    let mut crees: Vec<Value> = Vec::with_capacity(lignes.len());
    for (i, l) in lignes.iter().enumerate() {
        let mut m = Map::new();
        let sens = match l.get("type").and_then(Value::as_str) {
            Some(t @ ("inventaire_plus" | "inventaire_moins")) if genre == "inventaire" => t,
            _ if genre == "inventaire" => return Err(refus("Ligne d'inventaire sans son sens (en plus ou en moins)")),
            _ => genre,
        };
        m.insert("type".into(), sens.into());
        for (source, cles) in [(&corps, BON), (l, LIGNE_BON)] {
            for k in cles {
                if let Some(v) = source.get(*k).map(valeur).filter(|v| !v.is_null()) {
                    m.insert((*k).to_string(), v);
                }
            }
        }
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
    Ok(json_brut(Value::Array(crees).to_string(), StatusCode::CREATED))
}

/// `GET /api/reception/lots?article_id=…[&magasin_id=…][&fournisseur_id=…]` : lots déjà connus de l'article, pour ne pas
/// retaper lot et péremption à chaque colis. Les périmés sont écartés. En tête, ceux encore en stock dans le magasin
/// d'arrivée, puis ceux déjà livrés par ce fournisseur, puis les derniers reçus.
pub async fn lots_connus(
    State(etat): State<Arc<Etat>>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Response, Erreur> {
    let entier = |cle: &str| params.get(cle).and_then(|v| v.trim().parse::<i64>().ok());
    let (Some(article), magasin, fournisseur) = (entier("article_id"), entier("magasin_id"), entier("fournisseur_id")) else {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Article manquant.".into()));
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
    Ok(json_brut(json, StatusCode::OK))
}
