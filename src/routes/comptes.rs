use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::{header, HeaderMap};
use axum::response::{IntoResponse, Redirect, Response};

use crate::annuaire::Depart;
use crate::comptes::{self, Compte, EtatProgramme, Identifiants, MotDePasse, NouveauCompte, NouveauProgramme, Profil};
use crate::formes;
use crate::socle::{reponse, session, Contexte, Corps, EnPersonne, Erreur, Etat, Motif, Params, Saisie};

/// `POST /api/session` `{identifiant, mot_de_passe}` : se connecter. La session est un cookie que les pages ne peuvent pas lire. À partir du
/// cinquième essai raté, il faut attendre (429).
#[utoipa::path(
    post, path = "/api/session", tag = "Connexion", request_body = Identifiants,
    responses((status = 200, body = formes::Fait)),
)]
pub async fn connecter(State(etat): State<Arc<Etat>>, entetes: HeaderMap, Corps(corps): Corps<Identifiants>) -> Result<Response, Erreur> {
    let jeton = comptes::connecter(&etat, corps).await?;
    // L'ancienne session de ce navigateur, s'il y en avait une, ne reste pas ouverte derrière.
    if let Some(ancien) = session::jeton_de_session(&entetes) {
        comptes::deconnecter(&etat, &ancien).await?;
    }
    let mut r = reponse::fait();
    r.headers_mut().insert(header::SET_COOKIE, session::cookie(&entetes, Some(&jeton), etat.https()));
    Ok(r)
}

/// `GET /api/session` : les moyens de se connecter, pour la page de connexion ; sans session.
#[utoipa::path(get, path = "/api/session", tag = "Connexion", responses((status = 200, body = formes::Moyens)))]
pub async fn moyens(State(etat): State<Arc<Etat>>) -> Response {
    reponse::json(comptes::moyens(&etat))
}

/// `GET /api/session/oidc[?fenetre=oui]` : envoie la personne s'identifier à l'annuaire de l'établissement. `fenetre` : pour se reconnecter
/// dans une fenêtre à part, sans perdre sa saisie.
#[utoipa::path(get, path = "/api/session/oidc", tag = "Connexion", params(("fenetre" = Option<String>, Query)), responses((status = 303)))]
pub async fn partir_oidc(State(etat): State<Arc<Etat>>, params: Params) -> Result<Response, Erreur> {
    let (depart, adresse) = comptes::partir_oidc(&etat).await?;
    let garde = format!("{}.{}", depart.ecrire(), if params.oui("fenetre") { "fenetre" } else { "page" });
    let mut r = Redirect::to(&adresse).into_response();
    r.headers_mut().insert(header::SET_COOKIE, session::cookie_de_depart(Some(&garde), etat.https()));
    Ok(r)
}

/// `GET /api/session/oidc/retour?code=…&state=…` : la personne revient de l'annuaire ; ouvre sa session, puis la page d'accueil. Un refus
/// revient à la page de connexion, qui l'explique (`?refus=`).
#[utoipa::path(
    get, path = "/api/session/oidc/retour", tag = "Connexion",
    params(("code" = Option<String>, Query), ("state" = Option<String>, Query), ("error" = Option<String>, Query)),
    responses((status = 303)),
)]
pub async fn revenir_oidc(State(etat): State<Arc<Etat>>, entetes: HeaderMap, params: Params) -> Response {
    let garde = session::depart(&entetes).unwrap_or_default();
    let fenetre = garde.ends_with(".fenetre");
    // Le navigateur qui revient est celui qui est parti : sinon, quelqu'un pourrait y ouvrir sa propre session à l'insu de la personne.
    let depart = Depart::lire(&garde).filter(|d| params.brut("state") == Some(d.etat.as_str()));
    let resultat = match (depart, params.brut("code")) {
        (Some(d), Some(code)) => comptes::revenir_oidc(&etat, &d, code).await.map_err(|e| if e.motif == Motif::NonIdentifie { "inconnu" } else { "annuaire" }),
        _ => Err("abandon"),
    };
    let suite = match (&resultat, fenetre) {
        (Ok(_), true) => "/connecte.html".to_string(),
        (Ok(_), false) => "/".to_string(),
        (Err(refus), _) => format!("/?refus={refus}"),
    };
    if let (Ok(_), Some(ancien)) = (&resultat, session::jeton_de_session(&entetes)) {
        let _ = comptes::deconnecter(&etat, &ancien).await;
    }
    let mut r = Redirect::to(&suite).into_response();
    r.headers_mut().append(header::SET_COOKIE, session::cookie_de_depart(None, etat.https()));
    if let Ok(jeton) = resultat {
        r.headers_mut().append(header::SET_COOKIE, session::cookie(&entetes, Some(&jeton), etat.https()));
    }
    r
}

