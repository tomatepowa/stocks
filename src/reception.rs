//! Réception d'un colis : plusieurs articles d'un même fournisseur, un même bon de livraison, reçus
//! dans un magasin par défaut ou, ligne par ligne, dans un autre (frigo, économat…). Toutes les lignes passent ensemble ou aucune (une seule transaction) :
//! un colis n'est jamais à moitié saisi.

use std::sync::Arc;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Response;
use axum::Json;
use serde_json::{Map, Value};

use crate::crud::{json_brut, Erreur};
use crate::Etat;

/// Champs communs à tout le colis (en-tête), repris sur chaque ligne sauf si la ligne les précise.
const EN_TETE: &[&str] = &["magasin_destination_id", "fournisseur_id", "document", "proprietaire_destination_id", "motif"];

/// Champs propres à une ligne du colis.
const LIGNE: &[&str] = &[
    "article_id", "quantite", "conditionnement_id", "nombre", "lot", "gtin", "iud", "numero_serie", "peremption",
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

/// `POST /api/reception` : `{ magasin_destination_id, fournisseur_id, document, …, lignes: [{ article_id,
/// quantite | conditionnement_id + nombre, lot, peremption, prix_unitaire | prix_achat, … }] }`.
/// `commande_ligne_id` : ligne de commande que cette ligne du colis sert.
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
    let reception: i64 = tx
        .query_one(
            "insert into reception (fournisseur_id, magasin_id, etablissement_id, document)
             values ($1, $2, (select etablissement_id from magasin where id = $2), $3) returning id",
            &[&fournisseur, &magasin, &document],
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
        let texte = Value::Object(m).to_string();
        match tx.query_one(&sql, &[&texte]).await {
            Ok(r) => crees.push(r.get::<_, String>(0)),
            Err(e) => {
                // La transaction est abandonnée : aucune ligne du colis n'est enregistrée.
                let article: Option<String> = match l.get("article_id").and_then(Value::as_i64) {
                    Some(id) => etat
                        .pool
                        .get()
                        .await?
                        .query_opt("select code || ' – ' || designation from article where id = $1", &[&id])
                        .await?
                        .map(|r| r.get(0)),
                    None => None,
                };
                let Erreur(statut, msg) = Erreur::from(e);
                let quoi = article.map(|a| format!(" ({a})")).unwrap_or_default();
                return Err(Erreur(statut, format!("Ligne {n}{quoi} : {msg}. Rien n'a été enregistré.")));
            }
        }
    }
    tx.commit().await?;
    Ok(json_brut(format!("[{}]", crees.join(",")), StatusCode::CREATED))
}
