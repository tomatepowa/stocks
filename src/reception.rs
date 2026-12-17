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
async fn inserer(etat: &Etat, tx: &Transaction<'_>, m: Map<String, Value>, n: usize) -> Result<Value, Erreur> {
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
    let article = m.get("article_id").and_then(Value::as_i64);
    match tx.query_one(&sql, &[&Value::Object(m).to_string()]).await {
        Ok(r) => Ok(serde_json::from_str(&r.get::<_, String>(0)).unwrap_or_default()),
        Err(e) => {
            let c = etat.pool.get().await?;
            let nom: Option<String> =
                c.query_opt("select code || ' – ' || designation from article where id = $1", &[&article]).await?.map(|r| r.get(0));
            let Erreur(statut, msg) = Erreur::from(e);
            let quoi = nom.map(|a| format!(" ({a})")).unwrap_or_default();
            Err(Erreur(statut, format!("Ligne {n}{quoi} : {msg}. Rien n'a été enregistré.")))
        }
    }
}

/// `POST /api/reception` : `{ magasin_destination_id, fournisseur_id, document, …, lignes: [{ article_id,
/// quantite | conditionnement_id + nombre, lot, peremption, prix_unitaire | prix_achat, … }] }`.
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
    let document = commun.get("document").and_then(Value::as_str);
    // Régime du colis : achat (par défaut) ou dépôt du fournisseur. Un prêt ne se réceptionne pas : seule sa pose se saisit.
    let regime = commun.get("regime").and_then(Value::as_str).unwrap_or("propre").to_string();
    if regime == "pret" {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Un DMI prêté n'entre pas en stock : saisissez seulement sa pose (Pose d'un DMI prêté)".into()));
    }
    if !["propre", "depot"].contains(&regime.as_str()) {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Régime inconnu : achat ou dépôt".into()));
    }
    let reception: i64 = tx
        .query_one(
            "insert into reception (fournisseur_id, magasin_id, etablissement_id, document, regime)
             values ($1, $2, (select etablissement_id from magasin where id = $2), $3, $4) returning id",
            &[&fournisseur, &magasin, &document, &regime],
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
        crees.push(inserer(&etat, &tx, m, n).await?.to_string());
    }
    let solder: Vec<i64> =
        corps.get("solder").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
    if !solder.is_empty() {
        tx.execute("update commande_ligne l set soldee = true where id = any($1) and commande_reste(l) > 0", &[&solder]).await?;
    }
    tx.commit().await?;
    Ok(json_brut(format!("[{}]", crees.join(",")), StatusCode::CREATED))
}

/// Lignes de la pose d'un DMI prêté : le produit posé, tel que scanné.
const LIGNE_POSE: &[&str] =
    &["article_id", "reference_id", "quantite", "lot", "gtin", "iud", "numero_serie", "peremption", "prix_unitaire", "indication"];

/// `POST /api/pose_pret` `{ fournisseur_id, magasin_id, uf_id, sejour, prescripteur, le: "AAAA-MM-JJ", document, lignes: [{
/// article_id, lot, numero_serie, peremption… }] }` : pose d'un DMI prêté par un fournisseur (kit de tailles, ancillaire). Le kit
/// n'entre pas en stock : seul ce qui est posé est saisi, au moment de la pose ou après (`le` : date de la pose, jamais à venir).
/// En une transaction : une réception en prêt (le DMI passe par le magasin), puis la sortie nominative vers l'UF, achetée au tarif
/// du fournisseur (ou au `prix_unitaire` indiqué). Tout ou rien ; rend la réception, le bon et les sorties.
pub async fn poser_pret(State(etat): State<Arc<Etat>>, Json(corps): Json<Value>) -> Result<Response, Erreur> {
    let refus = |msg: &str| Erreur(StatusCode::BAD_REQUEST, msg.into());
    let nombre = |k: &str| corps.get(k).and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()));
    let texte = |k: &str| corps.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let fournisseur = nombre("fournisseur_id").ok_or_else(|| refus("Choisissez le fournisseur qui a prêté le DMI"))?;
    let magasin = nombre("magasin_id").ok_or_else(|| refus("Choisissez le magasin par lequel passe le DMI"))?;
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
    let reception: i64 = tx
        .query_one(
            "insert into reception (fournisseur_id, magasin_id, etablissement_id, document, regime, le)
             values ($1, $2, (select etablissement_id from magasin where id = $2), $3, 'pret', $4::text::timestamptz) returning id",
            &[&fournisseur, &magasin, &document, &le],
        )
        .await?
        .get(0);
    let mut sorties: Vec<Value> = Vec::with_capacity(lignes.len());
    for (i, l) in lignes.iter().enumerate() {
        let n = i + 1;
        let mut base = Map::new();
        for k in LIGNE_POSE {
            if let Some(v) = l.get(*k).map(valeur).filter(|v| !v.is_null()) {
                base.insert((*k).to_string(), v);
            }
        }
        if !base.contains_key("article_id") {
            return Err(refus(&format!("Ligne {n} : article obligatoire")));
        }
        base.entry("quantite").or_insert(1.into());
        base.insert("le".into(), le.clone().into());
        // Entrée en prêt : le DMI passe par le magasin, sans prix ni valeur.
        let mut entree = base.clone();
        entree.remove("prix_unitaire");
        entree.remove("indication");
        entree.extend([
            ("type".into(), "reception".into()), ("reception_id".into(), reception.into()), ("regime".into(), "pret".into()),
            ("fournisseur_id".into(), fournisseur.into()), ("magasin_destination_id".into(), magasin.into()),
        ]);
        let recu = inserer(&etat, &tx, entree, n).await?;
        // Pose : sortie nominative de ce même DMI, achetée au tarif du fournisseur.
        let mut pose = base;
        pose.extend([
            ("type".into(), "sortie".into()), ("regime".into(), "pret".into()), ("deposant_id".into(), fournisseur.into()),
            ("magasin_source_id".into(), magasin.into()), ("uf_id".into(), uf.into()),
        ]);
        // Il sort d'où il vient d'entrer (emplacement, établissement propriétaire).
        for (arrivee, depart) in [("emplacement_destination_id", "emplacement_source_id"), ("proprietaire_destination_id", "proprietaire_id")] {
            if let Some(v) = recu.get(arrivee).filter(|v| !v.is_null()) {
                pose.insert(depart.into(), v.clone());
            }
        }
        for k in ["sejour", "prescripteur"] {
            if let Some(v) = texte(k) {
                pose.insert(k.into(), v.into());
            }
        }
        if let Some(bon) = sorties.first().and_then(|p| p.get("bon_id")) {
            pose.insert("bon_id".into(), bon.clone());
        }
        sorties.push(inserer(&etat, &tx, pose, n).await?);
    }
    let codes: (String, String) = {
        let r = tx
            .query_one("select (select code from reception where id = $1), (select code from bon where id = $2)",
                       &[&reception, &sorties[0]["bon_id"].as_i64()])
            .await?;
        (r.get(0), r.get(1))
    };
    tx.commit().await?;
    let rendu = serde_json::json!({ "reception": codes.0, "bon": codes.1, "bon_id": sorties[0]["bon_id"], "sorties": sorties });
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
    "regime", "deposant_id", "prix_unitaire",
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
        crees.push(inserer(&etat, &tx, m, i + 1).await?);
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
