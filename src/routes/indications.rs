use axum::extract::Path;
use axum::response::Response;

use crate::formes;
use crate::indications::{self, IndicationNotee};
use crate::socle::{reponse, Contexte, Erreur, Oui, Params, Saisie};

/// `GET /api/indications?article_id=…&uf_id=…[&reference_id=…][&le=…]` : rien à demander (`demander` : faux), ou les
/// indications du produit en sus dans les listes de l'activité de l'UF, celles prises en charge d'abord (à la date `le` de
/// la sortie, sinon aujourd'hui), et celles de ses accès dérogatoires en cours. `en_sus` : l'indication est attendue (un
/// produit qui n'a que des accès dérogatoires peut aussi se délivrer dans son AMM). `couteux` (coûteux de la HAD), `dmi`
/// (DMI en sus) : sans indication, mais dont le séjour est nécessaire.
#[utoipa::path(
    get, path = "/api/indications", tag = "Produits en sus",
    params(("article_id" = Option<i64>, Query), ("uf_id" = Option<i64>, Query), ("reference_id" = Option<i64>, Query), ("le" = Option<String>, Query)),
    responses((status = 200, body = formes::IndicationsPossibles)),
)]
pub async fn possibles(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(indications::possibles(&ctx, &params).await?))
}

/// `PUT /api/mouvement/{id}/indication` `{"indication": "I000123"}` : complète ou corrige le code d'une sortie.
#[utoipa::path(
    put, path = "/api/mouvement/{id}/indication", tag = "Produits en sus", params(("id" = i64, Path)), request_body = IndicationNotee,
    responses((status = 200, body = formes::Indication)),
)]
pub async fn noter(ctx: Contexte, Path(id): Path<i64>, Saisie(corps): Saisie<IndicationNotee>) -> Result<Response, Erreur> {
    Ok(reponse::json(indications::noter(&ctx, id, corps).await?))
}

/// `GET /api/en_sus?du=…&au=…&magasin_id=…[&manquantes=oui][&compte=oui]` : sorties et retours de médicaments en sus de la
/// PUI du magasin, avec les accès dérogatoires et les coûteux de la HAD. Une sortie est incomplète sans séjour, ou sans
/// indication (un coûteux n'en a pas). `compte` : seulement leur nombre.
#[utoipa::path(
    get, path = "/api/en_sus", tag = "Produits en sus",
    params(("du" = Option<String>, Query), ("au" = Option<String>, Query), ("magasin_id" = Option<i64>, Query), ("manquantes" = Option<Oui>, Query), ("compte" = Option<Oui>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn delivres(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(indications::delivres(&ctx, &params).await?))
}
