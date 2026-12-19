//! Description des fichiers de base : sert à la fois à construire le SQL de l'API générique
//! (seules les tables et colonnes décrites ici sont accessibles) et à dessiner les pages.

use serde::Serialize;
use serde_json::Value;
use utoipa::openapi::schema::{AllOfBuilder, ArrayBuilder, ObjectBuilder, Type};
use utoipa::openapi::Ref as UtoipaRef;
use utoipa::ToSchema;

use crate::socle::Droit;

pub enum Genre {
    Texte,
    TexteLong,
    Entier,
    Decimal,
    Booleen,
    Date,
    /// Date et heure (lecture seule).
    Horodatage,
    Choix(&'static [(&'static str, &'static str)]),
    /// Clé étrangère vers une autre entité (par son nom).
    Ref(&'static str),
}

pub struct Champ {
    pub col: &'static str,
    pub libelle: &'static str,
    pub genre: Genre,
    pub requis: bool,
    /// Affiché en colonne dans la liste.
    pub liste: bool,
    pub aide: &'static str,
    /// Carte de la fiche où le champ s'affiche.
    pub section: &'static str,
    /// Champ affiché seulement quand un autre champ prend l'une de ces valeurs.
    pub quand: Option<(&'static str, &'static [&'static str])>,
    /// Pastille dans l'en-tête de la fiche : libellé court pour un booléen vrai ; pour une liste,
    /// « * » affiche la valeur choisie (sauf « aucune »).
    pub badge: &'static str,
    /// Lien vers le parent dans la structure (1 = premier choisi s'il est renseigné, puis 2…) ; 0 : aucun.
    pub parent: u8,
    /// Champ d'article qu'une source externe (centrale…) peut renseigner.
    pub externe: bool,
    /// Valeur calculée par la base (date, auteur, valorisation) : affichée, jamais envoyée.
    pub calcule: bool,
    /// Lien déduit (expression SQL, alias `t`) : ex. l'établissement d'un emplacement, par son magasin.
    /// Affiché en grisé, montré dans les listes, filtrable ; jamais saisi.
    pub derive: &'static str,
    /// Réglage local : vide, la valeur du même champ de l'article s'applique (affichée en indication).
    pub herite: bool,
}

const fn c(col: &'static str, libelle: &'static str, genre: Genre) -> Champ {
    Champ { col, libelle, genre, requis: false, liste: false, aide: "", section: "", quand: None, badge: "", parent: 0, externe: false, calcule: false, derive: "", herite: false }
}

impl Champ {
    const fn req(mut self) -> Self {
        self.requis = true;
        self
    }
    const fn l(mut self) -> Self {
        self.liste = true;
        self
    }
    const fn aide(mut self, aide: &'static str) -> Self {
        self.aide = aide;
        self
    }
    const fn s(mut self, section: &'static str) -> Self {
        self.section = section;
        self
    }
    const fn quand(mut self, col: &'static str, valeurs: &'static [&'static str]) -> Self {
        self.quand = Some((col, valeurs));
        self
    }
    const fn badge(mut self, badge: &'static str) -> Self {
        self.badge = badge;
        self
    }
    const fn p(mut self, rang: u8) -> Self {
        self.parent = rang;
        self
    }
    const fn x(mut self) -> Self {
        self.externe = true;
        self
    }
    const fn calc(mut self) -> Self {
        self.calcule = true;
        self
    }
    const fn h(mut self) -> Self {
        self.herite = true;
        self
    }
    const fn derive(mut self, sql: &'static str) -> Self {
        self.derive = sql;
        self.calcule = true;
        self
    }
}

pub struct Entite {
    pub nom: &'static str,
    pub table: &'static str,
    pub libelle: &'static str,
    pub pluriel: &'static str,
    pub groupe: &'static str,
    /// Droit de lire ces fiches, seules ou dans une liste, et leur étiquette dans les autres.
    pub lecture: Droit,
    pub ecriture: Ecriture,
    /// Expression SQL (alias `t`) qui nomme une ligne dans les listes et les menus.
    pub etiquette: &'static str,
    pub champs: &'static [Champ],
}

/// Qui écrit dans un fichier par l'API générique.
pub enum Ecriture {
    /// Personne : calculé par la base, ou reçu d'un autre logiciel.
    Calcule,
    /// Mouvements : le droit dépend du type (`reception::droit_du_mouvement`). On en saisit, on ne les modifie ni ne les supprime.
    ParType,
    /// Qui a ce droit crée, modifie et supprime.
    Saisie(Droit),
}

use Ecriture::*;
use Genre::*;

const CODE_AUTO: &str = "Attribué par le compteur à la création (Paramètres › Compteurs de codes) ; ne se modifie jamais.";
const NATURES: &[(&str, &str)] =
    &[("medicament", "Médicament"), ("dm", "Dispositif médical"), ("dmi", "DMI"), ("economat", "Économat")];
const COULEURS: &[(&str, &str)] = &[("bleu", "Bleu"), ("cyan", "Bleu-vert"), ("vert", "Vert"), ("violet", "Violet"),
    ("rose", "Framboise"), ("ocre", "Ocre"), ("brun", "Brun"), ("ardoise", "Ardoise")];
const TRAC: &[(&str, &str)] =
    &[("obligatoire", "Obligatoire"), ("facultatif", "Facultatif"), ("sans_objet", "Sans objet")];
/// Niveaux de conditionnement (GS1 : unité consommateur, colis, palette).
const NIVEAUX: &[(&str, &str)] = &[("1", "Niveau 1"), ("2", "Niveau 2"), ("3", "Niveau 3")];
/// Statut d'une identité : table HL7 0445 de l'extension française d'IHE PAM.
const IDENTITES: &[(&str, &str)] = &[("VALI", "Validée"), ("PROV", "Provisoire"), ("VIDE", "Non encore qualifiée"), ("DOUB", "Doublon ou esclave"), ("DESA", "Désactivée"), ("DPOT", "Doublon potentiel"), ("DOUA", "Doublon avéré"), ("COLP", "Collision potentielle"), ("COLV", "Collision validée"), ("FILI", "Filiation"), ("CACH", "Cachée"), ("ANOM", "Anonyme"), ("IDVER", "Vérifiée par le patient"), ("RECD", "Reçue d'un autre domaine"), ("IDRA", "Rapprochée dans un autre domaine"), ("USUR", "Usurpation"), ("HOMD", "Homonyme détecté"), ("HOMA", "Homonyme avéré"), ("INVA", "Invalidée")];
const OUI_NON: &[(&str, &str)] = &[("true", "Oui"), ("false", "Non")];
const ACTIVITES: &[(&str, &str)] =
    &[("MCO", "MCO"), ("SMR", "SMR"), ("HAD", "HAD"), ("PSY", "Psychiatrie"), ("autre", "Autre")];
/// Régime du stock : à qui il appartient.
const REGIMES: &[(&str, &str)] = &[("propre", "Achat (stock propre)"), ("depot", "Dépôt du fournisseur"), ("pret", "Prêt du fournisseur")];
const REGIME_AIDE: &str = "Achat : stock de l'établissement, valorisé au PUMP. Dépôt (dépôt-vente) : appartient au fournisseur, non valorisé, acheté à la pose au tarif du fournisseur. Prêt (kit, ancillaire) : reçu à l'avance pour une intervention, ou saisi à la pose ; acheté seulement s'il est posé, sinon rendu.";
/// Où en est un produit par rapport à sa convention de dépôt.
const ETATS_DEPOT: &[(&str, &str)] = &[("a_completer", "À compléter"), ("en_exces", "En excès"), ("conforme", "Conforme"),
    ("en_armoire", "En armoire"), ("hors_convention", "Sans convention"), ("achat", "Acheté")];
const ORDRES_SORTIE: &[(&str, &str)] = &[("achat", "L'achat d'abord"), ("depot", "Le dépôt d'abord")];
const PROP_AIDE: &str = "Établissement à qui appartient la marchandise : celui du magasin, ou un établissement desservi par la même PUI (PUI centrale), ou partagé.";
// Groupes de natures résolus par la page d'après le réglage de chaque type de produit.
const MED: &[&str] = &["@medicament"];
const DM: &[&str] = &["@dm"];
const SANTE: &[&str] = &["@pharmacie"];
const ECO: &[&str] = &["@economat"];

pub static ENTITES: &[Entite] = &[
    Entite {
        nom: "referentiel",
        table: "referentiel",
        libelle: "Référentiel articles",
        pluriel: "Référentiels articles",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::StructureGerer),
        etiquette: "t.code || ' – ' || t.libelle",
        champs: &[
            c("code", "Code", Texte).l().aide(CODE_AUTO),
            c("libelle", "Libellé", Texte).req().l(),
            c("abrege", "Abrégé", Texte).l().aide("Libellé court affiché à côté des articles et des familles (ex. : DMI-PIN), et à côté du code du référentiel."),
            c("nature_principale", "Type de produit", Choix(NATURES)).l().aide("Type le plus fréquent de ses articles (à défaut, de son utilisation par les établissements) : donne sa couleur au référentiel.")
                .derive("coalesce((select a.nature from article a where a.referentiel_id = t.id group by 1 order by count(*) desc, 1 limit 1), \
                    (select er.nature from etablissement_referentiel er where er.referentiel_id = t.id group by 1 order by count(*) desc, 1 limit 1))"),
            c("pui_gestionnaire_id", "PUI gestionnaire", Ref("pui")).l().aide("PUI qui valide les mises à jour (listes officielles, centrales). Vide pour l'économat."),
            c("actif", "Actif", Booleen).l(),
            c("utilise_par", "Utilisé par", Texte).l().aide("Établissements qui utilisent ce référentiel, et pour quels types de produits. Se règle dans la section « Utilisation par les établissements », plus bas.")
                .derive("(select string_agg(x.type || ' : ' || x.sites, ' · ' order by x.type) from ( \
                    select coalesce(n.libelle, er.nature) as type, \
                           string_agg(coalesce(e.nom_usuel, e.raison_sociale), ', ' order by coalesce(e.nom_usuel, e.raison_sociale)) as sites \
                      from etablissement_referentiel er \
                      join etablissement e on e.id = er.etablissement_id \
                      left join nature n on n.code = er.nature \
                     where er.referentiel_id = t.id \
                     group by 1) x)"),
        ],
    },
    Entite {
        nom: "pui",
        table: "pui",
        libelle: "PUI",
        pluriel: "PUI",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::PuiRegler),
        etiquette: "t.code || ' – ' || t.libelle",
        champs: &[
            c("code", "Code", Texte).l().aide(CODE_AUTO),
            c("libelle", "Libellé", Texte).req().l(),
            c("pharmacien_gerant", "Pharmacien gérant", Texte).l(),
            c("etablissement_siege_id", "Établissement siège", Ref("etablissement")).l().p(1).aide("Établissement titulaire de l'autorisation, où la PUI est implantée ; il doit être desservi par la PUI."),
            c("controle_stupefiants", "Contrôle des stupéfiants", Choix(&[("strict", "Strict : écart refusé"), ("souple", "Souple : écart accepté avec un motif, marqué « hors règle »")])).req().l().badge("*").aide("Réglé par le pharmacien gérant (Administration de la PUI)."),
            c("cadre", "Cadre", Choix(&[("propre", "PUI de l'établissement"), ("multi_sites", "Multi-sites (même entité juridique)"), ("convention", "Desserte d'autres entités par convention"), ("gcs", "PUI de GCS")])).req().l().badge("*"),
            c("actif", "Actif", Booleen).l(),
        ],
    },
    Entite {
        nom: "entite_juridique",
        table: "entite_juridique",
        libelle: "Entité juridique",
        pluriel: "Entités juridiques",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::StructureGerer),
        etiquette: "t.code || ' – ' || t.raison_sociale",
        champs: &[
            c("code", "Code", Texte).l().aide(CODE_AUTO),
            c("raison_sociale", "Raison sociale", Texte).req().l(),
            c("finess_ej", "FINESS juridique", Texte).l(),
            c("siren", "SIREN", Texte).l(),
            c("code_societe_compta", "Code société (comptabilité)", Texte).l().aide("Code de la société dans Sage X3 ou Sage 100."),
            c("actif", "Actif", Booleen),
        ],
    },
    Entite {
        nom: "compte_entite",
        table: "compte_entite",
        libelle: "Compte transcodé",
        pluriel: "Comptes transcodés",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::StructureGerer),
        etiquette: "(select e.code from entite_juridique e where e.id = t.entite_juridique_id) || ' : ' || t.compte_groupe || ' → ' || t.compte_local",
        champs: &[
            c("entite_juridique_id", "Entité juridique", Ref("entite_juridique")).req().l().p(1),
            c("compte_groupe", "Compte du groupe", Texte).req().l().aide("Compte porté par les articles ou leurs familles, commun à tout le groupe."),
            c("compte_local", "Compte de l'entité", Texte).req().l().aide("Compte qui le remplace dans la comptabilité de cette entité juridique (plan comptable différent). Sans transcodage, le compte du groupe vaut tel quel."),
        ],
    },
    Entite {
        nom: "etablissement",
        table: "etablissement",
        libelle: "Établissement",
        pluriel: "Établissements",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::StructureGerer),
        etiquette: "t.code || ' – ' || coalesce(t.nom_usuel, t.raison_sociale)",
        champs: &[
            c("entite_juridique_id", "Entité juridique", Ref("entite_juridique")).req().l().s("Identité › Identification").p(1),
            c("code", "Code", Texte).l().aide(CODE_AUTO).s("Identité › Identification"),
            c("raison_sociale", "Raison sociale", Texte).req().l().s("Identité › Identification"),
            c("nom_usuel", "Nom usuel", Texte).s("Identité › Identification"),
            c("actif", "Actif", Booleen).s("Identité › Identification"),
            c("siret", "SIRET", Texte).s("Identité › Identifiants"),
            c("finess_geographique", "FINESS géographique", Texte).l().s("Identité › Identifiants"),
            c("finess_pmsi", "FINESS PMSI (ePMSI)", Texte).s("Identité › Identifiants"),
            c("secteur_financement", "Secteur de financement", Choix(&[("ex_oqn", "Privé (ex-OQN)"), ("ex_dg", "Public / ESPIC (ex-DG)")])).req().s("Identité › Identifiants").badge("*"),
            c("pui_id", "PUI", Ref("pui")).l().s("Implantation › Organisation").aide("Même PUI pour plusieurs établissements : mode PUI centrale."),
            c("adresse", "Adresse", Texte).s("Implantation › Adresse"),
            c("code_postal", "Code postal", Texte).s("Implantation › Adresse"),
            c("commune", "Commune", Texte).l().s("Implantation › Adresse"),
        ],
    },
    Entite {
        nom: "etablissement_referentiel",
        table: "etablissement_referentiel",
        libelle: "Utilisation par un établissement",
        pluriel: "Utilisation par les établissements",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::StructureGerer),
        etiquette: "(select e.code from etablissement e where e.id = t.etablissement_id) || ' / ' || t.nature \
                    || ' : ' || (select r.code || ' – ' || r.libelle from referentiel r where r.id = t.referentiel_id)",
        champs: &[
            c("etablissement_id", "Établissement", Ref("etablissement")).req().l().p(1),
            c("nature", "Nature d'article", Choix(NATURES)).req().l(),
            c("referentiel_id", "Référentiel", Ref("referentiel")).req().l(),
        ],
    },
    Entite {
        nom: "pole",
        table: "pole",
        libelle: "Pôle",
        pluriel: "Pôles",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::StructureGerer),
        etiquette: "t.code || ' – ' || t.libelle",
        champs: &[
            c("etablissement_id", "Établissement", Ref("etablissement")).req().l().p(1),
            c("code", "Code", Texte).l().aide(CODE_AUTO),
            c("libelle", "Libellé", Texte).req().l(),
            c("actif", "Actif", Booleen),
        ],
    },
    Entite {
        nom: "service",
        table: "service",
        libelle: "Service",
        pluriel: "Services",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::StructureGerer),
        etiquette: "t.code || ' – ' || t.libelle",
        champs: &[
            c("etablissement_id", "Établissement", Ref("etablissement")).req().l().p(2),
            c("pole_id", "Pôle", Ref("pole")).l().aide("Facultatif.").p(1),
            c("code", "Code", Texte).l().aide(CODE_AUTO),
            c("libelle", "Libellé", Texte).req().l(),
            c("type", "Type", Choix(&[("soins", "Soins"), ("medico_technique", "Médico-technique"), ("logistique", "Logistique"), ("administratif", "Administratif")])).req().l().badge("*"),
            c("actif", "Actif", Booleen),
        ],
    },
    Entite {
        nom: "uf",
        table: "uf",
        libelle: "Unité fonctionnelle",
        pluriel: "Unités fonctionnelles",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::StructureGerer),
        etiquette: "t.code || ' – ' || t.libelle",
        champs: &[
            c("etablissement_id", "Établissement", Ref("etablissement")).req().l().s("Rattachement"),
            c("service_id", "Service", Ref("service")).req().l().s("Rattachement").p(1),
            c("pole_id", "Pôle", Ref("pole")).s("Rattachement").derive("(select s.pole_id from service s where s.id = t.service_id)"),
            c("code", "Code UF", Texte).l().aide(CODE_AUTO).s("Identification"),
            c("libelle", "Libellé", Texte).req().l().s("Identification"),
            c("activite", "Activité", Choix(ACTIVITES)).req().l().s("Identification").badge("*"),
            c("actif", "Actif", Booleen).s("Identification"),
            c("code_um", "Code UM (PMSI)", Texte).s("PMSI et analytique"),
            c("centre_cout", "Section analytique", Texte).l().s("PMSI et analytique"),
            c("date_debut", "Ouverte le", Date).s("PMSI et analytique"),
            c("date_fin", "Fermée le", Date).s("PMSI et analytique"),
        ],
    },
    Entite {
        nom: "magasin",
        table: "magasin",
        libelle: "Magasin",
        pluriel: "Magasins",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::StructureGerer),
        etiquette: "t.code || ' – ' || t.libelle",
        champs: &[
            c("etablissement_id", "Établissement", Ref("etablissement")).req().l().p(1),
            c("code", "Code", Texte).l().aide(CODE_AUTO),
            c("libelle", "Libellé", Texte).req().l(),
            c("role", "Rôle", Choix(&[])).req().l().badge("*").aide("Réserve de pharmacie, dépôt, armoire de service, magasin d'économat… Le rôle dit le type du magasin. Les rôles se règlent dans le menu « Réglages », « Rôles des magasins ». Frigo, coffre et réserve des DMI sont des emplacements spéciaux du magasin, pas des magasins."),
            c("type", "Type", Choix(&[("pui", "Pharmacie (PUI)"), ("economat", "Économat"), ("service", "Armoire de service")])).calc().aide("Déduit du rôle."),
            c("uf_id", "UF desservie", Ref("uf")).l().quand("type", &["service"]),
            c("approvisionnement", "Approvisionné par", Choix(&[("fournisseurs", "Les fournisseurs"), ("magasin", "Un autre magasin"), ("les_deux", "Un autre magasin et les fournisseurs")])).l().quand("recoit", &["oui"]).aide("Les fournisseurs : magasin en tête de chaîne, qui reçoit les commandes. Un autre magasin : réapprovisionné par son magasin amont. Les deux : approvisionnement hybride, il reçoit aussi directement des fournisseurs. Un magasin de service a toujours un magasin amont ; il reçoit aussi des fournisseurs si son rôle le permet (arsenal) : dispositifs médicaux seulement, en achat, en dépôt ou en prêt."),
            c("magasin_source_id", "Magasin amont", Ref("magasin")).l().quand("approvisionnement", &["magasin", "les_deux"]).aide("Magasin qui le réapprovisionne : de la même PUI (même d'un autre site), ou l'économat de l'établissement."),
            c("speciaux", "Emplacements spéciaux", Texte).l().derive("(select string_agg(distinct te.libelle, ', ') from emplacement e join type_emplacement te on te.code = e.type where e.magasin_id = t.id and e.actif)").aide("Frigo, coffre des stupéfiants, réserve des DMI… : emplacements du magasin dont le type guide le rangement."),
            c("livraison_commandes", "Commandes livrées", Choix(&[("ici", "Ici, dans ce magasin"), ("pharmacie", "À la pharmacie qui le remplit")])).quand("commande", &["oui"]).aide("Pour un magasin de service qui commande aux fournisseurs (arsenal) : proposé d'office sur ses commandes, où il se change. Livré à la pharmacie, le colis y est reçu, puis transféré ici."),
            c("pui_id", "PUI responsable", Ref("pui")).l().quand("type", &["pui", "service"]).aide("Vide : PUI de l'établissement."),
            c("par_defaut", "Magasin par défaut du site", Booleen).quand("type", &["pui", "economat"]).aide("Proposé d'office quand on transfère vers cet établissement. Un seul par site pour la pharmacie, un seul pour l'économat : en désigner un retire l'ancien. Aucun : le magasin livré par les fournisseurs."),
            c("actif", "Actif", Booleen),
        ],
    },
    Entite {
        nom: "emplacement",
        table: "emplacement",
        libelle: "Emplacement",
        pluriel: "Emplacements",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::StructureGerer),
        etiquette: "t.code || coalesce(' – ' || t.libelle, '') || ' · ' || (select m.code from magasin m where m.id = t.magasin_id)",
        champs: &[
            c("magasin_id", "Magasin", Ref("magasin")).req().l().p(1),
            c("etablissement_id", "Établissement", Ref("etablissement")).l().derive("(select m.etablissement_id from magasin m where m.id = t.magasin_id)"),
            c("pui_id", "PUI", Ref("pui")).derive("(select m.pui_id from magasin m where m.id = t.magasin_id)"),
            c("code", "Code", Texte).l().aide(CODE_AUTO),
            c("libelle", "Libellé", Texte).l(),
            c("type", "Emplacement spécial", Choix(&[])).l().badge("*").aide("Frigo, congélateur, coffre des stupéfiants, réserve des DMI… Vide : emplacement ordinaire. Les types se règlent dans le menu « Réglages », « Types d'emplacement » : un stupéfiant n'entre que dans un emplacement sécurisé (coffre), un produit réfrigéré est proposé au frigo."),
            c("actif", "Actif", Booleen),
        ],
    },
    Entite {
        nom: "code_barre",
        table: "code_barre",
        libelle: "Code-barres",
        pluriel: "Codes-barres",
        groupe: "Articles",
        lecture: Droit::ArticlesLire,
        ecriture: Saisie(Droit::ArticlesGerer),
        etiquette: "t.valeur || ' · ' || (select a.code from article a where a.id = t.article_id)",
        champs: &[
            c("article_id", "Article", Ref("article")).l().p(2).aide("Déduit du produit."),
            c("reference_id", "Produit", Ref("reference")).l().p(1).aide("Produit qui porte ce code. Vide à la création : celui du conditionnement, sinon le produit retenu de l'article."),
            c("valeur", "Code-barres", Texte).req().l().aide("GTIN ou EAN (clé de contrôle vérifiée), IUD-ID (identifiant du modèle de dispositif) ou autre code lu par la douchette. Unique dans le référentiel de l'article ; le même code peut exister dans un autre référentiel."),
            c("type", "Type", Choix(&[("gtin", "GTIN / EAN"), ("iud_id", "IUD-ID (dispositif)"), ("autre", "Autre code")])).req().l().badge("*"),
            c("conditionnement_id", "Conditionnement", Ref("conditionnement")).l().aide("Niveau de conditionnement du produit qui porte ce code (GS1 : un GTIN par niveau) : un scan compte son contenu (ex. : 30 pour une boîte de 30). Vide : le code est sur l'unité de stock, un scan compte 1. Tapez « boîte de 30 » s'il n'est pas proposé."),
            c("origine", "Origine", Choix(&[("saisie", "Saisi ou vérifié"), ("bdpm", "Déduit de la BDPM")])).l().calc().aide("Le CIP d'un produit est le code de sa boîte : il y est posé d'après la présentation officielle (BDPM), qui donne aussi le contenu de la boîte ; il devient « saisi » dès qu'on change de conditionnement."),
            c("actif", "Actif", Booleen).l(),
        ],
    },
    Entite {
        nom: "conditionnement",
        table: "conditionnement",
        libelle: "Conditionnement",
        pluriel: "Conditionnements",
        groupe: "Articles",
        lecture: Droit::ArticlesLire,
        ecriture: Saisie(Droit::ArticlesGerer),
        etiquette: "'N' || t.niveau || ' · ' || t.libelle || coalesce(' · ' || (select coalesce(r.laboratoire, r.designation) from reference r where r.id = t.reference_id), '')",
        champs: &[
            c("article_id", "Article", Ref("article")).l().p(2).aide("Déduit du produit."),
            c("reference_id", "Produit", Ref("reference")).l().p(1).aide("Produit dont c'est un niveau de conditionnement (celui de la BDPM pour un CIP). Vide à la création : le produit retenu de l'article."),
            c("niveau", "Niveau", Choix(NIVEAUX)).l().aide("Place dans l'emboîtement de ce produit : le niveau 1 contient des unités de stock, chaque niveau contient celui du dessous. Propre au produit, pas à la forme : une boîte est le niveau 1 de gélules en vrac, le niveau 2 d'une poudre en sachets (sachet de 5 g, boîte de 10 sachets). Un produit a au plus un conditionnement par niveau. Vide à la création : le niveau habituel de la forme ; un conditionnement plus petit posé à une place prise glisse dessous. Déplacé, il garde ce qu'il contient en unités de stock."),
            c("forme_id", "Forme", Ref("forme_conditionnement")).req().aide("Boîte, carton, sachet, palette… Elle ne fixe pas le niveau : elle le propose seulement (niveau habituel de la forme)."),
            c("nombre", "Contient", Decimal).req().aide("Combien du niveau du dessous (carton de 10 boîtes, boîte de 10 sachets), ou d'unités de stock au niveau 1 (boîte de 14 gélules). Modifiable : commandes et mouvements gardent le contenu qu'ils ont utilisé."),
            c("contenu_id", "Contient des", Ref("conditionnement")).calc().aide("Le niveau du dessous du même produit (vide : l'unité de stock)."),
            c("libelle", "Libellé", Texte).l().calc().aide("Composé à partir de la forme, du nombre et du niveau du dessous."),
            c("quantite", "Unités de stock contenues", Decimal).l().calc().aide("Nombre total d'unités de stock (carton de 5 boîtes de 10 compresses : 50)."),
            c("unite_stock", "Unité de stock", Texte).calc().derive("(select a.unite_stock from article a where a.id = t.article_id)"),
            c("actif", "Actif", Booleen).l().aide("Décochez un conditionnement qui n'a plus cours (le fournisseur est passé de la boîte de 10 à la boîte de 20) : gardé pour l'historique, il n'est plus proposé et libère son niveau ; les niveaux du dessus contiennent alors celui d'en dessous. Réactivé, il reprend sa place si elle est libre. Jamais commandé ni mouvementé, il peut aussi se supprimer."),
        ],
    },
    Entite {
        nom: "magasin_partage",
        table: "magasin_partage",
        libelle: "Partage de magasin",
        pluriel: "Magasins partagés",
        groupe: "Structure",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::StructureGerer),
        etiquette: "(select m.code from magasin m where m.id = t.magasin_id) || ' partagé avec ' \
                    || (select e.code || ' – ' || coalesce(e.nom_usuel, e.raison_sociale) from etablissement e where e.id = t.etablissement_id)",
        champs: &[
            c("magasin_id", "Magasin", Ref("magasin")).req().l().p(1),
            c("etablissement_id", "Partagé avec", Ref("etablissement")).req().l().aide("Établissement qui peut garder son propre stock dans ce magasin (un magasin de PUI centrale garde d'office le stock des établissements qu'elle dessert)."),
            c("motif", "Motif", Texte).l(),
        ],
    },
    Entite {
        nom: "famille",
        table: "famille",
        libelle: "Famille",
        pluriel: "Familles",
        groupe: "Articles",
        lecture: Droit::ArticlesLire,
        ecriture: Saisie(Droit::ArticlesGerer),
        etiquette: "t.code || ' – ' || t.libelle || coalesce(' · ' || (select coalesce(r.abrege, r.code) from referentiel r where r.id = t.referentiel_id), ' · commune')",
        champs: &[
            c("referentiel_id", "Référentiel", Ref("referentiel")).l().p(1).aide("Vide : famille commune à tous les référentiels du groupe."),
            c("code", "Code", Texte).l().aide(CODE_AUTO),
            c("libelle", "Libellé", Texte).req().l(),
            c("nature", "Nature", Choix(NATURES)).req().l().badge("*"),
            c("compte_comptable", "Compte comptable", Texte).l().aide("Compte de charge repris par l'export comptable."),
            c("actif", "Actif", Booleen),
        ],
    },
    Entite {
        nom: "article",
        table: "article",
        libelle: "Article",
        pluriel: "Articles",
        groupe: "Articles",
        lecture: Droit::ArticlesLire,
        ecriture: Saisie(Droit::ArticlesGerer),
        etiquette: "t.code || ' – ' || t.designation || ' · ' || (select coalesce(r.abrege, r.code) from referentiel r where r.id = t.referentiel_id)",
        champs: &[
            c("referentiel_id", "Référentiel", Ref("referentiel")).req().l().s("Identité").p(2),
            c("code", "Code", Texte).l().aide(CODE_AUTO).s("Identité"),
            c("designation", "Désignation", Texte).req().l().s("Identité").x(),
            c("nature", "Nature", Choix(NATURES)).req().l().s("Identité").badge("*"),
            c("famille_id", "Famille", Ref("famille")).l().s("Identité").p(1),
            c("statut", "Statut", Choix(&[])).req().s("Identité").aide("Ce qu'on peut encore en faire : le commander, le réceptionner, le délivrer (« Réglages », Statuts des articles)."),
            c("remplace_par_id", "Remplacé par", Ref("article")).s("Identité").aide("Article à commander et à délivrer à la place, rappelé quand celui-ci est refusé."),
            c("actif", "Actif", Booleen).s("Identité").calc(),

            c("dci", "DCI", Texte).l().s("Produit › Médicament").quand("nature", MED).x(),
            c("dosage", "Dosage", Texte).s("Produit › Médicament").quand("nature", MED).x(),
            c("forme", "Forme", Texte).s("Produit › Médicament").quand("nature", MED).x(),
            c("voie_administration", "Voie d'administration", Texte).s("Produit › Médicament").quand("nature", MED).x(),
            c("code_atc", "Code ATC", Texte).s("Produit › Médicament").quand("nature", MED).x(),
            c("prescription_restreinte", "Prescription restreinte", Choix(&[("aucune", "Aucune"), ("reserve_hospitaliere", "Réserve hospitalière"), ("prescription_hospitaliere", "Prescription hospitalière"), ("prescription_initiale_hospitaliere", "Prescription initiale hospitalière"), ("prescription_reservee_specialistes", "Prescription réservée à des spécialistes"), ("surveillance_particuliere", "Surveillance particulière")])).s("Produit › Médicament").quand("nature", MED).badge("*").x(),

            c("classe_dm", "Classe du DM", Choix(&[("I", "I"), ("Is", "I stérile"), ("Im", "I avec mesurage"), ("IIa", "IIa"), ("IIb", "IIb"), ("III", "III")])).s("Produit › Dispositif médical").quand("nature", DM).x(),
            c("sterile", "Stérile", Booleen).s("Produit › Dispositif médical").quand("nature", DM).x(),
            c("usage_unique", "Usage unique", Booleen).s("Produit › Dispositif médical").quand("nature", DM).x(),

            c("references", "Produits", Texte).l().s("Identité").derive("(select string_agg(coalesce(r.laboratoire, r.designation, r.code), ' · ' order by r.rang, r.id) from reference r where r.article_id = t.id and r.actif)").aide("Produits précis (laboratoire, CIP, UCD, LPP, GTIN) rangés sous cet article : section « Produits et prix » de la fiche."),
            c("references_multiples", "Plusieurs produits", Choix(OUI_NON)).s("Identité").aide("Plusieurs produits interchangeables (laboratoires, fabricants) partagent-ils le stock de cet article ? Vide : réglage du type de produit (les DMI n'en ont qu'un)."),

            c("liste", "Classement", Choix(&[("aucune", "Aucun"), ("liste_I", "Liste I"), ("liste_II", "Liste II"), ("stupefiant", "Stupéfiant"), ("assimile_stupefiant", "Assimilé stupéfiant")])).req().l().s("Sécurité et conservation").quand("nature", MED).badge("*").x(),
            c("a_risque", "À risque (liste de la PUI)", Booleen).l().s("Sécurité et conservation").quand("nature", MED).badge("À risque"),
            c("derive_sang", "Médicament dérivé du sang", Booleen).s("Sécurité et conservation").quand("nature", MED).badge("MDS").aide("Impose le lot obligatoire à la réception et à la sortie.").x(),
            c("cytotoxique", "Cytotoxique", Booleen).s("Sécurité et conservation").quand("nature", MED).badge("Cytotoxique").x(),
            c("conservation", "Conservation", Choix(&[("ambiante", "Température ambiante"), ("refrigere", "Réfrigéré (2 à 8 °C)"), ("congele", "Congelé")])).req().s("Sécurité et conservation").quand("nature", SANTE).x(),
            c("photosensible", "Craint la lumière", Booleen).s("Sécurité et conservation").quand("nature", MED).x(),
            c("produit_dangereux", "Produit dangereux", Booleen).l().s("Sécurité et conservation").quand("nature", ECO).badge("Dangereux").x().aide("Produit chimique de l'économat (détergent, solvant…) : notion distincte du médicament « à risque ». Coché d'office avec un pictogramme ou une FDS."),
            c("pictogrammes", "Pictogrammes de danger", Texte).s("Sécurité et conservation").quand("nature", ECO).x().aide("Pictogrammes CLP, ex. « SGH05, SGH07 » : 01 explosif, 02 inflammable, 03 comburant, 04 gaz sous pression, 05 corrosif, 06 toxique, 07 nocif ou irritant, 08 danger pour la santé, 09 dangereux pour l'environnement."),
            c("fds", "Fiche de données de sécurité", Texte).s("Sécurité et conservation").quand("nature", ECO).x().aide("Lien vers la FDS du fournisseur (adresse web ou chemin du fichier)."),

            c("unite_stock", "Unité de stock", Texte).s("Logistique › Unités").x().aide("Unité dans laquelle se comptent le stock, le PUMP, les cessions et le registre, commune à tous ses produits. Vide à la création : celle du type, puis celle de la présentation BDPM du premier produit avec un CIP. Ne change plus après le premier mouvement."),
            c("conditionnement_achat_id", "Conditionnement d'achat", Ref("conditionnement")).s("Logistique › Unités").derive("conditionnement_defaut(t.id, null, null, false)").aide("La boîte du prix principal : on la change sur le prix du fournisseur."),
            c("niveau_delivrance", "Délivré aux services", Choix(NIVEAUX)).s("Logistique › Unités").aide("Niveau proposé par défaut pour les sorties vers les UF, pris chez chaque produit (niveau 1 : sa boîte de gélules, ou son sachet de poudre). Vide : à l'unité de stock."),
            c("conditionnement_delivrance_id", "Conditionnement de délivrance", Ref("conditionnement")).s("Logistique › Unités").derive("conditionnement_defaut(t.id, null, null, true)").aide("Le niveau délivré, chez le produit retenu."),

            c("lot_entree", "Lot à la réception", Choix(TRAC)).req().s("Logistique › Traçabilité"),
            c("lot_sortie", "Lot à la sortie", Choix(TRAC)).req().s("Logistique › Traçabilité"),
            c("serie_entree", "N° de série à la réception", Choix(TRAC)).req().s("Logistique › Traçabilité"),
            c("serie_sortie", "N° de série à la sortie", Choix(TRAC)).req().s("Logistique › Traçabilité"),
            c("peremption_entree", "Péremption à la réception", Choix(TRAC)).req().s("Logistique › Traçabilité"),
            c("peremption_sortie", "Péremption à la sortie", Choix(TRAC)).req().s("Logistique › Traçabilité"),

            c("compte_comptable", "Compte comptable", Texte).s("Comptabilité et notes").aide("Vide : compte de la famille. Une entité juridique au plan comptable différent le transcode (fiche de l'entité juridique)."),
            c("observations", "Observations", TexteLong).s("Comptabilité et notes"),
        ],
    },
    Entite {
        nom: "reference",
        table: "reference",
        libelle: "Produit",
        pluriel: "Produits",
        groupe: "Articles",
        lecture: Droit::ArticlesLire,
        ecriture: Saisie(Droit::ArticlesGerer),
        etiquette: "t.code || ' – ' || coalesce(t.designation, (select a.designation from article a where a.id = t.article_id)) || coalesce(' · ' || t.laboratoire, '')",
        champs: &[
            c("article_id", "Article", Ref("article")).req().l().s("Produit").p(1).aide("Article dont ce produit partage le stock, les seuils et le PUMP. Un produit n'appartient qu'à un article."),
            c("code", "Code", Texte).l().aide(CODE_AUTO).s("Produit"),
            c("designation", "Désignation", Texte).l().s("Produit").aide("Nom commercial du produit. Vide : repris du CIP ou de l'UCD, sinon celui de l'article."),
            c("laboratoire", "Laboratoire ou fabricant", Texte).l().s("Produit").aide("Titulaire de l'AMM ou fabricant. Vide : repris du CIP ou de l'UCD."),
            c("reference_fabricant", "Référence fabricant", Texte).l().s("Produit").aide("Référence du catalogue du fabricant (dispositifs)."),
            c("rang", "Rang (1 = retenu)", Entier).l().s("Produit").aide("1 : le produit retenu (marché en cours), proposée par défaut pour les prix, les commandes et les réceptions. Vide à la création : 1 pour le premier, 2 ensuite."),
            c("actif", "Actif", Booleen).s("Produit"),
            c("unite_stock", "Unité de stock", Texte).s("Produit").derive("(select a.unite_stock from article a where a.id = t.article_id)"),

            c("cip13", "Code CIP 13", Texte).l().s("Codes officiels").quand("nature", MED).aide("Clé de contrôle vérifiée ; unique dans le référentiel. Complète la désignation, le laboratoire, l'UCD et la boîte (BDPM)."),
            c("cip7", "Code CIP 7", Texte).s("Codes officiels").quand("nature", MED),
            c("ucd13", "Code UCD 13", Texte).l().s("Codes officiels").quand("nature", MED),
            c("ucd7", "Code UCD 7", Texte).s("Codes officiels").quand("nature", MED),
            c("lpp", "Code LPP", Texte).l().s("Codes officiels").quand("nature", DM),
            c("cis", "Spécialité (CIS)", Texte).calc().s("Codes officiels").quand("nature", MED).aide("Code de la spécialité dans la BDPM, déduit du CIP : sert à reconnaître les produits équivalents (groupe générique, composition)."),
            c("observations", "Observations", TexteLong).s("Codes officiels"),
        ],
    },
    Entite {
        nom: "article_site",
        table: "article_site",
        libelle: "Article-site",
        pluriel: "Articles-sites",
        groupe: "Articles",
        lecture: Droit::ArticlesLire,
        ecriture: Saisie(Droit::LivretGerer),
        etiquette: "(select a.code || ' – ' || coalesce(t.designation_locale, a.designation) from article a where a.id = t.article_id)                     || ' @ ' || (select e.code from etablissement e where e.id = t.etablissement_id)",
        champs: &[
            c("article_id", "Article", Ref("article")).req().l().s("Rattachement").p(1),
            c("etablissement_id", "Établissement", Ref("etablissement")).req().l().s("Rattachement"),
            c("referentiel_id", "Référentiel", Ref("referentiel")).s("Rattachement").derive("(select a.referentiel_id from article a where a.id = t.article_id)"),
            c("code_local", "Code local", Texte).l().s("Rattachement").aide("Code de l'article dans les logiciels de l'établissement (GEF, ancien logiciel…)."),
            c("actif", "Actif", Booleen).s("Rattachement"),

            c("au_livret", "Au livret de l'établissement", Booleen).l().s("Usage local").badge("Au livret").aide("Livret propre à l'établissement (COMEDIMS)."),
            c("designation_locale", "Libellé local", Texte).l().s("Usage local").h().aide("Nom utilisé dans l'établissement. Vide : désignation de l'article."),
            c("observations", "Observations locales", TexteLong).s("Usage local").aide("Notes propres à l'établissement ; celles de l'article restent sur sa fiche. Traçabilité, conditionnements, famille et compte valent pour tout le groupe : un établissement qui gère autrement ce produit crée son propre article."),
        ],
    },
    Entite {
        nom: "risque_service",
        table: "risque_service",
        libelle: "Médicament à risque du service",
        pluriel: "Médicaments à risque des services",
        groupe: "Articles",
        lecture: Droit::ArticlesLire,
        ecriture: Saisie(Droit::LivretGerer),
        etiquette: "(select a.code from article a where a.id = t.article_id) \
                    || ' @ ' || (select s.code from service s where s.id = t.service_id)",
        champs: &[
            c("article_id", "Article", Ref("article")).req().l().p(1),
            c("service_id", "Service", Ref("service")).req().l(),
            c("etablissement_id", "Établissement", Ref("etablissement")).l().derive("(select s.etablissement_id from service s where s.id = t.service_id)"),
            c("motif", "Motif", Texte).l(),
        ],
    },
    Entite {
        nom: "article_code_externe",
        table: "article_code_externe",
        libelle: "Code article d'une source",
        pluriel: "Codes des sources externes",
        groupe: "Articles",
        lecture: Droit::ArticlesLire,
        ecriture: Saisie(Droit::ArticlesGerer),
        etiquette: "(select a.code from article a where a.id = t.article_id) \
                    || ' / ' || (select s.libelle from source_externe s where s.id = t.source_id) || ' ' || t.code_externe",
        champs: &[
            c("article_id", "Article", Ref("article")).req().l().p(1),
            c("source_id", "Source", Ref("source_externe")).req().l(),
            c("code_externe", "Code article de la source", Texte).req().l(),
        ],
    },
    Entite {
        nom: "fournisseur",
        table: "fournisseur",
        libelle: "Fournisseur",
        pluriel: "Fournisseurs",
        groupe: "Achats",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::FournisseursGerer),
        etiquette: "t.code || ' – ' || t.raison_sociale",
        champs: &[
            c("code", "Code", Texte).l().aide(CODE_AUTO).s("Identification"),
            c("raison_sociale", "Raison sociale", Texte).req().l().s("Identification"),
            c("type", "Type", Choix(&[("fournisseur", "Fournisseur"), ("laboratoire", "Laboratoire"), ("grossiste", "Grossiste-répartiteur"), ("centrale", "Centrale d'achat")])).req().l().s("Identification").badge("*"),
            c("siret", "SIRET", Texte).s("Identification"),
            c("actif", "Actif", Booleen).s("Identification"),
            c("adresse", "Adresse", Texte).s("Coordonnées"),
            c("code_postal", "Code postal", Texte).s("Coordonnées"),
            c("commune", "Commune", Texte).l().s("Coordonnées"),
            c("telephone", "Téléphone", Texte).s("Coordonnées"),
            c("email", "Courriel", Texte).s("Coordonnées"),
            c("delai_livraison", "Délai de livraison (jours)", Entier).s("Conditions de commande").aide("Donne la date de livraison prévue des commandes."),
            c("minimum_commande", "Minimum de commande HT", Decimal).s("Conditions de commande").aide("Signalé à la préparation des commandes."),
            c("franco_port", "Franco de port HT", Decimal).s("Conditions de commande").aide("Montant à partir duquel la livraison est offerte."),
            c("couverture_jours", "Jours à couvrir par commande", Entier).s("Conditions de commande").aide("Jours de consommation que couvre une commande chez ce fournisseur, selon la fréquence de ses commandes (grossiste livré chaque jour : peu ; laboratoire commandé tous les deux mois : davantage). Vide : le réglage général."),
        ],
    },
    Entite {
        nom: "article_fournisseur",
        table: "article_fournisseur",
        libelle: "Prix fournisseur",
        pluriel: "Prix fournisseurs",
        groupe: "Achats",
        lecture: Droit::PrixLire,
        ecriture: Saisie(Droit::TarifsGerer),
        etiquette: "(select a.code from article a where a.id = t.article_id) \
                    || ' / ' || (select f.code from fournisseur f where f.id = t.fournisseur_id)",
        champs: &[
            c("article_id", "Article", Ref("article")).l().s("Rattachement").p(2).aide("Déduit du produit."),
            c("fournisseur_id", "Fournisseur", Ref("fournisseur")).req().l().s("Rattachement"),
            c("reference_id", "Produit vendu", Ref("reference")).l().s("Rattachement").p(1).aide("Produit précis que vend ce fournisseur. Vide à la création : celui du conditionnement vendu, sinon le produit retenu de l'article."),
            c("etablissement_id", "Établissement", Ref("etablissement")).l().s("Rattachement").aide("Vide : vaut pour tout le groupe."),
            c("reference_fournisseur", "Référence fournisseur", Texte).l().s("Rattachement"),
            c("rang", "Rang (1 = principal)", Entier).req().l().s("Rattachement"),
            c("actif", "Actif", Booleen).s("Rattachement"),
            c("conditionnement_id", "Conditionnement vendu", Ref("conditionnement")).s("Prix").aide("Niveau (boîte, carton…) du produit auquel ce fournisseur le livre (vide : à l'unité de stock). Proposé en commande et en réception. Tapez « boîte de 14 » ou « carton de 10 » s'il n'est pas proposé."),
            c("prix_unitaire_ht", "Prix unitaire HT", Decimal).l().s("Prix").aide("Par unité de stock, pour comparer les fournisseurs quel que soit leur conditionnement."),
            c("unite_stock", "Unité de stock", Texte).calc().s("Prix").derive("(select a.unite_stock from article a where a.id = t.article_id)"),
            c("prix_conditionnement", "Prix du conditionnement HT", Texte).l().calc().s("Prix").derive("(select replace(to_char(round(t.prix_unitaire_ht * k.quantite, 2), 'FM999999990.00'), '.', ',') || ' € HT / ' || lower(k.libelle) from conditionnement k where k.id = t.conditionnement_id)").aide("Prix unitaire × contenu du conditionnement vendu."),
            c("revente", "Prix de revente", Texte).l().calc().s("Prix").derive("(select nullif(concat_ws(' · ', \
                case when u.listes ~ 'M' and u.prix_ht is not null then 'MCO ' || replace(to_char(u.prix_ht, 'FM999999990.00'), '.', ',') || ' €' end, \
                case when u.listes ~ 'S' and u.prix_ht is not null then 'SMR ' || replace(to_char(u.prix_ht, 'FM999999990.00'), '.', ',') || ' €' end, \
                case when u.listes ~ 'R' and u.prix_ht is not null then 'Rétrocession ' || replace(to_char(u.prix_ht, 'FM999999990.00'), '.', ',') || ' €' end, \
                case when l.tarif is not null then 'LPP ' || replace(to_char(l.tarif, 'FM999999990.00'), '.', ',') || ' €' || case when l.en_sus then ' en sus' else '' end end), '') \
                from reference a left join ref_ucd u on u.ucd7 = a.ucd7 left join ref_lpp l on l.code = a.lpp where a.id = coalesce(t.reference_id, reference_retenue(t.article_id)))").aide("Tarifs officiels du produit vendu (référentiels importés) : en sus MCO et SMR et rétrocession par UCD (Assurance Maladie), tarif LPP par unité. Vide s'il n'a ni UCD ni LPP tarifés."),
            c("taux_tva", "TVA (%)", Decimal).s("Prix"),
            c("date_debut", "Prix valable du", Date).s("Prix"),
            c("date_fin", "au", Date).s("Prix"),
        ],
    },
    Entite {
        nom: "prix_modifie",
        table: "prix_modifie",
        libelle: "Prix modifié",
        pluriel: "Prix modifiés",
        groupe: "Achats",
        lecture: Droit::PrixLire,
        ecriture: Calcule,
        etiquette: "(select a.code || ' – ' || a.designation from article a where a.id = t.article_id)",
        champs: &[
            c("le", "Le", Horodatage).l().aide("Prix de commande : jour de la validation."),
            c("utilisateur", "Par", Texte).l(),
            c("article_id", "Article", Ref("article")).l().p(1),
            c("reference_id", "Produit", Ref("reference")),
            c("fournisseur_id", "Fournisseur", Ref("fournisseur")).l(),
            c("ancien", "Ancien prix HT", Decimal).l().aide("Tarif en vigueur au moment du changement, par unité de stock."),
            c("nouveau", "Nouveau prix HT", Decimal).l().aide("Par unité de stock."),
            c("ecart", "Écart (%)", Decimal).l().badge("*"),
            c("origine", "Changé", Choix(&[("commande", "Sur la commande seulement"), ("tarif", "Dans le tarif")])).l().badge("*"),
            c("etablissement_id", "Pour l'établissement", Ref("etablissement")).l().aide("Vide : tarif de tout le groupe."),
            c("magasin_id", "Commandé pour", Ref("magasin")).l(),
            c("commande_id", "Commande", Ref("commande")).l(),
        ],
    },
    Entite {
        nom: "commande",
        table: "commande",
        libelle: "Commande",
        pluriel: "Commandes",
        groupe: "Achats",
        lecture: Droit::CommandesLire,
        ecriture: Saisie(Droit::CommandesPreparer),
        etiquette: "t.code || ' – ' || (select f.raison_sociale from fournisseur f where f.id = t.fournisseur_id)",
        champs: &[
            c("code", "Code", Texte).l().aide(CODE_AUTO).s("Commande"),
            c("fournisseur_id", "Fournisseur", Ref("fournisseur")).req().l().p(1).s("Commande"),
            c("statut", "Avancement", Choix(&[("brouillon", "En préparation"), ("validee", "En attente de livraison"), ("partielle", "Reçue en partie"), ("terminee", "Terminée"), ("annulee", "Annulée")])).l().calc().s("Commande"),
            c("etablissement_id", "Pour l'établissement", Ref("etablissement")).req().l().s("Commande").aide("À qui appartiendra la marchandise."),
            c("magasin_id", "Pour le magasin", Ref("magasin")).req().l().s("Commande").aide("Dont on couvre le besoin. Chaque article est ensuite rangé dans son magasin habituel (frigo, coffre…) à la réception."),
            c("livraison_id", "Livrée à", Ref("magasin")).l().s("Commande").aide("Où le colis arrive : le magasin lui-même ; pour un arsenal, la pharmacie qui le remplit si on le préfère. Vide : la préférence du magasin."),
            c("livraison_prevue", "Livraison prévue", Date).l().s("Suivi").aide("Vide : calculée à la validation d'après le délai du fournisseur."),
            c("reference_externe", "N° chez le fournisseur", Texte).s("Suivi"),
            c("observations", "Observations", TexteLong).s("Suivi").aide("Imprimées sur le bon de commande."),
            c("cree_le", "Créée le", Horodatage).calc().s("Suivi"),
            c("validee_le", "Validée le", Horodatage).l().calc().s("Suivi"),
            c("envoyee_le", "Envoyée le", Horodatage).l().calc().s("Suivi").aide("Bon de commande parti chez le fournisseur : « Marquer envoyée » sur la fiche ou le bon."),
            c("montant", "Montant HT", Decimal).l().calc().s("Suivi").derive("(select round(sum(l.quantite * l.prix_unitaire), 2) from commande_ligne l where l.commande_id = t.id)"),
        ],
    },
    Entite {
        nom: "commande_ligne",
        table: "commande_ligne",
        libelle: "Ligne de commande",
        pluriel: "Lignes de commande",
        groupe: "Achats",
        lecture: Droit::CommandesLire,
        ecriture: Saisie(Droit::CommandesPreparer),
        etiquette: "(select c.code from commande c where c.id = t.commande_id) \
                    || ' – ' || (select a.code || ' ' || a.designation from article a where a.id = t.article_id)",
        champs: &[
            c("commande_id", "Commande", Ref("commande")).req().l().p(1),
            c("commande_statut", "Avancement de la commande", Choix(&[("brouillon", "En préparation"), ("validee", "En attente de livraison"), ("partielle", "Reçue en partie"), ("terminee", "Terminée"), ("annulee", "Annulée")])).l().calc().derive("(select k.statut from commande k where k.id = t.commande_id)"),
            c("livraison_prevue", "Livraison prévue", Date).l().calc().derive("(select k.livraison_prevue from commande k where k.id = t.commande_id)"),
            c("suivi", "Où en est la ligne", Choix(&[("attendue", "À livrer"), ("recue", "Reçue"), ("soldee", "N'arrivera pas"), ("preparation", "En préparation"), ("annulee", "Annulée")])).l().calc()
                .aide("À livrer : rien ou une partie seulement est arrivé. N'arrivera pas : le reste ne sera plus livré (ligne soldée).")
                .derive("(select case when k.statut = 'brouillon' then 'preparation' when k.statut = 'annulee' then 'annulee' \
                          when commande_recu(t.id) >= t.quantite then 'recue' when t.soldee then 'soldee' else 'attendue' end \
                          from commande k where k.id = t.commande_id)"),
            c("article_id", "Article", Ref("article")).req().l(),
            c("reference_id", "Produit", Ref("reference")).l().aide("Produit précis commandé. Vide : celui du prix du fournisseur, sinon le produit retenu de l'article."),
            c("fournisseur_id", "Fournisseur", Ref("fournisseur")).derive("(select c.fournisseur_id from commande c where c.id = t.commande_id)"),
            c("magasin_id", "Destination", Ref("magasin")).l().calc().aide("Magasin qui utilisera l'article : s'il n'est pas celui où le colis arrive, l'article lui est transféré après la réception."),
            c("reference_fournisseur", "Référence fournisseur", Texte),
            c("conditionnement_id", "Conditionnement", Ref("conditionnement")).l().aide("Vide : commandé en unités de stock."),
            c("nombre", "Nombre commandé", Decimal).req().l().aide("En conditionnements, ou en unités de stock si aucun n'est choisi."),
            c("quantite", "Quantité (unité de stock)", Decimal).calc(),
            c("unite_stock", "Unité de stock", Texte).calc().derive("(select a.unite_stock from article a where a.id = t.article_id)"),
            c("prix_unitaire", "Prix unitaire HT", Decimal).aide("Par unité de stock. Vide à la création : prix en vigueur chez le fournisseur."),
            c("recu", "Reçu (unité de stock)", Decimal).derive("commande_recu(t.id)"),
            c("reste", "Reste à livrer", Decimal).derive("commande_reste(t)"),
            c("soldee", "Soldée", Booleen).aide("Le reste ne sera pas livré : la ligne n'est plus attendue."),
        ],
    },
    Entite {
        nom: "reception",
        table: "reception",
        libelle: "Réception",
        pluriel: "Réceptions",
        groupe: "Achats",
        lecture: Droit::StockLire,
        ecriture: Calcule,
        etiquette: "t.code || ' – ' || (select f.raison_sociale from fournisseur f where f.id = t.fournisseur_id)",
        champs: &[
            c("code", "Numéro", Texte).l().aide(CODE_AUTO).s("Réception"),
            c("fournisseur_id", "Fournisseur", Ref("fournisseur")).req().l().p(1).s("Réception"),
            c("document", "Bon de livraison", Texte).l().s("Réception"),
            c("regime", "Régime", Choix(REGIMES)).l().s("Réception").badge("*").aide(REGIME_AIDE),
            c("commandes", "Commandes", Texte).l().calc().s("Réception").derive("(select string_agg(distinct k.code, ', ' order by k.code) from mouvement v join commande_ligne l on l.id = v.commande_ligne_id join commande k on k.id = l.commande_id where v.reception_id = t.id)"),
            c("intervention_le", "Intervention le", Date).l().s("Réception").quand("regime", &["pret"]).aide("Date prévue de l'intervention pour laquelle le matériel est prêté."),
            c("commentaire", "Commentaire", Texte).s("Réception").quand("regime", &["pret"]),
            c("magasin_id", "Reçue à", Ref("magasin")).req().l().s("Réception"),
            c("etablissement_id", "Établissement", Ref("etablissement")).req().l().s("Réception"),
            c("le", "Reçue le", Horodatage).l().calc().s("Suivi"),
            c("utilisateur", "Par", Texte).calc().s("Suivi"),
            c("montant", "Montant HT", Decimal).l().calc().s("Suivi").derive("(select round(sum(v.quantite * v.prix_unitaire), 2) from mouvement v where v.reception_id = t.id)"),
        ],
    },
    Entite {
        nom: "convention_depot",
        table: "convention_depot",
        libelle: "Convention de dépôt",
        pluriel: "Conventions de dépôt",
        groupe: "Dépôt et prêt",
        lecture: Droit::StockLire,
        ecriture: Saisie(Droit::ConventionsGerer),
        etiquette: "t.code || ' – ' || (select f.raison_sociale from fournisseur f where f.id = t.fournisseur_id)",
        champs: &[
            c("code", "Code", Texte).l().aide(CODE_AUTO),
            c("fournisseur_id", "Fournisseur", Ref("fournisseur")).req().l().p(1).aide("Propriétaire du stock laissé en dépôt."),
            c("magasin_id", "Magasin", Ref("magasin")).req().l().aide("Magasin qui garde le dépôt : pharmacie, ou arsenal qui reçoit des fournisseurs. Ce qui part dans une armoire qu'il remplit compte toujours pour cette convention."),
            c("etablissement_id", "Établissement", Ref("etablissement")).l().derive("(select m.etablissement_id from magasin m where m.id = t.magasin_id)"),
            c("date_debut", "Du", Date).req().l(),
            c("date_fin", "Au", Date).l().aide("Vide : sans fin prévue."),
            c("ordre_sortie", "Ordre de sortie", Choix(ORDRES_SORTIE)).req().l().aide("Quand le même produit est aussi acheté et que rien ne dit lequel sort : l'achat d'abord (déjà payé), ou le dépôt d'abord. À l'écran, on peut toujours choisir l'autre."),
            c("document", "N° du contrat", Texte).l(),
            c("produits", "Produits", Entier).l().derive("(select count(*) from convention_depot_ligne l where l.convention_id = t.id)"),
            c("actif", "Actif", Booleen).l(),
            c("observations", "Observations", TexteLong),
        ],
    },
    Entite {
        nom: "convention_depot_ligne",
        table: "convention_depot_ligne",
        libelle: "Produit en dépôt",
        pluriel: "Produits de la convention",
        groupe: "Dépôt et prêt",
        lecture: Droit::StockLire,
        ecriture: Saisie(Droit::ConventionsGerer),
        etiquette: "(select c.code from convention_depot c where c.id = t.convention_id) || ' / ' || (select r.code from reference r where r.id = t.reference_id)",
        champs: &[
            c("convention_id", "Convention", Ref("convention_depot")).req().l().p(1),
            c("article_id", "Article", Ref("article")).l().calc(),
            c("reference_id", "Produit", Ref("reference")).req().l().aide("Produit précis du fabricant laissé en dépôt."),
            c("quantite", "Quantité convenue", Decimal).req().l().aide("En unités de stock. Les articles en dépôt doivent rester à ce nombre : ce qui est posé est remplacé par le fournisseur."),
            c("depot", "En dépôt", Decimal).l().derive("(select s.ecart + s.convenu from suivi_depot s where s.convention_id = t.convention_id and s.reference_id = t.reference_id)"),
            c("ecart", "Écart", Decimal).l().derive("(select s.ecart from suivi_depot s where s.convention_id = t.convention_id and s.reference_id = t.reference_id)").aide("Négatif : à compléter par le fournisseur ; positif : en excès."),
        ],
    },
    Entite {
        nom: "suivi_depot",
        table: "suivi_depot",
        libelle: "Produit acheté et en dépôt",
        pluriel: "Achat, dépôt et convenu",
        groupe: "Dépôt et prêt",
        lecture: Droit::StockLire,
        ecriture: Calcule,
        etiquette: "(select r.code from reference r where r.id = t.reference_id) || ' @ ' || (select m.code from magasin m where m.id = t.magasin_id)",
        champs: &[
            c("magasin_id", "Magasin", Ref("magasin")).l().p(1),
            c("article_id", "Article", Ref("article")).l(),
            c("reference_id", "Produit", Ref("reference")).l(),
            c("achat", "Acheté", Decimal).l(),
            c("depot", "En dépôt ici", Decimal).l(),
            c("depot_armoires", "En dépôt dans ses armoires", Decimal).l().aide("Dépôt de la même convention, rangé dans une armoire que ce magasin remplit."),
            c("convenu", "Convenu", Decimal).l(),
            c("ecart", "Écart", Decimal).l().aide("En dépôt (ici et dans les armoires) moins convenu. Négatif : à compléter par le fournisseur ; positif : en excès."),
            c("etat", "État", Choix(ETATS_DEPOT)).l().badge("*"),
            c("hybride", "Hybride", Booleen).l().aide("Acheté et en dépôt au même endroit."),
            c("ordre_sortie", "Ordre de sortie", Choix(ORDRES_SORTIE)).l(),
            c("fournisseur_id", "Déposant", Ref("fournisseur")).l(),
            c("convention_id", "Convention", Ref("convention_depot")).l(),
            c("dernier_achat", "Dernier achat", Horodatage).l(),
        ],
    },
    Entite {
        nom: "source_externe",
        table: "source_externe",
        libelle: "Source externe",
        pluriel: "Sources externes",
        groupe: "Achats",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::ReglagesGerer),
        etiquette: "t.code || ' – ' || t.libelle",
        champs: &[
            c("code", "Code", Texte).l().aide(CODE_AUTO),
            c("libelle", "Libellé", Texte).req().l(),
            c("type", "Type", Choix(&[("centrale", "Centrale d'achat"), ("referentiel_officiel", "Référentiel officiel"), ("fournisseur", "Fournisseur"), ("autre", "Autre")])).req().l().badge("*"),
            c("fournisseur_id", "Fiche fournisseur", Ref("fournisseur")).l().aide("Facultatif : la centrale ou le fournisseur dans le fichier des fournisseurs."),
            c("actif", "Actif", Booleen).l(),
        ],
    },
    Entite {
        nom: "dotation",
        table: "dotation",
        libelle: "Dotation de service",
        pluriel: "Dotations des services",
        groupe: "Stock",
        lecture: Droit::ArticlesLire,
        ecriture: Saisie(Droit::LivretGerer),
        etiquette: "(select u.code from uf u where u.id = t.uf_id) \
                    || ' / ' || (select a.code || ' – ' || a.designation from article a where a.id = t.article_id)",
        champs: &[
            c("uf_id", "UF", Ref("uf")).req().l().p(1),
            c("etablissement_id", "Établissement", Ref("etablissement")).l().derive("(select u.etablissement_id from uf u where u.id = t.uf_id)"),
            c("article_id", "Article", Ref("article")).req().l(),
            c("quantite", "Quantité (unité de stock)", Decimal).req().l().aide("Ce que l'armoire du service contient quand elle est pleine. Pour un service dont le stock n'est pas suivi ; une armoire suivie a un stock maxi."),
            c("actif", "Actif", Booleen).l(),
            c("observations", "Observations", Texte),
        ],
    },
    Entite {
        nom: "sejour",
        table: "sejour",
        libelle: "Séjour",
        pluriel: "Séjours",
        groupe: "Stock",
        lecture: Droit::PatientsLire,
        ecriture: Calcule,
        etiquette: "t.numero || ' – ' || (select nom_patient(p) from patient p where p.id = t.patient_id)",
        champs: &[
            c("etablissement_id", "Établissement", Ref("etablissement")).l().p(1),
            c("numero", "N° de séjour", Texte).l().aide("Celui qui se note sur les sorties."),
            c("patient_id", "Patient", Ref("patient")).l(),
            c("statut", "Statut", Choix(&[("en_cours", "En cours"), ("prevu", "Prévu"), ("sorti", "Sorti"), ("annule", "Annulé")])).l().badge("*"),
            c("classe", "Venue", Choix(&[("I", "Hospitalisé"), ("E", "Urgences"), ("O", "Externe"), ("R", "Séances")])).l(),
            c("uf_id", "UF", Ref("uf")).l().aide("Unité où il est, d'après ses derniers mouvements et la correspondance des UF de la connexion."),
            c("chambre", "Chambre", Texte).l(),
            c("lit", "Lit", Texte).l(),
            c("entree_le", "Entré le", Horodatage).l(),
            c("sortie_le", "Sorti le", Horodatage).l(),
            c("nda", "N° de dossier administratif", Texte),
            c("venue", "N° de venue", Texte),
            c("connexion_id", "Reçu de", Ref("connexion")),
            c("maj_le", "Dernier message", Horodatage),
        ],
    },
    Entite {
        nom: "sejour_mouvement",
        table: "sejour_mouvement",
        libelle: "Mouvement de séjour",
        pluriel: "Mouvements du séjour",
        groupe: "Stock",
        lecture: Droit::PatientsLire,
        ecriture: Calcule,
        etiquette: "to_char(t.le, 'DD/MM/YYYY HH24:MI') || ' – ' || t.evenement",
        champs: &[
            c("sejour_id", "Séjour", Ref("sejour")).l().p(1),
            c("le", "Date", Horodatage).l(),
            c("evenement", "Mouvement", Choix(&[("A01", "Entrée"), ("A02", "Mutation"), ("A03", "Sortie"), ("A04", "Venue externe ou urgences"), ("A05", "Préadmission"),
                ("A06", "Externe devenu hospitalisé"), ("A07", "Hospitalisé devenu externe"), ("A14", "Entrée prévue"), ("A15", "Mutation prévue"), ("A16", "Sortie prévue"),
                ("A21", "Absence provisoire"), ("A22", "Retour d'absence"), ("A54", "Changement de médecin"), ("Z99", "Modification")])).l(),
            c("uf_hebergement", "UF d'hébergement", Texte).l().aide("Codes du dossier patient."),
            c("uf_medicale", "UF médicale", Texte).l(),
            c("uf_soins", "UF de soins", Texte).l(),
            c("chambre", "Chambre", Texte).l(),
            c("lit", "Lit", Texte).l(),
            c("annule", "Annulé", Booleen).l().badge("Annulé"),
            c("identifiant", "Identifiant", Texte),
        ],
    },
    Entite {
        nom: "patient",
        table: "patient",
        libelle: "Patient",
        pluriel: "Patients",
        groupe: "Stock",
        lecture: Droit::PatientsLire,
        ecriture: Calcule,
        etiquette: "nom_patient(t) || coalesce(' – ' || to_char(t.naissance, 'DD/MM/YYYY'), '') || ' – IPP ' || t.ipp",
        champs: &[
            c("ipp", "IPP", Texte).l(),
            c("nom_naissance", "Nom de naissance", Texte).l(),
            c("nom_utilise", "Nom utilisé", Texte).l(),
            c("prenom", "Prénom", Texte).l(),
            c("naissance", "Né(e) le", Date).l(),
            c("sexe", "Sexe", Choix(&[("F", "Féminin"), ("M", "Masculin"), ("O", "Autre"), ("U", "Inconnu")])).l(),
            c("statut_identite", "Identité", Choix(IDENTITES)).l().badge("*"),
            c("fusionne_dans_id", "Fusionné avec", Ref("patient")).l().aide("Ses séjours sont passés à ce patient."),
            c("connexion_id", "Reçu de", Ref("connexion")).l(),
            c("maj_le", "Dernier message", Horodatage),
        ],
    },
    Entite {
        nom: "connexion",
        table: "connexion",
        libelle: "Connexion",
        pluriel: "Connexions",
        groupe: "Paramètres",
        lecture: Droit::EchangesGerer,
        ecriture: Saisie(Droit::EchangesGerer),
        etiquette: "t.code || ' – ' || t.libelle",
        champs: &[
            c("etablissement_id", "Établissement", Ref("etablissement")).req().l().p(1).aide("Celui des séjours dont l'UF n'est pas encore connue. Un même émetteur peut servir plusieurs établissements : chaque séjour suit son UF."),
            c("code", "Code", Texte).l().aide(CODE_AUTO),
            c("libelle", "Libellé", Texte).req().l().aide("Le logiciel relié : dossier patient, gestion administrative, EAI."),
            c("actif", "Active", Booleen).l().aide("Inactive : ses messages sont refusés, l'API FHIR ne répond pas, rien n'est envoyé."),
            c("application", "Application émettrice (MSH-3)", Texte).req().l().s("Messages reçus (HL7 v2.5, IHE PAM)").aide("Telle qu'elle s'écrit dans les messages : c'est ainsi que l'émetteur est reconnu."),
            c("site", "Établissement émetteur (MSH-4)", Texte).l().s("Messages reçus (HL7 v2.5, IHE PAM)").aide("Vide : n'importe lequel."),
            c("numero_sejour", "N° de séjour retenu", Choix(&[("nda", "Dossier administratif (PID-18)"), ("venue", "Venue (PV1-19)")])).req().s("Messages reçus (HL7 v2.5, IHE PAM)").aide("Celui qui se note sur les sorties et part dans les fichiers de facturation. Ne change plus une fois des séjours reçus."),
            c("uf_retenue", "Unité retenue", Choix(&[("hebergement", "Hébergement"), ("medicale", "Responsabilité médicale"), ("soins", "Responsabilité de soins")])).req().s("Messages reçus (HL7 v2.5, IHE PAM)").aide("Celle que la sortie propose d'office. Absente du message, une autre la remplace."),
            c("autorite_ipp", "Autorité de l'IPP", Texte).s("Messages reçus (HL7 v2.5, IHE PAM)").aide("Seulement si les messages portent plusieurs IPP : code ou n° de l'autorité d'affectation à retenir (PID-3)."),
            c("acquittement", "Message en erreur", Choix(&[("traitement", "Signalé à l'émetteur (AE)"), ("reception", "Accepté, à rejouer ici (AA)")])).req().s("Messages reçus (HL7 v2.5, IHE PAM)").aide("Accepté : si l'émetteur se bloque ou renvoie sans fin un message refusé."),
            c("envoi_adresse", "Adresse du serveur", Texte).s("Envoi à la facturation (HL7 DFT^P03)").aide("Vide : rien ne s'envoie. Les délivrances en sus s'envoient depuis « FICHCOMP et lignes de facture »."),
            c("envoi_port", "Port", Entier).s("Envoi à la facturation (HL7 DFT^P03)"),
            c("envoi_application", "Application destinataire (MSH-5)", Texte).s("Envoi à la facturation (HL7 DFT^P03)"),
            c("envoi_site", "Établissement destinataire (MSH-6)", Texte).s("Envoi à la facturation (HL7 DFT^P03)"),
            c("systeme_ipp", "Espace de noms des IPP", Texte).s("API FHIR").aide("URI donnée aux IPP dans les réponses (ex. : urn:oid:… de l'établissement)."),
            c("systeme_sejour", "Espace de noms des séjours", Texte).s("API FHIR").aide("URI donnée aux n° de séjour dans les réponses."),
        ],
    },
    Entite {
        nom: "uf_externe",
        table: "uf_externe",
        libelle: "UF du dossier patient",
        pluriel: "Correspondance des UF",
        groupe: "Paramètres",
        lecture: Droit::EchangesGerer,
        ecriture: Saisie(Droit::EchangesGerer),
        etiquette: "(select c.code from connexion c where c.id = t.connexion_id) || ' / ' || t.code_externe || coalesce(' – ' || t.libelle_externe, '')",
        champs: &[
            c("connexion_id", "Connexion", Ref("connexion")).req().l().p(1),
            c("code_externe", "Code de l'UF là-bas", Texte).req().l(),
            c("libelle_externe", "Libellé là-bas", Texte).l(),
            c("uf_id", "UF d'ici", Ref("uf")).l().aide("Les séjours qui utilisent ce code se mettent à jour aussitôt."),
        ],
    },
    Entite {
        nom: "article_magasin",
        table: "article_magasin",
        libelle: "Seuil de stock",
        pluriel: "Seuils de stock",
        groupe: "Stock",
        lecture: Droit::ArticlesLire,
        ecriture: Saisie(Droit::LivretGerer),
        etiquette: "(select m.code from magasin m where m.id = t.magasin_id) \
                    || ' / ' || (select a.code || ' – ' || a.designation from article a where a.id = t.article_id)",
        champs: &[
            c("magasin_id", "Magasin", Ref("magasin")).req().l().p(1).s("Rattachement"),
            c("etablissement_id", "Établissement", Ref("etablissement")).l().s("Rattachement").derive("(select m.etablissement_id from magasin m where m.id = t.magasin_id)"),
            c("article_id", "Article", Ref("article")).req().l().s("Rattachement"),
            c("emplacement_principal_id", "Emplacement principal", Ref("emplacement")).l().s("Rattachement").aide("Adresse habituelle de rangement et de prélèvement, proposée à la réception et au prélèvement. Facultatif."),
            c("actif", "Actif", Booleen).s("Rattachement"),
            c("stock_mini", "Stock mini", Decimal).l().s("Seuils"),
            c("stock_maxi", "Stock maxi", Decimal).l().s("Seuils"),
            c("point_commande", "Point de commande", Decimal).l().s("Seuils"),
            c("methode", "Calcul du besoin", Choix(&[("seuils", "Seuils : sous le point de commande, jusqu'au maxi"), ("consommation", "Consommation : jours de couverture")])).l().s("Réapprovisionnement").aide("Vide : les seuils s'il y en a, sinon la consommation moyenne."),
            c("couverture_jours", "Jours à couvrir", Entier).s("Réapprovisionnement").aide("Jours de consommation que couvre une commande de cet article ici ; vide : ceux du fournisseur, sinon le réglage général."),
            c("securite_jours", "Sécurité (jours)", Entier).s("Réapprovisionnement").aide("Jours de consommation gardés en réserve ; vide : le réglage général."),
        ],
    },
    Entite {
        nom: "stock",
        table: "stock",
        libelle: "Ligne de stock",
        pluriel: "Stock détaillé par lot",
        groupe: "Stock",
        lecture: Droit::StockLire,
        ecriture: Calcule,
        etiquette: "(select a.code || ' – ' || a.designation from article a where a.id = t.article_id) \
                    || coalesce(' · lot ' || t.lot, '') || ' @ ' || (select m.code from magasin m where m.id = t.magasin_id)",
        champs: &[
            c("magasin_id", "Magasin", Ref("magasin")).req().l().p(1),
            c("etablissement_id", "Établissement", Ref("etablissement")).l().derive("(select m.etablissement_id from magasin m where m.id = t.magasin_id)"),
            c("proprietaire_id", "Propriétaire", Ref("etablissement")).l().aide(PROP_AIDE),
            c("regime", "Régime", Choix(REGIMES)).l().badge("*").aide(REGIME_AIDE),
            c("deposant_id", "Déposant", Ref("fournisseur")).l().aide("Fournisseur à qui appartient le stock en dépôt ou en prêt."),
            c("emplacement_id", "Emplacement", Ref("emplacement")).l(),
            c("article_id", "Article", Ref("article")).req().l(),
            c("lot", "Lot", Texte).l(),
            c("numero_serie", "N° de série", Texte).l(),
            c("peremption", "Péremption", Date).l(),
            c("quantite", "Quantité", Decimal).l(),
            c("intervention_le", "Intervention le", Date).l().derive("(select r.intervention_le from reception r where r.id = t.pret_id)").aide("Prêt : date prévue de l'intervention."),
            c("commentaire", "Commentaire", Texte).derive("(select r.commentaire from reception r where r.id = t.pret_id)"),
            c("pret_id", "Reçu par", Ref("reception")).aide("Prêt : réception du matériel."),
            c("reference_id", "Produit", Ref("reference")).derive("produit_du_stock(t.article_id, t.lot)"),
            c("rang_sortie", "Rang de sortie", Entier).derive("rang_sortie(t.magasin_id, t.article_id, t.lot, t.regime, t.deposant_id)").aide("Ce qui sort d'abord : 1 dépôt que sa convention fait passer avant, 2 achat, 3 dépôt, 4 prêt."),
            c("maj_le", "Dernier mouvement", Horodatage),
        ],
    },
    Entite {
        nom: "lot",
        table: "lot",
        libelle: "Lot",
        pluriel: "Lots",
        groupe: "Stock",
        lecture: Droit::StockLire,
        ecriture: Calcule,
        etiquette: "t.lot || coalesce(' · péremption ' || to_char(t.peremption, 'DD/MM/YYYY'), '') \
                    || ' · ' || (select a.code from article a where a.id = t.article_id)",
        champs: &[
            c("article_id", "Article", Ref("article")).req().l().p(1),
            c("lot", "N° de lot", Texte).req().l(),
            c("reference_id", "Produit", Ref("reference")).l().aide("Produit précis (laboratoire, fabricant) entré sous ce lot."),
            c("gtin", "GTIN du fabricant", Texte).l().aide("Distingue deux fabricants qui auraient le même n° de lot."),
            c("peremption", "Péremption", Date).l(),
            c("cree_le", "Première entrée", Horodatage).l(),
        ],
    },
    Entite {
        nom: "bon",
        table: "bon",
        libelle: "Bon",
        pluriel: "Bons",
        groupe: "Stock",
        lecture: Droit::StockLire,
        ecriture: Calcule,
        etiquette: "t.code || ' – ' || coalesce((select u.libelle from uf u where u.id = t.uf_id), \
                    (select f.raison_sociale from fournisseur f where f.id = t.fournisseur_id), \
                    (select m.libelle from magasin m where m.id = coalesce(t.magasin_destination_id, t.magasin_id)))",
        champs: &[
            c("code", "Numéro", Texte).l().aide(CODE_AUTO).s("Bon"),
            c("type", "Type", Choix(&[("sortie", "Sortie vers une UF"), ("retour_service", "Retour d'une UF"), ("transfert", "Transfert"), ("deplacement", "Déplacement"), ("retour_fournisseur", "Retour au fournisseur"), ("destruction", "Destruction"), ("inventaire", "Inventaire")])).req().l().s("Bon"),
            c("magasin_id", "Magasin", Ref("magasin")).req().l().p(1).s("Bon"),
            c("etablissement_id", "Établissement", Ref("etablissement")).req().l().s("Bon"),
            c("uf_id", "UF", Ref("uf")).l().s("Destinataire").quand("type", &["sortie", "retour_service"]),
            c("sejour", "N° de séjour ou IPP", Texte).s("Destinataire").quand("type", &["sortie", "retour_service"]),
            c("magasin_destination_id", "Magasin d'arrivée", Ref("magasin")).l().s("Destinataire").quand("type", &["transfert"]),
            c("fournisseur_id", "Fournisseur", Ref("fournisseur")).l().s("Destinataire").quand("type", &["retour_fournisseur"]),
            c("le", "Le", Horodatage).l().calc().s("Suivi"),
            c("utilisateur", "Par", Texte).calc().s("Suivi"),
        ],
    },
    Entite {
        nom: "mouvement",
        table: "mouvement",
        libelle: "Ligne de stock",
        pluriel: "Historique du stock",
        groupe: "Stock",
        lecture: Droit::StockLire,
        ecriture: ParType,
        // Le numéro montré est celui du document (réception ou bon) ; celui de la ligne reste interne.
        etiquette: "coalesce((select r.code from reception r where r.id = t.reception_id), (select b.code from bon b where b.id = t.bon_id)) \
                    || ' – ' || to_char(t.le, 'DD/MM/YYYY HH24:MI') || ' · ' \
                    || (select a.code from article a where a.id = t.article_id) || ' × ' || trim(to_char(t.quantite, 'FM999999990.###'))",
        champs: &[
            c("numero", "Numéro", Texte).l().s("Mouvement").derive("coalesce((select r.code from reception r where r.id = t.reception_id), (select b.code from bon b where b.id = t.bon_id))"),
            c("code", "Numéro de ligne", Texte).calc().aide(CODE_AUTO).s("Mouvement"),
            c("circuit", "Circuit", Choix(&[("approvisionnement", "Approvisionnement"), ("distribution", "Distribution"), ("interne", "Interne et ajustements")])).calc().s("Mouvement").derive("case when t.type in ('reception', 'retour_fournisseur') then 'approvisionnement' when t.type in ('sortie', 'retour_service') then 'distribution' else 'interne' end").aide("Approvisionnement : réceptions et retours au fournisseur. Distribution : sorties vers les UF et retours des services. Interne : transferts, déplacements, destructions, inventaires."),
            c("type", "Type", Choix(&[("reception", "Réception fournisseur"), ("transfert", "Transfert entre magasins"), ("deplacement", "Déplacement d'emplacement"), ("sortie", "Sortie vers une UF"), ("retour_service", "Retour d'une UF"), ("retour_fournisseur", "Retour au fournisseur"), ("destruction", "Destruction"), ("inventaire_plus", "Inventaire : écart en plus"), ("inventaire_moins", "Inventaire : écart en moins")])).req().l().badge("*").s("Mouvement"),
            c("article_id", "Article", Ref("article")).req().l().p(1).s("Mouvement"),
            c("reference_id", "Produit", Ref("reference")).s("Mouvement").aide("Produit précis passé : celui du code-barres lu, du lot, de la commande ou du prix du fournisseur. Vide si on ne peut pas le savoir (sortie sans lot d'un article à plusieurs produits)."),
            c("quantite", "Quantité (unité de stock)", Decimal).l().s("Mouvement").aide("Ou bien le nombre de conditionnements : il est converti."),
            c("nombre", "Ou nombre de conditionnements", Decimal).s("Mouvement").aide("Boîtes, cartons… convertis en unité de stock par le contenu du conditionnement choisi (sinon celui du prix du fournisseur, ou du niveau délivré de l'article)."),
            c("conditionnement_id", "Conditionnement", Ref("conditionnement")).s("Mouvement").aide("Vide : la boîte du prix du fournisseur, sinon du prix principal ; pour une sortie, le niveau délivré de l'article, chez le produit sorti."),
            c("contenance", "Contenu du conditionnement", Decimal).calc().s("Mouvement").aide("Unités de stock par conditionnement, recopiées sur le mouvement."),
            c("unite_stock", "Unité de stock", Texte).calc().s("Mouvement").derive("(select a.unite_stock from article a where a.id = t.article_id)"),
            c("saisi_en", "Saisi en", Texte).l().calc().s("Mouvement").derive("(select nombre_fr(t.nombre) || ' × ' || k.libelle from conditionnement k where k.id = t.conditionnement_id and t.nombre is not null)"),
            c("regime", "Régime", Choix(REGIMES)).l().calc().badge("*").s("Mouvement").aide(REGIME_AIDE),
            c("deposant_id", "Déposant", Ref("fournisseur")).calc().s("Mouvement").aide("Fournisseur à qui appartient le stock en dépôt ou en prêt."),
            c("pret_id", "Prêt", Ref("reception")).calc().s("Mouvement").aide("Réception du matériel prêté d'où vient cette ligne."),
            c("cession", "Cession", Booleen).l().calc().badge("Cession").s("Mouvement").aide("La marchandise change d'établissement propriétaire : à facturer entre établissements."),
            c("etablissement_id", "Établissement", Ref("etablissement")).l().s("Mouvement").derive("(select m.etablissement_id from magasin m where m.id = coalesce(t.magasin_source_id, t.magasin_destination_id))"),
            c("le", "Le", Horodatage).l().calc().s("Mouvement"),
            c("utilisateur", "Par", Texte).calc().s("Mouvement"),
            c("hors_regle", "Hors règle", Booleen).l().calc().badge("Hors règle").s("Mouvement").aide("Écart accepté par une PUI en contrôle souple : à régulariser."),
            c("magasin_source_id", "Magasin de départ", Ref("magasin")).l().s("Départ").quand("type", &["transfert", "deplacement", "sortie", "retour_fournisseur", "destruction", "inventaire_moins"]),
            c("emplacement_source_id", "Emplacement de départ", Ref("emplacement")).s("Départ").quand("type", &["transfert", "deplacement", "sortie", "retour_fournisseur", "destruction", "inventaire_moins"]),
            c("proprietaire_id", "Propriétaire au départ", Ref("etablissement")).l().s("Départ").quand("type", &["transfert", "deplacement", "sortie", "retour_fournisseur", "destruction", "inventaire_moins"]).aide("Repris du lot choisi."),
            c("magasin_destination_id", "Magasin d'arrivée", Ref("magasin")).l().s("Arrivée").quand("type", &["reception", "transfert", "deplacement", "retour_service", "inventaire_plus"]),
            c("emplacement_destination_id", "Emplacement d'arrivée", Ref("emplacement")).s("Arrivée").quand("type", &["reception", "transfert", "deplacement", "retour_service", "inventaire_plus"]),
            c("proprietaire_destination_id", "Propriétaire à l'arrivée", Ref("etablissement")).l().s("Arrivée").quand("type", &["reception", "transfert", "deplacement", "retour_service", "inventaire_plus"]).aide("Vide : l'établissement du magasin s'il utilise l'article, sinon le seul établissement desservi qui l'utilise."),
            c("lot", "Lot", Texte).l().s("Traçabilité"),
            c("gtin", "GTIN du fabricant", Texte).s("Traçabilité").aide("Seulement si deux fabricants ont le même n° de lot."),
            c("iud", "IUD lu (DataMatrix)", Texte).s("Traçabilité").aide("Identifiant unique du dispositif tel que scanné : conservé pour la traçabilité jusqu'au patient."),
            c("numero_serie", "N° de série", Texte).s("Traçabilité"),
            c("peremption", "Péremption", Date).s("Traçabilité"),
            c("fournisseur_id", "Fournisseur", Ref("fournisseur")).s("Fournisseur et prix").quand("type", &["reception", "retour_fournisseur"]),
            c("prix_unitaire", "Prix unitaire HT", Decimal).s("Fournisseur et prix").quand("type", &["reception"]).aide("Par unité de stock."),
            c("prix_achat", "Ou prix par conditionnement HT", Decimal).s("Fournisseur et prix").quand("type", &["reception"]).aide("Converti en prix par unité de stock."),
            c("document", "Bon de livraison ou pièce", Texte).s("Fournisseur et prix"),
            c("bon_id", "Bon", Ref("bon")).s("Mouvement").quand("type", &["transfert", "deplacement", "sortie", "retour_service", "retour_fournisseur", "destruction", "inventaire_plus", "inventaire_moins"]).aide("Vide : nouveau numéro. Ou un bon du jour pour le même destinataire, auquel ajouter cette ligne."),
            c("reception_id", "Réception", Ref("reception")).calc().s("Fournisseur et prix").quand("type", &["reception"]),
            c("commande_ligne_id", "Ligne de commande", Ref("commande_ligne")).s("Fournisseur et prix").quand("type", &["reception", "retour_fournisseur"]).aide("Réception d'une commande. Pour un retour : ce qui est renvoyé redevient à livrer."),
            c("commande_id", "Commande", Ref("commande")).calc().s("Fournisseur et prix").quand("type", &["reception", "retour_fournisseur"]).derive("(select l.commande_id from commande_ligne l where l.id = coalesce(t.commande_ligne_id, (select o.commande_ligne_id from mouvement o where o.id = t.retour_de_id)))"),
            c("retour_de_id", "Renvoie la ligne reçue", Ref("mouvement")).calc().s("Fournisseur et prix").quand("type", &["retour_fournisseur"]),
            c("renvoye", "Déjà renvoyé (unité de stock)", Decimal).calc().s("Fournisseur et prix").quand("type", &["reception"]).derive("reception_renvoye(t.id)"),
            c("valeur_unitaire", "Valeur unitaire", Decimal).calc().s("Fournisseur et prix").aide("Réception : prix payé. Pose d'un produit en dépôt ou en prêt : tarif du fournisseur. Autres : PUMP du propriétaire au départ (dépôt et prêt : 0)."),
            c("uf_id", "UF", Ref("uf")).l().s("Destinataire").quand("type", &["sortie", "retour_service"]),
            c("sejour", "N° de séjour ou IPP", Texte).s("Destinataire").quand("type", &["sortie", "retour_service"]).aide("Sortie nominative ; obligatoire pour un stupéfiant."),
            c("prescripteur", "Prescripteur", Texte).s("Destinataire").quand("type", &["sortie"]).aide("Obligatoire pour un stupéfiant."),
            c("indication", "Indication (en sus)", Texte).s("Destinataire").quand("type", &["sortie"]).aide("Médicament en sus : code du référentiel des indications (I ou S et 6 chiffres), transmis à la facturation."),
            c("motif", "Motif", Texte).s("Destinataire"),
            c("etat_administration", "État d'administration", Texte).s("Destinataire").quand("type", &["sortie"]).aide("Renouvellement de la dotation d'un service : n° ou date de son état récapitulatif d'administration."),
        ],
    },
    Entite {
        nom: "valorisation",
        table: "valorisation",
        libelle: "Valorisation",
        pluriel: "Valorisation (PUMP)",
        groupe: "Stock",
        lecture: Droit::ValeurLire,
        ecriture: Calcule,
        etiquette: "(select a.code || ' – ' || a.designation from article a where a.id = t.article_id) \
                    || ' @ ' || (select e.code from etablissement e where e.id = t.etablissement_id)",
        champs: &[
            c("etablissement_id", "Établissement", Ref("etablissement")).req().l().p(1),
            c("article_id", "Article", Ref("article")).req().l(),
            c("pump", "PUMP", Decimal).l(),
            c("maj_le", "Mis à jour le", Horodatage).l(),
        ],
    },
    Entite {
        nom: "nature",
        table: "nature",
        libelle: "Type de produit",
        pluriel: "Types de produits",
        groupe: "Paramètres",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::ReglagesGerer),
        etiquette: "t.libelle",
        champs: &[
            c("code", "Code", Texte).l().aide("Clé technique du type (variante des compteurs d'articles) ; attribuée à la création, ne change jamais."),
            c("libelle", "Libellé", Texte).req().l(),
            c("sigle", "Sigle", Texte).l().aide("Abréviation affichée dans les plans et les listes."),
            c("couleur", "Couleur", Choix(COULEURS)).l().aide("Filet de couleur sur les codes des articles et des référentiels de ce type. Vide : gris neutre."),
            c("circuit", "Circuit", Choix(&[("pharmacie", "Pharmacie (reçu en PUI)"), ("economat", "Économat (reçu à l'économat)")])).req().l().badge("*").aide("Où ce type se reçoit d'un fournisseur ; ne change plus quand il a du stock."),
            c("champs_medicament", "Champs médicament", Booleen).l().s("Champs et règles").badge("Médicament").aide("DCI, dosage, forme, ATC, livret, listes I/II/stupéfiants, à risque, dérivé du sang…"),
            c("champs_dm", "Champs dispositif médical", Booleen).l().s("Champs et règles").badge("DM").aide("Classe du DM, stérile, usage unique, code LPP."),
            c("tracabilite_minimale", "Traçabilité minimale", Choix(&[("aucune", "Aucune"), ("lot_ou_serie", "Lot ou n° de série obligatoire de bout en bout")])).req().l().s("Champs et règles").aide("Imposée à tous les articles du type (ex. : DMI) : à chaque ligne, à l'entrée et à la sortie, un n° de lot ou de série au moins."),
            c("sortie_nominative", "Sortie vers une UF", Choix(&[("facultative", "Séjour facultatif"), ("obligatoire", "Nominative : séjour ou IPP obligatoire")])).req().l().s("Champs et règles"),
            c("lot_entree", "Lot à l'entrée", Choix(TRAC)).req().s("Traçabilité proposée aux nouveaux articles"),
            c("lot_sortie", "Lot à la sortie", Choix(TRAC)).req().s("Traçabilité proposée aux nouveaux articles"),
            c("serie_entree", "N° de série à l'entrée", Choix(TRAC)).req().s("Traçabilité proposée aux nouveaux articles"),
            c("serie_sortie", "N° de série à la sortie", Choix(TRAC)).req().s("Traçabilité proposée aux nouveaux articles"),
            c("peremption_entree", "Péremption à l'entrée", Choix(TRAC)).req().s("Traçabilité proposée aux nouveaux articles"),
            c("peremption_sortie", "Péremption à la sortie", Choix(TRAC)).req().s("Traçabilité proposée aux nouveaux articles"),
            c("conservation", "Conservation", Choix(&[("ambiante", "Température ambiante"), ("refrigere", "Réfrigéré (2 à 8 °C)"), ("congele", "Congelé")])).req().s("Valeurs proposées aux nouveaux articles"),
            c("unite_stock", "Unité de stock", Texte).req().s("Valeurs proposées aux nouveaux articles"),
            c("references_multiples", "Plusieurs produits par article", Booleen).l().s("Champs et règles").badge("Multi-réf.").aide("Plusieurs produits interchangeables (laboratoires, fabricants) peuvent partager le stock d'un article. Non : un seul produit par article (DMI). Chaque article peut changer ce réglage."),
            c("depot_pret", "Se reçoit en dépôt ou en prêt", Booleen).l().s("Champs et règles").badge("Dépôt").aide("Matériel déposé par un fournisseur (dépôt-vente) ou prêté : hors bilan, non valorisé, acheté à la pose au tarif du fournisseur."),
            c("compte_comptable", "Compte comptable", Texte).s("Valeurs proposées aux nouveaux articles"),
            c("ordre", "Ordre d'affichage", Entier).l(),
            c("actif", "Actif", Booleen).l(),
        ],
    },
    Entite {
        nom: "statut_article",
        table: "statut_article",
        libelle: "Statut d'article",
        pluriel: "Statuts des articles",
        groupe: "Paramètres",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::ReglagesGerer),
        etiquette: "t.libelle",
        champs: &[
            c("code", "Code", Texte).l().aide("Clé technique ; attribuée à la création, ne change jamais."),
            c("libelle", "Libellé", Texte).req().l(),
            c("commandable", "Se commande", Booleen).l().badge("Se commande"),
            c("receptionnable", "Se réceptionne", Booleen).l().badge("Se réceptionne").aide("À laisser pour recevoir ce qui était déjà commandé."),
            c("delivrable", "Se délivre", Booleen).l().badge("Se délivre").aide("Sorties vers les services et transferts vers leurs armoires. Retours, inventaires, transferts entre pharmacies et destructions restent possibles."),
            c("remplacement", "Demande un remplaçant", Booleen).l().badge("Remplaçant obligatoire").aide("L'article qui le remplace devient obligatoire."),
            c("archive", "Archive l'article", Booleen).l().badge("Archive").aide("L'article n'est plus proposé nulle part. Refusé tant qu'il en reste en stock."),
            c("ordre", "Ordre d'affichage", Entier).l(),
            c("actif", "Actif", Booleen).l(),
        ],
    },
    Entite {
        nom: "role_magasin",
        table: "role_magasin",
        libelle: "Rôle de magasin",
        pluriel: "Rôles des magasins",
        groupe: "Paramètres",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::ReglagesGerer),
        etiquette: "t.libelle",
        champs: &[
            c("code", "Code", Texte).l().aide("Clé technique du rôle ; attribuée à la création, ne change jamais."),
            c("libelle", "Libellé", Texte).req().l(),
            c("type", "Type de magasin", Choix(&[("pui", "Pharmacie (PUI)"), ("economat", "Économat"), ("service", "Armoire de service")])).req().l().badge("*").aide("Donné à chaque magasin de ce rôle : circuit pharmaceutique (PUI), économat, ou armoire d'un service. Ne change plus quand des magasins portent ce rôle."),
            c("recoit_fournisseurs", "Reçoit des fournisseurs", Booleen).l().quand("type", &["service"]).aide("Les magasins de ce rôle reçoivent directement des dispositifs médicaux, en achat, en dépôt ou en prêt (arsenal du bloc). Cocher ou décocher règle tous les magasins qui portent ce rôle ; la fiche d'un magasin peut ensuite s'en écarter."),
            c("ordre", "Ordre d'affichage", Entier).l(),
            c("actif", "Actif", Booleen).l(),
        ],
    },
    Entite {
        nom: "metier",
        table: "metier",
        libelle: "Métier",
        pluriel: "Métiers",
        groupe: "Paramètres",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::ReglagesGerer),
        etiquette: "t.libelle",
        champs: &[
            c("code", "Code", Texte).l().aide("Clé technique ; attribuée à la création, ne change jamais."),
            c("libelle", "Libellé", Texte).req().l(),
            c("description", "Ce que fait ce métier", TexteLong).l(),
            c("menu", "Menu proposé", Choix(&[("complet", "Complet"), ("pharmacie", "Pharmacie"), ("economat", "Économat"), ("bloc", "Bloc opératoire"), ("comptabilite", "Comptabilité et audit")])).req().l().badge("*").aide("Pages mises en avant dans le menu et l'accueil. Les autres restent accessibles par « Tout le menu » (☰) et Ctrl K : ce n'est pas un droit."),
            c("ordre", "Ordre d'affichage", Entier).l(),
            c("actif", "Actif", Booleen).l(),
        ],
    },
    Entite {
        nom: "metier_nature",
        table: "metier_nature",
        libelle: "Type de produit du métier",
        pluriel: "Types de produits des métiers",
        groupe: "Paramètres",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::ReglagesGerer),
        etiquette: "(select m.libelle from metier m where m.id = t.metier_id) || ' : ' || coalesce((select n.libelle from nature n where n.code = t.nature), t.nature)",
        champs: &[
            c("metier_id", "Métier", Ref("metier")).req().l().p(1),
            c("nature", "Type de produit", Choix(&[])).req().l().aide("Les listes d'articles, de stock et de mouvements s'ouvrent sur ces types (filtre à retirer d'un clic). Un métier sans type de produit les voit tous."),
        ],
    },
    Entite {
        nom: "metier_role",
        table: "metier_role",
        libelle: "Lieu de travail du métier",
        pluriel: "Lieux de travail des métiers",
        groupe: "Paramètres",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::ReglagesGerer),
        etiquette: "(select m.libelle from metier m where m.id = t.metier_id) || ' : ' || coalesce((select r.libelle from role_magasin r where r.code = t.role), t.role)",
        champs: &[
            c("metier_id", "Métier", Ref("metier")).req().l().p(1),
            c("role", "Rôle de magasin", Choix(&[])).req().l().aide("Magasins proposés comme lieu de travail (réserve de pharmacie, économat, arsenal du bloc…). Un métier sans rôle travaille dans les pharmacies et les économats."),
        ],
    },
    Entite {
        nom: "type_emplacement",
        table: "type_emplacement",
        libelle: "Type d'emplacement",
        pluriel: "Types d'emplacement",
        groupe: "Paramètres",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::ReglagesGerer),
        etiquette: "t.libelle",
        champs: &[
            c("code", "Code", Texte).l().aide("Clé technique ; attribuée à la création, ne change jamais."),
            c("libelle", "Libellé", Texte).req().l(),
            c("conservation", "Conservation", Choix(&[("refrigere", "Réfrigéré (frigo)"), ("congele", "Congelé")])).l().s("Rangement").badge("*").aide("Proposé à la réception des articles gardés ainsi ; alerte quand un article ambiant y entre, ou un article à garder au froid ailleurs."),
            c("securise_stupefiants", "Sécurisé pour les stupéfiants", Booleen).l().s("Rangement").badge("Coffre").aide("Fermé à clé : seul endroit où un stupéfiant peut entrer (en contrôle souple, ailleurs avec un motif, marqué « hors règle »)."),
            c("nature", "Type de produit rangé en priorité", Choix(&[])).l().s("Rangement").aide("Proposé en premier à la réception des articles de ce type (ex. : réserve des DMI)."),
            c("ordre", "Ordre d'affichage", Entier).l(),
            c("actif", "Actif", Booleen).l(),
        ],
    },
    Entite {
        nom: "forme_conditionnement",
        table: "forme_conditionnement",
        libelle: "Forme de conditionnement",
        pluriel: "Formes de conditionnement",
        groupe: "Paramètres",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::ReglagesGerer),
        etiquette: "t.libelle",
        champs: &[
            c("libelle", "Libellé", Texte).req().l().aide("Au singulier, avec une majuscule : Boîte, Carton, Sachet…"),
            c("pluriel", "Pluriel", Texte).l().aide("Vide : le libellé suivi d'un « s » (sauf s, x ou z final). Sert au libellé des conditionnements : carton de 5 boîtes."),
            c("niveau", "Niveau habituel", Choix(NIVEAUX)).req().l().aide("Proposé quand on crée un conditionnement de cette forme sans préciser son niveau. Chaque produit peut la placer à un autre : sachet au niveau 1 et boîte au niveau 2 pour une poudre en sachets."),
            c("ordre", "Ordre d'affichage", Entier).l(),
            c("actif", "Actif", Booleen).l(),
        ],
    },
    Entite {
        nom: "compteur",
        table: "compteur",
        libelle: "Compteur de codes",
        pluriel: "Compteurs de codes",
        groupe: "Paramètres",
        lecture: Droit::Ouvrir,
        ecriture: Saisie(Droit::ReglagesGerer),
        etiquette: "t.entite || coalesce(nullif(' / ' || t.variante, ' / '), '') \
                    || coalesce(' / ' || (select e.code from etablissement e where e.id = t.etablissement_id), '') \
                    || ' : ' || t.prefixe || lpad(t.prochain::text, t.longueur, '0')",
        champs: &[
            c("entite", "Fichier", Choix(&[("article", "Articles"), ("fournisseur", "Fournisseurs"), ("commande", "Commandes"), ("reception", "Réceptions"), ("bon", "Bons"), ("mouvement", "Mouvements"), ("reference", "Produits"), ("convention_depot", "Conventions de dépôt"), ("famille", "Familles"), ("etablissement", "Établissements"), ("entite_juridique", "Entités juridiques"), ("pui", "PUI"), ("referentiel", "Référentiels"), ("pole", "Pôles"), ("service", "Services"), ("uf", "UF"), ("magasin", "Magasins"), ("emplacement", "Emplacements"), ("source_externe", "Sources externes"), ("nature", "Types de produits"), ("role_magasin", "Rôles des magasins"), ("type_emplacement", "Types d'emplacement"), ("statut_article", "Statuts des articles"), ("metier", "Métiers"), ("connexion", "Connexions")])).req().l(),
            c("variante", "Variante", Texte).l().aide("Nature (articles) ou type (magasins, fournisseurs…) concerné ; vide : toutes les fiches du fichier."),
            c("prefixe", "Préfixe", Texte).l(),
            c("longueur", "Nombre de chiffres", Entier).req().l(),
            c("prochain", "Prochain numéro", Entier).req().l(),
            c("etablissement_id", "Pour l'établissement", Ref("etablissement")).l().p(1).aide("Facultatif : compteur propre à un établissement (UF, services, magasins…)."),
            c("actif", "Actif", Booleen).l(),
        ],
    },
];

