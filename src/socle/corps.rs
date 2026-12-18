//! Corps JSON d'une demande, lu dans une structure (`#[derive(Deserialize, ToSchema)]`) : la même décrit la demande dans la
//! documentation de l'API et dans les types des écrans. Un corps illisible est refusé en nommant le champ en cause.

use axum::body::Bytes;
use axum::extract::{FromRequest, Request};
use axum::http::header;
use serde::de::{DeserializeOwned, Error as _};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Number, Value};
use utoipa::openapi::schema::{Object, Type};
use utoipa::openapi::{RefOr, Schema};

use super::Erreur;

/// Corps tel quel (fichiers importés, échanges entre programmes).
pub struct Corps<T>(pub T);

/// Corps saisi à l'écran : les textes sont rognés ; un champ vide ou nul compte pour absent.
pub struct Saisie<T>(pub T);

async fn octets<S: Send + Sync>(demande: Request, etat: &S) -> Result<Bytes, Erreur> {
    // Exigé aussi parce qu'un autre site ne peut pas envoyer de JSON d'ici sans l'accord du serveur.
    let json = demande.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.split(';').next().unwrap_or_default().trim().eq_ignore_ascii_case("application/json"));
    if !json {
        return Err(Erreur::invalide("Demande attendue en JSON (Content-Type: application/json)"));
    }
    let o = Bytes::from_request(demande, etat).await.map_err(|_| Erreur::invalide("Envoi interrompu ou trop volumineux"))?;
    objet(&o)?;
    Ok(o)
}

/// Une liste passerait pour une structure, ses valeurs prises dans l'ordre des champs : tout corps est un objet.
fn objet(corps: &[u8]) -> Result<(), Erreur> {
    match corps.trim_ascii_start().first() {
        Some(b'{') => Ok(()),
        _ => Err(Erreur::invalide("Demande illisible : objet JSON attendu")),
    }
}

/// Refus en français : le chemin du champ en cause, et ce qui était attendu si c'est l'un de nos genres.
fn illisible(e: serde_path_to_error::Error<serde_json::Error>) -> Erreur {
    let (chemin, erreur) = (e.path().to_string(), e.inner());
    if !erreur.is_data() {
        return Erreur::invalide("Demande illisible : ce n'est pas du JSON");
    }
    let texte = erreur.to_string();
    let quoi = if let Some(champ) = texte.strip_prefix("missing field `").and_then(|r| r.split('`').next()) {
        format!("« {champ} » manque")
    } else if texte.contains(" attendu") {
        texte.split(" at line ").next().unwrap_or_default().to_string()
    } else {
        "valeur inattendue".into()
    };
    Erreur::invalide(if chemin == "." { format!("Demande illisible : {quoi}") } else { format!("Demande illisible, {chemin} : {quoi}") })
}

fn lire<'de, T: Deserialize<'de>, D: Deserializer<'de, Error = serde_json::Error>>(d: D) -> Result<T, Erreur> {
    serde_path_to_error::deserialize(d).map_err(illisible)
}

/// Textes rognés, champs vides ou nuls retirés, à tous les niveaux.
fn nettoyer(v: Value) -> Value {
    match v {
        Value::String(s) => Value::String(s.trim().to_string()),
        Value::Array(l) => Value::Array(l.into_iter().map(nettoyer).collect()),
        Value::Object(o) => Value::Object(
            o.into_iter().map(|(k, v)| (k, nettoyer(v))).filter(|(_, v)| !v.is_null() && v.as_str() != Some("")).collect(),
        ),
        v => v,
    }
}

impl<T: DeserializeOwned, S: Send + Sync> FromRequest<S> for Corps<T> {
    type Rejection = Erreur;

    async fn from_request(demande: Request, etat: &S) -> Result<Self, Erreur> {
        let o = octets(demande, etat).await?;
        lire(&mut serde_json::Deserializer::from_slice(&o)).map(Corps)
    }
}

impl<T: DeserializeOwned, S: Send + Sync> FromRequest<S> for Saisie<T> {
    type Rejection = Erreur;

    async fn from_request(demande: Request, etat: &S) -> Result<Self, Erreur> {
        let o = octets(demande, etat).await?;
        lire(nettoyer(lire::<Value, _>(&mut serde_json::Deserializer::from_slice(&o))?)).map(Saisie)
    }
}

