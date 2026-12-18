//! Socle commun aux routes et aux opérations : les erreurs, les réponses, la lecture d'une adresse et d'un corps, le contexte d'une
//! demande, la session et les droits.
//! Rien de métier ici. Un module prend ce qu'il lui faut par `use crate::socle::…`.

mod contexte;
mod corps;
mod droit;
mod erreur;
mod params;
pub mod reponse;
pub mod session;

#[cfg(test)]
pub use contexte::etat_d_essai;
pub use contexte::{Contexte, EnPersonne, Etat};
pub use corps::{champs, entier, hors_base, Corps, Nombre, Saisie};
pub use droit::{Acces, Droit, Droits};
pub use erreur::{Erreur, Motif, Refus};
pub use params::{Oui, Params};
