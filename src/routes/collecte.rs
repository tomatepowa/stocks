use axum::body::Bytes;
use axum::extract::Path;
use axum::http::header;
use axum::response::{IntoResponse, Response};

use crate::formes;
use crate::collecte::{self, Avancement, Decision, EtatVerification, Presence, ReglageReferentiel, ReglageSource, Verification};
use crate::socle::{reponse, Contexte, Erreur, Oui, Params, Saisie};

/// `GET /api/collecte` : le collecteur, chaque source, ses fichiers et ses référentiels (version en place, version en
/// attente), les dernières décisions. `?compte=oui` : seulement le nombre de versions à valider.
#[utoipa::path(
    get, path = "/api/collecte", tag = "Mises à jour des référentiels", params(("compte" = Option<Oui>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn lire(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(collecte::lire(&ctx, &params).await?))
}

/// `GET /api/collecte/version/{id}` : la version et ce qu'elle change pour nos produits.
#[utoipa::path(
    get, path = "/api/collecte/version/{id}", tag = "Mises à jour des référentiels", params(("id" = i64, Path)),
    responses((status = 200, body = Value)),
)]
pub async fn version(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    Ok(reponse::json(collecte::version(&ctx, id).await?))
}

/// `GET /api/collecte/version/{id}/lignes?genre=modifiee&q=…&depart=0` : les lignes qu'une version en attente ajoute,
/// modifie ou retire, par cent ; `total` : celles qui répondent à la recherche, dans chaque genre.
#[utoipa::path(
    get, path = "/api/collecte/version/{id}/lignes", tag = "Mises à jour des référentiels",
    params(("id" = i64, Path), ("genre" = Option<String>, Query), ("q" = Option<String>, Query), ("depart" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn lignes(ctx: Contexte, Path(id): Path<i64>, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(collecte::lignes(&ctx, id, &params).await?))
}

/// `POST /api/collecte/version/{id}/{action}` : décide d'une version en attente. `appliquer` (confirmer si le fichier a anormalement baissé) ou `ecarter`.
#[utoipa::path(
    post, path = "/api/collecte/version/{id}/{action}", tag = "Mises à jour des référentiels",
    params(("id" = i64, Path), ("action" = String, Path)), request_body = Decision, responses((status = 200, body = formes::Fait)),
)]
pub async fn decider(ctx: Contexte, Path((id, action)): Path<(i64, String)>, Saisie(corps): Saisie<Decision>) -> Result<Response, Erreur> {
    collecte::decider(&ctx, id, &action, corps).await?;
    Ok(reponse::fait())
}

/// `PUT /api/collecte/source/{source}` `{"actif", "rythme_jours"}` : source suivie ou non, et à quel rythme.
#[utoipa::path(
    put, path = "/api/collecte/source/{source}", tag = "Mises à jour des référentiels", params(("source" = String, Path)),
    request_body = ReglageSource, responses((status = 200, body = formes::Fait)),
)]
pub async fn regler_source(ctx: Contexte, Path(source): Path<String>, Saisie(corps): Saisie<ReglageSource>) -> Result<Response, Erreur> {
    collecte::regler_source(&ctx, &source, corps).await?;
    Ok(reponse::fait())
}

/// `PUT /api/collecte/referentiel/{table}` `{"application": "validation" | "auto"}` : nouvelles versions de ce référentiel
/// à valider, ou appliquées d'office.
#[utoipa::path(
    put, path = "/api/collecte/referentiel/{table}", tag = "Mises à jour des référentiels", params(("table" = String, Path)),
    request_body = ReglageReferentiel, responses((status = 200, body = formes::Fait)),
)]
pub async fn regler_referentiel(ctx: Contexte, Path(table): Path<String>, Saisie(corps): Saisie<ReglageReferentiel>) -> Result<Response, Erreur> {
    collecte::regler_referentiel(&ctx, &table, corps).await?;
    Ok(reponse::fait())
}

/// `POST /api/collecte/verifier` `{"source"}` (sans source : toutes) : à vérifier au prochain passage du collecteur.
#[utoipa::path(
    post, path = "/api/collecte/verifier", tag = "Mises à jour des référentiels", request_body = Verification,
    responses((status = 200, body = formes::Fait)),
)]
pub async fn verifier(ctx: Contexte, Saisie(corps): Saisie<Verification>) -> Result<Response, Erreur> {
    collecte::verifier(&ctx, corps).await?;
    Ok(reponse::fait())
}

