//! Contexte d'une demande : qui agit, avec quels droits. Lui seul donne accès à la base, et seulement contre un droit
//! (`Contexte::base`) : une opération qui n'en déclare pas ne peut rien lire ni écrire. La connexion rendue porte le nom de l'auteur :
//! tout ce qui s'écrit par elle (journal, mouvements, réceptions, bons, reprises) est à ce nom.
//!
//! L'auteur et ses droits se lisent dans la session de la personne, ou dans le jeton du programme (`session.rs`) ; sans l'un ni
//! l'autre, 401. Le périmètre des droits s'ajoutera ici.

use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use deadpool_postgres::{Object, Pool, Transaction};

use super::session::{self, Identite, Personne};
use super::{Droit, Droits, Erreur, Motif};

/// Ce que partagent toutes les demandes.
pub struct Etat {
    /// Privé : une connexion se demande à `Contexte::base`.
    pool: Pool,
    /// Client HTTP des sources en ligne.
    http: reqwest::Client,
    /// Port d'écoute HL7, s'il y en a un.
    port_hl7: Option<u16>,
    /// Les pages sont servies en HTTPS : le cookie de session ne part jamais en clair.
    https: bool,
    /// Droits de toute demande, sans session ni base.
    #[cfg(test)]
    essai: Option<Droits>,
}

impl Etat {
    pub fn nouveau(pool: Pool, http: reqwest::Client, port_hl7: Option<u16>, https: bool) -> Arc<Etat> {
        Arc::new(Etat {
            pool,
            http,
            port_hl7,
            https,
            #[cfg(test)]
            essai: None,
        })
    }

    pub fn https(&self) -> bool {
        self.https
    }

    async fn connexion(&self, auteur: &str, session: Option<i64>) -> Result<Object, Erreur> {
        let c = self.pool.get().await?;
        let requete = c.prepare_cached("select set_config('stocks.utilisateur', $1, false), set_config('stocks.session', $2, false)").await?;
        c.execute(&requete, &[&auteur, &session.map(|s| s.to_string()).unwrap_or_default()]).await?;
        Ok(c)
    }
}

pub struct Contexte {
    etat: Arc<Etat>,
    auteur: String,
    droits: Droits,
    personne: Option<Personne>,
}

impl Contexte {
    /// Un programme, pas une personne : il n'a que les droits de son travail.
    pub fn technique(etat: &Arc<Etat>, nom: &str, droits: &'static [Droit]) -> Contexte {
        Contexte { etat: etat.clone(), auteur: nom.into(), droits: Droits::Seulement(droits), personne: None }
    }

    /// Le serveur continue seul ce que cette demande a lancé (un envoi, par exemple).
    pub fn relayer(&self, nom: &str, droits: &'static [Droit]) -> Contexte {
        Contexte::technique(&self.etat, nom, droits)
    }

    /// Nom noté sur ce que fait cette demande.
    pub fn auteur(&self) -> &str {
        &self.auteur
    }

    pub fn personne(&self) -> Option<&Personne> {
        self.personne.as_ref()
    }

    pub fn peut(&self, droit: Droit) -> bool {
        self.droits.comprend(droit)
    }

    pub fn droits(&self) -> Vec<Droit> {
        self.droits.liste()
    }

    /// Refuse (403) si ce droit manque.
    pub fn exiger(&self, droit: Droit) -> Result<(), Erreur> {
        if self.peut(droit) { Ok(()) } else { Err(Erreur::droit_manquant(droit)) }
    }

    /// Connexion à la base, contre le droit qu'exige l'opération. Une seule à la fois par demande (voir `docs/architecture_cible.md`).
    pub async fn base(&self, droit: Droit) -> Result<Object, Erreur> {
        self.exiger(droit)?;
        self.base_de_connexion().await
    }

    /// Connexion à la base sans aucun droit : seulement pour s'identifier et pour son propre mot de passe (`comptes.rs`, vérifié par
    /// les tests de `routes/mod.rs`).
    pub async fn base_de_connexion(&self) -> Result<Object, Erreur> {
        self.etat.connexion(&self.auteur, self.personne.as_ref().map(|p| p.session_id)).await
    }

    /// Transaction au nom de l'auteur. Abandonnée si elle n'est pas validée (`commit`).
    pub async fn transaction<'a>(&self, c: &'a mut Object) -> Result<Transaction<'a>, Erreur> {
        Ok(c.transaction().await?)
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.etat.http
    }

    pub fn port_hl7(&self) -> Option<u16> {
        self.etat.port_hl7
    }
}

/// Personne connectée, même avec un mot de passe provisoire (toute autre demande le refuse) : savoir qui l'on est, changer son mot
/// de passe.
pub struct EnPersonne(pub Contexte);

async fn identifier(parts: &Parts, etat: &Arc<Etat>) -> Result<Contexte, Erreur> {
    #[cfg(test)]
    if let Some(droits) = &etat.essai {
        return Ok(Contexte { etat: etat.clone(), auteur: "essai".into(), droits: droits.clone(), personne: None });
    }
    let h = &parts.headers;
    // La connexion est rendue avant l'opération, qui prend la sienne : une seule à la fois par demande.
    let Identite { auteur, droits, personne } = if let Some(jeton) = session::jeton_de_programme(h) {
        session::programme(&etat.connexion("", None).await?, jeton).await?
    } else if let Some(jeton) = session::jeton_de_session(h) {
        session::personne(&etat.connexion("", None).await?, &jeton, h).await?
    } else {
        return Err(session::non_identifie("Connectez-vous"));
    };
    Ok(Contexte { etat: etat.clone(), auteur, droits, personne })
}

impl FromRequestParts<Arc<Etat>> for EnPersonne {
    type Rejection = Erreur;

    async fn from_request_parts(parts: &mut Parts, etat: &Arc<Etat>) -> Result<Self, Erreur> {
        let ctx = identifier(parts, etat).await?;
        if ctx.personne.is_none() {
            return Err(session::non_identifie("Connectez-vous"));
        }
        Ok(EnPersonne(ctx))
    }
}

impl FromRequestParts<Arc<Etat>> for Contexte {
    type Rejection = Erreur;

    async fn from_request_parts(parts: &mut Parts, etat: &Arc<Etat>) -> Result<Self, Erreur> {
        let ctx = identifier(parts, etat).await?;
        if ctx.personne.as_ref().is_some_and(|p| p.provisoire) {
            return Err(Erreur { motif: Motif::DroitManquant, message: "Choisissez d'abord votre mot de passe : celui-ci est provisoire".into() });
        }
        Ok(ctx)
    }
}

/// Serveur sans base. `Some` : toute demande a ces droits, une demande permise s'arrête à la base (503) ; `None` : les demandes
/// doivent s'identifier.
#[cfg(test)]
pub fn etat_d_essai(essai: Option<Droits>) -> Arc<Etat> {
    let sans_adresse = deadpool_postgres::Manager::new(tokio_postgres::Config::new(), tokio_postgres::NoTls);
    let mut etat = Etat::nouveau(Pool::builder(sans_adresse).build().unwrap(), reqwest::Client::new(), None, false);
    Arc::get_mut(&mut etat).unwrap().essai = essai;
    etat
}
