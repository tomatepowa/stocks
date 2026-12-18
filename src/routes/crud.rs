use axum::extract::Path;
use axum::http::StatusCode;
use axum::response::Response;
use axum::Json;
use serde_json::{Map, Value};

use crate::crud::{self, ConditionnementTexte, Referencement};
use crate::socle::{reponse, Contexte, Corps, Erreur, Params, Saisie};
use crate::{formes, liste, schema};

/// Description des fichiers, avec les types de produits et les paramètres généraux du moment : la liste
/// des natures (article, famille, référentiel utilisé) vient de la table des types.
#[utoipa::path(get, path = "/api/schema", tag = "Fichiers", responses((status = 200, body = schema::Description)))]
pub async fn schema_json(ctx: Contexte) -> Result<Json<schema::Description>, Erreur> {
    Ok(Json(crud::description(&ctx).await?))
}

/// `GET /api/parametres` : les paramètres généraux, avec leur libellé et leur aide.
#[utoipa::path(get, path = "/api/parametres", tag = "Réglages", responses((status = 200, body = Vec<formes::Parametre>)))]
pub async fn parametres(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(crud::parametres(&ctx).await?))
}

/// `PUT /api/parametres` `{cle: valeur, …}` : chaque valeur est vérifiée selon son genre.
#[utoipa::path(
    put, path = "/api/parametres", tag = "Réglages", request_body = formes::ValeursParametres,
    responses((status = 200, body = Vec<formes::Parametre>)),
)]
pub async fn modifier_parametres(ctx: Contexte, Corps(corps): Corps<Map<String, Value>>) -> Result<Response, Erreur> {
    Ok(reponse::json(crud::modifier_parametres(&ctx, corps).await?))
}

/// `GET /api/e/{entite}/valeurs/{col}?q=texte` : valeurs déjà saisies d'un champ texte (laboratoire,
/// forme…), les plus fréquentes d'abord, pour les proposer dans la recherche (`labo:zim` → ZIMMER…).
#[utoipa::path(
    get, path = "/api/e/{entite}/valeurs/{col}", tag = "Fichiers",
    params(("entite" = String, Path), ("col" = String, Path), ("q" = Option<String>, Query)),
    responses((status = 200, body = Vec<formes::ValeurSaisie>)),
)]
pub async fn valeurs(ctx: Contexte, Path((nom, col)): Path<(String, String)>, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(crud::valeurs(&ctx, &nom, &col, &params).await?))
}

/// `GET /api/e/{entite}?q=texte&col=valeur&~col=valeur&limit=n&_utilisable_par=etab` : lignes triées par
/// étiquette (5 000 au plus), avec l'étiquette de chaque lien affiché en colonne (`_l_<col>`).
/// `~col` : la valeur, ou vide (ex. : familles d'un référentiel et familles communes).
/// `_utilisable_par` (articles) : articles des référentiels qu'utilise l'établissement.
/// `_reception` (magasins) : magasins pouvant recevoir cet article d'un fournisseur.
/// `_en_stock` (articles) : articles en stock dans ce magasin.
/// `_lieu` : lignes d'une pharmacie ou d'un économat (magasins commandés ensemble) ; `_attendue`, `_peremption`,
/// `_rupture`, `_a_remplir`, `_depuis` : travail en attente (accueil).
/// `%col`, `^col`, `!col`, `:col` : contient (chaque mot ; sur un lien, dans son étiquette), commence par, sauf, bornes
/// (`>=2026-12-01 <2027-01-01`, `>10`), `vide` ou `rempli`. Une colonne peut être celle d'une fiche liée : `article_id.designation`.
/// `_cols=a,b.c` : colonnes affichées en plus (fiches liées, étiquettes des liens hors des colonnes d'origine).
/// `tri=col` / `tri=-col` : ordre d'une colonne ; `offset=n` : page suivante (avec `limit`).
/// En-tête `X-Total` : nombre de lignes sans la limite (`limit=0` : seulement ce nombre).
#[utoipa::path(
    get, path = "/api/e/{entite}", tag = "Fichiers",
    params(("entite" = String, Path), ("q" = Option<String>, Query), ("limit" = Option<i64>, Query), ("offset" = Option<i64>, Query), ("tri" = Option<String>, Query), ("_cols" = Option<String>, Query)),
    responses((status = 200, body = Vec<formes::Fiche>, headers(("x-total" = i64, description = "Nombre de lignes sans la limite")))),
)]
pub async fn lister(ctx: Contexte, Path(nom): Path<String>, params: Params) -> Result<Response, Erreur> {
    let (lignes, total) = liste::lister(&ctx, &nom, &params).await?;
    let mut r = reponse::json(lignes);
    r.headers_mut().insert("x-total", total.into());
    Ok(r)
}

