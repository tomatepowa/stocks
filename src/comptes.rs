//! Connexion, comptes, profils et programmes. Un compte se désactive, il ne s'efface pas. Un mot de passe ou un jeton ne ressort
//! jamais d'ici, sauf celui que le serveur vient de tirer, montré une fois. Les règles qui tiennent quoi qu'il arrive (dernier
//! administrateur, sessions fermées, périmètre) sont en base (`024_comptes.sql`).

use std::sync::{Arc, LazyLock};

use argon2::password_hash::rand_core::{OsRng, RngCore};
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use deadpool_postgres::{Object, Transaction};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::Semaphore;
use utoipa::ToSchema;

use crate::annuaire::{Depart, Oidc};
use crate::socle::{Contexte, Droit, Erreur, Etat, Motif};

const LONGUEUR_MIN: usize = 12;
/// Au-delà, hacher ne sert qu'à occuper le serveur.
const LONGUEUR_MAX: usize = 200;

fn refuse(motif: Motif, message: impl Into<String>) -> Erreur {
    Erreur { motif, message: message.into() }
}

// ------------------------------------------------------------------ Mots de passe et jetons

/// Un hachage prend 20 Mo et un cœur pendant quelques centièmes de seconde : pas plus de quelques-uns à la fois.
static HACHAGES: Semaphore = Semaphore::const_new(4);
/// Empreinte de rien : un identifiant inconnu prend le même temps qu'un mauvais mot de passe.
static EMPREINTE_VIDE: LazyLock<String> = LazyLock::new(|| empreinte(&jeton()));

fn empreinte(mot_de_passe: &str) -> String {
    let sel = SaltString::generate(&mut OsRng);
    Argon2::default().hash_password(mot_de_passe.as_bytes(), &sel).expect("Argon2id").to_string()
}

async fn en_fond<T: Send + 'static>(travail: impl FnOnce() -> T + Send + 'static) -> Result<T, Erreur> {
    let _place = HACHAGES.acquire().await.map_err(|_| Erreur::interne("Serveur en cours d'arrêt"))?;
    tokio::task::spawn_blocking(travail).await.map_err(|_| Erreur::interne("Vérification du mot de passe interrompue"))
}

async fn hacher(mot_de_passe: String) -> Result<String, Erreur> {
    en_fond(move || empreinte(&mot_de_passe)).await
}

/// `attendue` absente : comparé à une empreinte de rien, donc faux.
async fn correspond(mot_de_passe: String, attendue: Option<String>) -> Result<bool, Erreur> {
    en_fond(move || {
        let attendue = attendue.as_deref().unwrap_or(&EMPREINTE_VIDE);
        PasswordHash::new(attendue).is_ok_and(|e| Argon2::default().verify_password(mot_de_passe.as_bytes(), &e).is_ok())
    })
    .await
}

fn jeton() -> String {
    let mut octets = [0u8; 32];
    OsRng.fill_bytes(&mut octets);
    octets.iter().map(|o| format!("{o:02x}")).collect()
}

/// Mot de passe provisoire, facile à dicter : « kemu-7pra-xofi-92ht ». 32 signes, sans ceux qui se confondent : 80 bits.
fn mot_de_passe_provisoire() -> String {
    const SIGNES: &[u8; 32] = b"abcdefghijkmnpqrstuvwxyz23456789";
    let mut octets = [0u8; 16];
    OsRng.fill_bytes(&mut octets);
    let signes: Vec<char> = octets.iter().map(|o| SIGNES[usize::from(o % 32)].into()).collect();
    signes.chunks(4).map(String::from_iter).collect::<Vec<_>>().join("-")
}

/// Ce que tout le monde essaie en premier. Un mot de passe est refusé s'il ne reste presque aucune lettre une fois ces mots, les
/// chiffres et la ponctuation retirés. Les plus longs d'abord.
const MOTS_COURANTS: &[&str] = &[
    "abcdefghijklmnopqrstuvwxyz", "administrateur", "administrator", "pharmacienne", "motdepasse", "azertyuiop", "qsdfghjklm", "qwertyuiop",
    "provisoire", "pharmacien", "pharmacie", "bienvenue", "password", "passwrd", "chouchou", "iloveyou", "septembre", "clinique", "changeme",
    "economat", "welcome", "bonjour", "jetaime", "hopital", "janvier", "fevrier", "juillet", "octobre", "novembre", "decembre", "wxcvbn", "azerty",
    "qwerty", "abcdef", "soleil", "doudou", "loulou", "pharma", "stocks", "secret", "stock", "sante", "admin", "avril", "mars", "juin", "aout", "mai",
];

