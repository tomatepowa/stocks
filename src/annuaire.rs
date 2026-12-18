//! Annuaires du client : OIDC (Keycloak, Entra ID, Pro Santé Connect…) et LDAP (Active Directory, OpenLDAP). Ils disent qui est la personne ;
//! son compte, ses profils et leur périmètre restent ici (`comptes.rs`). Réglés à l'installation, par des variables d'environnement.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::prelude::{Engine, BASE64_URL_SAFE_NO_PAD as B64};
use ldap3::{Ldap as Liaison, LdapConnAsync, LdapConnSettings, Scope, SearchEntry};
use ring::{digest, signature};
use serde::Deserialize;
use serde_json::Value;

use crate::socle::Erreur;

#[derive(Default)]
pub struct Annuaires {
    pub oidc: Option<Oidc>,
    pub ldap: Option<Ldap>,
}

/// Réglages de la ligne de commande ou de l'environnement ; vide compte pour absent.
#[derive(clap::Args)]
pub struct Reglages {
    /// Adresse des pages vue des postes (« https://stocks.clinique.fr »), où le fournisseur OIDC renvoie la personne.
    #[arg(long, env = "STOCKS_ADRESSE", default_value = "")]
    adresse: String,
    /// Émetteur OIDC : l'adresse à laquelle répond « /.well-known/openid-configuration ».
    #[arg(long, env = "STOCKS_OIDC_EMETTEUR", default_value = "")]
    oidc_emetteur: String,
    #[arg(long, env = "STOCKS_OIDC_CLIENT", default_value = "")]
    oidc_client: String,
    #[arg(long, env = "STOCKS_OIDC_SECRET", default_value = "", hide_env_values = true)]
    oidc_secret: String,
    /// Texte du bouton : « Se connecter avec … ».
    #[arg(long, env = "STOCKS_OIDC_LIBELLE", default_value = "")]
    oidc_libelle: String,
    /// Information de l'annuaire égale à l'identifiant du compte, à la première connexion ; « preferred_username » sinon.
    #[arg(long, env = "STOCKS_OIDC_IDENTIFIANT", default_value = "")]
    oidc_identifiant: String,
    /// Accepte une session déjà ouverte chez le fournisseur, sans redemander de s'identifier : à éviter sur des postes partagés.
    #[arg(long, env = "STOCKS_OIDC_SESSION_COMMUNE", default_value = "")]
    oidc_session_commune: String,

    /// « ldaps://annuaire.clinique.fr », ou « ldap://… », alors chiffré par StartTLS.
    #[arg(long, env = "STOCKS_LDAP_ADRESSE", default_value = "")]
    ldap_adresse: String,
    /// Où chercher les personnes : « ou=personnes,dc=clinique,dc=fr ».
    #[arg(long, env = "STOCKS_LDAP_BASE", default_value = "")]
    ldap_base: String,
    /// Filtre ; « {} » est l'identifiant tapé. Par défaut celui d'Active Directory ou d'OpenLDAP.
    #[arg(long, env = "STOCKS_LDAP_FILTRE", default_value = "")]
    ldap_filtre: String,
    /// Compte de lecture de l'annuaire (son nom complet) ; vide : recherche anonyme.
    #[arg(long, env = "STOCKS_LDAP_COMPTE", default_value = "")]
    ldap_compte: String,
    #[arg(long, env = "STOCKS_LDAP_MOT_DE_PASSE", default_value = "", hide_env_values = true)]
    ldap_mot_de_passe: String,

    /// Accepte un annuaire sans chiffrement : pour essayer seulement, les mots de passe y passent en clair.
    #[arg(long, env = "STOCKS_ANNUAIRE_EN_CLAIR", default_value = "")]
    annuaire_en_clair: String,
}

fn oui(v: &str) -> bool {
    matches!(v.trim().to_lowercase().as_str(), "oui" | "true" | "1")
}

