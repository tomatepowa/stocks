//! Ce qu'une personne ou un programme peut faire. Une opération exige un droit (`Contexte::base`), jamais un profil ; un fichier de
//! l'API générique déclare les siens dans `schema.rs`. Les profils sont des listes de ces droits, en base, désignés par leur nom :
//! renommer un droit demande une migration de `profil_droit`.

use std::collections::BTreeSet;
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
        /// En plus du droit du mouvement (réceptionner, délivrer…) : vérifié en base, sur chaque mouvement.
        StupefiantsManier => "recevoir, délivrer ou déplacer des stupéfiants",
        StupefiantsDetruire => "détruire des stupéfiants",
        /// Sous un contrôle souple, avec un motif : le mouvement reste marqué « hors règle ».
        PasserOutre => "passer outre une règle des stupéfiants",
    }
    "Achats" {
        PrixLire => "consulter les prix d'achat",
        TarifsGerer => "changer les tarifs",
        /// Sans tenir tous les tarifs : seulement celui de l'établissement qui commande, depuis la ligne de la commande.
        TarifsCommander => "reporter un prix de commande dans le tarif de son établissement",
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

/// Ce qu'ouvre un profil donné sur un périmètre : les listes de `portee()` (`001_schema.sql`, partie 5), que lisent les politiques de la base.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Portee {
    pub magasins: BTreeSet<i64>,
    pub etablissements: BTreeSet<i64>,
    pub entiers: BTreeSet<i64>,
    pub puis: BTreeSet<i64>,
    pub proprietaires: BTreeSet<i64>,
}

impl Portee {
    fn avec(&self, autre: &Portee, f: impl Fn(&BTreeSet<i64>, &BTreeSet<i64>) -> BTreeSet<i64>) -> Portee {
        Portee {
            magasins: f(&self.magasins, &autre.magasins),
            etablissements: f(&self.etablissements, &autre.etablissements),
            entiers: f(&self.entiers, &autre.entiers),
            puis: f(&self.puis, &autre.puis),
            proprietaires: f(&self.proprietaires, &autre.proprietaires),
        }
    }

    /// Les deux ensemble : le même droit donné sur deux périmètres.
    pub fn reunie(&self, autre: &Portee) -> Portee {
        self.avec(autre, |a, b| a | b)
    }

    /// Ce qui est dans les deux : une opération qui demande deux droits.
    pub fn commune(&self, autre: &Portee) -> Portee {
        self.avec(autre, |a, b| a & b)
    }

    pub fn comprend(&self, autre: &Portee) -> bool {
        self.commune(autre) == *autre
    }
}

/// Où l'on a un droit.
#[derive(Clone, Debug, PartialEq)]
pub enum Acces {
    Aucun,
    Partout,
    Limite(Portee),
}

/// Profil donné à un compte, tel que le lit la session ; `portee` absente : partout.
#[derive(Deserialize)]
pub struct Attribue {
    pub tous: bool,
    pub droits: Vec<String>,
    pub portee: Option<Portee>,
}

/// Les droits de quelqu'un.
#[derive(Clone, Debug)]
pub enum Droits {
    /// Profil « Tous les droits » : aussi ceux qu'on ajoutera.
    Tous,
    /// Un programme : ceux de son travail.
    Seulement(&'static [Droit]),
    /// Une personne : ceux de ses profils, et où.
    Reunis(Arc<[(Droit, Acces)]>),
}

impl Droits {
    /// D'après les profils ; un droit que le serveur ne connaît plus ne donne rien. Ce qui est commun à tout le groupe (articles, réglages,
    /// comptes…) ne se change qu'avec un profil donné partout.
    pub fn des_profils(profils: &[Attribue]) -> Droits {
        if profils.iter().any(|p| p.tous && p.portee.is_none()) {
            return Droits::Tous;
        }
        let acces = |d: Droit| {
            let siens = profils.iter().filter(|p| p.tous || p.droits.iter().any(|n| n == d.nom()));
            siens.fold(Acces::Aucun, |a, p| match (a, &p.portee) {
                (Acces::Partout, _) | (_, None) => Acces::Partout,
                (a, Some(_)) if d.du_groupe() => a,
                (Acces::Aucun, Some(q)) => Acces::Limite(q.clone()),
                (Acces::Limite(a), Some(q)) => Acces::Limite(a.reunie(q)),
            })
        };
        Droits::Reunis(Droit::tous().map(|d| (d, acces(d))).filter(|(_, a)| *a != Acces::Aucun).collect())
    }

