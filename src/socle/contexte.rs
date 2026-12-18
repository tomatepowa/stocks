//! Contexte d'une demande : qui agit. Toute écriture à mettre au nom de quelqu'un passe par `Contexte::transaction`, qui dit à la
//! base quel auteur noter (journal, mouvements, réceptions, bons, reprises).
//!
//! Pas encore de comptes : l'auteur est toujours le « poste local ». À la connexion (étape 3 de `docs/architecture_cible.md`),
//! il se lira ici, dans la session, et les droits et leur périmètre (étape 2) s'y ajouteront ; les routes ne changeront pas.

use std::convert::Infallible;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use deadpool_postgres::{Object, Transaction};

use super::Erreur;

pub struct Contexte {
    auteur: String,
}

impl Contexte {
    /// Nom noté sur ce que fait cette demande.
    pub fn auteur(&self) -> &str {
        &self.auteur
    }

    /// Transaction au nom de l'auteur. Abandonnée si elle n'est pas validée (`commit`).
    pub async fn transaction<'a>(&self, c: &'a mut Object) -> Result<Transaction<'a>, Erreur> {
        let tx = c.transaction().await?;
        tx.execute("select set_config('stocks.utilisateur', $1, true)", &[&self.auteur]).await?;
        Ok(tx)
    }
}

impl<S: Send + Sync> FromRequestParts<S> for Contexte {
    type Rejection = Infallible;

    async fn from_request_parts(_: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        Ok(Contexte { auteur: "poste local".into() })
    }
}