/// `POST /api/collecte/depot?nom=…` (le fichier en corps) : fichier déposé à la main, reconnu à son nom.
#[utoipa::path(
    post, path = "/api/collecte/depot", tag = "Mises à jour des référentiels", params(("nom" = String, Query)),
    request_body(content = Vec<u8>, content_type = "application/octet-stream"), responses((status = 200, body = formes::Fait)),
)]
pub async fn deposer(ctx: Contexte, params: Params, contenu: Bytes) -> Result<Response, Erreur> {
    collecte::deposer(&ctx, &params, &contenu).await?;
    Ok(reponse::fait())
}

/// `POST /api/collecte/travail` : le collecteur signale sa présence, et reçoit les fichiers déposés et les sources à
/// vérifier, avec les fichiers dont vient chaque version en place. `{"libre": true}` : il n'a rien en cours ; une
/// vérification encore notée en cours a été interrompue (collecteur ou serveur relancé), elle est à refaire.
#[utoipa::path(post, path = "/api/collecte/travail", tag = "Collecteur", request_body = Presence, responses((status = 200, body = Value)))]
pub async fn travail(ctx: Contexte, Saisie(corps): Saisie<Presence>) -> Result<Response, Erreur> {
    Ok(reponse::json(collecte::travail(&ctx, corps).await?))
}

/// `GET /api/collecte/depot/{id}` : le fichier déposé ; `DELETE` : le collecteur l'a rangé.
#[utoipa::path(
    get, path = "/api/collecte/depot/{id}", tag = "Collecteur", params(("id" = i64, Path)),
    responses((status = 200, body = Vec<u8>, content_type = "application/octet-stream")),
)]
pub async fn depot(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], collecte::depot(&ctx, id).await?).into_response())
}

/// `DELETE /api/collecte/depot/{id}` : fichier déposé traité, à oublier.
#[utoipa::path(
    delete, path = "/api/collecte/depot/{id}", tag = "Collecteur", params(("id" = i64, Path)),
    responses((status = 200, body = formes::Fait)),
)]
pub async fn depot_range(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    collecte::depot_range(&ctx, id).await?;
    Ok(reponse::fait())
}

/// `POST /api/collecte/source/{source}/etat` `{"etape": "debut" | "fin", "erreur", "bilan"}` : début ou fin de la vérification
/// d'une source.
#[utoipa::path(
    post, path = "/api/collecte/source/{source}/etat", tag = "Collecteur", params(("source" = String, Path)),
    request_body = EtatVerification, responses((status = 200, body = formes::Fait)),
)]
pub async fn suivre(ctx: Contexte, Path(source): Path<String>, Saisie(corps): Saisie<EtatVerification>) -> Result<Response, Erreur> {
    collecte::suivre(&ctx, &source, corps).await?;
    Ok(reponse::fait())
}

/// `POST /api/collecte/source/{source}/avancement` `{"etape", "detail", "fait", "total", "lignes"}` : où en est la vérification
/// d'une source.
#[utoipa::path(
    post, path = "/api/collecte/source/{source}/avancement", tag = "Collecteur", params(("source" = String, Path)),
    request_body = Avancement, responses((status = 200, body = formes::Fait)),
)]
pub async fn avancer(ctx: Contexte, Path(source): Path<String>, Saisie(corps): Saisie<Avancement>) -> Result<Response, Erreur> {
    collecte::avancer(&ctx, &source, corps).await?;
    Ok(reponse::fait())
}

/// `GET /api/collecte/connue?referentiel=…&empreinte=…` : ce contenu est-il celui de la dernière version reçue (en
/// attente, appliquée ou écartée) ? Il n'est alors pas renvoyé.
#[utoipa::path(
    get, path = "/api/collecte/connue", tag = "Collecteur", params(("referentiel" = String, Query), ("empreinte" = String, Query)),
    responses((status = 200, body = formes::Connue)),
)]
pub async fn connue(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(collecte::connue(&ctx, &params).await?))
}
