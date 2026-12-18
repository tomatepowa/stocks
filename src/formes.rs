//! Formes des réponses que la base écrit elle-même en JSON : elles décrivent l'API (documentation, types des écrans), le serveur
//! ne les construit pas. Pour qu'elles ne puissent pas être fausses sans qu'on le voie, `tests/contrat.py` compare chaque
//! réponse reçue par les tests à sa forme.
//!
//! Une réponse reçoit sa forme quand un écran Vue s'en sert. D'ici là, sa route annonce `Value` (« unknown » en TypeScript) : on ne
//! sait rien de son contenu, ce qui est vrai. Les fiches de `schema.rs` (`FicheArticle`…) sont décrites par `api.rs`.
#![allow(dead_code)]

use std::collections::BTreeMap;

use serde_json::Value;
use utoipa::ToSchema;

/// Fait, rien d'autre à rendre.
#[derive(ToSchema)]
pub struct Fait {
    ok: bool,
}

/// Nombre de lignes enregistrées.
#[derive(ToSchema)]
pub struct Lignes {
    lignes: i64,
}

/// Nombre de fiches créées.
#[derive(ToSchema)]
pub struct Crees {
    crees: i64,
}

#[derive(ToSchema)]
pub struct Retires {
    retires: i64,
}

/// Jeton d'une connexion, montré cette seule fois.
#[derive(ToSchema)]
pub struct Jeton {
    jeton: String,
}

#[derive(ToSchema)]
pub struct Connue {
    connue: bool,
}

/// Contenu d'un message HL7, un segment par ligne.
#[derive(ToSchema)]
pub struct Message {
    segments: Vec<String>,
}

#[derive(ToSchema)]
pub struct RejeuFait {
    traites: i64,
    erreurs: i64,
}

#[derive(ToSchema)]
pub struct EnvoiFait {
    messages: i64,
    /// Parmi eux, ceux que le destinataire n'a pas encore reçus.
    en_attente: i64,
}

// ------------------------------------------------------------------ Fichiers

/// Une fiche, quel que soit son fichier ; ses champs sont ceux que donne `Fichiers` (`FicheArticle`, `FicheMagasin`…).
#[derive(ToSchema)]
pub struct Fiche {
    id: i64,
    #[serde(flatten)]
    champs: BTreeMap<String, Value>,
}

/// Champs à enregistrer, ceux que donne `Saisies` (`SaisieArticle`…) ; les autres clés sont ignorées, un texte vide efface le champ.
#[derive(ToSchema)]
pub struct SaisieFiche {
    /// Ce que la base demande de confirmer (« À confirmer : … ») a été vérifié.
    _confirme: Option<bool>,
    #[serde(flatten)]
    champs: BTreeMap<String, Value>,
}

/// Valeur déjà saisie dans un champ, et nombre de fiches qui la portent.
#[derive(ToSchema)]
pub struct ValeurSaisie {
    valeur: String,
    nombre: i64,
}

#[derive(ToSchema)]
pub struct EvenementJournal {
    id: i64,
    le: String,
    utilisateur: String,
    /// Création, modification ou suppression.
    operation: String,
    #[schema(required = true)]
    avant: Option<BTreeMap<String, Value>>,
    #[schema(required = true)]
    apres: Option<BTreeMap<String, Value>>,
}

/// Paramètre général.
#[derive(ToSchema)]
pub struct Parametre {
    id: i64,
    cle: String,
    libelle: String,
    valeur: String,
    /// `texte`, `entier`, `booleen` ou `choix`.
    genre: String,
    #[schema(required = true)]
    choix: Option<Vec<String>>,
    #[schema(required = true)]
    aide: Option<String>,
    groupe: String,
    ordre: i64,
}

/// Paramètres à changer : clé → valeur (texte, nombre, ou booléen pour « oui » et « non »).
#[derive(ToSchema)]
pub struct ValeursParametres(BTreeMap<String, Value>);

// ------------------------------------------------------------------ Mouvements

/// Mouvement qui vient d'être enregistré : ses champs (voir aussi `FicheMouvement`), et de quoi l'afficher.
#[derive(ToSchema)]
pub struct MouvementCree {
    id: i64,
    r#type: String,
    le: String,
    article_id: i64,
    quantite: f64,
    #[schema(required = true)]
    reference_id: Option<i64>,
    #[schema(required = true)]
    lot: Option<String>,
    #[schema(required = true)]
    peremption: Option<String>,
    #[schema(required = true)]
    numero_serie: Option<String>,
    #[schema(required = true)]
    reception_id: Option<i64>,
    #[schema(required = true)]
    bon_id: Option<i64>,
    /// Code et désignation de l'article.
    _article: String,
    _unite: String,
    /// Numéro de la réception (REC…), pour une entrée.
    #[schema(required = true)]
    _reception: Option<String>,
    /// Magasin d'arrivée.
    #[schema(required = true)]
    _magasin: Option<String>,
    /// Numéro du bon, sur la première ligne d'un bon.
    _bon: Option<String>,
}