/// Refuse un mot de passe trop court ou trop facile à deviner.
fn verifier_force(mot_de_passe: &str, personne: &[&str]) -> Result<(), Erreur> {
    let n = mot_de_passe.chars().count();
    if n < LONGUEUR_MIN {
        return Err(Erreur::invalide(format!("Mot de passe trop court : {LONGUEUR_MIN} caractères au moins (une phrase convient très bien)")));
    }
    if n > LONGUEUR_MAX {
        return Err(Erreur::invalide(format!("Mot de passe trop long : {LONGUEUR_MAX} caractères au plus")));
    }
    let simple = |t: &str| -> String { t.to_lowercase().chars().map(sans_accent).collect() };
    let brut = simple(mot_de_passe);
    if personne.iter().map(|p| simple(p)).any(|p| p.chars().count() >= 4 && brut.contains(&p)) {
        return Err(Erreur::invalide("Mot de passe trop facile à deviner : il contient votre nom ou votre identifiant"));
    }
    let mut reste: String = brut.chars().filter(|c| c.is_alphabetic()).collect();
    for mot in MOTS_COURANTS {
        reste = reste.replace(mot, "");
    }
    let mut differents: Vec<char> = brut.chars().collect();
    differents.sort_unstable();
    differents.dedup();
    if reste.chars().count() < 4 || differents.len() < 5 {
        return Err(Erreur::invalide("Mot de passe trop facile à deviner : évitez les mots courants, les suites et les dates"));
    }
    Ok(())
}

fn sans_accent(c: char) -> char {
    match c {
        'à' | 'â' | 'ä' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'î' | 'ï' => 'i',
        'ô' | 'ö' => 'o',
        'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        c => c,
    }
}

// ------------------------------------------------------------------ Connexion

#[derive(Deserialize, ToSchema)]
pub struct Identifiants {
    identifiant: String,
    mot_de_passe: String,
}

/// Ouvre une session et rend son jeton. Même refus que l'identifiant existe ou non, que le compte soit actif ou non.
pub async fn connecter(etat: &Arc<Etat>, Identifiants { identifiant, mot_de_passe }: Identifiants) -> Result<String, Erreur> {
    let ctx = Contexte::technique(etat, "connexion", &[]);
    let identifiant = identifiant.trim().to_lowercase();
    if identifiant.is_empty() || mot_de_passe.is_empty() {
        return Err(Erreur::invalide("Indiquez votre identifiant et votre mot de passe"));
    }
    let incorrect = || refuse(Motif::NonIdentifie, "Identifiant ou mot de passe incorrect");
    let c = ctx.base_de_connexion().await?;
    compter_essai(&c, &identifiant).await?;
    let compte = c
        .query_opt(
            "select c.id, c.origine, s.empreinte from compte c left join compte_secret s on s.compte_id = c.id
              where c.identifiant = $1 and compte_utilisable(c)",
            &[&identifiant],
        )
        .await?
        .map(|l| (l.get::<_, i64>(0), l.get::<_, String>(1), l.get::<_, Option<String>>(2)));
    drop(c); // pas de connexion occupée pendant un hachage, ni en attendant l'annuaire
    if let (Some((compte, origine, _)), Some(ldap)) = (&compte, &etat.annuaires().ldap) {
        if origine == "ldap" {
            let personne = ldap.reconnaitre(&identifiant, &mot_de_passe).await?.ok_or_else(incorrect)?;
            return ouvrir_session(&ctx, *compte, Preuve::Annuaire { origine, reference: &personne.reference }, &identifiant).await?.ok_or_else(incorrect);
        }
    }
    let compte = compte.filter(|(_, origine, _)| origine == "local").and_then(|(id, _, empreinte)| Some((id, empreinte?)));
    let bon = correspond(mot_de_passe, compte.as_ref().map(|(_, e)| e.clone())).await?;
    let Some((compte, attendue)) = compte.filter(|_| bon) else { return Err(incorrect()) };
    ouvrir_session(&ctx, compte, Preuve::MotDePasse(&attendue), &identifiant).await?.ok_or_else(incorrect)
}

/// Ce qui vient de prouver l'identité, revérifié dans la transaction qui ouvre la session.
enum Preuve<'a> {
    /// Empreinte du mot de passe accepté.
    MotDePasse(&'a str),
    Annuaire { origine: &'a str, reference: &'a str },
}

/// Ouvre la session et rend son jeton ; rien si le compte a changé entre-temps, ou s'il est à une autre personne de l'annuaire.
async fn ouvrir_session(ctx: &Contexte, compte: i64, preuve: Preuve<'_>, identifiant: &str) -> Result<Option<String>, Erreur> {
    let mut c = ctx.base_de_connexion().await?;
    let tx = ctx.transaction(&mut c).await?;
    let bon = match preuve {
        Preuve::MotDePasse(empreinte) => {
            tx.query_opt(
                "select 1 from compte c join compte_secret s on s.compte_id = c.id
                  where c.id = $1 and c.origine = 'local' and s.empreinte = $2 and compte_utilisable(c) for share",
                &[&compte, &empreinte],
            )
            .await?
        }
        Preuve::Annuaire { origine, reference } => {
            let l = tx
                .query_opt(
                    "select reference_externe from compte c where id = $1 and origine = $2 and coalesce(reference_externe, $3) = $3 and compte_utilisable(c) for update",
                    &[&compte, &origine, &reference],
                )
                .await?;
            if l.as_ref().is_some_and(|l| l.get::<_, Option<String>>(0).is_none()) {
                tx.execute("update compte set reference_externe = $2 where id = $1", &[&compte, &reference]).await?;
            }
            l
        }
    };
    if bon.is_none() {
        return Ok(None);
    }
    tx.execute("delete from essai_connexion where identifiant = encode(sha256($1), 'hex')", &[&identifiant.as_bytes()]).await?;
    tx.execute("delete from session where ouverte_le < now() - interval '1 day'", &[]).await?;
    let jeton = jeton();
    tx.execute("insert into session (compte_id, empreinte) values ($1, encode(sha256($2), 'hex'))", &[&compte, &jeton.as_bytes()]).await?;
    tx.commit().await?;
    Ok(Some(jeton))
}

