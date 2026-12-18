use axum::response::Response;

use crate::evolution::{self, Evolution};
use crate::socle::{reponse, Contexte, Erreur, Oui, Params, Saisie};

/// `POST /api/evolution` `{ jours, series: [{ article_id, magasin_id | lieu_id | etablissement_id }] }` : pour chaque
/// série, le stock actuel, les entrées et sorties de chaque journée de la période, et les seuils du magasin ou du
/// lieu. Un transfert entre deux magasins de la série ne compte pas.
#[utoipa::path(post, path = "/api/evolution", tag = "Rapports", request_body = Evolution, responses((status = 200, body = Value)))]
pub async fn quantites(ctx: Contexte, Saisie(corps): Saisie<Evolution>) -> Result<Response, Erreur> {
    Ok(reponse::json(evolution::quantites(&ctx, corps).await?))
}

/// `POST /api/evolution/pump` `{ jours, series: [{ article_id, etablissement_id }] }` : pour chaque série, le PUMP actuel
/// de l'établissement propriétaire, celui d'avant la période, et le dernier PUMP de chaque journée où il a changé
/// (réception, cession reçue ; noté sur le mouvement par `noter_pump`).
#[utoipa::path(post, path = "/api/evolution/pump", tag = "Rapports", request_body = Evolution, responses((status = 200, body = Value)))]
pub async fn pump(ctx: Contexte, Saisie(corps): Saisie<Evolution>) -> Result<Response, Erreur> {
    Ok(reponse::json(evolution::pump(&ctx, corps).await?))
}

/// `GET /api/evolution/valeur?jours=…[&nature=…][&proprietaire_id=…][&stup=oui]` : valeur du stock de chaque magasin et
/// ses variations, par tranches de `pas` jours comptées depuis aujourd'hui (0 : la plus récente). Chaque date est
/// valorisée au PUMP qu'avait alors le propriétaire (`pump_apres` des mouvements), à défaut d'historique au PUMP actuel :
/// la valeur varie avec les entrées et sorties, et avec le PUMP.
#[utoipa::path(
    get, path = "/api/evolution/valeur", tag = "Rapports",
    params(("jours" = Option<i64>, Query), ("nature" = Option<String>, Query), ("proprietaire_id" = Option<i64>, Query), ("stup" = Option<Oui>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn valeur(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(evolution::valeur(&ctx, &params).await?))
}