/// `POST /api/etablissement/{id}/referencer` `{nature?, famille_id?}` : crée les articles-sites
/// manquants pour les articles actifs des référentiels de l'établissement (les seuils de stock se règlent par magasin).
#[utoipa::path(
    post, path = "/api/etablissement/{id}/referencer", tag = "Articles", params(("id" = i64, Path)), request_body = Referencement,
    responses((status = 200, body = formes::Crees)),
)]
pub async fn referencer(ctx: Contexte, Path(id): Path<i64>, Saisie(corps): Saisie<Referencement>) -> Result<Response, Erreur> {
    Ok(reponse::json(crud::referencer(&ctx, id, corps).await?))
}

/// `GET /api/e/{entite}/{id}` : une fiche, par son identifiant ou son code, avec son étiquette.
#[utoipa::path(
    get, path = "/api/e/{entite}/{id}", tag = "Fichiers", params(("entite" = String, Path), ("id" = String, Path)),
    responses((status = 200, body = formes::Fiche)),
)]
pub async fn lire(ctx: Contexte, Path((nom, cle)): Path<(String, String)>) -> Result<Response, Erreur> {
    Ok(reponse::json(crud::lire(&ctx, &nom, &cle).await?))
}

/// `POST /api/conditionnement` `{ texte: "boîte de 14", reference_id | article_id }` (ou « 14 », « carton de 10 »,
/// « carton de 10 boîtes de 14 ») : le niveau de conditionnement ainsi décrit du produit (sinon du produit retenu de
/// l'article), retrouvé ou créé par la base, comme le rend `GET /api/e/conditionnement/{id}`.
#[utoipa::path(
    post, path = "/api/conditionnement", tag = "Articles", request_body = ConditionnementTexte,
    responses((status = 200, body = formes::Fiche)),
)]
pub async fn conditionnement_texte(ctx: Contexte, Saisie(corps): Saisie<ConditionnementTexte>) -> Result<Response, Erreur> {
    Ok(reponse::json(crud::conditionnement_texte(&ctx, corps).await?))
}

/// `POST /api/e/{entite}` : crée une ligne ; les champs absents prennent leur valeur par défaut.
#[utoipa::path(
    post, path = "/api/e/{entite}", tag = "Fichiers", params(("entite" = String, Path)), request_body = formes::SaisieFiche,
    responses((status = 201, body = formes::Fiche)),
)]
pub async fn creer(ctx: Contexte, Path(nom): Path<String>, Corps(corps): Corps<Value>) -> Result<Response, Erreur> {
    Ok(reponse::cree(crud::creer(&ctx, &nom, corps).await?))
}

/// `PUT /api/e/{entite}/{id}` : modifie les champs envoyés. `_prix_confirme` (tarif très différent de l'ancien) ou
/// `_confirme` (ce que la base demande de confirmer) : vérifié.
#[utoipa::path(
    put, path = "/api/e/{entite}/{id}", tag = "Fichiers", params(("entite" = String, Path), ("id" = i64, Path)),
    request_body = formes::SaisieFiche, responses((status = 200, body = formes::Fiche)),
)]
pub async fn modifier(ctx: Contexte, Path((nom, id)): Path<(String, i64)>, Corps(corps): Corps<Value>) -> Result<Response, Erreur> {
    Ok(reponse::json(crud::modifier(&ctx, &nom, id, corps).await?))
}

/// `DELETE /api/e/{entite}/{id}` : refusé si d'autres fiches y sont liées (désactiver à la place).
#[utoipa::path(
    delete, path = "/api/e/{entite}/{id}", tag = "Fichiers", params(("entite" = String, Path), ("id" = i64, Path)),
    responses((status = 204)),
)]
pub async fn supprimer(ctx: Contexte, Path((nom, id)): Path<(String, i64)>) -> Result<StatusCode, Erreur> {
    crud::supprimer(&ctx, &nom, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/journal/{entite}/{id}` : historique d'une fiche, du plus récent au plus ancien.
#[utoipa::path(
    get, path = "/api/journal/{entite}/{id}", tag = "Fichiers", params(("entite" = String, Path), ("id" = i64, Path)),
    responses((status = 200, body = Vec<formes::EvenementJournal>)),
)]
pub async fn journal(ctx: Contexte, Path((nom, id)): Path<(String, i64)>) -> Result<Response, Erreur> {
    Ok(reponse::json(crud::journal(&ctx, &nom, id).await?))
}