/// Ce que les pages et l'API permettent.
#[derive(Serialize, ToSchema, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Normal,
    /// Calculé par la base (stock, valorisation).
    Lecture,
    /// On en saisit, on ne les modifie ni ne les supprime (mouvements).
    Ajout,
}

pub fn trouver(nom: &str) -> Option<&'static Entite> {
    ENTITES.iter().find(|e| e.nom == nom)
}

impl Entite {
    pub fn mode(&self) -> Mode {
        match self.ecriture {
            Calcule => Mode::Lecture,
            ParType => Mode::Ajout,
            Saisie(_) => Mode::Normal,
        }
    }

    /// Expression SQL (alias `t`) qui désigne une fiche dans l'adresse de sa page : son code, sinon les codes de ce
    /// qu'elle relie, l'article d'abord (MED000005-CHE-MAG01). Vide : seul l'identifiant la désigne.
    pub fn adresse(&self) -> String {
        if self.champ("code").is_some() {
            return "t.code".into();
        }
        let code = |table: &str, col: &str| format!("(select k.code from {table} k where k.id = t.{col})");
        let article = code("article", "article_id");
        let suite = |parties: &[String]| format!("concat_ws('-', {article}, {})", parties.join(", "));
        let expr = match self.nom {
            "article_site" | "valorisation" => suite(&[code("etablissement", "etablissement_id")]),
            "article_magasin" => suite(&[code("magasin", "magasin_id")]),
            "article_fournisseur" => suite(&[code("fournisseur", "fournisseur_id"), code("etablissement", "etablissement_id")]),
            "article_code_externe" => suite(&[code("source_externe", "source_id")]),
            "dotation" => suite(&[code("uf", "uf_id")]),
            "risque_service" => suite(&[code("service", "service_id")]),
            "commande_ligne" => suite(&[code("commande", "commande_id")]),
            "code_barre" => suite(&["t.valeur".into()]),
            "lot" => suite(&["t.lot".into()]),
            "stock" => suite(&[code("magasin", "magasin_id"), "t.lot".into()]),
            "magasin_partage" => format!("concat_ws('-', {}, {})", code("magasin", "magasin_id"), code("etablissement", "etablissement_id")),
            "etablissement_referentiel" => {
                format!("concat_ws('-', {}, t.nature, {})", code("etablissement", "etablissement_id"), code("referentiel", "referentiel_id"))
            }
            "compteur" => format!("concat_ws('-', t.entite, nullif(t.variante, ''), {})", code("etablissement", "etablissement_id")),
            "conditionnement" => suite(&[code("reference", "reference_id"), "t.libelle".into()]),
            "forme_conditionnement" => "t.libelle".into(),
            _ => return String::new(),
        };
        format!("trim(both '-' from regexp_replace({expr}, '[^[:alnum:]]+', '-', 'g'))")
    }

