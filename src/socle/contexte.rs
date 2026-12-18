//! Contexte d'une demande : qui agit, avec quels droits. Lui seul donne accès à la base, et seulement contre un droit
//! (`Contexte::base`) : une opération qui n'en déclare pas ne peut rien lire ni écrire. Toute écriture à mettre au nom de quelqu'un
//! passe par `Contexte::transaction`, qui dit à la base quel auteur noter (journal, mouvements, réceptions, bons, reprises).
//!
//! Pas encore de comptes : une demande vient toujours du « poste local », qui a tous les droits. À la connexion (étape 3 de
//! `docs/architecture_cible.md`), l'auteur, ses droits et leur périmètre se liront ici, dans la session ; les opérations ne
//! changeront pas.

use std::convert::Infallible;
use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use deadpool_postgres::{Object, Pool, Transaction};

use super::{Droit, Droits, Erreur};

/// Ce que partagent toutes les demandes.
pub struct Etat {
    /// Privé : une connexion se demande à `Contexte::base`.
    pool: Pool,
    /// Client HTTP des sources en ligne.
    http: reqwest::Client,
    /// Port d'écoute HL7, s'il y en a un.
    port_hl7: Option<u16>,
    /// Droits du poste local.
    poste: Droits,
}

impl Etat {
    pub fn nouveau(pool: Pool, http: reqwest::Client, port_hl7: Option<u16>, poste: Droits) -> Arc<Etat> {
        Arc::new(Etat { pool, http, port_hl7, poste })
    }
}

pub struct Contexte {
    etat: Arc<Etat>,
    auteur: String,
    droits: Droits,
}

impl Contexte {
    /// Un programme, pas une personne : il n'a que les droits de son travail.
    pub fn technique(etat: &Arc<Etat>, nom: &str, droits: &'static [Droit]) -> Contexte {
        Contexte { etat: etat.clone(), auteur: nom.into(), droits: Droits::Seulement(droits) }
    }

    /// Le serveur continue seul ce que cette demande a lancé (un envoi, par exemple).
    pub fn relayer(&self, nom: &str, droits: &'static [Droit]) -> Contexte {
        Contexte::technique(&self.etat, nom, droits)
    }

    /// Nom noté sur ce que fait cette demande.
    pub fn auteur(&self) -> &str {
        &self.auteur
    }

    pub fn peut(&self, droit: Droit) -> bool {
        self.droits.comprend(droit)
    }

    /// Refuse (403) si ce droit manque.
    pub fn exiger(&self, droit: Droit) -> Result<(), Erreur> {
        if self.peut(droit) { Ok(()) } else { Err(Erreur::droit_manquant(droit)) }
    }

    /// Connexion à la base, contre le droit qu'exige l'opération. Une seule à la fois par demande (voir `docs/architecture_cible.md`).
    pub async fn base(&self, droit: Droit) -> Result<Object, Erreur> {
        self.exiger(droit)?;
        Ok(self.etat.pool.get().await?)
    }

    /// Transaction au nom de l'auteur. Abandonnée si elle n'est pas validée (`commit`).
    pub async fn transaction<'a>(&self, c: &'a mut Object) -> Result<Transaction<'a>, Erreur> {
        let tx = c.transaction().await?;
        tx.execute("select set_config('stocks.utilisateur', $1, true)", &[&self.auteur]).await?;
        Ok(tx)
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.etat.http
    }

    pub fn port_hl7(&self) -> Option<u16> {
        self.etat.port_hl7
    }
}

impl FromRequestParts<Arc<Etat>> for Contexte {
    type Rejection = Infallible;

    async fn from_request_parts(_: &mut Parts, etat: &Arc<Etat>) -> Result<Self, Self::Rejection> {
        Ok(Contexte { etat: etat.clone(), auteur: "poste local".into(), droits: etat.poste })
    }
}

/// Serveur sans base, pour essayer les droits : une demande permise s'arrête à la connexion (503).
#[cfg(test)]
pub fn etat_d_essai(poste: Droits) -> Arc<Etat> {
    let sans_adresse = deadpool_postgres::Manager::new(tokio_postgres::Config::new(), tokio_postgres::NoTls);
    Etat::nouveau(Pool::builder(sans_adresse).build().unwrap(), reqwest::Client::new(), None, poste)
}
