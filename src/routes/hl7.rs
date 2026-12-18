use axum::body::Bytes;
use axum::extract::Path;
use axum::http::header;
use axum::response::{IntoResponse, Response};

use crate::formes;
use crate::hl7::{self, Rejeu};
use crate::socle::{reponse, Contexte, Erreur, Oui, Params, Saisie};

/// `POST /api/hl7` : reçoit le message HL7 du corps ; l'acquittement en réponse. Pour un EAI qui préfère HTTP à MLLP.
#[utoipa::path(
    post, path = "/api/hl7", tag = "Dossier patient", request_body(content = String, content_type = "x-application/hl7-v2+er7"),
    responses((status = 200, body = String, content_type = "x-application/hl7-v2+er7")),
)]
pub async fn poster(ctx: Contexte, corps: Bytes) -> Result<Response, Erreur> {
    Ok(([(header::CONTENT_TYPE, "application/hl7-v2")], hl7::recevoir(&ctx, &corps).await?).into_response())
}

/// `GET /api/echanges` : connexions (dernier message, erreurs, envois en attente), codes d'UF sans correspondance.
#[utoipa::path(get, path = "/api/echanges", tag = "Dossier patient", responses((status = 200, body = Value)))]
pub async fn etat_des_echanges(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(hl7::etat_des_echanges(&ctx).await?))
}

/// `GET /api/echanges/messages?[connexion_id][&statut][&avant=id]` : les 100 derniers, sans leur contenu.
#[utoipa::path(
    get, path = "/api/echanges/messages", tag = "Dossier patient",
    params(("connexion_id" = Option<i64>, Query), ("statut" = Option<String>, Query), ("avant" = Option<i64>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn messages(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(hl7::messages(&ctx, &params).await?))
}

/// `GET /api/echanges/message/{id}` : contenu d'un message, un segment par ligne.
#[utoipa::path(
    get, path = "/api/echanges/message/{id}", tag = "Dossier patient", params(("id" = i64, Path)),
    responses((status = 200, body = formes::Message)),
)]
pub async fn message(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    Ok(reponse::json(hl7::message(&ctx, id).await?))
}

/// `POST /api/echanges/rejouer` `{ "id" }` ou `{}` : traite de nouveau un message, ou toutes les erreurs (de la plus
/// ancienne à la plus récente).
#[utoipa::path(
    post, path = "/api/echanges/rejouer", tag = "Dossier patient", request_body = Rejeu,
    responses((status = 200, body = formes::RejeuFait)),
)]
pub async fn rejouer(ctx: Contexte, Saisie(corps): Saisie<Rejeu>) -> Result<Response, Erreur> {
    Ok(reponse::json(hl7::rejouer(&ctx, corps).await?))
}

/// `GET /api/sejours?q=…&magasin_id=…|uf_id=…[&ouverts=oui]` : séjours d'un texte (n°, IPP, nom, prénom, date de naissance) que
/// ce magasin peut servir, les présents d'abord. `relie` : l'établissement reçoit ses séjours du dossier patient ; sinon la
/// saisie reste libre et il n'y a rien à proposer. `ecart` : pourquoi une sortie d'aujourd'hui serait hors des dates du séjour.
#[utoipa::path(
    get, path = "/api/sejours", tag = "Dossier patient",
    params(("q" = Option<String>, Query), ("magasin_id" = Option<i64>, Query), ("uf_id" = Option<i64>, Query), ("ouverts" = Option<Oui>, Query)),
    responses((status = 200, body = formes::SejoursProposes)),
)]
pub async fn sejours(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(hl7::sejours(&ctx, &params).await?))
}
