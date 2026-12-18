//! Socle commun aux routes : les erreurs, les réponses, la lecture des paramètres d'une adresse et le contexte d'une demande.
//! Rien de métier ici. Une route prend ce qu'il lui faut par `use crate::socle::…`.

mod contexte;
mod erreur;
mod params;
pub mod reponse;

pub use contexte::Contexte;
pub use erreur::Erreur;
pub use params::Params;
