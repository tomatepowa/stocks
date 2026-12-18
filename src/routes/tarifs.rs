use axum::response::Response;

use crate::formes;
use crate::tarifs::{self, Tarifs};
use crate::socle::{reponse, Contexte, Erreur, Oui, Params, Saisie};

/// `GET /api/tarifs?fournisseur_id=…` : tarifs actifs d'un fournisseur. `ecarts=oui[&magasin_id=…]` : seulement ceux dont le dernier
/// prix payé (dans ce lieu) diffère, tous fournisseurs confondus si aucun n'est donné. `compte=oui` : leur nombre.
#[utoipa::path(
    get, path = "/api/tarifs", tag = "Achats",
    params(("fournisseur_id" = Option<i64>, Query), ("magasin_id" = Option<i64>, Query), ("ecarts" = Option<Oui>, Query), ("compte" = Option<Oui>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn lister(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(tarifs::lister(&ctx, &params).await?))
}

/// `POST /api/tarifs` `{ lignes: […] }` : applique des tarifs, tout ou rien. Une ligne : `{ id, avant, prix, confirme }` change un tarif (`avant` :
/// prix affiché, refusé s'il a changé entre-temps) ; `{ id, garder: true }` garde le tarif malgré le prix payé ;
/// `{ article_id, fournisseur_id, conditionnement_id, prix }` ajoute un article au fournisseur. Prix par unité de stock.
#[utoipa::path(post, path = "/api/tarifs", tag = "Achats", request_body = Tarifs, responses((status = 200, body = formes::Lignes)))]
pub async fn appliquer(ctx: Contexte, Saisie(corps): Saisie<Tarifs>) -> Result<Response, Erreur> {
    Ok(reponse::json(tarifs::appliquer(&ctx, corps).await?))
}