impl Reglages {
    /// Refuse de démarrer sur un réglage incomplet ou non chiffré, plutôt que de s'en apercevoir à la première connexion.
    pub fn lire(self) -> Result<Annuaires, String> {
        let en_clair = oui(&self.annuaire_en_clair);
        let ou = |v: String, defaut: &str| if v.trim().is_empty() { defaut.to_string() } else { v.trim().to_string() };
        let mut annuaires = Annuaires::default();
        if !self.oidc_emetteur.trim().is_empty() {
            if self.oidc_client.trim().is_empty() || self.adresse.trim().is_empty() {
                return Err("OIDC : réglez aussi STOCKS_OIDC_CLIENT et STOCKS_ADRESSE".into());
            }
            if !en_clair && !(self.oidc_emetteur.starts_with("https://") && self.adresse.starts_with("https://")) {
                return Err("OIDC : STOCKS_OIDC_EMETTEUR et STOCKS_ADRESSE commencent par https://".into());
            }
            annuaires.oidc = Some(Oidc {
                emetteur: self.oidc_emetteur.trim().to_string(),
                client: self.oidc_client.trim().to_string(),
                secret: self.oidc_secret,
                libelle: ou(self.oidc_libelle, "le compte de l'établissement"),
                identifiant: ou(self.oidc_identifiant, "preferred_username"),
                session_commune: oui(&self.oidc_session_commune),
                retour: format!("{}/api/session/oidc/retour", self.adresse.trim().trim_end_matches('/')),
            });
        }
        if !self.ldap_adresse.trim().is_empty() {
            let filtre = ou(self.ldap_filtre, "(|(sAMAccountName={})(uid={}))");
            if self.ldap_base.trim().is_empty() || !filtre.contains("{}") {
                return Err("LDAP : réglez STOCKS_LDAP_BASE, et gardez « {} » dans STOCKS_LDAP_FILTRE".into());
            }
            let adresse = self.ldap_adresse.trim().to_string();
            if !adresse.starts_with("ldaps://") && !adresse.starts_with("ldap://") {
                return Err("LDAP : STOCKS_LDAP_ADRESSE commence par ldaps:// ou ldap://".into());
            }
            annuaires.ldap = Some(Ldap {
                chiffrer: adresse.starts_with("ldap://") && !en_clair,
                adresse,
                base: self.ldap_base.trim().to_string(),
                filtre,
                compte: self.ldap_compte.trim().to_string(),
                mot_de_passe: self.ldap_mot_de_passe,
            });
        }
        Ok(annuaires)
    }
}

/// Personne reconnue par un annuaire : ce qui la désigne sans jamais changer, et l'identifiant qu'elle y a aujourd'hui.
#[derive(Debug, PartialEq)]
pub struct Reconnue {
    pub reference: String,
    pub identifiant: String,
}

// ------------------------------------------------------------------ OIDC

pub struct Oidc {
    emetteur: String,
    client: String,
    secret: String,
    pub libelle: String,
    identifiant: String,
    session_commune: bool,
    retour: String,
}

/// Ce que publie le fournisseur (« /.well-known/openid-configuration »).
#[derive(Deserialize)]
struct Fournisseur {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    jwks_uri: String,
    #[serde(default)]
    token_endpoint_auth_methods_supported: Vec<String>,
}

/// Gardé par le navigateur entre le départ et le retour : seul celui qui est parti peut revenir, et une seule réponse lui convient.
pub struct Depart {
    pub etat: String,
    pub nonce: String,
    pub verificateur: String,
}

impl Depart {
    pub fn ecrire(&self) -> String {
        format!("{}.{}.{}", self.etat, self.nonce, self.verificateur)
    }

    pub fn lire(texte: &str) -> Option<Depart> {
        let mut l = texte.split('.').map(String::from);
        Some(Depart { etat: l.next()?, nonce: l.next()?, verificateur: l.next()? })
    }
}

/// Le détail va au journal du serveur ; la personne lit un message simple.
fn echec(detail: impl std::fmt::Display) -> Erreur {
    eprintln!("annuaire : {detail}");
    Erreur::source_externe("L'annuaire de l'établissement ne répond pas, ou refuse : réessayez, ou utilisez un compte local")
}

impl Oidc {
    async fn lire<T: serde::de::DeserializeOwned>(&self, http: &reqwest::Client, adresse: &str) -> Result<T, Erreur> {
        http.get(adresse).send().await.and_then(|r| r.error_for_status()).map_err(echec)?.json().await.map_err(echec)
    }