    pub fn acces(&self, droit: Droit) -> Acces {
        let si = |oui: bool| if oui { Acces::Partout } else { Acces::Aucun };
        match self {
            Droits::Tous => Acces::Partout,
            Droits::Seulement(l) => si(l.contains(&droit)),
            Droits::Reunis(l) => l.iter().find(|(d, _)| *d == droit).map_or(Acces::Aucun, |(_, a)| a.clone()),
        }
    }

    pub fn comprend(&self, droit: Droit) -> bool {
        self.acces(droit) != Acces::Aucun
    }

    /// Où l'on a tous ces droits à la fois.
    pub fn ensemble(&self, droits: &[Droit]) -> Acces {
        droits.iter().fold(Acces::Partout, |a, d| match (a, self.acces(*d)) {
            (Acces::Aucun, _) | (_, Acces::Aucun) => Acces::Aucun,
            (Acces::Partout, b) => b,
            (a, Acces::Partout) => a,
            (Acces::Limite(a), Acces::Limite(b)) => Acces::Limite(a.commune(&b)),
        })
    }

    /// A-t-on `droit` partout où l'on a `base` ? Ce qui est commun à tout le groupe se lit sans regarder où.
    pub fn couvre(&self, droit: Droit, base: &Acces) -> bool {
        match (self.acces(droit), base) {
            (Acces::Aucun, _) => false,
            (Acces::Partout, _) => true,
            (Acces::Limite(_), _) if droit.lecture_commune() => true,
            (Acces::Limite(a), Acces::Limite(b)) => a.comprend(b),
            (Acces::Limite(_), _) => false,
        }
    }

    pub fn liste(&self) -> Vec<Droit> {
        Droit::tous().filter(|d| self.comprend(*d)).collect()
    }
}

impl Droit {
    /// Vérifiés par la base sur chaque mouvement (`exiger_droit`), qui connaît le produit et la règle.
    pub const SENSIBLES: &'static [Droit] = &[Droit::StupefiantsManier, Droit::StupefiantsDetruire, Droit::PasserOutre];

    /// Change ce qui est commun à tout le groupe : ne vaut que donné partout.
    pub fn du_groupe(self) -> bool {
        use Droit::*;
        matches!(self, ArticlesGerer | ReglagesGerer | FournisseursGerer | ReferentielsGerer | Collecter | EchangesGerer | EchangesRecevoir | FhirLire
            | ComptesGerer | ProfilsGerer)
    }

    /// Lit ce qui est commun à tout le groupe : donné sur un périmètre, il montre les mêmes articles.
    fn lecture_commune(self) -> bool {
        matches!(self, Droit::Ouvrir | Droit::ArticlesLire | Droit::ReferentielsLire)
    }

    pub fn tous() -> impl Iterator<Item = Droit> {
        Droit::PAR_DOMAINE.iter().flat_map(|(_, l)| l.iter().copied())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn portee(magasins: &[i64]) -> Option<Portee> {
        Some(Portee { magasins: magasins.iter().copied().collect(), ..Portee::default() })
    }

    fn profil(droits: &[Droit], portee: Option<Portee>) -> Attribue {
        Attribue { tous: false, droits: droits.iter().map(|d| d.nom().to_string()).collect(), portee }
    }

    #[test]
    fn perimetres() {
        use Droit::*;
        let d = Droits::des_profils(&[
            profil(&[StockLire, Delivrer, ArticlesGerer, ArticlesLire], portee(&[1, 2])),
            profil(&[StockLire, PatientsLire], portee(&[2, 3])),
            profil(&[ValeurLire], None),
        ]);
        let limite = |l: &[i64]| Acces::Limite(portee(l).unwrap());
        assert_eq!(d.acces(StockLire), limite(&[1, 2, 3]));
        assert_eq!(d.acces(ArticlesGerer), Acces::Aucun, "commun au groupe : seulement partout");
        assert_eq!(d.acces(ValeurLire), Acces::Partout);
        assert_eq!(d.ensemble(&[StockLire, ValeurLire, Delivrer]), limite(&[1, 2]));
        assert_eq!(d.ensemble(&[StockLire, Compter]), Acces::Aucun);
        // Les patients ne se lisent que dans une partie de ce qu'on voit du stock ; les articles, partout.
        assert!(!d.couvre(PatientsLire, &d.acces(StockLire)) && d.couvre(StockLire, &d.acces(PatientsLire)));
        assert!(d.couvre(ArticlesLire, &d.acces(StockLire)) && !d.couvre(StockLire, &Acces::Partout));
        let tous = Attribue { tous: true, droits: vec![], portee: portee(&[1]) };
        assert_eq!(Droits::des_profils(&[tous]).acces(Delivrer), limite(&[1]));
        assert!(matches!(Droits::des_profils(&[Attribue { tous: true, droits: vec![], portee: None }]), Droits::Tous));
    }
}
