//! Ce qu'une personne ou un programme peut faire. Une opération exige un droit (`Contexte::base`), jamais un profil ; un fichier de
//! l'API générique déclare les siens dans `schema.rs`. Les profils sont des listes de ces droits, en base, désignés par leur nom :
//! renommer un droit demande une migration de `profil_droit`.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

macro_rules! droits {
    ($($domaine:literal { $($(#[$note:meta])* $nom:ident => $libelle:literal,)+ })+) => {
        /// Ce qu'on peut faire.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
        pub enum Droit {
            $($($(#[$note])* $nom,)+)+
        }

        impl Droit {
            /// Tous, rangés par domaine.
            pub const PAR_DOMAINE: &'static [(&'static str, &'static [Droit])] = &[$(($domaine, &[$(Droit::$nom,)+]),)+];

            /// Son nom en base et dans l'API.
            pub fn nom(self) -> &'static str {
                match self {
                    $($(Droit::$nom => stringify!($nom),)+)+
                }
            }

            /// Montré à l'écran quand il manque.
            pub fn libelle(self) -> &'static str {
                match self {
                    $($(Droit::$nom => $libelle,)+)+
                }
            }
        }
    };
}

droits! {
    "Accueil" {
        /// Description des fichiers, paramètres généraux, structure, fournisseurs : ce qu'il faut pour afficher le logiciel.
        Ouvrir => "ouvrir le logiciel",
    }
    "Articles, structure, réglages" {
        ArticlesLire => "consulter les articles",
        ArticlesGerer => "gérer les articles",
        /// Articles des établissements, seuils des magasins, dotations.
        LivretGerer => "gérer le livret, les seuils et les dotations",
        StructureGerer => "gérer les établissements, les services et les magasins",
        /// Dont le contrôle strict ou souple des stupéfiants.
        PuiRegler => "régler une PUI",
        ReglagesGerer => "changer les réglages",
        JournalLire => "consulter l'historique des fiches",
    }
    "Stock" {
        StockLire => "consulter le stock et les mouvements",
        ValeurLire => "consulter la valeur du stock",
        RegistreLire => "consulter le registre des stupéfiants",
        Receptionner => "réceptionner",
        /// Sorties vers une UF et retours de service.
        Delivrer => "délivrer",
        /// Transferts et déplacements.
        Transferer => "transférer",
        RetournerFournisseur => "renvoyer à un fournisseur",
        Detruire => "détruire",
        Compter => "enregistrer un inventaire",
        PoserPret => "poser un produit en prêt",
        ConventionsGerer => "gérer les conventions de dépôt",
    }
    "Achats" {
        PrixLire => "consulter les prix d'achat",
        TarifsGerer => "changer les tarifs",
        FournisseursGerer => "gérer les fournisseurs",
        CommandesLire => "consulter les commandes",
        CommandesPreparer => "préparer une commande",
        CommandesValider => "valider une commande",
    }
    "Patients et facturation" {
        PatientsLire => "consulter les patients et leurs séjours",
        FacturationLire => "consulter les produits en sus",
        FacturationGerer => "compléter et envoyer à la facturation",
    }
    "Référentiels officiels et catalogues" {
        ReferentielsLire => "consulter les référentiels",
        ReferentielsGerer => "mettre à jour les référentiels",
        /// Collecteur : envoyer les nouvelles versions.
        Collecter => "envoyer les nouvelles versions des référentiels",
    }
    "Échanges avec les autres logiciels" {
        EchangesGerer => "gérer les échanges avec les autres logiciels",
        /// Dossier patient : envoyer un message HL7.
        EchangesRecevoir => "envoyer des messages du dossier patient",
        /// Logiciel relié par l'API FHIR, dans les limites de son jeton.
        FhirLire => "lire par l'API FHIR",
    }
    "Comptes" {
        /// Créer et désactiver un compte, lui donner des profils, un mot de passe provisoire ; jetons des programmes.
        ComptesGerer => "gérer les comptes",
        ProfilsGerer => "gérer les profils",
    }
}

/// Les droits de quelqu'un.
#[derive(Clone, Debug)]
pub enum Droits {
    /// Profil « Tous les droits » : aussi ceux qu'on ajoutera.
    Tous,
    /// Un programme : ceux de son travail.
    Seulement(&'static [Droit]),
    /// Une personne : ceux de ses profils.
    Reunis(Arc<[Droit]>),
}

impl Droits {
    /// D'après leurs noms en base ; un nom que le serveur ne connaît plus ne donne rien.
    pub fn nommes(noms: &[String]) -> Droits {
        Droits::Reunis(Droit::tous().filter(|d| noms.iter().any(|n| n == d.nom())).collect())
    }

    pub fn comprend(&self, droit: Droit) -> bool {
        match self {
            Droits::Tous => true,
            Droits::Seulement(l) => l.contains(&droit),
            Droits::Reunis(l) => l.contains(&droit),
        }
    }

    pub fn liste(&self) -> Vec<Droit> {
        Droit::tous().filter(|d| self.comprend(*d)).collect()
    }
}

impl Droit {
    pub fn tous() -> impl Iterator<Item = Droit> {
        Droit::PAR_DOMAINE.iter().flat_map(|(_, l)| l.iter().copied())
    }
}