/// Ce que propose la page de connexion : le bouton de l'annuaire, s'il y en a un.
pub fn moyens(etat: &Arc<Etat>) -> Value {
    json!({ "oidc": etat.annuaires().oidc.as_ref().map(|o| &o.libelle), "ldap": etat.annuaires().ldap.is_some() })
}

fn oidc(etat: &Arc<Etat>) -> Result<&Oidc, Erreur> {
    etat.annuaires().oidc.as_ref().ok_or_else(|| Erreur::introuvable("La connexion par l'annuaire n'est pas réglée sur ce serveur"))
}

/// Départ vers le fournisseur OIDC : ce que le navigateur garde, et l'adresse où l'envoyer.
pub async fn partir_oidc(etat: &Arc<Etat>) -> Result<(Depart, String), Erreur> {
    let depart = Depart { etat: jeton(), nonce: jeton(), verificateur: jeton() };
    let adresse = oidc(etat)?.partir(Contexte::technique(etat, "connexion", &[]).http(), &depart).await?;
    Ok((depart, adresse))
}

/// Retour du fournisseur : ouvre la session du compte relié à cette personne, ou, la première fois, de celui qui porte son identifiant.
pub async fn revenir_oidc(etat: &Arc<Etat>, depart: &Depart, code: &str) -> Result<String, Erreur> {
    let ctx = Contexte::technique(etat, "connexion", &[]);
    let personne = oidc(etat)?.revenir(ctx.http(), depart, code).await?;
    let compte: Option<i64> = ctx
        .base_de_connexion()
        .await?
        .query_opt(
            "select id from compte where origine = 'oidc' and (reference_externe = $1 or reference_externe is null and identifiant = $2)
              order by reference_externe is null limit 1",
            &[&personne.reference, &personne.identifiant],
        )
        .await?
        .map(|l| l.get(0));
    let inconnu = || refuse(Motif::NonIdentifie, "Aucun compte actif ne vous correspond dans ce logiciel : demandez à une personne qui gère les comptes");
    let preuve = Preuve::Annuaire { origine: "oidc", reference: &personne.reference };
    ouvrir_session(&ctx, compte.ok_or_else(inconnu)?, preuve, &personne.identifiant).await?.ok_or_else(inconnu)
}

/// Compte l'essai avant de le vérifier : en lancer cent à la fois ne fait pas passer à travers. À partir du cinquième, attente de
/// 30 s, doublée à chaque fois, 15 min au plus ; oublié après un jour.
async fn compter_essai(c: &Object, identifiant: &str) -> Result<(), Erreur> {
    c.execute("delete from essai_connexion where dernier < now() - interval '1 day'", &[]).await?;
    let essai = c
        .query_opt(
            "insert into essai_connexion as e (identifiant) values (encode(sha256($1), 'hex'))
             on conflict (identifiant) do update set echecs = e.echecs + 1, dernier = now(), attendre_jusqu_a = case when e.echecs + 1 >= 5
                then now() + least(interval '15 minutes', interval '30 seconds' * power(2, least(e.echecs - 4, 10))) end
              where e.attendre_jusqu_a is null or e.attendre_jusqu_a <= now()
             returning 1",
            &[&identifiant.as_bytes()],
        )
        .await?;
    if essai.is_some() {
        return Ok(());
    }
    let attente: i32 = c
        .query_one(
            "select greatest(1, coalesce(max(ceil(extract(epoch from attendre_jusqu_a - now()))), 1))::int from essai_connexion
              where identifiant = encode(sha256($1), 'hex')",
            &[&identifiant.as_bytes()],
        )
        .await?
        .get(0);
    let delai = if attente >= 60 { format!("{} min", (attente + 59) / 60) } else { format!("{attente} s") };
    Err(refuse(Motif::TropDEssais, format!("Trop d'essais : réessayez dans {delai}")))
}

/// Ferme la session de ce jeton, si elle existe encore.
pub async fn deconnecter(etat: &Arc<Etat>, jeton: &str) -> Result<(), Erreur> {
    let c = Contexte::technique(etat, "connexion", &[]).base_de_connexion().await?;
    c.execute("delete from session where empreinte = encode(sha256($1), 'hex')", &[&jeton.as_bytes()]).await?;
    Ok(())
}