    async fn fournisseur(&self, http: &reqwest::Client) -> Result<Fournisseur, Erreur> {
        let f: Fournisseur = self.lire(http, &format!("{}/.well-known/openid-configuration", self.emetteur.trim_end_matches('/'))).await?;
        if f.issuer != self.emetteur {
            return Err(echec(format!("l'émetteur se nomme « {} », pas « {} »", f.issuer, self.emetteur)));
        }
        Ok(f)
    }

    /// Adresse où envoyer la personne s'identifier.
    pub async fn partir(&self, http: &reqwest::Client, d: &Depart) -> Result<String, Erreur> {
        let f = self.fournisseur(http).await?;
        let defi = B64.encode(digest::digest(&digest::SHA256, d.verificateur.as_bytes()));
        let mut l = vec![
            ("response_type", "code"), ("client_id", &self.client), ("redirect_uri", &self.retour), ("scope", "openid profile"),
            ("state", &d.etat), ("nonce", &d.nonce), ("code_challenge", &defi), ("code_challenge_method", "S256"),
        ];
        // Poste partagé : sans cela, la personne suivante entrerait sous le nom de la précédente.
        if !self.session_commune {
            l.push(("prompt", "login"));
        }
        Ok(reqwest::Url::parse_with_params(&f.authorization_endpoint, l).map_err(echec)?.into())
    }

    /// Échange le code reçu au retour contre l'identité de la personne.
    pub async fn revenir(&self, http: &reqwest::Client, d: &Depart, code: &str) -> Result<Reconnue, Erreur> {
        let f = self.fournisseur(http).await?;
        let mut corps = vec![("grant_type", "authorization_code"), ("code", code), ("redirect_uri", &self.retour), ("code_verifier", &d.verificateur)];
        let mut demande = http.post(&f.token_endpoint);
        if self.secret.is_empty() || f.token_endpoint_auth_methods_supported.iter().any(|m| m == "client_secret_post") {
            corps.push(("client_id", &self.client));
            if !self.secret.is_empty() {
                corps.push(("client_secret", &self.secret));
            }
        } else {
            demande = demande.basic_auth(&self.client, Some(&self.secret));
        }
        let r: Value = demande.form(&corps).send().await.and_then(|r| r.error_for_status()).map_err(|e| echec(e.without_url()))?.json().await.map_err(echec)?;
        let jeton = r["id_token"].as_str().ok_or_else(|| echec("pas de jeton d'identité"))?;
        let cles: Value = self.lire(http, &f.jwks_uri).await?;
        let maintenant = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64);
        self.verifier(jeton, &cles, &d.nonce, maintenant).map_err(echec)
    }

    /// Jeton d'identité : signé par une clé du fournisseur, pour nous, en réponse à cette demande, et encore valable.
    fn verifier(&self, jeton: &str, cles: &Value, nonce: &str, maintenant: i64) -> Result<Reconnue, &'static str> {
        let (signe, signature) = jeton.rsplit_once('.').ok_or("jeton illisible")?;
        let (entete, corps) = signe.split_once('.').ok_or("jeton illisible")?;
        let lire = |t: &str| B64.decode(t).ok().and_then(|o| serde_json::from_slice::<Value>(&o).ok()).ok_or("jeton illisible");
        let (entete, corps) = (lire(entete)?, lire(corps)?);
        verifier_signature(&entete, cles, signe.as_bytes(), &B64.decode(signature).map_err(|_| "jeton illisible")?)?;

        if corps["iss"] != self.emetteur.as_str() {
            return Err("jeton d'un autre émetteur");
        }
        let pour_nous = match &corps["aud"] {
            Value::Array(l) => l.iter().any(|a| a == self.client.as_str()) && (l.len() == 1 || corps["azp"] == self.client.as_str()),
            a => a == self.client.as_str(),
        };
        if !pour_nous {
            return Err("jeton fait pour un autre logiciel");
        }
        if corps["exp"].as_i64().is_none_or(|fin| fin + 60 < maintenant) {
            return Err("jeton périmé");
        }
        if corps["nonce"] != nonce {
            return Err("jeton d'une autre demande");
        }
        let texte = |cle: &str| corps[cle].as_str().map(str::trim).filter(|t| !t.is_empty());
        Ok(Reconnue {
            reference: texte("sub").ok_or("jeton sans « sub »")?.to_string(),
            identifiant: texte(&self.identifiant).unwrap_or_default().to_lowercase(),
        })
    }
}