/// `DELETE /api/session` : se déconnecter. Sans session, rien à faire.
#[utoipa::path(delete, path = "/api/session", tag = "Connexion", responses((status = 200, body = formes::Fait)))]
pub async fn deconnecter(State(etat): State<Arc<Etat>>, entetes: HeaderMap) -> Result<Response, Erreur> {
    if let Some(jeton) = session::jeton_de_session(&entetes) {
        comptes::deconnecter(&etat, &jeton).await?;
    }
    let mut r = reponse::fait();
    r.headers_mut().insert(header::SET_COOKIE, session::cookie(&entetes, None, etat.https()));
    Ok(r)
}

/// `GET /api/moi` : qui je suis, et mes droits. Mot de passe provisoire : aucun droit tant qu'il n'est pas changé.
#[utoipa::path(get, path = "/api/moi", tag = "Connexion", responses((status = 200, body = formes::Moi)))]
pub async fn qui_suis_je(EnPersonne(ctx): EnPersonne) -> Result<Response, Erreur> {
    Ok(reponse::json(comptes::qui_suis_je(&ctx).await?))
}

/// `PUT /api/moi/mot_de_passe` `{ancien, nouveau}` : changer son mot de passe ; mes autres sessions se ferment.
#[utoipa::path(
    put, path = "/api/moi/mot_de_passe", tag = "Connexion", request_body = MotDePasse,
    responses((status = 200, body = formes::Fait)),
)]
pub async fn changer_mot_de_passe(EnPersonne(ctx): EnPersonne, Corps(corps): Corps<MotDePasse>) -> Result<Response, Erreur> {
    comptes::changer_mot_de_passe(&ctx, corps).await?;
    Ok(reponse::fait())
}

/// `GET /api/comptes` : les comptes et leurs profils.
#[utoipa::path(get, path = "/api/comptes", tag = "Comptes et profils", responses((status = 200, body = Vec<formes::CompteListe>)))]
pub async fn lister(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(comptes::lister(&ctx).await?))
}

/// `POST /api/comptes` : crée un compte. Son mot de passe provisoire n'est montré que cette fois.
#[utoipa::path(
    post, path = "/api/comptes", tag = "Comptes et profils", request_body = NouveauCompte,
    responses((status = 201, body = formes::MotDePasseProvisoire)),
)]
pub async fn creer(ctx: Contexte, Saisie(corps): Saisie<NouveauCompte>) -> Result<Response, Erreur> {
    Ok(reponse::cree(comptes::creer(&ctx, corps).await?))
}

/// `PUT /api/comptes/{id}` : nom, date de fin, actif, profils. Vaut aussitôt pour ses sessions ouvertes.
#[utoipa::path(
    put, path = "/api/comptes/{id}", tag = "Comptes et profils", params(("id" = i64, Path)), request_body = Compte,
    responses((status = 200, body = formes::Fait)),
)]
pub async fn modifier(ctx: Contexte, Path(id): Path<i64>, Saisie(corps): Saisie<Compte>) -> Result<Response, Erreur> {
    comptes::modifier(&ctx, id, corps).await?;
    Ok(reponse::fait())
}

/// `POST /api/comptes/{id}/mot_de_passe` : nouveau mot de passe provisoire, montré cette seule fois ; les sessions du compte se ferment.
#[utoipa::path(
    post, path = "/api/comptes/{id}/mot_de_passe", tag = "Comptes et profils", params(("id" = i64, Path)),
    responses((status = 201, body = formes::MotDePasseProvisoire)),
)]
pub async fn reinitialiser(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    Ok(reponse::cree(comptes::reinitialiser(&ctx, id).await?))
}

