//! Adresses de l'API FHIR (`/fhir/…`) et de ses jetons. `/fhir` ne passe pas par `routes!` : c'est une norme, avec ses propres
//! adresses, réponses et refus (`OperationOutcome`), décrite par `/fhir/metadata`.

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path, RawQuery, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use serde_json::{json, Value};

use crate::fhir::{self, invalide, Refus};
use crate::formes;
use crate::socle::{reponse, Contexte, Droit, Erreur, Etat, Motif};

const PAGE: i64 = 50;
const PAGE_MAX: i64 = 200;

impl IntoResponse for Refus {
    fn into_response(self) -> Response {
        let corps = json!({"resourceType": "OperationOutcome", "issue": [{"severity": "error", "code": self.code, "diagnostics": self.message}]});
        let mut r = repondre(self.motif.statut(), corps);
        if self.motif == Motif::NonIdentifie {
            r.headers_mut().insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
        }
        r
    }
}

fn repondre(statut: StatusCode, corps: impl ToString) -> Response {
    (statut, [(header::CONTENT_TYPE, "application/fhir+json; charset=utf-8"), (header::CACHE_CONTROL, "no-store")], corps.to_string()).into_response()
}

/// Paramètres d'une adresse ou d'un formulaire (`a=1&b=x%20y`).
fn parametres(texte: &str) -> Result<Vec<(String, String)>, Refus> {
    let decoder = |t: &str| -> Result<String, Refus> {
        let (o, mut r, mut i) = (t.as_bytes(), Vec::new(), 0);
        while i < o.len() {
            match o[i] {
                b'%' => {
                    let code = t.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()).ok_or_else(|| invalide("Adresse mal codée"))?;
                    r.push(code);
                    i += 2;
                }
                b'+' => r.push(b' '),
                c => r.push(c),
            }
            i += 1;
        }
        String::from_utf8(r).map_err(|_| invalide("Adresse mal codée : UTF-8 attendu"))
    };
    texte.split('&').filter(|p| !p.is_empty()).map(|p| {
        let (k, v) = p.split_once('=').unwrap_or((p, ""));
        Ok((decoder(k)?, decoder(v)?))
    }).collect()
}

