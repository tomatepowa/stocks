//! Paramètres d'une adresse (`?magasin_id=12&q=…`), lus partout de la même façon. Un paramètre vide ou illisible compte pour absent.

use std::collections::HashMap;

use axum::extract::rejection::QueryRejection;
use axum::extract::{FromRequestParts, Query};
use axum::http::request::Parts;

pub struct Params(HashMap<String, String>);

/// Case cochée dans une adresse (`cle=oui`), pour la décrire dans la documentation de l'API.
#[allow(dead_code)]
#[derive(utoipa::ToSchema)]
pub enum Oui {
    #[schema(rename = "oui")]
    Oui,
}

impl Params {
    #[cfg(test)]
    pub fn essai(valeurs: &[(&str, &str)]) -> Params {
        Params(valeurs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
    }

    /// Tel qu'il a été envoyé, même vide.
    pub fn brut(&self, cle: &str) -> Option<&str> {
        self.0.get(cle).map(String::as_str)
    }

    /// Tous les paramètres (filtres d'une liste, dont les noms viennent du schéma).
    pub fn tous(&self) -> impl Iterator<Item = (&str, &str)> {
        self.0.iter().map(|(k, v)| (k.as_str(), v.as_str()))
    }

    /// Texte rogné, s'il n'est pas vide.
    pub fn texte(&self, cle: &str) -> Option<String> {
        self.brut(cle).map(str::trim).filter(|v| !v.is_empty()).map(String::from)
    }

    /// Nombre entier (identifiant, limite, nombre de jours).
    pub fn entier(&self, cle: &str) -> Option<i64> {
        self.brut(cle)?.trim().parse().ok()
    }

    /// Case cochée : `cle=oui`.
    pub fn oui(&self, cle: &str) -> bool {
        self.brut(cle) == Some("oui")
    }
}

impl<S: Send + Sync> FromRequestParts<S> for Params {
    type Rejection = QueryRejection;

    async fn from_request_parts(parts: &mut Parts, etat: &S) -> Result<Self, Self::Rejection> {
        Query::from_request_parts(parts, etat).await.map(|Query(p)| Params(p))
    }
}

#[cfg(test)]
mod tests {
    use super::Params;

    #[test]
    fn lecture() {
        let p = Params::essai(&[("id", " 12 "), ("vide", "  "), ("q", " coton "), ("mot", "abc"), ("tous", "oui"), ("sans", "non")]);
        assert_eq!((p.entier("id"), p.entier("vide"), p.entier("mot"), p.entier("absent")), (Some(12), None, None, None));
        assert_eq!((p.texte("q").as_deref(), p.texte("vide"), p.texte("absent")), (Some("coton"), None, None));
        assert_eq!((p.brut("vide"), p.brut("absent")), (Some("  "), None));
        assert!(p.oui("tous") && !p.oui("sans") && !p.oui("absent"));
    }
}