    pub fn champ(&self, col: &str) -> Option<&Champ> {
        self.champs.iter().find(|c| c.col == col)
    }
}

/// Ce que `GET /api/schema` dit aux pages : les fichiers et leurs champs, puis les réglages du moment.
#[derive(Serialize, ToSchema)]
pub struct Description {
    pub entites: Vec<EntiteDecrite>,
    /// Types de produits.
    #[schema(schema_with = fiches::<Natures>)]
    pub natures: Value,
    #[schema(schema_with = fiches::<RolesMagasin>)]
    pub roles_magasin: Value,
    #[schema(schema_with = fiches::<TypesEmplacement>)]
    pub types_emplacement: Value,
    #[schema(schema_with = fiches::<StatutsArticle>)]
    pub statuts_article: Value,
    /// Métiers actifs, avec leurs types de produits (`natures`) et les rôles de leurs lieux de travail (`roles`).
    #[schema(schema_with = metiers)]
    pub metiers: Value,
    /// Paramètres généraux : clé → valeur.
    #[schema(value_type = BTreeMap<String, String>)]
    pub parametres: Value,
}

#[derive(Serialize, ToSchema)]
pub struct EntiteDecrite {
    pub nom: &'static str,
    pub libelle: &'static str,
    pub pluriel: &'static str,
    pub groupe: &'static str,
    pub mode: Mode,
    pub champs: Vec<ChampDecrit>,
}