/// `GET /api/comptes/historique` : les 200 derniers changements des comptes, des profils et des programmes.
#[utoipa::path(get, path = "/api/comptes/historique", tag = "Comptes et profils", responses((status = 200, body = Vec<formes::EvenementCompte>)))]
pub async fn historique(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(comptes::historique(&ctx).await?))
}

/// `GET /api/droits` : tous les droits du serveur, par domaine.
#[utoipa::path(get, path = "/api/droits", tag = "Comptes et profils", responses((status = 200, body = Vec<formes::DomaineDroits>)))]
pub async fn droits(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(comptes::droits(&ctx)?))
}

/// `GET /api/profils` : les profils et leurs droits.
#[utoipa::path(get, path = "/api/profils", tag = "Comptes et profils", responses((status = 200, body = Vec<formes::ProfilListe>)))]
pub async fn profils(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(comptes::profils(&ctx).await?))
}

/// `POST /api/profils` : crée un profil.
#[utoipa::path(
    post, path = "/api/profils", tag = "Comptes et profils", request_body = Profil,
    responses((status = 201, body = formes::Cree)),
)]
pub async fn creer_profil(ctx: Contexte, Saisie(corps): Saisie<Profil>) -> Result<Response, Erreur> {
    Ok(reponse::cree(comptes::creer_profil(&ctx, corps).await?))
}

/// `PUT /api/profils/{id}` : libellé et droits. Vaut aussitôt pour les sessions ouvertes.
#[utoipa::path(
    put, path = "/api/profils/{id}", tag = "Comptes et profils", params(("id" = i64, Path)), request_body = Profil,
    responses((status = 200, body = formes::Fait)),
)]
pub async fn modifier_profil(ctx: Contexte, Path(id): Path<i64>, Saisie(corps): Saisie<Profil>) -> Result<Response, Erreur> {
    comptes::modifier_profil(&ctx, id, corps).await?;
    Ok(reponse::fait())
}

/// `DELETE /api/profils/{id}` : efface un profil que personne n'a.
#[utoipa::path(
    delete, path = "/api/profils/{id}", tag = "Comptes et profils", params(("id" = i64, Path)),
    responses((status = 200, body = formes::Fait)),
)]
pub async fn supprimer_profil(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    comptes::supprimer_profil(&ctx, id).await?;
    Ok(reponse::fait())
}

/// `GET /api/programmes` : les programmes qui s'identifient par un jeton.
#[utoipa::path(get, path = "/api/programmes", tag = "Comptes et profils", responses((status = 200, body = Vec<formes::ProgrammeListe>)))]
pub async fn programmes(ctx: Contexte) -> Result<Response, Erreur> {
    Ok(reponse::json(comptes::programmes(&ctx).await?))
}

/// `POST /api/programmes` `{genre, libelle}` : crée un programme et son jeton, montré cette seule fois.
#[utoipa::path(
    post, path = "/api/programmes", tag = "Comptes et profils", request_body = NouveauProgramme,
    responses((status = 201, body = formes::JetonProgramme)),
)]
pub async fn creer_programme(ctx: Contexte, Saisie(corps): Saisie<NouveauProgramme>) -> Result<Response, Erreur> {
    Ok(reponse::cree(comptes::creer_programme(&ctx, corps).await?))
}

/// `PUT /api/programmes/{id}` `{actif}` : accepte ou refuse son jeton.
#[utoipa::path(
    put, path = "/api/programmes/{id}", tag = "Comptes et profils", params(("id" = i64, Path)), request_body = EtatProgramme,
    responses((status = 200, body = formes::Fait)),
)]
pub async fn activer_programme(ctx: Contexte, Path(id): Path<i64>, Saisie(corps): Saisie<EtatProgramme>) -> Result<Response, Erreur> {
    comptes::activer_programme(&ctx, id, corps).await?;
    Ok(reponse::fait())
}

/// `POST /api/programmes/{id}/jeton` : nouveau jeton, montré cette seule fois ; l'ancien ne vaut plus rien.
#[utoipa::path(
    post, path = "/api/programmes/{id}/jeton", tag = "Comptes et profils", params(("id" = i64, Path)),
    responses((status = 201, body = formes::JetonProgramme)),
)]
pub async fn renouveler_jeton(ctx: Contexte, Path(id): Path<i64>) -> Result<Response, Erreur> {
    Ok(reponse::cree(comptes::renouveler_jeton(&ctx, id).await?))
}
