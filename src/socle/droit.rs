//! Ce qu'une personne ou un programme peut faire. Une opération exige un droit (`Contexte::base`), jamais un profil ; un fichier de
//! l'API générique déclare les siens dans `schema.rs`. Les profils, à venir, seront des listes de ces droits (`docs/profils_et_droits.md`).

macro_rules! droits {
    ($($(#[$note:meta])* $nom:ident => $libelle:literal,)+) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum Droit {
            $($(#[$note])* $nom,)+
        }

        impl Droit {
            /// Montré à l'écran quand il manque.
            pub fn libelle(self) -> &'static str {
                match self {
                    $(Droit::$nom => $libelle,)+
                }
            }
        }
    };
}

droits! {
    /// Description des fichiers, paramètres généraux, structure, fournisseurs : ce qu'il faut pour afficher le logiciel.
    Ouvrir => "ouvrir le logiciel",

    // Articles, structure, réglages
    ArticlesLire => "consulter les articles",
    ArticlesGerer => "gérer les articles",
    /// Articles des établissements, seuils des magasins, dotations.
    LivretGerer => "gérer le livret, les seuils et les dotations",
    StructureGerer => "gérer les établissements, les services et les magasins",
    /// Dont le contrôle strict ou souple des stupéfiants.
    PuiRegler => "régler une PUI",
    ReglagesGerer => "changer les réglages",
    JournalLire => "consulter l'historique des fiches",

    // Stock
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

    // Achats
    PrixLire => "consulter les prix d'achat",
    TarifsGerer => "changer les tarifs",
    FournisseursGerer => "gérer les fournisseurs",
    CommandesLire => "consulter les commandes",
    CommandesPreparer => "préparer une commande",
    CommandesValider => "valider une commande",

    // Patients et facturation
    PatientsLire => "consulter les patients et leurs séjours",
    FacturationLire => "consulter les produits en sus",
    FacturationGerer => "compléter et envoyer à la facturation",

    // Référentiels officiels et catalogues
    ReferentielsLire => "consulter les référentiels",
    ReferentielsGerer => "mettre à jour les référentiels",
    /// Collecteur : envoyer les nouvelles versions.
    Collecter => "envoyer les nouvelles versions des référentiels",

    // Échanges avec les autres logiciels
    EchangesGerer => "gérer les échanges avec les autres logiciels",
    /// Dossier patient : envoyer un message HL7.
    EchangesRecevoir => "envoyer des messages du dossier patient",
    /// Logiciel relié par l'API FHIR, dans les limites de son jeton.
    FhirLire => "lire par l'API FHIR",
}

/// Les droits de quelqu'un.
#[derive(Clone, Copy, Debug)]
pub enum Droits {
    /// Poste local : tous, tant qu'il n'y a pas de comptes.
    Tous,
    /// Un programme (collecteur, dossier patient…) : ceux-là seulement.
    Seulement(&'static [Droit]),
}

impl Droits {
    pub fn comprend(&self, droit: Droit) -> bool {
        match self {
            Droits::Tous => true,
            Droits::Seulement(l) => l.contains(&droit),
        }
    }
}