#[derive(ToSchema)]
pub struct PoseFaite {
    /// Réception créée avec la pose, s'il y en a une.
    #[schema(required = true)]
    reception: Option<String>,
    bon: String,
    bon_id: i64,
    sorties: Vec<MouvementCree>,
}

#[derive(ToSchema)]
pub struct LotConnu {
    lot: String,
    #[schema(required = true)]
    peremption: Option<String>,
    #[schema(required = true)]
    gtin: Option<String>,
    #[schema(required = true)]
    produit: Option<String>,
    /// Quantité encore en stock dans le magasin d'arrivée.
    ici: f64,
    ailleurs: f64,
    #[schema(required = true)]
    recu_le: Option<String>,
    du_fournisseur: bool,
}

/// Produit sous convention de dépôt.
#[derive(ToSchema)]
pub struct ProduitConvenu {
    article_id: i64,
    reference_id: i64,
    convention_id: i64,
    convention: String,
    convenu: f64,
    depot: f64,
    produit: String,
    /// Produit pris d'office pour cet article.
    retenu: bool,
}

// ------------------------------------------------------------------ Produits en sus, séjours

#[derive(ToSchema)]
pub struct Indication {
    id: i64,
    indication: String,
}

#[derive(ToSchema)]
pub struct IndicationsPossibles {
    /// Il y a une indication à demander.
    demander: bool,
    /// Produit en sus : l'indication est attendue.
    en_sus: bool,
    obligatoire: bool,
    #[schema(required = true)]
    ucd7: Option<String>,
    derogatoires: Vec<AccesDerogatoire>,
    /// Coûteux de la HAD : sans indication, mais avec son séjour.
    couteux: bool,
    /// DMI en sus : de même.
    dmi: bool,
    indications: Vec<IndicationPossible>,
}

#[derive(ToSchema)]
pub struct AccesDerogatoire {
    code: String,
    #[schema(required = true)]
    libelle: Option<String>,
}

#[derive(ToSchema)]
pub struct IndicationPossible {
    code: String,
    champ: String,
    #[schema(required = true)]
    libelle: Option<String>,
    #[schema(required = true)]
    classe: Option<String>,
    #[schema(required = true)]
    inscription: Option<String>,
    #[schema(required = true)]
    debut: Option<String>,
    #[schema(required = true)]
    fin: Option<String>,
    /// Code commun à tous les produits.
    tous: bool,
    #[schema(required = true)]
    en_cours: Option<bool>,
}

#[derive(ToSchema)]
pub struct SejoursProposes {
    /// L'établissement reçoit ses séjours du dossier patient ; sinon la saisie reste libre.
    relie: bool,
    /// Réglage `sejour_connu`.
    regle: String,
    /// Réglage `sejour_dates`.
    regle_dates: String,
    sejours: Vec<SejourPropose>,
}

#[derive(ToSchema)]
pub struct SejourPropose {
    id: i64,
    numero: String,
    ipp: String,
    #[schema(required = true)]
    patient: Option<String>,
    #[schema(required = true)]
    naissance: Option<String>,
    #[schema(required = true)]
    sexe: Option<String>,
    #[schema(required = true)]
    statut_identite: Option<String>,
    statut: String,
    #[schema(required = true)]
    classe: Option<String>,
    #[schema(required = true)]
    entree_le: Option<String>,
    #[schema(required = true)]
    sortie_le: Option<String>,
    /// Pourquoi une sortie d'aujourd'hui serait hors des dates du séjour.
    #[schema(required = true)]
    ecart: Option<String>,
    #[schema(required = true)]
    chambre: Option<String>,
    #[schema(required = true)]
    lit: Option<String>,
    #[schema(required = true)]
    uf_id: Option<i64>,
    #[schema(required = true)]
    uf: Option<String>,
    #[schema(required = true)]
    service_id: Option<i64>,
}

// ------------------------------------------------------------------ Achats

#[derive(ToSchema)]
pub struct CommandeCreee {
    id: i64,
    code: String,
    statut: String,
    fournisseur: String,
    lignes: i64,
    #[schema(required = true)]
    montant: Option<f64>,
}
