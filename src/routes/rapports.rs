use axum::extract::Path;
use axum::response::Response;

use crate::rapports;
use crate::socle::{reponse, Contexte, Erreur, Params};

/// `GET /api/rappel?lot=…[&code=GTIN|CIP|UCD][&article_id=…]` : lots concernés (tous les articles qui
/// portent ce code ou ce GTIN de fabricant), où ils sont encore en stock, et chaque mouvement, dont
/// les délivrances nominatives à retrouver.
#[utoipa::path(
    get, path = "/api/rappel", tag = "Rapports",
    params(("lot" = String, Query), ("code" = Option<String>, Query), ("article_id" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn rappel(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(rapports::rappel(&ctx, &params).await?))
}

/// `GET /api/cessions?du=AAAA-MM-JJ&au=AAAA-MM-JJ[&etablissement_id=…]` : mouvements qui font changer
/// la marchandise d'établissement propriétaire (journées de Paris), valorisés au PUMP du cédant, et
/// la synthèse par couple cédant → cessionnaire (même entité juridique ou non).
#[utoipa::path(
    get, path = "/api/cessions", tag = "Rapports",
    params(("du" = String, Query), ("au" = String, Query), ("etablissement_id" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn cessions(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(rapports::cessions(&ctx, &params).await?))
}

/// `GET /api/vue_stock` : chaque ligne de stock avec son lieu (PUI, établissement, magasin,
/// emplacement), son propriétaire, son article et sa valeur au PUMP du propriétaire. La page la
/// regroupe et la filtre.
#[utoipa::path(get, path = "/api/vue_stock", tag = "Rapports", responses((status = 200, body = Value)))]
pub async fn vue_stock(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(rapports::vue_stock(&ctx).await?))
}

/// `GET /api/magasin/{id}/synthese?au=date&jusqua=date` : le magasin en bref, pour l'en-tête de sa fiche : ce qu'il
/// contient (articles, valeur au PUMP de chaque propriétaire), lots périmés à la date `au` ou qui périment avant
/// `jusqua`, articles sous leur stock mini, dernier mouvement, et chaque emplacement avec son type et ses articles.
#[utoipa::path(
    get, path = "/api/magasin/{id}/synthese", tag = "Rapports",
    params(("id" = i64, Path), ("au" = Option<String>, Query), ("jusqua" = Option<String>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn synthese_magasin(ctx: Contexte, Path(id): Path<i64>, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(rapports::synthese_magasin(&ctx, id, &params).await?))
}