/// Les propriétés d'un champ : voir `Champ`.
#[derive(Serialize, ToSchema)]
pub struct ChampDecrit {
    pub col: &'static str,
    pub libelle: &'static str,
    pub genre: GenreDecrit,
    #[schema(required = true)]
    pub extra: Option<Extra>,
    pub requis: bool,
    pub liste: bool,
    pub aide: &'static str,
    pub section: &'static str,
    #[schema(required = true)]
    pub quand: Option<Quand>,
    pub badge: &'static str,
    pub parent: u8,
    pub externe: bool,
    pub calcule: bool,
    pub derive: bool,
    pub herite: bool,
}

#[derive(Serialize, ToSchema, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum GenreDecrit {
    Texte,
    TexteLong,
    Entier,
    Decimal,
    Booleen,
    Date,
    Horodatage,
    Choix,
    Ref,
}

/// Ce que le genre ne dit pas.
#[derive(Serialize, ToSchema)]
#[serde(untagged)]
pub enum Extra {
    /// Choix possibles : valeur et libellé.
    Choix(Vec<(String, String)>),
    /// Fichier que désigne un lien.
    Fichier(&'static str),
}

/// Champ affiché seulement quand un autre prend l'une de ces valeurs.
#[derive(Serialize, ToSchema)]
pub struct Quand {
    pub col: &'static str,
    pub valeurs: &'static [&'static str],
}

