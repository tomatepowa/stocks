use axum::response::Response;

use crate::formes;
use crate::reception::{self, Bon, Pose, Reception};
use crate::socle::{reponse, Contexte, Erreur, Params, Saisie};

/// `POST /api/reception` : reçoit un colis, en une fois. `{ magasin_destination_id, fournisseur_id, document, …, lignes: [{ article_id,
/// quantite | conditionnement_id + nombre, lot, peremption, prix_unitaire | prix_achat, … }] }`.
/// `regime` : `propre` (achat), `depot` ou `pret` ; absent, celui que donne la convention de dépôt du fournisseur. Prêt :
/// `intervention_le` (date prévue, obligatoire) et `commentaire` (chirurgien, intervention ; jamais d'identité de patient).
/// `commande_ligne_id` : ligne de commande que cette ligne du colis sert.
/// `solder` : lignes de commande dont le reste n'arrivera pas ; elles ne sont plus attendues.
/// Rend les mouvements créés, dans l'ordre des lignes. En cas d'erreur, rien n'est enregistré et le
/// message dit quelle ligne est en cause.
#[utoipa::path(
    post, path = "/api/reception", tag = "Mouvements", request_body = Reception,
    responses((status = 201, body = Vec<formes::MouvementCree>)),
)]
pub async fn recevoir(ctx: Contexte, Saisie(corps): Saisie<Reception>) -> Result<Response, Erreur> {
    Ok(reponse::cree(reception::recevoir(&ctx, corps).await?))
}

/// `GET /api/conventions?magasin_id=…&fournisseur_id=…` : produits que ce fournisseur laisse en dépôt dans ce magasin (sa
/// convention, ou celle du magasin qui l'approvisionne), avec la quantité convenue et ce qui est en dépôt. La réception s'en
/// sert pour proposer le régime du colis.
#[utoipa::path(
    get, path = "/api/conventions", tag = "Mouvements", params(("magasin_id" = i64, Query), ("fournisseur_id" = i64, Query)),
    responses((status = 200, body = Vec<formes::ProduitConvenu>)),
)]
pub async fn conventions(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(reception::conventions(&ctx, &params).await?))
}

/// `POST /api/pose_pret` `{ fournisseur_id, magasin_id, uf_id, sejour, prescripteur, le: "AAAA-MM-JJ", document, lignes: [{
/// stock_id } | { article_id, lot, numero_serie, peremption… }] }` : pose de DMI prêtés par un fournisseur, le jour même ou après
/// (`le` : date de la pose, jamais à venir). `stock_id` : pièce d'un prêt reçu à l'avance ; tout est repris de sa réception. Sinon,
/// une pièce scannée qui attendait en prêt est reconnue à son lot et à son n° de série ; à défaut elle entre en prêt et sort
/// aussitôt (réception créée avec la pose). Achat au tarif du fournisseur (ou au `prix_unitaire` indiqué). Tout ou rien ; rend
/// la réception créée (s'il y en a une), le bon et les sorties.
#[utoipa::path(post, path = "/api/pose_pret", tag = "Mouvements", request_body = Pose, responses((status = 201, body = formes::PoseFaite)))]
pub async fn poser_pret(ctx: Contexte, Saisie(corps): Saisie<Pose>) -> Result<Response, Erreur> {
    Ok(reponse::cree(reception::poser_pret(&ctx, corps).await?))
}

/// `POST /api/bon` `{ type, uf_id | magasin_destination_id | fournisseur_id, motif…, lignes: [{ article_id, quantite,
/// magasin_source_id, lot… }] }` : un bon de plusieurs articles, sous un seul numéro. Tout ou rien.
/// `bon_id` : bon du jour auquel ajouter ces lignes. Inventaire : chaque ligne dit son sens
/// (`type` : `inventaire_plus` ou `inventaire_moins`).
#[utoipa::path(post, path = "/api/bon", tag = "Mouvements", request_body = Bon, responses((status = 201, body = Vec<formes::MouvementCree>)))]
pub async fn preparer(ctx: Contexte, Saisie(corps): Saisie<Bon>) -> Result<Response, Erreur> {
    Ok(reponse::cree(reception::preparer(&ctx, corps).await?))
}

/// `GET /api/reception/lots?article_id=…[&magasin_id=…][&fournisseur_id=…]` : lots déjà connus de l'article, pour ne pas
/// retaper lot et péremption à chaque colis. Les périmés sont écartés. En tête, ceux encore en stock dans le magasin
/// d'arrivée, puis ceux déjà livrés par ce fournisseur, puis les derniers reçus.
#[utoipa::path(
    get, path = "/api/reception/lots", tag = "Mouvements",
    params(("article_id" = i64, Query), ("magasin_id" = Option<i64>, Query), ("fournisseur_id" = Option<i64>, Query)),
    responses((status = 200, body = Vec<formes::LotConnu>)),
)]
pub async fn lots_connus(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(reception::lots_connus(&ctx, &params).await?))
}
