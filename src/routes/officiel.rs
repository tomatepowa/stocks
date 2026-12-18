use axum::extract::Path;
use axum::response::Response;

use crate::officiel::{self, Import};
use crate::socle::{reponse, Contexte, Corps, Erreur, Params};

/// `POST /api/officiel/import` `{"table", "libelle", "version", "fichier", "lignes": [...]}` :
/// remplace tout le contenu de la table par les lignes (colonnes de même nom), et note la version.
///
/// Un référentiel trop gros pour un seul envoi (EUDAMED : plusieurs millions de dispositifs) arrive par paquets :
/// `"etape": "debut"` puis `"suite"` les mettent de côté, `"fin"` (avec ou sans lignes) met la table à jour par différence
/// avec tout ce qui a été reçu : la version précédente reste consultable pendant ce temps.
#[utoipa::path(
    post, path = "/api/officiel/import", tag = "Référentiels officiels", request_body = Import,
    responses((status = 200, body = Value)),
)]
pub async fn importer(ctx: Contexte, Corps(corps): Corps<Import>) -> Result<Response, Erreur> {
    Ok(reponse::json(officiel::importer(&ctx, corps).await?))
}

/// `GET /api/officiel` : chaque référentiel officiel importé, sa version et sa date.
#[utoipa::path(get, path = "/api/officiel", tag = "Référentiels officiels", responses((status = 200, body = Vec<Value>)))]
pub async fn imports(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(officiel::imports(&ctx).await?))
}

/// `GET /api/officiel/carte` : carte des référentiels, qui utilise quoi. Les référentiels officiels et les catalogues des centrales, les
/// référentiels articles (avec, pour chaque source, le nombre de leurs produits qu'elle reconnaît), et les
/// établissements qui utilisent chaque référentiel articles.
#[utoipa::path(get, path = "/api/officiel/carte", tag = "Référentiels officiels", responses((status = 200, body = Value)))]
pub async fn carte(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(officiel::carte(&ctx).await?))
}

/// `GET /api/officiel/article/{id}` : la classe ATC de l'article et ses niveaux ; d'après la BDPM, pour ses produits
/// actifs : ruptures et tensions en cours, classement (listes, stupéfiants), intérêt thérapeutique majeur.
#[utoipa::path(
    get, path = "/api/officiel/article/{id}", tag = "Référentiels officiels", params(("id" = i64, Path)),
    responses((status = 200, body = Value)),
)]
pub async fn article(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    Ok(reponse::json(officiel::article(&ctx, id).await?))
}

/// `GET /api/officiel/reference/{id}` : ce que disent les référentiels officiels des codes d'une référence
/// (ligne LPP et son chapitre, UCD, présentation CIP, groupe générique ; et pour la spécialité : conditions de
/// prescription et de délivrance, classement qui s'en déduit, disponibilité en cours, derniers SMR et ASMR, MITM).
#[utoipa::path(
    get, path = "/api/officiel/reference/{id}", tag = "Référentiels officiels", params(("id" = i64, Path)),
    responses((status = 200, body = Value)),
)]
pub async fn reference(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    Ok(reponse::json(officiel::reference(&ctx, id).await?))
}

/// `GET /api/officiel/recherche?type=cip|ucd|lpp|atc|eudamed&q=…` : 25 lignes du référentiel dont le code
/// commence par la recherche ou dont le libellé la contient.
#[utoipa::path(
    get, path = "/api/officiel/recherche", tag = "Référentiels officiels",
    params(("type" = String, Query), ("q" = Option<String>, Query), ("limite" = Option<i64>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn rechercher(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(officiel::rechercher(&ctx, &params).await?))
}

/// `GET /api/codes/trouver?code=…[&magasin_id=…]` : articles qui portent ce code (GTIN, EAN, CIP,
/// UCD, IUD-ID, code-barres), limités à ceux qu'utilise le magasin s'il est donné.
#[utoipa::path(
    get, path = "/api/codes/trouver", tag = "Codes", params(("code" = String, Query), ("magasin_id" = Option<i64>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn trouver(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(officiel::trouver(&ctx, &params).await?))
}

/// `GET /api/codes_unifies[?q=…]` : les codes portés par des articles de plusieurs référentiels
/// (ou, avec une recherche, ceux dont le code ou l'article correspond), avec chaque article, son
/// référentiel, son stock et ce qu'en dit le référentiel officiel.
#[utoipa::path(
    get, path = "/api/codes_unifies", tag = "Codes", params(("q" = Option<String>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn unifies(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(officiel::unifies(&ctx, &params).await?))
}

/// `GET /api/officiel/societes[?q=…][&limite=…]` : sociétés nommées par les référentiels officiels,
/// titulaires d'AMM (présentations CIP de la BDPM) et fabricants de la LPP (nom en fin de libellé,
/// quand le début est exactement le libellé d'un code générique), regroupées par nom normalisé, avec
/// leur poids (présentations commercialisées, codes LPP, dont en sus) et la fiche fournisseur qui
/// porte déjà ce nom, s'il y en a une.
#[utoipa::path(
    get, path = "/api/officiel/societes", tag = "Référentiels officiels",
    params(("q" = Option<String>, Query), ("limite" = Option<i64>, Query)), responses((status = 200, body = Vec<Value>)),
)]
pub async fn societes(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(officiel::societes(&ctx, &params).await?))
}

/// `GET /api/officiel/equivalents?article_id=…` ou `?cip13=…` : présentations de la BDPM interchangeables avec les
/// références de l'article (ou avec ce CIP) : même spécialité (autre boîte), même groupe du répertoire des génériques,
/// ou mêmes substances, dosages et forme. Les présentations déjà références d'un article du même référentiel sont
/// signalées ; l'unité de la boîte est comparée à l'unité de stock de l'article.
#[utoipa::path(
    get, path = "/api/officiel/equivalents", tag = "Référentiels officiels",
    params(("article_id" = Option<i64>, Query), ("cip13" = Option<String>, Query), ("limite" = Option<i64>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn equivalents(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(officiel::equivalents(&ctx, &params).await?))
}