/// Seulement des signatures à clé publique : ni « none », ni secret partagé.
fn verifier_signature(entete: &Value, cles: &Value, signe: &[u8], signature: &[u8]) -> Result<(), &'static str> {
    let alg = entete["alg"].as_str().unwrap_or_default();
    let genre = if alg.starts_with("ES") { "EC" } else { "RSA" };
    let cles = cles["keys"].as_array().ok_or("clés du fournisseur illisibles")?;
    let mut siennes = cles.iter().filter(|c| c["kty"] == genre && c["use"] != "enc" && (entete["kid"].is_null() || c["kid"] == entete["kid"]));
    let octets = |c: &Value, nom: &str| c[nom].as_str().and_then(|t| B64.decode(t).ok()).unwrap_or_default();
    let bonne = siennes.any(|c| {
        if alg == "ES256" {
            let point = [vec![4u8], octets(c, "x"), octets(c, "y")].concat();
            return signature::UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_FIXED, point).verify(signe, signature).is_ok();
        }
        let methode = match alg {
            "RS256" => &signature::RSA_PKCS1_2048_8192_SHA256,
            "RS384" => &signature::RSA_PKCS1_2048_8192_SHA384,
            "RS512" => &signature::RSA_PKCS1_2048_8192_SHA512,
            "PS256" => &signature::RSA_PSS_2048_8192_SHA256,
            _ => return false,
        };
        signature::RsaPublicKeyComponents { n: octets(c, "n"), e: octets(c, "e") }.verify(methode, signe, signature).is_ok()
    });
    if bonne { Ok(()) } else { Err("signature du jeton refusée") }
}

// ------------------------------------------------------------------ LDAP

pub struct Ldap {
    adresse: String,
    /// StartTLS.
    chiffrer: bool,
    base: String,
    filtre: String,
    compte: String,
    mot_de_passe: String,
}

const ATTENTE: Duration = Duration::from_secs(5);

impl Ldap {
    /// La personne, si l'annuaire la connaît et accepte son mot de passe ; `None` sinon.
    pub async fn reconnaitre(&self, identifiant: &str, mot_de_passe: &str) -> Result<Option<Reconnue>, Erreur> {
        // Un mot de passe vide ouvre une session anonyme, que l'annuaire accepte : ce n'est pas une identité.
        if mot_de_passe.is_empty() {
            return Ok(None);
        }
        tokio::time::timeout(Duration::from_secs(15), self.essayer(identifiant, mot_de_passe)).await.map_err(echec)?.map_err(echec)
    }

    async fn ouvrir(&self) -> ldap3::result::Result<Liaison> {
        let reglages = LdapConnSettings::new().set_conn_timeout(ATTENTE).set_starttls(self.chiffrer);
        let (liaison, ldap) = LdapConnAsync::with_settings(reglages, &self.adresse).await?;
        ldap3::drive!(liaison);
        Ok(ldap)
    }

    async fn essayer(&self, identifiant: &str, mot_de_passe: &str) -> ldap3::result::Result<Option<Reconnue>> {
        let mut ldap = self.ouvrir().await?;
        if !self.compte.is_empty() {
            ldap.with_timeout(ATTENTE).simple_bind(&self.compte, &self.mot_de_passe).await?.success()?;
        }
        let filtre = self.filtre.replace("{}", &ldap3::ldap_escape(identifiant));
        let (trouves, _) = ldap.with_timeout(ATTENTE).search(&self.base, Scope::Subtree, &filtre, vec!["objectGUID", "entryUUID"]).await?.success()?;
        let mut personnes: Vec<SearchEntry> = trouves.into_iter().filter(|e| !e.is_ref() && !e.is_intermediate()).map(SearchEntry::construct).collect();
        // Deux personnes pour un identifiant : on ne choisit pas.
        let Some(p) = personnes.pop().filter(|_| personnes.is_empty()) else {
            ldap.unbind().await?;
            return Ok(None);
        };
        let r = ldap.with_timeout(ATTENTE).simple_bind(&p.dn, mot_de_passe).await?;
        ldap.unbind().await?;
        match r.rc {
            0 => Ok(Some(Reconnue { reference: reference(&p), identifiant: identifiant.to_string() })),
            49 | 19 | 53 => Ok(None), // mot de passe refusé, compte bloqué ou désactivé
            _ => r.success().map(|_| None),
        }
    }
}