fn compte_de(ctx: &Contexte) -> Result<i64, Erreur> {
    ctx.personne().map(|p| p.compte_id).ok_or_else(|| refuse(Motif::NonIdentifie, "Connectez-vous"))
}

/// La personne connectée et la liste de ses droits.
pub async fn qui_suis_je(ctx: &Contexte) -> Result<Value, Erreur> {
    let id = compte_de(ctx)?;
    let c = ctx.base_de_connexion().await?;
    let l = c
        .query_one(
            "select identifiant, nom, prenom, (select valeur::int from parametre where cle = 'session_inactivite_min'), origine from compte where id = $1",
            &[&id],
        )
        .await?;
    let provisoire = ctx.personne().is_some_and(|p| p.provisoire);
    Ok(json!({
        "id": id, "identifiant": l.get::<_, String>(0), "nom": l.get::<_, String>(1), "prenom": l.get::<_, Option<String>>(2),
        "origine": l.get::<_, String>(4), "mot_de_passe_provisoire": provisoire, "inactivite_min": l.get::<_, i32>(3),
        "droits": if provisoire { Vec::new() } else { ctx.droits() }, "magasins": ctx.mes_magasins(),
    }))
}

#[derive(Deserialize, ToSchema)]
pub struct MotDePasse {
    ancien: String,
    nouveau: String,
}

/// Change son propre mot de passe. Ses autres sessions se ferment.
pub async fn changer_mot_de_passe(ctx: &Contexte, MotDePasse { ancien, nouveau }: MotDePasse) -> Result<(), Erreur> {
    let id = compte_de(ctx)?;
    let c = ctx.base_de_connexion().await?;
    let l = c
        .query_opt(
            "select c.identifiant, c.nom, coalesce(c.prenom, ''), s.empreinte from compte c join compte_secret s on s.compte_id = c.id where c.id = $1",
            &[&id],
        )
        .await?
        .ok_or_else(|| Erreur::invalide("Le mot de passe de ce compte n'est pas tenu ici"))?;
    let (identifiant, nom, prenom, attendue): (String, String, String, String) = (l.get(0), l.get(1), l.get(2), l.get(3));
    // Un poste laissé ouvert ne sert pas à deviner le mot de passe : ces essais comptent avec ceux de la connexion.
    compter_essai(&c, &identifiant).await?;
    drop(c);
    if !correspond(ancien.clone(), Some(attendue.clone())).await? {
        return Err(Erreur::invalide("Le mot de passe actuel n'est pas le bon"));
    }
    let force = if ancien == nouveau {
        Err(Erreur::invalide("Le nouveau mot de passe est le même que l'ancien"))
    } else {
        verifier_force(&nouveau, &[&identifiant, &nom, &prenom])
    };
    let nouvelle = if force.is_ok() { hacher(nouveau).await? } else { String::new() };
    let c = ctx.base_de_connexion().await?;
    c.execute("delete from essai_connexion where identifiant = encode(sha256($1), 'hex')", &[&identifiant.as_bytes()]).await?;
    force?;
    let n = c
        .execute(
            "update compte_secret set empreinte = $2, provisoire = false, change_le = now() where compte_id = $1 and empreinte = $3",
            &[&id, &nouvelle, &attendue],
        )
        .await?;
    if n == 0 { Err(Erreur::conflit("Le mot de passe vient d'être changé ailleurs")) } else { Ok(()) }
}

// ------------------------------------------------------------------ Comptes

/// Comptes, avec leurs profils ; rien de leur mot de passe, sinon qu'il est provisoire.
pub async fn lister(ctx: &Contexte) -> Result<String, Erreur> {
    let c = ctx.base(Droit::ComptesGerer).await?;
    Ok(c.query_one(
        "select coalesce(json_agg(x order by not x.utilisable, x.nom, x.prenom, x.id), '[]')::text from (
            select c.id, c.identifiant, c.nom, c.prenom, c.actif, c.fin_le, c.origine, compte_utilisable(c) utilisable,
                   coalesce(s.provisoire, false) mot_de_passe_provisoire,
                   array(select distinct cp.profil_id from compte_profil cp where cp.compte_id = c.id order by cp.profil_id) profils,
                   coalesce((select json_agg(json_build_object('profil_id', cp.profil_id, 'perimetre', cp.perimetre, 'perimetre_id', cp.perimetre_id,
                                                               'lieu', libelle_perimetre(cp.perimetre, cp.perimetre_id)) order by cp.profil_id, cp.id)
                               from compte_profil cp where cp.compte_id = c.id), '[]') attributions
              from compte c left join compte_secret s on s.compte_id = c.id) x",
        &[],
    )
    .await?
    .get(0))
}

/// Profil donné à un compte.
#[derive(Default, Deserialize, serde::Serialize, ToSchema)]
#[serde(default)]
pub struct Attribution {
    profil_id: i64,
    /// `partout` (par défaut), `entite_juridique`, `etablissement`, `pui` ou `magasin`.
    perimetre: Option<String>,
    /// Le lieu, sauf pour `partout`.
    perimetre_id: Option<i64>,
}

