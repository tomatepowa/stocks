//! Contexte d'une demande : qui agit, avec quels droits. Lui seul donne accès à la base, et seulement contre un droit
//! (`Contexte::base`) : une opération qui n'en déclare pas ne peut rien lire ni écrire. La connexion rendue porte le nom de l'auteur :
//! tout ce qui s'écrit par elle (journal, mouvements, réceptions, bons, reprises) est à ce nom.
//!
//! L'auteur et ses droits se lisent dans la session de la personne, ou dans le jeton du programme (`session.rs`) ; sans l'un ni
//! l'autre, 401.
//!
//! Un droit donné sur un périmètre ouvre une connexion limitée : la base n'y montre que les lignes de ce périmètre (`001_schema.sql`, partie 5).

use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use deadpool_postgres::{Object, Pool, Transaction};

use super::session::{self, Identite, Personne};
use crate::annuaire::Annuaires;

use super::{Acces, Droit, Droits, Erreur, Motif};

/// Ce que partagent toutes les demandes.
pub struct Etat {
    /// Privé : une connexion se demande à `Contexte::base`.
    pool: Pool,
    /// Client HTTP des sources en ligne.
    http: reqwest::Client,
    /// Port d'écoute HL7, s'il y en a un.
    port_hl7: Option<u16>,
    /// Les pages sont servies en HTTPS : le cookie de session ne part jamais en clair.
    https: bool,
    annuaires: Annuaires,
    /// Droits de toute demande, sans session ni base.
    #[cfg(test)]
    essai: Option<Droits>,
}

impl Etat {
    pub fn nouveau(pool: Pool, http: reqwest::Client, port_hl7: Option<u16>, https: bool, annuaires: Annuaires) -> Arc<Etat> {
        Arc::new(Etat {
            pool,
            http,
            port_hl7,
            https,
            annuaires,
            #[cfg(test)]
            essai: None,
        })
    }

    pub fn annuaires(&self) -> &Annuaires {
        &self.annuaires
    }

    pub fn https(&self) -> bool {
        self.https
    }

    /// Tout est posé à chaque fois : la connexion a servi à une autre demande. `interdits` : droits sensibles qui manquent.
    async fn connexion(&self, auteur: &str, session: Option<i64>, acces: &Acces, interdits: &str) -> Result<Object, Erreur> {
        let liste = |f: fn(&super::droit::Portee) -> &std::collections::BTreeSet<i64>| match acces {
            Acces::Limite(p) => format!("{{{}}}", f(p).iter().map(i64::to_string).collect::<Vec<_>>().join(",")),
            _ => String::new(),
        };
        let (magasins, etablissements, entiers) = (liste(|p| &p.magasins), liste(|p| &p.etablissements), liste(|p| &p.entiers));
        let (puis, proprietaires) = (liste(|p| &p.puis), liste(|p| &p.proprietaires));
        let role = if matches!(acces, Acces::Partout) { "none" } else { "stocks_limite" };
        let c = self.pool.get().await?;
        let requete = c
            .prepare_cached(
                "select set_config('stocks.utilisateur', $1, false), set_config('stocks.session', $2, false), set_config('stocks.interdits', $3, false),
                        set_config('stocks.mes_magasins', $4, false), set_config('stocks.mes_etablissements', $5, false),
                        set_config('stocks.mes_entiers', $6, false), set_config('stocks.mes_puis', $7, false),
                        set_config('stocks.mes_proprietaires', $8, false), set_config('role', $9, false)",
            )
            .await?;
        c.execute(
            &requete,
            &[&auteur, &session.map(|s| s.to_string()).unwrap_or_default(), &interdits, &magasins, &etablissements, &entiers, &puis, &proprietaires, &role],
        )
        .await?;
        Ok(c)
    }
}

pub struct Contexte {
    etat: Arc<Etat>,
    auteur: String,
    droits: Droits,
    personne: Option<Personne>,
}

impl Contexte {
    /// Un programme, pas une personne : il n'a que les droits de son travail.
    pub fn technique(etat: &Arc<Etat>, nom: &str, droits: &'static [Droit]) -> Contexte {
        Contexte { etat: etat.clone(), auteur: nom.into(), droits: Droits::Seulement(droits), personne: None }
    }

    /// Le serveur continue seul ce que cette demande a lancé (un envoi, par exemple).
    pub fn relayer(&self, nom: &str, droits: &'static [Droit]) -> Contexte {
        Contexte::technique(&self.etat, nom, droits)
    }

    /// Nom noté sur ce que fait cette demande.
    pub fn auteur(&self) -> &str {
        &self.auteur
    }

    pub fn personne(&self) -> Option<&Personne> {
        self.personne.as_ref()
    }

    pub fn peut(&self, droit: Droit) -> bool {
        self.droits.comprend(droit)
    }

    pub fn droits(&self) -> Vec<Droit> {
        self.droits.liste()
    }

    /// A-t-on ce droit partout où l'on a `base` ? Pour montrer, dans une opération ouverte par `base`, ce qui relève d'un autre droit.
    pub fn peut_comme(&self, droit: Droit, base: Droit) -> bool {
        self.droits.couvre(droit, &self.droits.acces(base))
    }

    pub fn exiger_comme(&self, droit: Droit, base: Droit) -> Result<(), Erreur> {
        if self.peut_comme(droit, base) { Ok(()) } else { Err(Erreur::droit_manquant(droit)) }
    }