/// Nom du composant qui décrit une fiche (`FicheArticle`) ou sa saisie (`SaisieArticle`).
pub fn composant(prefixe: &str, nom: &str) -> String {
    let mots = nom.split('_').map(|m| m[..1].to_uppercase() + &m[1..]);
    std::iter::once(prefixe.to_string()).chain(mots).collect()
}

trait Fichier {
    const NOM: &'static str;
}
macro_rules! fichiers {
    ($($type:ident = $nom:literal),*) => { $(struct $type; impl Fichier for $type { const NOM: &'static str = $nom; })* };
}
fichiers!(Natures = "nature", RolesMagasin = "role_magasin", TypesEmplacement = "type_emplacement", StatutsArticle = "statut_article");

/// Les fiches d'un fichier, décrites par `api.rs`.
fn fiches<F: Fichier>() -> ArrayBuilder {
    ArrayBuilder::new().items(UtoipaRef::from_schema_name(composant("Fiche", F::NOM)))
}

fn metiers() -> ArrayBuilder {
    let textes = || ArrayBuilder::new().items(ObjectBuilder::new().schema_type(Type::String));
    ArrayBuilder::new().items(
        AllOfBuilder::new().item(UtoipaRef::from_schema_name(composant("Fiche", "metier"))).item(
            ObjectBuilder::new().property("natures", textes()).required("natures").property("roles", textes()).required("roles"),
        ),
    )
}

/// Description des fichiers, telle que le code la donne ; `crud::schema_json` y met les choix réglés en base.
pub fn description() -> Vec<EntiteDecrite> {
    let champ = |c: &Champ| {
        let (genre, extra) = match &c.genre {
            Texte => (GenreDecrit::Texte, None),
            TexteLong => (GenreDecrit::TexteLong, None),
            Entier => (GenreDecrit::Entier, None),
            Decimal => (GenreDecrit::Decimal, None),
            Booleen => (GenreDecrit::Booleen, None),
            Date => (GenreDecrit::Date, None),
            Horodatage => (GenreDecrit::Horodatage, None),
            Choix(v) => (GenreDecrit::Choix, Some(Extra::Choix(v.iter().map(|(k, l)| (k.to_string(), l.to_string())).collect()))),
            Ref(cible) => (GenreDecrit::Ref, Some(Extra::Fichier(cible))),
        };
        ChampDecrit {
            col: c.col, libelle: c.libelle, genre, extra, requis: c.requis, liste: c.liste, aide: c.aide,
            section: if c.section.is_empty() { "Général" } else { c.section },
            quand: c.quand.map(|(col, valeurs)| Quand { col, valeurs }),
            badge: c.badge, parent: c.parent, externe: c.externe, calcule: c.calcule, derive: !c.derive.is_empty(), herite: c.herite,
        }
    };
    ENTITES
        .iter()
        .map(|e| EntiteDecrite {
            nom: e.nom, libelle: e.libelle, pluriel: e.pluriel, groupe: e.groupe, mode: e.mode(),
            champs: e.champs.iter().map(champ).collect(),
        })
        .collect()
}