impl Attribution {
    fn cle(&self) -> (i64, &str, Option<i64>) {
        (self.profil_id, self.perimetre.as_deref().unwrap_or("partout"), self.perimetre_id)
    }
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct NouveauCompte {
    identifiant: String,
    nom: String,
    prenom: Option<String>,
    /// Dernier jour où la personne peut se connecter.
    fin_le: Option<String>,
    profils: Vec<Attribution>,
    /// Qui vérifie son mot de passe : `local` (par défaut), `oidc` ou `ldap`. L'annuaire la reconnaît à son identifiant la première fois.
    origine: Option<String>,
}

/// Refuse un annuaire que ce serveur ne connaît pas : le compte ne pourrait pas entrer.
fn verifier_origine(ctx: &Contexte, origine: &str) -> Result<(), Erreur> {
    let regle = match origine {
        "local" => true,
        "oidc" => ctx.annuaires().oidc.is_some(),
        "ldap" => ctx.annuaires().ldap.is_some(),
        _ => return Err(Erreur::invalide("Origine d'un compte : local, oidc ou ldap")),
    };
    if regle { Ok(()) } else { Err(Erreur::invalide("Cet annuaire n'est pas réglé sur ce serveur")) }
}

/// Compte et, s'il est local, mot de passe provisoire, montré cette seule fois.
pub async fn creer(ctx: &Contexte, corps: NouveauCompte) -> Result<Value, Erreur> {
    ctx.exiger(Droit::ComptesGerer)?;
    let origine = corps.origine.as_deref().unwrap_or("local");
    verifier_origine(ctx, origine)?;
    let mot_de_passe = (origine == "local").then(mot_de_passe_provisoire);
    let nouvelle = match &mot_de_passe {
        Some(m) => Some(hacher(m.clone()).await?),
        None => None,
    };
    let mut c = ctx.base(Droit::ComptesGerer).await?;
    let tx = ctx.transaction(&mut c).await?;
    let id: i64 = tx
        .query_one(
            "insert into compte (identifiant, nom, prenom, fin_le, origine) values (lower($1), $2, $3, $4::text::date, $5) returning id",
            &[&corps.identifiant, &corps.nom, &corps.prenom, &corps.fin_le, &origine],
        )
        .await?
        .get(0);
    if let Some(nouvelle) = nouvelle {
        poser_secret(&tx, id, &corps.identifiant.to_lowercase(), &nouvelle, true).await?;
    }
    attribuer(&tx, id, &corps.profils).await?;
    tx.commit().await?;
    Ok(json!({ "id": id, "mot_de_passe": mot_de_passe }))
}

async fn attribuer(tx: &Transaction<'_>, compte: i64, profils: &[Attribution]) -> Result<(), Erreur> {
    let voulus = serde_json::to_string(&profils.iter().map(|p| { let (p, g, i) = p.cle(); json!({"p": p, "g": g, "i": i}) }).collect::<Vec<_>>()).unwrap_or_default();
    tx.execute(
        "delete from compte_profil where compte_id = $1 and not exists (select 1 from json_to_recordset($2::text::json) v(p bigint, g text, i bigint)
            where v.p = profil_id and v.g = perimetre and v.i is not distinct from perimetre_id)",
        &[&compte, &voulus],
    )
    .await?;
    for p in profils {
        tx.execute(
            "insert into compte_profil (compte_id, profil_id, perimetre, perimetre_id) values ($1, $2, $3, $4) on conflict do nothing",
            &[&compte, &p.profil_id, &p.perimetre.as_deref().unwrap_or("partout"), &p.perimetre_id],
        )
        .await?;
    }
    Ok(())
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Compte {
    nom: String,
    prenom: Option<String>,
    /// Absent : inchangé.
    actif: Option<bool>,
    /// Dernier jour où la personne peut se connecter ; absent : pas de fin.
    fin_le: Option<String>,
    /// Ceux qu'elle garde ou reçoit ; les autres lui sont retirés. Absent : inchangés.
    profils: Option<Vec<Attribution>>,
    /// Qui vérifie son mot de passe ; absent : inchangé. Passé à un annuaire, son mot de passe d'ici est effacé ; repassé en `local`, il lui
    /// en faut un provisoire.
    origine: Option<String>,
}

pub async fn modifier(ctx: &Contexte, id: i64, corps: Compte) -> Result<(), Erreur> {
    ctx.exiger(Droit::ComptesGerer)?;
    if let Some(origine) = &corps.origine {
        verifier_origine(ctx, origine)?;
    }
    let mut c = ctx.base(Droit::ComptesGerer).await?;
    let tx = ctx.transaction(&mut c).await?;
    tx.query_opt("select 1 from compte where id = $1 for update", &[&id]).await?.ok_or_else(|| Erreur::introuvable("Compte inconnu"))?;
    let lignes = tx.query("select profil_id, perimetre, perimetre_id from compte_profil where compte_id = $1 order by 1, 2, 3", &[&id]).await?;
    let avant: Vec<(i64, &str, Option<i64>)> = lignes.iter().map(|l| (l.get(0), l.get(1), l.get(2))).collect();
    if let Some(profils) = &corps.profils {
        let mut voulus: Vec<_> = profils.iter().map(Attribution::cle).collect();
        voulus.sort_unstable();
        voulus.dedup();
        if voulus != avant && ctx.personne().is_some_and(|p| p.compte_id == id) {
            return Err(refuse(Motif::DroitManquant, "Personne ne change ses propres profils : demandez à une autre personne qui gère les comptes"));
        }
        attribuer(&tx, id, profils).await?;
    }
    tx.execute(
        "update compte set nom = $2, prenom = $3, actif = coalesce($4, actif), fin_le = $5::text::date, origine = coalesce($6, origine) where id = $1",
        &[&id, &corps.nom, &corps.prenom, &corps.actif, &corps.fin_le, &corps.origine],
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Nouveau mot de passe provisoire (oubli), montré cette seule fois. Les sessions du compte se ferment.
pub async fn reinitialiser(ctx: &Contexte, id: i64) -> Result<Value, Erreur> {
    ctx.exiger(Droit::ComptesGerer)?;
    let mot_de_passe = mot_de_passe_provisoire();
    let nouvelle = hacher(mot_de_passe.clone()).await?;
    let mut c = ctx.base(Droit::ComptesGerer).await?;
    let tx = ctx.transaction(&mut c).await?;
    let identifiant: String = tx
        .query_opt("select identifiant from compte where id = $1 and origine = 'local'", &[&id])
        .await?
        .ok_or_else(|| Erreur::introuvable("Compte inconnu, ou dont le mot de passe n'est pas tenu ici"))?
        .get(0);
    poser_secret(&tx, id, &identifiant, &nouvelle, true).await?;
    tx.commit().await?;
    Ok(json!({ "id": id, "mot_de_passe": mot_de_passe }))
}

/// Pose ou remplace le mot de passe, et oublie les essais ratés.
async fn poser_secret(tx: &Transaction<'_>, id: i64, identifiant: &str, empreinte: &str, provisoire: bool) -> Result<(), Erreur> {
    tx.execute(
        "insert into compte_secret (compte_id, empreinte, provisoire) values ($1, $2, $3)
         on conflict (compte_id) do update set empreinte = excluded.empreinte, provisoire = excluded.provisoire, change_le = now()",
        &[&id, &empreinte, &provisoire],
    )
    .await?;
    tx.execute("delete from essai_connexion where identifiant = encode(sha256($1), 'hex')", &[&identifiant.as_bytes()]).await?;
    Ok(())
}

/// Derniers changements des comptes, des profils et des programmes : qui, quand, sur quoi.
pub async fn historique(ctx: &Contexte) -> Result<String, Erreur> {
    let c = ctx.base(Droit::ComptesGerer).await?;
    Ok(c.query_one(
        "select coalesce(json_agg(x order by x.id desc), '[]')::text from (
            select j.id, j.le, j.utilisateur, j.operation, j.table_nom as fichier, j.avant, j.apres,
                   coalesce((select nom_du_compte(c) from compte c where c.id = case j.table_nom when 'compte' then j.ligne_id else (v.d ->> 'compte_id')::bigint end),
                            (select libelle from programme p where j.table_nom = 'programme' and p.id = j.ligne_id), v.d ->> 'libelle') as objet,
                   coalesce((select libelle from profil p where p.id = (v.d ->> 'profil_id')::bigint), v.d ->> 'profil_id') as profil
              from journal j cross join lateral (select coalesce(j.apres, j.avant) d) v
             where j.table_nom in ('compte', 'compte_profil', 'profil', 'profil_droit', 'programme')
             order by j.id desc limit 200) x",
        &[],
    )
    .await?
    .get(0))
}

// ------------------------------------------------------------------ Profils

/// Qui donne des profils aux comptes doit pouvoir les lire.
fn droit_de_lire_les_profils(ctx: &Contexte) -> Droit {
    if ctx.peut(Droit::ProfilsGerer) { Droit::ProfilsGerer } else { Droit::ComptesGerer }
}

pub async fn profils(ctx: &Contexte) -> Result<String, Erreur> {
    let c = ctx.base(droit_de_lire_les_profils(ctx)).await?;
    Ok(c.query_one(
        "select coalesce(json_agg(x order by not x.tous_droits, x.libelle), '[]')::text from (
            select p.*, array(select droit from profil_droit d where d.profil_id = p.id order by droit) droits,
                   (select count(*) from compte_profil cp where cp.profil_id = p.id) comptes
              from profil p) x",
        &[],
    )
    .await?
    .get(0))
}

/// Les droits du serveur, par domaine, sous leur libellé.
pub fn droits(ctx: &Contexte) -> Result<Value, Erreur> {
    ctx.exiger(droit_de_lire_les_profils(ctx))?;
    let decrire = |d: &Droit| json!({ "droit": d, "libelle": d.libelle(), "du_groupe": d.du_groupe() });
    Ok(Droit::PAR_DOMAINE.iter().map(|(nom, l)| json!({ "domaine": nom, "droits": l.iter().map(decrire).collect::<Vec<_>>() })).collect())
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Profil {
    libelle: String,
    description: Option<String>,
    droits: Vec<Droit>,
}

pub async fn creer_profil(ctx: &Contexte, corps: Profil) -> Result<Value, Erreur> {
    let mut c = ctx.base(Droit::ProfilsGerer).await?;
    let tx = ctx.transaction(&mut c).await?;
    let id: i64 = tx.query_one("insert into profil (libelle, description) values ($1, $2) returning id", &[&corps.libelle, &corps.description]).await?.get(0);
    poser_droits(&tx, id, &corps.droits).await?;
    tx.commit().await?;
    Ok(json!({ "id": id }))
}

async fn poser_droits(tx: &Transaction<'_>, profil: i64, droits: &[Droit]) -> Result<(), Erreur> {
    let noms: Vec<&str> = droits.iter().map(|d| d.nom()).collect();
    tx.execute("delete from profil_droit where profil_id = $1 and droit <> all($2)", &[&profil, &noms]).await?;
    tx.execute("insert into profil_droit (profil_id, droit) select $1, x from unnest($2::text[]) x on conflict do nothing", &[&profil, &noms]).await?;
    Ok(())
}

pub async fn modifier_profil(ctx: &Contexte, id: i64, corps: Profil) -> Result<(), Erreur> {
    let mut c = ctx.base(Droit::ProfilsGerer).await?;
    let tx = ctx.transaction(&mut c).await?;
    // Sinon, qui gère les profils se donnerait lui-même un droit. Qui les a déjà tous n'y gagne rien.
    if let Some(p) = ctx.personne() {
        let l = tx
            .query_one(
                "select exists (select 1 from compte_profil where compte_id = $1 and profil_id = $2)
                        and not exists (select 1 from compte_profil cp join profil p on p.id = cp.profil_id where cp.compte_id = $1 and cp.perimetre = 'partout' and p.tous_droits)",
                &[&p.compte_id, &id],
            )
            .await?;
        if l.get(0) {
            return Err(refuse(Motif::DroitManquant, "Ce profil est le vôtre : demandez à une autre personne qui gère les profils"));
        }
    }
    let n = tx.execute("update profil set libelle = $2, description = $3 where id = $1", &[&id, &corps.libelle, &corps.description]).await?;
    if n == 0 {
        return Err(Erreur::introuvable("Profil inconnu"));
    }
    poser_droits(&tx, id, &corps.droits).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn supprimer_profil(ctx: &Contexte, id: i64) -> Result<(), Erreur> {
    let n = ctx.base(Droit::ProfilsGerer).await?.execute("delete from profil where id = $1", &[&id]).await?;
    if n == 0 { Err(Erreur::introuvable("Profil inconnu")) } else { Ok(()) }
}

// ------------------------------------------------------------------ Programmes

pub async fn programmes(ctx: &Contexte) -> Result<String, Erreur> {
    let c = ctx.base(Droit::ComptesGerer).await?;
    Ok(c.query_one(
        "select coalesce(json_agg(x order by x.libelle), '[]')::text from (
            select p.*, j.cree_le as jeton_cree_le, j.vu_le from programme p left join programme_jeton j on j.programme_id = p.id) x",
        &[],
    )
    .await?
    .get(0))
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct NouveauProgramme {
    /// `collecteur` (envoie les référentiels officiels) ou `dossier_patient` (envoie des messages par `POST /api/hl7`).
    genre: String,
    libelle: String,
}

/// Programme et son jeton, montré cette seule fois.
pub async fn creer_programme(ctx: &Contexte, corps: NouveauProgramme) -> Result<Value, Erreur> {
    let mut c = ctx.base(Droit::ComptesGerer).await?;
    let tx = ctx.transaction(&mut c).await?;
    let id: i64 = tx.query_one("insert into programme (genre, libelle) values ($1, $2) returning id", &[&corps.genre, &corps.libelle]).await?.get(0);
    let jeton = poser_jeton(&tx, id).await?;
    tx.commit().await?;
    Ok(json!({ "id": id, "jeton": jeton }))
}

async fn poser_jeton(tx: &Transaction<'_>, programme: i64) -> Result<String, Erreur> {
    let jeton = jeton();
    tx.execute(
        "insert into programme_jeton (programme_id, empreinte) values ($1, encode(sha256($2), 'hex'))
         on conflict (programme_id) do update set empreinte = excluded.empreinte, cree_le = now(), vu_le = null",
        &[&programme, &jeton.as_bytes()],
    )
    .await?;
    Ok(jeton)
}

/// Nouveau jeton, montré cette seule fois ; l'ancien ne vaut plus rien.
pub async fn renouveler_jeton(ctx: &Contexte, id: i64) -> Result<Value, Erreur> {
    let mut c = ctx.base(Droit::ComptesGerer).await?;
    let tx = ctx.transaction(&mut c).await?;
    tx.query_opt("select 1 from programme where id = $1", &[&id]).await?.ok_or_else(|| Erreur::introuvable("Programme inconnu"))?;
    let jeton = poser_jeton(&tx, id).await?;
    tx.commit().await?;
    Ok(json!({ "id": id, "jeton": jeton }))
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct EtatProgramme {
    /// Désactivé, son jeton est refusé.
    actif: Option<bool>,
}

pub async fn activer_programme(ctx: &Contexte, id: i64, corps: EtatProgramme) -> Result<(), Erreur> {
    let c = ctx.base(Droit::ComptesGerer).await?;
    let actif = corps.actif.ok_or_else(|| Erreur::invalide("Indiquez si le jeton est accepté (« actif »)"))?;
    let n = c.execute("update programme set actif = $2 where id = $1", &[&id, &actif]).await?;
    if n == 0 { Err(Erreur::introuvable("Programme inconnu")) } else { Ok(()) }
}

// ------------------------------------------------------------------ Commandes du serveur

fn commande(etat: &Arc<Etat>) -> Contexte {
    Contexte::technique(etat, "commande du serveur", &[Droit::ComptesGerer])
}

/// Premier compte, ou secours quand plus personne ne peut entrer : le compte est créé ou réactivé, avec tous les droits. Rend un mot
/// de passe provisoire, sauf si l'on en a choisi un.
pub async fn compte_de_secours(etat: &Arc<Etat>, identifiant: &str, choisi: Option<String>) -> Result<Option<String>, Erreur> {
    let identifiant = identifiant.trim().to_lowercase();
    if let Some(m) = &choisi {
        verifier_force(m, &[&identifiant])?;
    }
    let tire = choisi.is_none().then(mot_de_passe_provisoire);
    let nouvelle = hacher(choisi.or(tire.clone()).unwrap_or_default()).await?;
    let ctx = commande(etat);
    let mut c = ctx.base(Droit::ComptesGerer).await?;
    let tx = ctx.transaction(&mut c).await?;
    let id: i64 = tx
        .query_one(
            "insert into compte (identifiant, nom) values ($1, $1) on conflict (identifiant) do update set actif = true, fin_le = null, origine = 'local' returning id",
            &[&identifiant],
        )
        .await?
        .get(0);
    poser_secret(&tx, id, &identifiant, &nouvelle, tire.is_some()).await?;
    tx.execute("insert into compte_profil (compte_id, profil_id) select $1, id from profil where tous_droits on conflict do nothing", &[&id]).await?;
    tx.commit().await?;
    Ok(tire)
}

/// Jeton d'un programme, créé au besoin ; l'ancien ne vaut plus rien.
pub async fn jeton_de_programme(etat: &Arc<Etat>, genre: &str) -> Result<String, Erreur> {
    let libelle = match genre {
        "collecteur" => "Collecteur des référentiels",
        "dossier_patient" => "Dossier patient (HTTP)",
        _ => return Err(Erreur::invalide("Programme inconnu : collecteur ou dossier_patient")),
    };
    let ctx = commande(etat);
    let mut c = ctx.base(Droit::ComptesGerer).await?;
    let tx = ctx.transaction(&mut c).await?;
    let id: i64 = tx
        .query_one(
            "insert into programme (genre, libelle) values ($1, $2) on conflict (libelle) do update set actif = true returning id",
            &[&genre, &libelle],
        )
        .await?
        .get(0);
    let jeton = poser_jeton(&tx, id).await?;
    tx.commit().await?;
    Ok(jeton)
}

/// Aucun compte : personne ne peut entrer tant que la commande n'a pas créé le premier.
pub async fn aucun_compte(etat: &Arc<Etat>) -> Result<bool, Erreur> {
    Ok(commande(etat).base(Droit::ComptesGerer).await?.query_one("select not exists (select 1 from compte)", &[]).await?.get(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn force() {
        let accepte = |m: &str| verifier_force(m, &["jdupont", "Dupont", "Jeanne"]).is_ok();
        for bon in ["le frigo du bas ferme mal", "correcthorsebattery", "trois lots au coffre"] {
            assert!(accepte(bon), "{bon}");
        }
        for mauvais in ["court", "Pharmacie2026!", "motdepasse123", "azertyuiopqsdfghjklm", "123456789012", "01/01/1980 01/01", "aaaaaaaaaaaaaa", "ababababababab", "Madame DUPONT ici"] {
            assert!(!accepte(mauvais), "{mauvais}");
        }
        assert!(!accepte(&"a b c d e ".repeat(30)));
    }

    #[test]
    fn empreintes() {
        let e = empreinte("le frigo du bas");
        assert!(e.starts_with("$argon2id$") && !e.contains("frigo"));
        assert_ne!(e, empreinte("le frigo du bas"));
        assert_eq!(jeton().len(), 64);
        let p = mot_de_passe_provisoire();
        assert!(p.len() == 19 && p.split('-').count() == 4 && p != mot_de_passe_provisoire());
    }

    /// La base nomme un droit : celui du dernier administrateur.
    #[test]
    fn droit_nomme_en_base() {
        assert!(include_str!("../migrations/025_perimetre.sql").contains(&format!("d.droit = '{}'", Droit::ComptesGerer.nom())));
    }
}
