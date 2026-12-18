//! Socle commun aux routes : les erreurs, les réponses, la lecture d'une adresse et d'un corps, le contexte d'une demande.
//! Rien de métier ici. Une route prend ce qu'il lui faut par `use crate::socle::…`.

mod contexte;
mod corps;
mod erreur;
mod params;
pub mod reponse;

pub use contexte::Contexte;
pub use corps::{champs, entier, hors_base, Corps, Nombre, Saisie};
pub use erreur::{Erreur, Refus};
pub use params::{Oui, Params};
