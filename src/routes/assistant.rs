use axum::response::Response;

use crate::assistant::{self, Creation};
use crate::socle::{reponse, Contexte, Erreur, Params, Saisie};

/// `GET /api/assistant/medicaments?q=…[&referentiel_id=…]` : spécialités de la BDPM (une ligne par CIS) dont le nom,
/// le titulaire, la DCI de l'UCD ou un code (CIP 7 ou 13, UCD 7 ou 13) correspond ; avec leurs présentations
/// commercialisées et les articles du référentiel qui en portent déjà une.
#[utoipa::path(
    get, path = "/api/assistant/medicaments", tag = "Assistants",
    params(("q" = String, Query), ("referentiel_id" = Option<i64>, Query)), responses((status = 200, body = Vec<Value>)),
)]
pub async fn medicaments(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(assistant::medicaments(&ctx, &params).await?))
}

/// `GET /api/assistant/medicament?cis=…|cip13=…[&referentiel_id=…]` : une spécialité de la BDPM, ses présentations (et
/// l'article qui porte déjà chacune), sa composition, l'UCD, et la proposition d'article ; les articles du référentiel
/// qui ont déjà un produit de la même spécialité, du même groupe générique ou de même composition (`apparentes`).
#[utoipa::path(
    get, path = "/api/assistant/medicament", tag = "Assistants",
    params(("cis" = Option<String>, Query), ("cip13" = Option<String>, Query), ("referentiel_id" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn medicament(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(assistant::medicament(&ctx, &params).await?))
}

/// Ligne de marque de la LPP : le fabricant suit la dernière virgule, collé (« CERAMIQUE,STRYKER »), ou le début du
/// libellé est celui d'un code générique.
///
/// `GET /api/assistant/dispositif?di=…[&referentiel_id=…]` : un dispositif d'EUDAMED (par l'IUD-ID de n'importe quel
/// niveau), sa gamme (même IUD-ID de base : les tailles d'un implant…), l'article qui porte déjà chacun, et les codes
/// LPP dont le fabricant est le sien. `?lpp=…` : un code de la LPP, son fabricant (fin du libellé d'une ligne de
/// marque) et les articles qui le portent déjà.
#[utoipa::path(
    get, path = "/api/assistant/dispositif", tag = "Assistants",
    params(("di" = Option<String>, Query), ("lpp" = Option<String>, Query), ("referentiel_id" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn dispositif(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(assistant::dispositif(&ctx, &params).await?))
}

/// `POST /api/assistant/creer` `{"articles": [{"article": {…}, "produits": [{"reference": {…}, "codes_barres":
/// [{"type", "valeur"}]}], "etablissement_id"?}], "_confirme"?}` : crée les articles, leurs produits et leurs
/// codes-barres, et, avec `etablissement_id`, les référence dans cet établissement (s'il utilise ce référentiel pour
/// cette nature). Tout passe ou rien. Une question de la base (« À confirmer : … ») revient telle quelle.
#[utoipa::path(post, path = "/api/assistant/creer", tag = "Assistants", request_body = Creation, responses((status = 201, body = Value)))]
pub async fn creer(ctx: Contexte, Saisie(corps): Saisie<Creation>) -> Result<Response, Erreur> {
    Ok(reponse::cree(assistant::creer(&ctx, corps).await?))
}