/// Identifiant ou nombre entier, aussi accepté en texte (« 12 »), comme le rend un champ de formulaire :
/// `#[serde(deserialize_with = "entier")]`, dans une structure `#[serde(default)]`.
pub fn entier<'de, D: Deserializer<'de>>(d: D) -> Result<Option<i64>, D::Error> {
    match Value::deserialize(d)? {
        Value::Null => Ok(None),
        Value::Number(n) if n.is_i64() => Ok(n.as_i64()),
        Value::String(s) if s.trim().is_empty() => Ok(None),
        Value::String(s) => s.trim().parse().map(Some).map_err(|_| D::Error::custom("nombre entier attendu")),
        _ => Err(D::Error::custom("nombre entier attendu")),
    }
}

/// Quantité ou prix, gardé tel qu'il est écrit (la base seule calcule) ; aussi accepté en texte, à virgule ou à point.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Nombre(Number);

impl<'de> Deserialize<'de> for Nombre {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        match Value::deserialize(d)? {
            Value::Number(n) => Some(n),
            Value::String(s) => {
                let s = s.trim().replace(',', ".");
                s.parse::<i64>().ok().map(Number::from).or_else(|| s.parse::<f64>().ok().and_then(Number::from_f64))
            }
            _ => None,
        }
        .map(Nombre)
        .ok_or_else(|| D::Error::custom("nombre attendu"))
    }
}

impl std::fmt::Display for Nombre {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}

impl Nombre {
    pub fn valeur(&self) -> f64 {
        self.0.as_f64().unwrap_or_default()
    }
}

impl utoipa::PartialSchema for Nombre {
    fn schema() -> RefOr<Schema> {
        Object::with_type(Type::Number).into()
    }
}

impl utoipa::ToSchema for Nombre {}

/// Les champs remplis d'une structure, prêts à être lus par `json_populate_record` ; ceux qui ne vont pas en base sont
/// marqués `#[serde(skip_serializing_if = "hors_base")]`.
pub fn champs(v: &impl Serialize) -> Map<String, Value> {
    match serde_json::to_value(v) {
        Ok(Value::Object(mut m)) => {
            m.retain(|_, v| !v.is_null());
            m
        }
        _ => Map::new(),
    }
}

/// Champ lu par la route, pas par la base (`skip_serializing` seul l'effacerait aussi de la description de l'API).
pub fn hors_base<T>(_: &T) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default, Deserialize, Serialize)]
    #[serde(default)]
    struct Essai {
        #[serde(deserialize_with = "entier")]
        uf_id: Option<i64>,
        lot: Option<String>,
        quantite: Option<Nombre>,
        valider: bool,
        #[serde(skip_serializing_if = "hors_base")]
        lignes: Vec<Essai>,
    }

    fn saisie(t: &str) -> Result<Essai, String> {
        objet(t.as_bytes()).map_err(|e| e.message)?;
        let v = lire::<Value, _>(&mut serde_json::Deserializer::from_str(t)).map_err(|e| e.message)?;
        lire(nettoyer(v)).map_err(|e| e.message)
    }

    #[test]
    fn saisie_nettoyee() {
        let e = saisie(r#"{"uf_id":" 12 ","lot":"  A1 ","quantite":"2,50","valider":null,"inconnu":1,"lignes":[{"uf_id":"","lot":"  "},{"quantite":3}]}"#).unwrap();
        assert_eq!((e.uf_id, e.lot.as_deref(), e.valider), (Some(12), Some("A1"), false));
        assert_eq!(Value::Object(champs(&e)).to_string(), r#"{"lot":"A1","quantite":2.5,"uf_id":12,"valider":false}"#);
        assert_eq!((e.lignes[0].uf_id, e.lignes[0].lot.as_deref()), (None, None));
        assert_eq!(e.lignes[1].quantite.as_ref().unwrap().to_string(), "3");
    }

    #[test]
    fn refus_en_francais() {
        let refus = |t: &str| saisie(t).err().unwrap();
        assert_eq!(refus(r#"{"lignes":[{},{"uf_id":"abc"}]}"#), "Demande illisible, lignes[1].uf_id : nombre entier attendu");
        assert_eq!(refus(r#"{"uf_id":1.5}"#), "Demande illisible, uf_id : nombre entier attendu");
        assert_eq!(refus(r#"{"quantite":"deux"}"#), "Demande illisible, quantite : nombre attendu");
        assert_eq!(refus(r#"{"valider":"peut-être"}"#), "Demande illisible, valider : valeur inattendue");
        assert_eq!(refus("[1]"), "Demande illisible : objet JSON attendu");
        assert_eq!(refus("{"), "Demande illisible : ce n'est pas du JSON");
    }
}
