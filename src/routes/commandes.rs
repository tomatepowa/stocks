use axum::extract::Path;
use axum::response::Response;

use crate::formes;
use crate::commandes::{self, Commandes, Report};
use crate::socle::{reponse, Contexte, Erreur, Oui, Params, Saisie};

/// `GET /api/achats?magasin_id=…&etablissement_id=…[&fournisseur_id=…][&q=…][&catalogue=oui][&compte=oui][&jours=…][&periode=…]` :
/// plan de réapprovisionnement de ce magasin et de ceux qu'il remplit avec lui (frigo, coffre…). Sans `catalogue`,
/// seulement les articles à commander. Chaque article vient avec son stock, ce qui est déjà en commande, sa consommation
/// moyenne par jour, sa couverture en jours, sa disponibilité ANSM et les prix en vigueur de ses fournisseurs (avec leur
/// délai, leurs jours à couvrir et la disponibilité de leur produit). Quantités en unités de stock.
///
/// Besoin, selon la méthode de l'article dans le magasin (`article_magasin.methode` ; vide : les seuils s'il y en a,
/// sinon la consommation) :
/// - seuils : sous le point de commande (ou le mini), jusqu'au maxi ;
/// - consommation : quand le stock et ce qui est commandé ne couvrent plus délai + sécurité, de quoi couvrir
///   délai + jours à couvrir + sécurité. Jours à couvrir : `jours`, sinon l'article dans le magasin, le fournisseur, le
///   réglage général. Le fournisseur retenu d'office : le premier dont le produit n'est ni en rupture ni arrêté.
/// `jours` imposés : tout article qui a une consommation se compte sur elle, même réglé aux seuils (`a_seuils`) ; sans
/// consommation, il garde ses seuils.
///
/// `compte` : seulement leur nombre. `panier=1,2,3` : articles déjà dans le panier, toujours montrés (sauf recherche).
#[utoipa::path(
    get, path = "/api/achats", tag = "Achats",
    params(("magasin_id" = i64, Query), ("etablissement_id" = i64, Query), ("fournisseur_id" = Option<i64>, Query), ("q" = Option<String>, Query), ("catalogue" = Option<Oui>, Query), ("compte" = Option<Oui>, Query), ("jours" = Option<i64>, Query), ("periode" = Option<i64>, Query), ("panier" = Option<String>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn a_commander(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(commandes::a_commander(&ctx, &params).await?))
}

/// `POST /api/commandes` `{ magasin_id, etablissement_id, valider, lignes: [{ article_id, fournisseur_id,
/// conditionnement_id, nombre, prix_unitaire }] }` (prix vide : celui du fournisseur) : une commande par fournisseur (stupéfiants à part si c'est le réglage).
/// `commande_id` : complète cette commande en préparation au lieu d'en créer ; un article déjà présent voit sa
/// quantité augmentée. `ajouter: { "<fournisseur_id>": commande_id }` : les lignes de ce fournisseur complètent sa
/// commande en préparation (franco, minimum) au lieu d'en ouvrir une autre. Tout passe ou rien.
/// `livraison_id` : où le colis arrive (magasin de service : lui-même, ou la pharmacie qui le remplit). `au_tarif` sur une ligne :
/// son prix devient aussi le tarif de l'établissement ; très différent de l'ancien, il se confirme (`confirme`).
#[utoipa::path(
    post, path = "/api/commandes", tag = "Achats", request_body = Commandes,
    responses((status = 201, body = Vec<formes::CommandeCreee>)),
)]
pub async fn creer(ctx: Contexte, Saisie(corps): Saisie<Commandes>) -> Result<Response, Erreur> {
    Ok(reponse::cree(commandes::creer(&ctx, corps).await?))
}

/// `GET /api/commandes/{id}` : la commande avec ses lignes, ce qui est reçu et ce qui reste à livrer.
#[utoipa::path(get, path = "/api/commandes/{id}", tag = "Achats", params(("id" = i64, Path)), responses((status = 200, body = Value)))]
pub async fn detail(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    Ok(reponse::json(commandes::detail(&ctx, id).await?))
}