    pub fn peut_partout(&self, droit: Droit) -> bool {
        self.droits.acces(droit) == Acces::Partout
    }

    /// Magasins dont on voit le stock ; `None` : tous.
    pub fn mes_magasins(&self) -> Option<Vec<i64>> {
        match self.droits.acces(Droit::StockLire) {
            Acces::Partout => None,
            Acces::Aucun => Some(Vec::new()),
            Acces::Limite(p) => Some(p.magasins.into_iter().collect()),
        }
    }

    /// Refuse (403) si ce droit manque.
    pub fn exiger(&self, droit: Droit) -> Result<(), Erreur> {
        if self.peut(droit) { Ok(()) } else { Err(Erreur::droit_manquant(droit)) }
    }

    /// Connexion à la base, contre le droit qu'exige l'opération. Une seule à la fois par demande (voir `docs/architecture_cible.md`).
    /// La base n'y montre, et n'y laisse écrire, que ce qui est dans le périmètre de ce droit.
    pub async fn base(&self, droit: Droit) -> Result<Object, Erreur> {
        self.base_pour(&[droit]).await
    }

    /// De même, pour une opération qui demande plusieurs droits : là où on les a tous.
    pub async fn base_pour(&self, droits: &[Droit]) -> Result<Object, Erreur> {
        for d in droits {
            self.exiger(*d)?;
        }
        let acces = self.droits.ensemble(droits);
        // Un programme ne délivre rien : ces droits sont ceux de personnes.
        let interdits: Vec<&str> = match self.personne {
            Some(_) => Droit::SENSIBLES.iter().filter(|d| !self.droits.couvre(**d, &acces)).map(|d| d.nom()).collect(),
            None => Vec::new(),
        };
        self.etat.connexion(&self.auteur, self.personne.as_ref().map(|p| p.session_id), &acces, &interdits.join(",")).await
    }

    /// Connexion à la base sans aucun droit ni périmètre : seulement pour s'identifier et pour son propre mot de passe (`comptes.rs`, vérifié par
    /// les tests de `routes/mod.rs`).
    pub async fn base_de_connexion(&self) -> Result<Object, Erreur> {
        self.etat.connexion(&self.auteur, self.personne.as_ref().map(|p| p.session_id), &Acces::Partout, "").await
    }

    /// Transaction au nom de l'auteur. Abandonnée si elle n'est pas validée (`commit`).
    pub async fn transaction<'a>(&self, c: &'a mut Object) -> Result<Transaction<'a>, Erreur> {
        Ok(c.transaction().await?)
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.etat.http
    }

    pub fn annuaires(&self) -> &Annuaires {
        &self.etat.annuaires
    }

    pub fn port_hl7(&self) -> Option<u16> {
        self.etat.port_hl7
    }
}

/// Personne connectée, même avec un mot de passe provisoire (toute autre demande le refuse) : savoir qui l'on est, changer son mot
/// de passe.
pub struct EnPersonne(pub Contexte);

async fn identifier(parts: &Parts, etat: &Arc<Etat>) -> Result<Contexte, Erreur> {
    #[cfg(test)]
    if let Some(droits) = &etat.essai {
        return Ok(Contexte { etat: etat.clone(), auteur: "essai".into(), droits: droits.clone(), personne: None });
    }
    let h = &parts.headers;
    // La connexion est rendue avant l'opération, qui prend la sienne : une seule à la fois par demande.
    let Identite { auteur, droits, personne } = if let Some(jeton) = session::jeton_de_programme(h) {
        session::programme(&etat.connexion("", None, &Acces::Partout, "").await?, jeton).await?
    } else if let Some(jeton) = session::jeton_de_session(h) {
        session::personne(&etat.connexion("", None, &Acces::Partout, "").await?, &jeton, h).await?
    } else {
        return Err(session::non_identifie("Connectez-vous"));
    };
    Ok(Contexte { etat: etat.clone(), auteur, droits, personne })
}

impl FromRequestParts<Arc<Etat>> for EnPersonne {
    type Rejection = Erreur;

    async fn from_request_parts(parts: &mut Parts, etat: &Arc<Etat>) -> Result<Self, Erreur> {
        let ctx = identifier(parts, etat).await?;
        if ctx.personne.is_none() {
            return Err(session::non_identifie("Connectez-vous"));
        }
        Ok(EnPersonne(ctx))
    }
}

impl FromRequestParts<Arc<Etat>> for Contexte {
    type Rejection = Erreur;

    async fn from_request_parts(parts: &mut Parts, etat: &Arc<Etat>) -> Result<Self, Erreur> {
        let ctx = identifier(parts, etat).await?;
        if ctx.personne.as_ref().is_some_and(|p| p.provisoire) {
            return Err(Erreur { motif: Motif::DroitManquant, message: "Choisissez d'abord votre mot de passe : celui-ci est provisoire".into() });
        }
        Ok(ctx)
    }
}

/// Serveur sans base. `Some` : toute demande a ces droits, une demande permise s'arrête à la base (503) ; `None` : les demandes
/// doivent s'identifier.
#[cfg(test)]
pub fn etat_d_essai(essai: Option<Droits>) -> Arc<Etat> {
    let sans_adresse = deadpool_postgres::Manager::new(tokio_postgres::Config::new(), tokio_postgres::NoTls);
    let mut etat = Etat::nouveau(Pool::builder(sans_adresse).build().unwrap(), reqwest::Client::new(), None, false, Annuaires::default());
    Arc::get_mut(&mut etat).unwrap().essai = essai;
    etat
}
