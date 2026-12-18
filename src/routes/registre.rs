use axum::response::Response;

use crate::registre;
use crate::socle::{reponse, Contexte, Erreur, Params};

/// `GET /api/registre?pui_id=…|magasin_id=…|etablissement_id=…&du=AAAA-MM-JJ&au=AAAA-MM-JJ[&article_id=…]` :
/// registre des stupéfiants : en-tête du périmètre, balance par article, lignes de la période avec le solde après chaque mouvement.
#[utoipa::path(
    get, path = "/api/registre", tag = "Rapports",
    params(("pui_id" = Option<i64>, Query), ("magasin_id" = Option<i64>, Query), ("etablissement_id" = Option<i64>, Query), ("du" = String, Query), ("au" = String, Query), ("article_id" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn registre(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(registre::registre(&ctx, &params).await?))
}
