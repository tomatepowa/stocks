use axum::response::Response;

use crate::formes;
use crate::fichcomp::{self, FactureSejour};
use crate::socle::{reponse, Contexte, Erreur, Params, Saisie};

/// `GET /api/fichcomp?etablissement_id=…&du=…&au=…[&regroupement=administration|sejour]` : fichiers FICHCOMP, lignes pour les
/// factures et délivrances écartées d'un établissement sur une période.
#[utoipa::path(
    get, path = "/api/fichcomp", tag = "Produits en sus",
    params(("etablissement_id" = i64, Query), ("du" = String, Query), ("au" = String, Query), ("regroupement" = Option<String>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn produire(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(fichcomp::produire(&ctx, &params).await?))
}

/// `PUT /api/fichcomp/facture` `{"etablissement_id", "sejour", "du", "au", "facture"}` : n° de facture des délivrances du
/// séjour sur ces jours ; vide : retiré.
#[utoipa::path(
    put, path = "/api/fichcomp/facture", tag = "Produits en sus", request_body = FactureSejour,
    responses((status = 200, body = formes::Fait)),
)]
pub async fn noter_facture(ctx: Contexte, Saisie(corps): Saisie<FactureSejour>) -> Result<Response, Erreur> {
    fichcomp::noter_facture(&ctx, corps).await?;
    Ok(reponse::fait())
}