/// `GET /api/commandes/attendues` : commandes validées dont il reste à livrer, de la plus ancienne à la plus
/// récente.
#[utoipa::path(get, path = "/api/commandes/attendues", tag = "Achats", responses((status = 200, body = Vec<Value>)))]
pub async fn attendues(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(commandes::attendues(&ctx).await?))
}

/// `GET /api/chaine/{document}/{id}` (`commande`, `reception` ou `bon`) : les documents liés entre eux, de la
/// commande à ses réceptions, aux retours au fournisseur et aux réceptions qui les remplacent.
#[utoipa::path(
    get, path = "/api/chaine/{document}/{id}", tag = "Achats", params(("document" = String, Path), ("id" = i64, Path)),
    responses((status = 200, body = Value)),
)]
pub async fn chaine(ctx: Contexte, Path((document, id)): Path<(String, i64)>) -> Result<Response, Erreur> {
    Ok(reponse::json(commandes::chaine(&ctx, &document, id).await?))
}

/// `POST /api/commandes/{id}/{action}` : fait avancer une commande. `valider`, `reprendre` (remettre en préparation), `annuler`, `solder`
/// (ne plus attendre ce qui reste à livrer), `envoyer` (bon parti chez le fournisseur), `pas_envoyee` (pas encore).
#[utoipa::path(
    post, path = "/api/commandes/{id}/{action}", tag = "Achats", params(("id" = i64, Path), ("action" = String, Path)),
    responses((status = 200, body = formes::Fait)),
)]
pub async fn agir(ctx: Contexte, Path((id, action)): Path<(i64, String)>) -> Result<Response, Erreur> {
    commandes::agir(&ctx, id, &action).await?;
    Ok(reponse::fait())
}

/// `POST /api/commandes/ligne/{id}/tarif` `{ confirme }` : reporte le prix de cette ligne dans le tarif de l'établissement qui commande
/// (le prix du groupe ne change pas). Très différent de l'ancien, il est refusé sans `confirme`.
#[utoipa::path(
    post, path = "/api/commandes/ligne/{id}/tarif", tag = "Achats", params(("id" = i64, Path)), request_body = Report,
    responses((status = 200, body = formes::Fait)),
)]
pub async fn reporter(ctx: Contexte, Path(id): Path<i64>, Saisie(corps): Saisie<Report>) -> Result<Response, Erreur> {
    commandes::reporter(&ctx, id, corps.confirme).await?;
    Ok(reponse::fait())
}

/// `GET /api/ruptures?magasin_id=…&etablissement_id=…[&sans_stock=oui][&tous=oui][&periode=…]` : articles de ce magasin
/// (et de ceux qu'il remplit avec lui) touchés par une rupture, une tension ou un arrêt de commercialisation publiés par
/// l'ANSM, pour le pharmacien. Articles du magasin : suivis par un seuil, en stock, consommés ou en commande ; `tous` :
/// tout le livret de l'établissement. Chacun avec ses produits touchés ou non, son stock, sa consommation par jour, le
/// nombre de jours que tient le stock (avec ce qui est commandé), et les articles du livret que la BDPM dit
/// équivalents et qui restent disponibles. `sans_stock` : aussi les articles suivis ici dont il ne reste rien, sans
/// fiche de l'ANSM. Les plus urgents d'abord : tous les produits touchés par une rupture ou un arrêt, puis le moins de jours.
#[utoipa::path(
    get, path = "/api/ruptures", tag = "Achats",
    params(("magasin_id" = i64, Query), ("etablissement_id" = i64, Query), ("sans_stock" = Option<Oui>, Query), ("tous" = Option<Oui>, Query), ("periode" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn ruptures(ctx: Contexte, params: Params) -> Result<Response, Erreur> {
    Ok(reponse::json(commandes::ruptures(&ctx, &params).await?))
}
