//! Refus d'une demande : un motif et un message en français, montré tel quel à l'écran (`{"erreur": "…"}`). Les refus de la base
//! (contraintes, règles des triggers) sont traduits ici.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use tokio_postgres::error::SqlState;

use super::Droit;
use crate::schema;

/// Pourquoi une demande est refusée. Seule la réponse (`statut`) en fait un code HTTP.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Motif {
    /// Saisie incomplète ou contraire à une règle.
    Invalide,
    Introuvable,
    /// Contredit l'état présent : fiche en double, déjà traité, à confirmer.
    Conflit,
    /// Fichier en lecture seule.
    NonPermis,
    /// On ne sait pas qui demande.
    NonIdentifie,
    /// On le sait, mais il n'a pas le droit.
    DroitManquant,
    /// Mot de passe essayé trop souvent.
    TropDEssais,
    /// Une source extérieure a échoué.
    SourceExterne,
    /// Base injoignable ou débordée.
    Indisponible,
    Interne,
}

impl Motif {
    pub fn statut(self) -> StatusCode {
        match self {
            Motif::Invalide => StatusCode::BAD_REQUEST,
            Motif::Introuvable => StatusCode::NOT_FOUND,
            Motif::Conflit => StatusCode::CONFLICT,
            Motif::NonPermis => StatusCode::METHOD_NOT_ALLOWED,
            Motif::NonIdentifie => StatusCode::UNAUTHORIZED,
            Motif::DroitManquant => StatusCode::FORBIDDEN,
            Motif::TropDEssais => StatusCode::TOO_MANY_REQUESTS,
            Motif::SourceExterne => StatusCode::BAD_GATEWAY,
            Motif::Indisponible => StatusCode::SERVICE_UNAVAILABLE,
            Motif::Interne => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }
}

/// Corps de tout refus.
#[derive(serde::Serialize, utoipa::ToSchema)]
pub struct Refus {
    /// Message en français, montré tel quel. « À confirmer : … » : renvoyer la même demande avec `_confirme`.
    pub erreur: String,
}

#[derive(Debug)]
pub struct Erreur {
    pub motif: Motif,
    pub message: String,
}

impl Erreur {
    pub fn invalide(message: impl Into<String>) -> Self {
        Erreur { motif: Motif::Invalide, message: message.into() }
    }

    pub fn introuvable(message: impl Into<String>) -> Self {
        Erreur { motif: Motif::Introuvable, message: message.into() }
    }

    pub fn conflit(message: impl Into<String>) -> Self {
        Erreur { motif: Motif::Conflit, message: message.into() }
    }

    pub fn non_permis(message: impl Into<String>) -> Self {
        Erreur { motif: Motif::NonPermis, message: message.into() }
    }

    /// Le droit manque, ou n'est donné que sur un périmètre alors qu'il vaut pour tout le groupe.
    pub fn droit_manquant(droit: Droit) -> Self {
        Erreur { motif: Motif::DroitManquant, message: format!("Vous n'avez pas le droit de : {}", droit.libelle()) }
    }

    pub fn source_externe(message: impl Into<String>) -> Self {
        Erreur { motif: Motif::SourceExterne, message: message.into() }
    }

    pub fn interne(message: impl Into<String>) -> Self {
        Erreur { motif: Motif::Interne, message: message.into() }
    }