fn coder(t: &str) -> String {
    t.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// Jeton présenté : `Authorization: Bearer …`.
fn jeton(entetes: &HeaderMap) -> Option<&str> {
    let (genre, jeton) = entetes.get(header::AUTHORIZATION)?.to_str().ok()?.split_once(' ')?;
    genre.eq_ignore_ascii_case("bearer").then(|| jeton.trim())
}

async fn repondre_a(ctx: &Contexte, methode: &Method, chemin: &str, requete: &str, entetes: &HeaderMap, corps: &[u8]) -> Result<Response, Refus> {
    let lire = |h: &str| entetes.get(h).and_then(|v| v.to_str().ok());
    let base = format!("{}://{}/fhir", if lire("x-forwarded-proto") == Some("https") { "https" } else { "http" }, lire("host").unwrap_or("localhost"));
    let parties: Vec<&str> = chemin.trim_matches('/').split('/').collect();
    if methode == Method::GET && parties == ["metadata"] {
        return Ok(repondre(StatusCode::OK, fhir::capacites(&base)));
    }
    let connexion = fhir::connexion_du_jeton(ctx, jeton(entetes)).await?;
    let (r, mut demandes) = match (methode, parties.as_slice()) {
        (&Method::GET, [type_]) => (fhir::ressource(type_)?, parametres(requete)?),
        // Recherche par formulaire : les critères (un nom, un IPP) ne passent pas dans l'adresse.
        (&Method::POST, [type_, "_search"]) => {
            let mut p = parametres(requete)?;
            p.extend(parametres(std::str::from_utf8(corps).map_err(|_| invalide("Formulaire illisible"))?)?);
            (fhir::ressource(type_)?, p)
        }
        (&Method::GET, [type_, id]) => {
            return Ok(repondre(StatusCode::OK, fhir::lire(ctx, connexion, fhir::ressource(type_)?, id).await?));
        }
        (&Method::GET | &Method::POST, _) => return Err(Refus::nouveau(Motif::Introuvable, "not-found", "Adresse inconnue")),
        _ => return Err(Refus::nouveau(Motif::NonPermis, "not-supported", "API en lecture seule")),
    };

    // Pages : de la plus petite à la plus grande clé ; la suivante reprend après la dernière rendue.
    let (mut nombre, mut apres) = (PAGE, 0_i64);
    demandes.retain(|(k, v)| k != "_format" || !v.contains("json"));
    for (k, v) in &demandes {
        match k.as_str() {
            "_count" => nombre = v.parse::<i64>().ok().filter(|n| *n >= 0).ok_or_else(|| invalide("_count : un nombre"))?.min(PAGE_MAX),
            "_apres" => apres = v.parse().map_err(|_| invalide("_apres : un nombre"))?,
            _ => {}
        }
    }
    demandes.retain(|(k, _)| k != "_count" && k != "_apres");
    let page = fhir::chercher(ctx, connexion, r, &demandes, nombre, apres).await?;
    let adresse = |plus: &[(&str, String)]| {
        let q: Vec<String> = demandes.iter().map(|(k, v)| (k.as_str(), v.clone())).chain(plus.iter().cloned()).map(|(k, v)| format!("{}={}", coder(k), coder(&v))).collect();
        format!("{base}/{}{}{}", r.nom, if q.is_empty() { "" } else { "?" }, q.join("&"))
    };
    let mut liens = vec![json!({"relation": "self", "url": adresse(&[("_count", nombre.to_string())])})];
    if let (true, Some((id, _))) = (page.suite, page.lignes.last()) {
        liens.push(json!({"relation": "next", "url": adresse(&[("_count", nombre.to_string()), ("_apres", id.to_string())])}));
    }
    let entrees: Vec<Value> =
        page.lignes.iter().map(|(id, l)| json!({"fullUrl": format!("{base}/{}/{id}", r.nom), "resource": l, "search": {"mode": "match"}})).collect();
    let mut b = json!({"resourceType": "Bundle", "type": "searchset", "total": page.total, "link": liens});
    if !entrees.is_empty() {
        b["entry"] = entrees.into(); // un tableau vide n'est pas permis
    }
    Ok(repondre(StatusCode::OK, b))
}

/// Toutes les adresses sous `/fhir`. Ce n'est pas le poste local qui demande, mais un logiciel, avec le jeton de sa connexion.
pub async fn servir(State(etat): State<Arc<Etat>>, methode: Method, uri: Uri, RawQuery(requete): RawQuery, entetes: HeaderMap, corps: Bytes) -> Response {
    let ctx = Contexte::technique(&etat, "logiciel relié (FHIR)", &[Droit::FhirLire]);
    let chemin = uri.path().strip_prefix("/fhir").unwrap_or_default();
    repondre_a(&ctx, &methode, chemin, requete.as_deref().unwrap_or_default(), &entetes, &corps).await.unwrap_or_else(|r| r.into_response())
}

/// `POST /api/connexion/{id}/jeton` : nouveau jeton de la connexion, rendu cette seule fois ; l'ancien ne vaut plus rien.
#[utoipa::path(
    post, path = "/api/connexion/{id}/jeton", tag = "Dossier patient", params(("id" = i64, Path)),
    responses((status = 201, body = formes::Jeton)),
)]
pub async fn creer_jeton(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    Ok(reponse::cree(fhir::creer_jeton(&ctx, id).await?))
}

/// `DELETE /api/connexion/{id}/jeton` : l'API FHIR ne répond plus à cette connexion.
#[utoipa::path(
    delete, path = "/api/connexion/{id}/jeton", tag = "Dossier patient", params(("id" = i64, Path)),
    responses((status = 200, body = formes::Retires)),
)]
pub async fn retirer_jeton(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    Ok(reponse::json(fhir::retirer_jeton(&ctx, id).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adresses() {
        assert_eq!(parametres("a=x%20y&b=%C3%A9+z").ok(), Some(vec![("a".into(), "x y".into()), ("b".into(), "é z".into())]));
        assert!(parametres("a=%é").is_err() && parametres("a=%FF").is_err());
        assert_eq!(coder("urn:x|é"), "urn%3Ax%7C%C3%A9");
    }
}
