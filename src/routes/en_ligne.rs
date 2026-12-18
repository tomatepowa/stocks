use axum::response::Response;

use crate::en_ligne;
use crate::socle::{reponse, Contexte, Erreur, Params};

/// `GET /api/identifier?code=…[&en_ligne=auto|oui|non]` : ce que l'on sait d'un code scanné. `lu` : sa lecture (GTIN,
/// lot, péremption, série) ; `cip` : la présentation de la BDPM ; `eudamed` : le dispositif (et le niveau qui porte le
/// code) ; `en_ligne` : chaque source interrogée ; `proposition` : de quoi préremplir un article et sa référence.
/// En ligne « auto » : seulement si les référentiels importés ne connaissent pas le code.
#[utoipa::path(
    get, path = "/api/identifier", tag = "Codes", params(("code" = String, Query), ("en_ligne" = Option<String>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn identifier(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(en_ligne::identifier(&ctx, &params).await?))
}

/// `GET /api/en_ligne/entreprises?q=nom, SIREN ou SIRET` : sociétés du répertoire des entreprises (INSEE), avec leur
/// siège (SIRET, adresse), leur activité et si elles sont en activité. Ni les dirigeants ni les entrepreneurs individuels
/// (des personnes) ne sont repris.
#[utoipa::path(get, path = "/api/en_ligne/entreprises", tag = "Codes", params(("q" = String, Query)), responses((status = 200, body = Value)))]
pub async fn entreprises(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(en_ligne::entreprises(&ctx, &params).await?))
}