    /// Même motif, message complété (la ligne en cause, par exemple).
    pub fn preciser(self, message: impl FnOnce(String) -> String) -> Self {
        Erreur { motif: self.motif, message: message(self.message) }
    }
}

impl IntoResponse for Erreur {
    fn into_response(self) -> Response {
        (self.motif.statut(), Json(Refus { erreur: self.message })).into_response()
    }
}

fn injoignable(e: impl std::fmt::Display) -> Erreur {
    Erreur { motif: Motif::Indisponible, message: format!("Base de données injoignable : {e}") }
}

impl From<tokio_postgres::Error> for Erreur {
    fn from(e: tokio_postgres::Error) -> Self {
        let Some(db) = e.as_db_error() else {
            return injoignable(e);
        };
        let code = db.code();
        let table = db.table().unwrap_or("");
        let libelle = |col: &str| -> String {
            schema::ENTITES
                .iter()
                .find(|e| e.table == table)
                .and_then(|e| e.champ(col))
                .map(|c| c.libelle.to_string())
                .unwrap_or_else(|| col.to_string())
        };
        let (motif, message) = if *code == SqlState::UNIQUE_VIOLATION {
            // Détail : « Key (col1, col2)=(v1, v2) already exists. »
            let detail = db.detail().unwrap_or("");
            let cles = detail.split_once('(').and_then(|(_, r)| r.split_once(')')).map(|(c, _)| c).unwrap_or("");
            let noms: Vec<String> = cles.split(", ").filter(|c| !c.is_empty()).map(libelle).collect();
            (Motif::Conflit, format!("Une fiche existe déjà avec la même valeur : {}", noms.join(", ")))
        } else if *code == SqlState::FOREIGN_KEY_VIOLATION {
            let detail = db.detail().unwrap_or("");
            let msg = if detail.contains("still referenced") || detail.contains("toujours référencée")
                || db.message().starts_with("update or delete") || db.message().contains("UPDATE ou DELETE")
            {
                "D'autres fiches sont liées à celle-ci : décochez plutôt « Actif »"
            } else {
                "La fiche liée choisie n'existe pas"
            };
            (Motif::Conflit, msg.to_string())
        } else if *code == SqlState::NOT_NULL_VIOLATION {
            (Motif::Invalide, format!("Champ obligatoire : {}", libelle(db.column().unwrap_or("?"))))
        } else if *code == SqlState::CHECK_VIOLATION {
            let contrainte = db.constraint().unwrap_or("");
            let msg = match contrainte {
                "compte_identifiant_forme" => "Identifiant : de 2 à 40 lettres sans accent, chiffres, points ou tirets (ex. jdupont)".to_string(),
                "compte_profil_perimetre" => "Périmètre : partout, ou une entité juridique, un établissement, une PUI ou un magasin à choisir".to_string(),
                "compte_nom_check" => "Champ obligatoire : Nom".to_string(),
                "profil_libelle_check" | "programme_libelle_check" => "Champ obligatoire : Libellé".to_string(),
                "dmi_tracabilite" => "Un DMI doit avoir le lot ou le n° de série obligatoire, à la réception et à la sortie".to_string(),
                "liste_medicament" => "Seul un médicament peut relever des listes I et II ou des stupéfiants".to_string(),
                "mds_tracabilite" => "Un médicament dérivé du sang doit avoir le lot obligatoire à la réception et à la sortie".to_string(),
                "reception_intervention" => "Prêt : indiquez la date prévue de l'intervention".to_string(),
                "convention_depot_ligne_quantite_check" => "Quantité convenue : un nombre supérieur à zéro".to_string(),
                "convention_depot_dates" => "La convention finit avant de commencer".to_string(),
                "commande_ligne_nombre_check" => "Quantité commandée : un nombre supérieur à zéro".to_string(),
                "mouvement_indication_forme" => "Code d'indication : I, S, N, C, R ou D suivi de 6 caractères (ex. I000034)".to_string(),
                "facture_sejour_forme" => "N° de facture : 9 chiffres au plus, différent de zéro".to_string(),
                "connexion_envoi_complet" => "Envoi à la facturation : l'adresse et le port vont ensemble".to_string(),
                "magasin_source_soi" => "Un magasin ne s'approvisionne pas lui-même".to_string(),
                "magasin_pui_economat" => "Un magasin d'économat ne dépend pas d'une PUI".to_string(),
                "magasin_pui_obligatoire" => "Un magasin de PUI doit être rattaché à une PUI".to_string(),
                "classe_dm_nature" => "La classe de DM ne s'applique qu'aux dispositifs médicaux".to_string(),
                c => match c.strip_prefix(&format!("{table}_")).and_then(|c| c.strip_suffix("_check")) {
                    Some(col) if !col.is_empty() && schema::ENTITES.iter().any(|e| e.table == table && e.champ(col).is_some()) => {
                        format!("Valeur invalide : {}", libelle(col))
                    }
                    _ => "Valeurs incohérentes (dates, bornes ou quantités)".to_string(),
                },
            };
            (Motif::Invalide, msg)
        } else if *code == SqlState::INSUFFICIENT_PRIVILEGE {
            // Nos règles disent le droit qui manque ; une politique de la base, rien de lisible.
            let notre = db.message().starts_with("Vous n'avez pas le droit");
            (Motif::DroitManquant, if notre { db.message().to_string() } else { "Hors de votre périmètre : ce lieu ne fait pas partie de ceux de votre profil".to_string() })
        } else if *code == SqlState::QUERY_CANCELED {
            (Motif::Indisponible, "Calcul trop long, interrompu : réessayez dans un moment".to_string())
        } else {
            (Motif::Invalide, db.message().to_string())
        };
        Erreur { motif, message }
    }
}

impl From<deadpool_postgres::PoolError> for Erreur {
    fn from(e: deadpool_postgres::PoolError) -> Self {
        injoignable(e)
    }
}