/// Ce qui désigne la personne même si elle change de nom ou de service ; à défaut, sa place dans l'annuaire.
fn reference(p: &SearchEntry) -> String {
    if let Some(guid) = p.bin_attrs.get("objectGUID").and_then(|l| l.first()) {
        return guid.iter().map(|o| format!("{o:02x}")).collect();
    }
    let texte = |nom: &str| p.attrs.get(nom).and_then(|l| l.first()).cloned();
    texte("entryUUID").or_else(|| texte("objectGUID").map(|t| t.bytes().map(|o| format!("{o:02x}")).collect())).unwrap_or_else(|| p.dn.to_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
    use serde_json::json;

    fn oidc() -> Oidc {
        Oidc { emetteur: "https://id.test".into(), client: "stocks".into(), secret: String::new(), libelle: String::new(),
               identifiant: "preferred_username".into(), session_commune: false, retour: String::new() }
    }

    #[test]
    fn jeton_d_identite() {
        let hasard = SystemRandom::new();
        let nouvelle = || {
            let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &hasard).unwrap();
            EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &hasard).unwrap()
        };
        let (cle, autre) = (nouvelle(), nouvelle());
        let point = cle.public_key().as_ref();
        let cles = json!({"keys": [{"kty": "EC", "kid": "a", "x": B64.encode(&point[1..33]), "y": B64.encode(&point[33..])}]});
        let signer = |cle: &EcdsaKeyPair, entete: Value, corps: &Value| {
            let signe = format!("{}.{}", B64.encode(entete.to_string()), B64.encode(corps.to_string()));
            format!("{signe}.{}", B64.encode(cle.sign(&hasard, signe.as_bytes()).unwrap()))
        };
        let entete = json!({"alg": "ES256", "kid": "a"});
        let corps = json!({"iss": "https://id.test", "aud": "stocks", "exp": 1000, "nonce": "n", "sub": "42", "preferred_username": "JDupont"});
        let o = oidc();
        let verifier = |jeton: &str, nonce: &str, t: i64| o.verifier(jeton, &cles, nonce, t);
        let bon = signer(&cle, entete.clone(), &corps);
        assert_eq!(verifier(&bon, "n", 900), Ok(Reconnue { reference: "42".into(), identifiant: "jdupont".into() }));
        assert_eq!(verifier(&bon, "autre", 900), Err("jeton d'une autre demande"));
        assert_eq!(verifier(&bon, "n", 2000), Err("jeton périmé"));
        let refus = "signature du jeton refusée";
        assert_eq!(verifier(&signer(&autre, entete.clone(), &corps), "n", 900), Err(refus));
        for (alg, kid) in [("none", "a"), ("HS256", "a"), ("ES256", "b")] {
            assert_eq!(verifier(&signer(&cle, json!({"alg": alg, "kid": kid}), &corps), "n", 900), Err(refus), "{alg} {kid}");
        }
        for (champ, valeur, attendu) in [
            ("iss", json!("https://autre.test"), "jeton d'un autre émetteur"),
            ("aud", json!("autre"), "jeton fait pour un autre logiciel"),
            ("aud", json!(["stocks", "autre"]), "jeton fait pour un autre logiciel"),
            ("sub", json!(""), "jeton sans « sub »"),
            ("exp", Value::Null, "jeton périmé"),
        ] {
            let mut c = corps.clone();
            c[champ] = valeur;
            assert_eq!(verifier(&signer(&cle, entete.clone(), &c), "n", 900), Err(attendu), "{champ}");
        }
    }

    #[test]
    fn depart() {
        let d = Depart::lire("a.b.c").unwrap();
        assert_eq!((d.ecrire().as_str(), d.nonce.as_str()), ("a.b.c", "b"));
        assert!(Depart::lire("a.b").is_none());
    }
}
