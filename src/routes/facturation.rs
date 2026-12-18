use axum::response::Response;

use crate::formes;
use crate::facturation::{self, PeriodeAEnvoyer};
use crate::socle::{reponse, Contexte, Erreur, Saisie};

/// `POST /api/facturation/envoyer` `{"etablissement_id", "du", "au"}` : met les messages en file et les envoie.
#[utoipa::path(
    post, path = "/api/facturation/envoyer", tag = "Produits en sus", request_body = PeriodeAEnvoyer,
    responses((status = 200, body = formes::EnvoiFait)),
)]
pub async fn envoyer(ctx: Contexte, Saisie(corps): Saisie<PeriodeAEnvoyer>) -> Result<Response, Erreur> {
    Ok(reponse::json(facturation::envoyer(&ctx, corps).await?))
}
