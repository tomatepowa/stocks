use axum::extract::Path;
use axum::response::Response;

use crate::formes;
use crate::referentiels::{self, Catalogue, Reprise};
use crate::socle::{reponse, Contexte, Corps, Erreur, Params, Saisie};

/// `GET /api/article/{id}/sources` : pour chaque source active, le code de l'article chez elle et
/// sa fiche du catalogue ; la provenance des champs déjà repris.
#[utoipa::path(get, path = "/api/article/{id}/sources", tag = "Centrales", params(("id" = i64, Path)), responses((status = 200, body = Value)))]
pub async fn sources(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    Ok(reponse::json(referentiels::sources(&ctx, id).await?))
}

/// `POST /api/article/{id}/reprendre` `{"choix": {"champ": source_id, …}}` : copie dans l'article
/// la valeur de chaque champ chez la source choisie, et note la provenance.
#[utoipa::path(
    post, path = "/api/article/{id}/reprendre", tag = "Centrales", params(("id" = i64, Path)), request_body = Reprise,
    responses((status = 200, body = formes::Fiche)),
)]
pub async fn reprendre(ctx: Contexte, Path(id): Path<i64>, Saisie(corps): Saisie<Reprise>) -> Result<Response, Erreur> {
    Ok(reponse::json(referentiels::reprendre(&ctx, id, corps).await?))
}

/// `GET /api/catalogue?source_id=…&q=…` : 20 fiches du catalogue d'une source dont le code, la
/// désignation ou un code produit (UCD, CIP, GTIN, LPP) correspond.
#[utoipa::path(
    get, path = "/api/catalogue", tag = "Centrales", params(("source_id" = i64, Query), ("q" = Option<String>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn rechercher(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(referentiels::rechercher(&ctx, &params).await?))
}

/// `POST /api/catalogue/import` `{"source_id", "fichier", "lignes": [{code_externe, designation, donnees, brut}]}` :
/// ajoute ou remplace les fiches du catalogue de la source (par code article de la source).
#[utoipa::path(
    post, path = "/api/catalogue/import", tag = "Centrales", request_body = Catalogue,
    responses((status = 200, body = formes::Lignes)),
)]
pub async fn importer(ctx: Contexte, Corps(corps): Corps<Catalogue>) -> Result<Response, Erreur> {
    Ok(reponse::json(referentiels::importer(&ctx, corps).await?))
}

/// `GET /api/catalogue/imports` : derniers imports, avec la taille de chaque catalogue.
#[utoipa::path(get, path = "/api/catalogue/imports", tag = "Centrales", responses((status = 200, body = Vec<Value>)))]
pub async fn imports(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(referentiels::imports(&ctx).await?))
}
