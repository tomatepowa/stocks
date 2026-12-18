//! Échanges HL7 v2.5 avec le dossier patient (profil IHE PAM, extension française 2.10) : identités (ITI-30) et séjours
//! (ITI-31) reçus par MLLP ou par `POST /api/hl7`, acquittés, gardés quelques jours, rejoués en cas d'erreur.
//!
//! Ce module lit et acquitte ; ce que devient un séjour (annulation, correction, mouvement a posteriori, fusion) se décide
//! en base (`integrer_mouvement`, `recalculer_sejour`, `fusionner_patients`). Les envois vers la facturation partent d'ici
//! aussi (`envoyer_en_attente`), leur contenu est fait dans `facturation.rs`.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio_postgres::Transaction;
use utoipa::ToSchema;

use crate::formes;
use crate::socle::{entier, reponse, Erreur, Oui, Params, Saisie};
use crate::Etat;

const DEBUT: u8 = 0x0b;
const FIN: &[u8] = &[0x1c, 0x0d];
/// Un message ADT fait quelques Ko ; au-delà, ce n'en est pas un.
const TAILLE_MAX: usize = 1024 * 1024;
/// Liaisons MLLP ouvertes en même temps.
const LIAISONS: usize = 64;

// ------------------------------------------------------------------ Lecture d'un message

/// Les sept séparateurs et les caractères qui diffèrent entre ISO 8859-1 et 8859-15.
const LATIN9: &[(u8, char)] =
    &[(0xa4, '€'), (0xa6, 'Š'), (0xa8, 'š'), (0xb4, 'Ž'), (0xb8, 'ž'), (0xbc, 'Œ'), (0xbd, 'œ'), (0xbe, 'Ÿ')];

/// Texte d'un message d'après le jeu de caractères qu'il annonce (MSH-18) ; sans annonce, UTF-8 s'il en a la forme.
fn decoder(octets: &[u8]) -> String {
    let entete: String = octets.iter().take_while(|b| !matches!(b, b'\r' | b'\n')).map(|b| *b as char).collect();
    let annonce = entete.split(entete.chars().nth(3).unwrap_or('|')).nth(17).unwrap_or_default().to_uppercase();
    if !annonce.contains("8859") {
        if let Ok(t) = std::str::from_utf8(octets) {
            return t.trim_start_matches('\u{feff}').to_string();
        }
    }
    let latin1 = annonce.contains("8859/1") && !annonce.contains("8859/15");
    octets.iter().map(|b| LATIN9.iter().find(|(o, _)| !latin1 && o == b).map_or(*b as char, |(_, c)| *c)).collect()
}

/// Texte remis dans le jeu de caractères annoncé ; un caractère qui n'y est pas devient « ? ».
fn encoder(texte: &str, jeu: &str) -> Vec<u8> {
    if !jeu.contains("8859") {
        return texte.as_bytes().to_vec();
    }
    let latin1 = !jeu.contains("8859/15");
    texte
        .chars()
        .map(|c| match LATIN9.iter().find(|(_, l)| !latin1 && *l == c) {
            Some((o, _)) => *o,
            None if (c as u32) < 256 => c as u32 as u8,
            None => b'?',
        })
        .collect()
}

pub struct Message {
    /// Champs numérotés comme dans HL7 : `segments[s][n]` est le champ n (MSH-1 est le séparateur lui-même).
    segments: Vec<Vec<String>>,
    composant: char,
    repetition: char,
    echappement: char,
    sous_composant: char,
}

impl Message {
    pub fn lire(texte: &str) -> Option<Message> {
        let texte = texte.trim_start();
        if !texte.starts_with("MSH") {
            return None;
        }
        let champ = texte.chars().nth(3).filter(|c| !c.is_alphanumeric() && !c.is_whitespace())?;
        let codes: Vec<char> = texte.chars().skip(4).take_while(|c| *c != champ && !c.is_control()).collect();
        if codes.len() < 4 {
            return None;
        }
        let segments = texte
            .split(['\r', '\n'])
            .filter(|s| !s.trim().is_empty())
            .map(|s| {
                let mut c: Vec<String> = s.split(champ).map(String::from).collect();
                if c[0] == "MSH" {
                    c.insert(1, champ.to_string());
                }
                c
            })
            .collect();
        Some(Message { segments, composant: codes[0], repetition: codes[1], echappement: codes[2], sous_composant: codes[3] })
    }

    /// Champ tel quel du premier segment de ce nom ; vide s'il manque.
    fn champ(&self, segment: &str, n: usize) -> &str {
        self.segments.iter().find(|s| s[0] == segment).and_then(|s| s.get(n)).map_or("", String::as_str)
    }

    fn repetitions(&self, segment: &str, n: usize) -> Vec<&str> {
        self.champ(segment, n).split(self.repetition).filter(|r| !r.is_empty()).collect()
    }

    /// Composant d'une répétition (à partir de 1), premier sous-composant, échappements retirés.
    fn composant(&self, repetition: &str, n: usize) -> String {
        let t = repetition.split(self.composant).nth(n - 1).unwrap_or_default();
        self.texte(t.split(self.sous_composant).next().unwrap_or_default())
    }

    /// Composant de la première répétition d'un champ.
    pub fn valeur(&self, segment: &str, champ: usize, n: usize) -> String {
        self.composant(self.repetitions(segment, champ).first().copied().unwrap_or_default(), n)
    }

    fn texte(&self, brut: &str) -> String {
        let mut r = String::with_capacity(brut.len());
        let mut reste = brut;
        while let Some(i) = reste.find(self.echappement) {
            r.push_str(&reste[..i]);
            let suite = &reste[i + self.echappement.len_utf8()..];
            let Some(j) = suite.find(self.echappement) else {
                r.push_str(&reste[i..]);
                reste = "";
                break;
            };
            match &suite[..j] {
                "F" => r.push_str(self.champ("MSH", 1)),
                "S" => r.push(self.composant),
                "T" => r.push(self.sous_composant),
                "R" => r.push(self.repetition),
                "E" => r.push(self.echappement),
                ".br" => r.push(' '),
                _ => {}
            }
            reste = &suite[j + self.echappement.len_utf8()..];
        }
        r.push_str(reste);
        r.trim().to_string()
    }
}

/// Date HL7 (AAAAMMJJ[HHMM[SS]][±ZZZZ]) → forme lue par PostgreSQL ; sans fuseau, celui de la base (Paris).
fn date_heure(v: &str) -> Option<String> {
    let (corps, fuseau) = match v.find(['+', '-']) {
        Some(i) => (&v[..i], &v[i..]),
        None => (v, ""),
    };
    let chiffres = corps.split('.').next().unwrap_or_default();
    if chiffres.len() < 8 || !chiffres.bytes().all(|b| b.is_ascii_digit()) || !fuseau.bytes().skip(1).all(|b| b.is_ascii_digit()) {
        return None;
    }
    let (mois, jour) = (&chiffres[4..6], &chiffres[6..8]);
    if !("01"..="12").contains(&mois) || !("01"..="31").contains(&jour) {
        return None;
    }
    let deux = |i: usize| chiffres.get(i..i + 2).unwrap_or("00");
    let fuseau = if fuseau.len() == 5 { format!("{}:{}", &fuseau[..3], &fuseau[3..]) } else { String::new() };
    Some(format!("{}-{mois}-{jour} {}:{}:{}{fuseau}", &chiffres[..4], deux(8), deux(10), deux(12)))
}

// ------------------------------------------------------------------ Du message aux données

/// Connexion dont vient un message.
struct Connexion {
    id: i64,
    code: String,
    autorite_ipp: String,
    acquitter_reception: bool,
}

/// IPP parmi les identifiants d'un champ CX : celui de l'autorité choisie, sinon celui de type PI, sinon celui sans type.
/// Jamais un INS ni un n° de dossier.
fn ipp(m: &Message, segment: &str, champ: usize, autorite: &str) -> Option<String> {
    let tous: Vec<(String, String, String)> = m
        .repetitions(segment, champ)
        .iter()
        .map(|r| {
            let brut = r.split(m.composant).nth(3).unwrap_or_default().to_uppercase();
            (m.composant(r, 1), m.composant(r, 5).to_uppercase(), brut)
        })
        .filter(|(v, t, a)| !v.is_empty() && v != "\"\"" && !t.starts_with("INS") && !a.contains("1.2.250.1.213.1.4."))
        .collect();
    let autorite = autorite.to_uppercase();
    if !autorite.is_empty() {
        return tous.iter().find(|(_, _, a)| a.split(m.sous_composant).any(|x| x == autorite)).map(|t| t.0.clone());
    }
    tous.iter().find(|t| t.1 == "PI").or_else(|| tous.iter().find(|t| t.1.is_empty())).map(|t| t.0.clone())
}

/// Traits d'identité du PID. Un champ vide est absent (inchangé) ; `""` l'efface.
fn traits(m: &Message) -> Value {
    let mut t = Map::new();
    let mut noter = |cle: &str, v: String| {
        if v == "\"\"" {
            t.insert(cle.into(), Value::Null);
        } else if !v.is_empty() {
            t.insert(cle.into(), v.into());
        }
    };
    let noms = m.repetitions("PID", 5);
    let de_type = |types: &[&str]| noms.iter().find(|r| types.contains(&m.composant(r, 7).as_str())).copied();
    if let Some(n) = de_type(&["L", ""]) {
        noter("nom_naissance", m.composant(n, 1));
        noter("prenom", m.composant(n, 2));
    }
    if let Some(n) = de_type(&["D"]) {
        noter("nom_utilise", m.composant(n, 1));
        noter("prenom", m.composant(n, 2));
    }
    let naissance = m.valeur("PID", 7, 1);
    noter("naissance", if naissance == "\"\"" { naissance } else { date_heure(&naissance).map(|d| d[..10].to_string()).unwrap_or_default() });
    noter("sexe", match m.valeur("PID", 8, 1).as_str() {
        "" => String::new(),
        s @ ("F" | "M" | "O") => s.into(),
        _ => "U".into(),
    });
    noter("statut_identite", m.valeur("PID", 32, 1));
    Value::Object(t)
}

/// Mouvement de séjour que décrit un message : son évènement d'origine et ce qu'on en fait.
fn genre_mouvement(evenement: &str) -> Option<(&'static str, &'static str)> {
    Some(match evenement {
        "A01" => ("A01", "INSERT"), "A02" => ("A02", "INSERT"), "A03" => ("A03", "INSERT"), "A04" => ("A04", "INSERT"),
        "A05" => ("A05", "INSERT"), "A06" => ("A06", "INSERT"), "A07" => ("A07", "INSERT"), "A14" => ("A14", "INSERT"),
        "A15" => ("A15", "INSERT"), "A16" => ("A16", "INSERT"), "A21" => ("A21", "INSERT"), "A22" => ("A22", "INSERT"),
        "A54" => ("A54", "INSERT"),
        // Annulations : l'évènement annulé.
        "A11" => ("A01,A04", "CANCEL"), "A12" => ("A02", "CANCEL"), "A13" => ("A03", "CANCEL"), "A25" => ("A16", "CANCEL"),
        "A26" => ("A15", "CANCEL"), "A27" => ("A14", "CANCEL"), "A38" => ("A05", "CANCEL"), "A52" => ("A21", "CANCEL"),
        "A53" => ("A22", "CANCEL"), "A55" => ("A54", "CANCEL"),
        // Extension française : correction d'un mouvement, changement de statut.
        "Z99" => ("Z99", "UPDATE"),
        _ => return None,
    })
}

fn mouvement(m: &Message, evenement: &str, envoye_le: &str) -> Option<Value> {
    let (mut origine, mut action) = genre_mouvement(evenement)?;
    // Le segment ZBE l'emporte : A06 et A07 s'annulent l'un par l'autre, Z99 dit l'évènement qu'il corrige.
    let (voulue, dorigine) = (m.valeur("ZBE", 4, 1).to_uppercase(), m.valeur("ZBE", 6, 1).to_uppercase());
    if let Some((e, _)) = genre_mouvement(&dorigine).filter(|g| g.1 == "INSERT") {
        origine = e;
    }
    if let Some(a) = ["INSERT", "UPDATE", "CANCEL"].into_iter().find(|a| *a == voulue) {
        action = a;
    }
    let premiere = |dates: &[(&str, usize)]| dates.iter().find_map(|(s, n)| date_heure(&m.valeur(s, *n, 1)));
    // Sans ZBE (anciens émetteurs) : la date de l'admission ou de la sortie, sinon celle de l'évènement.
    let le = match origine {
        "A03" => premiere(&[("ZBE", 2), ("PV1", 45), ("EVN", 6), ("EVN", 2)]),
        "A01" | "A04" => premiere(&[("ZBE", 2), ("PV1", 44), ("EVN", 6), ("EVN", 2)]),
        "A05" => premiere(&[("ZBE", 2), ("PV2", 8), ("EVN", 6), ("EVN", 2)]),
        _ => premiere(&[("ZBE", 2), ("EVN", 6), ("EVN", 2)]),
    };
    let responsabilite = |n: usize| {
        let (code, libelle) = (m.valeur("ZBE", n, 10), m.valeur("ZBE", n, 1));
        if code.is_empty() { (libelle, String::new()) } else { (code, libelle) }
    };
    let ((medicale, medicale_libelle), (soins, soins_libelle)) = (responsabilite(7), responsabilite(8));
    let texte = |v: String| if v.is_empty() || v == "\"\"" { Value::Null } else { Value::String(v) };
    Some(json!({
        "evenement": origine, "action": action, "identifiant": texte(m.valeur("ZBE", 1, 1)), "le": le, "message_le": envoye_le,
        "nature": texte(m.valeur("ZBE", 9, 1)), "nda": texte(m.valeur("PID", 18, 1)), "venue": texte(m.valeur("PV1", 19, 1)),
        "classe": texte(m.valeur("PV1", 2, 1)), "entree": date_heure(&m.valeur("PV1", 44, 1)),
        "uf_hebergement": texte(m.valeur("PV1", 3, 1)), "chambre": texte(m.valeur("PV1", 3, 2)), "lit": texte(m.valeur("PV1", 3, 3)),
        "uf_medicale": texte(medicale), "uf_medicale_libelle": texte(medicale_libelle),
        "uf_soins": texte(soins), "uf_soins_libelle": texte(soins_libelle),
    }))
}

/// Applique un message. `Ok(None)` : fait ; `Ok(Some(raison))` : rien à faire ; `Err` : à corriger puis rejouer.
async fn appliquer(tx: &Transaction<'_>, m: &Message, c: &Connexion) -> Result<Option<String>, String> {
    let evenement = m.valeur("MSH", 9, 2);
    if m.valeur("MSH", 9, 1) != "ADT" {
        return Ok(Some(format!("Message {} : pas attendu ici", m.valeur("MSH", 9, 1))));
    }
    let identite = matches!(evenement.as_str(), "A28" | "A31" | "A08" | "A40" | "A44" | "A47");
    if !identite && genre_mouvement(&evenement).is_none() {
        return Ok(Some(format!("Évènement {evenement} non suivi")));
    }
    let envoye_le = date_heure(&m.valeur("MSH", 7, 1)).ok_or("Date du message illisible (MSH-7)")?;
    let patient = ipp(m, "PID", 3, &c.autorite_ipp);
    let ancien = ipp(m, "MRG", 1, &c.autorite_ipp);
    if evenement == "A47" && (patient.is_none() || ancien.is_none()) {
        return Ok(Some("Changement d'un autre identifiant que l'IPP (INS…), pas gardé ici".into()));
    }
    let patient = patient.ok_or("Message sans IPP (PID-3)")?;
    let t = traits(m).to_string();
    let r = match evenement.as_str() {
        "A28" | "A31" | "A08" => {
            tx.query_one("select suivre_identite($1, $2, $3::text::jsonb, $4::text::timestamptz)", &[&c.id, &patient, &t, &envoye_le]).await
        }
        "A40" => {
            tx.query_one("select fusionner_patients($1, $2, $3::text::jsonb, $4, $5::text::timestamptz)", &[&c.id, &patient, &t, &ancien, &envoye_le])
                .await
        }
        "A44" => {
            tx.query_one(
                "select reattribuer_dossier($1, $2, $3::text::jsonb, $4, $5::text::timestamptz)",
                &[&c.id, &patient, &t, &m.valeur("PID", 18, 1), &envoye_le],
            )
            .await
        }
        "A47" => tx.query_one("select changer_ipp($1, $2, $3)", &[&c.id, &ancien, &patient]).await,
        _ => {
            let d = mouvement(m, &evenement, &envoye_le).unwrap_or_default().to_string();
            tx.query_one("select integrer_mouvement($1, $2, $3::text::jsonb, $4::text::jsonb)", &[&c.id, &patient, &t, &d]).await
        }
    };
    r.map(|l| l.get(0)).map_err(|e| Erreur::from(e).message)
}

// ------------------------------------------------------------------ Réception et acquittement

/// Protège un texte à mettre dans un champ.
pub fn echapper(t: &str) -> String {
    t.chars()
        .map(|c| match c {
            '\\' => "\\E\\".into(),
            '|' => "\\F\\".into(),
            '^' => "\\S\\".into(),
            '&' => "\\T\\".into(),
            '~' => "\\R\\".into(),
            c if c.is_control() => " ".into(),
            c => c.to_string(),
        })
        .collect()
}

/// Acquittement : AA (accepté), AE (erreur : à renvoyer ou à rejouer), AR (refusé).
fn acquitter(m: Option<&Message>, code: &str, nom: &str, maintenant: &str, detail: Option<&str>) -> String {
    let v = |n: usize, k: usize| m.map(|m| echapper(&m.valeur("MSH", n, k))).unwrap_or_default();
    let jeu = m.map(|m| m.champ("MSH", 18)).filter(|j| !j.is_empty()).unwrap_or("UNICODE UTF-8");
    let version = m.map(|m| m.champ("MSH", 12)).filter(|j| !j.is_empty()).unwrap_or("2.5^FRA^2.10");
    let mut t = format!(
        "MSH|^~\\&|STOCKS|{}|{}|{}|{maintenant}||ACK^{}^ACK|{maintenant}{}|{}|{version}|||||FRA|{jeu}\rMSA|{code}|{}\r",
        echapper(nom), v(3, 1), v(4, 1), v(9, 2), v(10, 1), m.map(|_| v(11, 1)).filter(|p| !p.is_empty()).unwrap_or("P".into()), v(10, 1),
    );
    if let Some(d) = detail {
        t.push_str(&format!("ERR|||{}^^HL70357|E||||{}\r", if code == "AR" { "200" } else { "207" }, echapper(d)));
    }
    t
}

/// Reçoit un message : le journalise, l'applique, rend l'acquittement dans le jeu de caractères de l'émetteur.
pub async fn recevoir(etat: &Etat, octets: &[u8]) -> Result<Vec<u8>, Erreur> {
    let texte = decoder(octets);
    let m = Message::lire(&texte);
    let jeu = m.as_ref().map(|m| m.champ("MSH", 18).to_uppercase()).unwrap_or_default();
    let mut c = etat.pool.get().await?;
    let maintenant: String = c.query_one("select to_char(now(), 'YYYYMMDDHH24MISS')", &[]).await?.get(0);
    let (type_, identifiant) = m
        .as_ref()
        .map(|m| ([m.valeur("MSH", 9, 1), m.valeur("MSH", 9, 2)].join("^"), m.valeur("MSH", 10, 1)))
        .unwrap_or_default();
    let (application, site) = m.as_ref().map(|m| (m.valeur("MSH", 3, 1), m.valeur("MSH", 4, 1))).unwrap_or_default();
    let connexion = c
        .query_opt(
            "select id, code, coalesce(autorite_ipp, ''), acquittement = 'reception' from connexion
              where actif and upper(application) = upper($1) and (site is null or upper(site) = upper($2))
              order by site is null limit 1",
            &[&application, &site],
        )
        .await?
        .map(|l| Connexion { id: l.get(0), code: l.get(1), autorite_ipp: l.get(2), acquitter_reception: l.get(3) });
    let refus = match (&m, &connexion) {
        (None, _) => Some("Message HL7 illisible : segment MSH attendu".to_string()),
        (_, None) => Some(format!("Émetteur « {application} » (« {site} ») sans connexion active")),
        _ if identifiant.is_empty() => Some("Message sans identifiant (MSH-10)".into()),
        _ => None,
    };
    if let Some(raison) = refus {
        // D'un inconnu, on ne garde que l'en-tête : pas d'identité de patient.
        let entete = if m.is_some() { texte.trim_start().split(['\r', '\n']).next().unwrap_or_default() } else { "" };
        c.execute(
            "insert into message_hl7 (sens, connexion_id, type, identifiant, statut, detail, contenu) values ('entrant', $1, $2, $3, 'refuse', $4, $5)",
            &[&connexion.as_ref().map(|x| x.id), &type_, &identifiant, &raison, &entete.chars().take(500).collect::<String>()],
        )
        .await?;
        return Ok(encoder(&acquitter(m.as_ref(), "AR", "", &maintenant, Some(&raison)), &jeu));
    }
    let (m, connexion) = (m.unwrap(), connexion.unwrap());

    let mut tx = c.transaction().await?;
    // Les messages d'un émetteur se traitent un par un, dans l'ordre reçu.
    tx.execute("select pg_advisory_xact_lock(7712, $1::bigint::int)", &[&connexion.id]).await?;
    // Déjà reçu (l'émetteur n'a pas vu notre acquittement) : accepté sans l'appliquer deux fois. En erreur : réessayé.
    let deja = tx
        .query_opt(
            "select id, statut from message_hl7 where connexion_id = $1 and identifiant = $2 and sens = 'entrant' and contenu = $3
              order by id desc limit 1",
            &[&connexion.id, &identifiant, &texte],
        )
        .await?;
    let id: i64 = match deja {
        Some(l) if l.get::<_, &str>(1) != "erreur" => {
            return Ok(encoder(&acquitter(Some(&m), "AA", &connexion.code, &maintenant, None), &jeu));
        }
        Some(l) => {
            tx.execute("update message_hl7 set essais = essais + 1 where id = $1", &[&l.get::<_, i64>(0)]).await?;
            l.get(0)
        }
        None => tx
            .query_one(
                "insert into message_hl7 (sens, connexion_id, type, identifiant, statut, contenu) values ('entrant', $1, $2, $3, 'traite', $4) returning id",
                &[&connexion.id, &type_, &identifiant, &texte],
            )
            .await?
            .get(0),
    };
    let erreur = traiter(&mut tx, id, &m, &connexion).await?;
    tx.commit().await?;
    let (code, detail) = match &erreur {
        Some(e) if !connexion.acquitter_reception => ("AE", Some(e.as_str())),
        _ => ("AA", None),
    };
    Ok(encoder(&acquitter(Some(&m), code, &connexion.code, &maintenant, detail), &jeu))
}

/// Applique un message déjà noté et garde son résultat ; rend l'erreur, s'il y en a une.
async fn traiter(tx: &mut Transaction<'_>, id: i64, m: &Message, c: &Connexion) -> Result<Option<String>, Erreur> {
    let essai = tx.transaction().await?;
    let r = appliquer(&essai, m, c).await;
    let (statut, detail) = match &r {
        Ok(None) => ("traite", None),
        Ok(Some(raison)) => ("ignore", Some(raison.clone())),
        Err(e) => ("erreur", Some(e.clone())),
    };
    if r.is_ok() {
        essai.commit().await?;
    } else {
        essai.rollback().await?;
    }
    tx.execute("update message_hl7 set statut = $2, detail = $3 where id = $1", &[&id, &statut, &detail]).await?;
    Ok(r.err())
}

/// `POST /api/hl7` : reçoit le message HL7 du corps ; l'acquittement en réponse. Pour un EAI qui préfère HTTP à MLLP.
#[utoipa::path(
    post, path = "/api/hl7", tag = "Dossier patient", request_body(content = String, content_type = "x-application/hl7-v2+er7"),
    responses((status = 200, body = String, content_type = "x-application/hl7-v2+er7")),
)]
pub async fn poster(State(etat): State<Arc<Etat>>, corps: Bytes) -> Result<Response, Erreur> {
    let ack = recevoir(&etat, &corps).await?;
    Ok(([(header::CONTENT_TYPE, "application/hl7-v2")], ack).into_response())
}

/// Écoute MLLP. Les messages d'une liaison sont traités l'un après l'autre.
pub async fn ecouter(etat: Arc<Etat>, ecoute: TcpListener) {
    let places = Arc::new(Semaphore::new(LIAISONS));
    loop {
        let Ok((flux, _)) = ecoute.accept().await else {
            tokio::time::sleep(Duration::from_millis(200)).await;
            continue;
        };
        let Ok(place) = places.clone().try_acquire_owned() else { continue };
        let etat = etat.clone();
        tokio::spawn(async move {
            let _ = liaison(&etat, flux).await;
            drop(place);
        });
    }
}

async fn liaison(etat: &Etat, mut flux: TcpStream) -> std::io::Result<()> {
    let mut recu: Vec<u8> = Vec::new();
    while let Some(message) = lire_trame(&mut flux, &mut recu).await? {
        match recevoir(etat, &message).await {
            Ok(ack) => ecrire_trame(&mut flux, &ack).await?,
            // Base injoignable : sans acquittement, l'émetteur renverra le message.
            Err(e) => {
                eprintln!("HL7 : message non traité : {}", e.message);
                return Ok(());
            }
        }
    }
    Ok(())
}

/// Prochain message d'une liaison ; `recu` garde ce qui est arrivé d'avance.
async fn lire_trame(flux: &mut TcpStream, recu: &mut Vec<u8>) -> std::io::Result<Option<Vec<u8>>> {
    let mut vu = 0;
    loop {
        if let Some(i) = recu[vu..].windows(2).position(|w| w == FIN).map(|i| i + vu) {
            let debut = recu[..i].iter().position(|b| *b == DEBUT).map_or(0, |d| d + 1);
            let message = recu[debut..i].to_vec();
            recu.drain(..i + 2);
            return Ok(Some(message));
        }
        vu = recu.len().saturating_sub(1);
        if recu.len() > TAILLE_MAX {
            return Err(std::io::Error::other("message trop long"));
        }
        let mut tampon = [0u8; 8192];
        match flux.read(&mut tampon).await? {
            0 => return Ok(None),
            n => recu.extend_from_slice(&tampon[..n]),
        }
    }
}

async fn ecrire_trame(flux: &mut TcpStream, message: &[u8]) -> std::io::Result<()> {
    let mut t = Vec::with_capacity(message.len() + 3);
    t.push(DEBUT);
    t.extend_from_slice(message);
    t.extend_from_slice(FIN);
    flux.write_all(&t).await
}

// ------------------------------------------------------------------ Envois

/// Envoi manqué : destinataire injoignable (repris seul), ou message refusé (à corriger chez lui, puis à rejouer).
enum Echec {
    Injoignable(String),
    Refus(String),
}

/// Envoie un message et attend l'acquittement : `Ok` s'il est accepté.
async fn envoyer(adresse: &str, port: u16, contenu: &str) -> Result<(), Echec> {
    let echange = async {
        let mut flux = TcpStream::connect((adresse, port)).await.map_err(|e| format!("Connexion impossible : {e}"))?;
        ecrire_trame(&mut flux, contenu.as_bytes()).await.map_err(|e| format!("Envoi interrompu : {e}"))?;
        lire_trame(&mut flux, &mut Vec::new()).await.ok().flatten().ok_or_else(|| "Pas d'acquittement".to_string())
    };
    let ack = tokio::time::timeout(Duration::from_secs(15), echange).await.map_err(|_| "Pas d'acquittement en 15 s".to_string()).and_then(|r| r).map_err(Echec::Injoignable)?;
    let ack = Message::lire(&decoder(&ack)).ok_or_else(|| Echec::Injoignable("Acquittement illisible".into()))?;
    match ack.valeur("MSA", 1, 1).as_str() {
        "AA" | "CA" => Ok(()),
        code => {
            let detail = [ack.valeur("ERR", 8, 1), ack.valeur("MSA", 3, 1)].into_iter().find(|d| !d.is_empty()).unwrap_or_default();
            Err(Echec::Refus(format!("Refusé par le destinataire ({code}) {detail}").trim().to_string()))
        }
    }
}

/// Envoie les messages en attente, dans l'ordre ; un destinataire injoignable suspend les suivants jusqu'au prochain tour.
/// Seul à garder une connexion (son tour) en en demandant une autre (noter) : sans danger, un seul envoi se fait à la fois et
/// les autres repartent aussitôt. L'appelant, lui, rend la sienne avant.
pub async fn envoyer_en_attente(etat: &Etat) -> Result<(), Erreur> {
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    // Un seul envoi à la fois, même si plusieurs demandes se croisent.
    if !tx.query_one("select pg_try_advisory_xact_lock(7713, 0)", &[]).await?.get::<_, bool>(0) {
        return Ok(());
    }
    let lignes = tx
        .query(
            "select m.id, m.connexion_id, c.envoi_adresse, c.envoi_port, m.contenu from message_hl7 m join connexion c on c.id = m.connexion_id
              where m.statut = 'a_envoyer' and c.actif and c.envoi_adresse is not null order by m.id limit 500",
            &[],
        )
        .await?;
    let mut suspendues: Vec<i64> = Vec::new();
    for l in &lignes {
        let (id, connexion, adresse, port, contenu): (i64, i64, &str, i32, &str) = (l.get(0), l.get(1), l.get(2), l.get(3), l.get(4));
        if suspendues.contains(&connexion) {
            continue;
        }
        // Noté aussitôt, hors de la transaction qui garde le tour : un arrêt n'efface pas ce qui est parti.
        let r = envoyer(adresse, port as u16, contenu).await;
        let note = etat.pool.get().await?;
        match r {
            Ok(()) => note.execute("update message_hl7 set statut = 'envoye', detail = null where id = $1", &[&id]).await?,
            Err(Echec::Refus(e)) => note.execute("update message_hl7 set statut = 'erreur', detail = $2 where id = $1", &[&id, &e]).await?,
            Err(Echec::Injoignable(e)) => {
                suspendues.push(connexion);
                note.execute("update message_hl7 set essais = essais + 1, detail = $2 where id = $1", &[&id, &e]).await?
            }
        };
    }
    Ok(())
}

/// Tâche de fond : envois en attente chaque minute, messages trop anciens effacés.
pub async fn entretenir(etat: Arc<Etat>) {
    loop {
        if let Err(e) = envoyer_en_attente(&etat).await {
            eprintln!("HL7 : envois : {}", e.message);
        }
        if let Ok(c) = etat.pool.get().await {
            let _ = c
                .execute(
                    "delete from message_hl7 where statut <> 'a_envoyer' and not (sens = 'sortant' and statut = 'erreur') and le < now() - make_interval(days =>
                        greatest(1, least(3650, (select valeur::bigint from parametre where cle = 'hl7_conservation_jours')))::int)",
                    &[],
                )
                .await;
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

// ------------------------------------------------------------------ Écrans

/// `GET /api/echanges` : connexions (dernier message, erreurs, envois en attente), codes d'UF sans correspondance.
#[utoipa::path(get, path = "/api/echanges", tag = "Dossier patient", responses((status = 200, body = Value)))]
pub async fn etat_des_echanges(State(etat): State<Arc<Etat>>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let mut t: Value = serde_json::from_str(
        c.query_one(
            "select json_build_object(
                'connexions', (select coalesce(json_agg(json_build_object(
                        'id', c.id, 'code', c.code, 'libelle', c.libelle, 'actif', c.actif, 'application', c.application, 'site', c.site,
                        'etablissement', e.code || ' – ' || coalesce(e.nom_usuel, e.raison_sociale), 'envoi', c.envoi_adresse is not null,
                        'jeton_le', (select cree_le from connexion_jeton j where j.connexion_id = c.id),
                        'dernier', (select max(le) from message_hl7 m where m.connexion_id = c.id and m.sens = 'entrant'),
                        'erreurs', (select count(*) from message_hl7 m where m.connexion_id = c.id and m.statut = 'erreur'),
                        'a_envoyer', (select count(*) from message_hl7 m where m.connexion_id = c.id and m.statut = 'a_envoyer'),
                        'patients', (select count(*) from patient p where p.connexion_id = c.id and p.fusionne_dans_id is null),
                        'en_cours', (select count(*) from sejour s where s.connexion_id = c.id and s.statut = 'en_cours')) order by c.code), '[]')
                    from connexion c join etablissement e on e.id = c.etablissement_id),
                'uf', (select coalesce(json_agg(json_build_object('id', x.id, 'connexion', c.code, 'connexion_id', c.id, 'code_externe', x.code_externe, 'libelle_externe', x.libelle_externe,
                        'sejours', (select count(distinct m.sejour_id) from sejour_mouvement m join sejour s on s.id = m.sejour_id and s.connexion_id = x.connexion_id
                                     where x.code_externe in (m.uf_hebergement, m.uf_medicale, m.uf_soins))) order by c.code, x.code_externe), '[]')
                    from uf_externe x join connexion c on c.id = x.connexion_id where x.uf_id is null))::text",
            &[],
        )
        .await?
        .get(0),
    )
    .unwrap_or_default();
    t["port"] = json!(etat.port_hl7);
    Ok(reponse::json(t))
}

/// `GET /api/echanges/messages?[connexion_id][&statut][&avant=id]` : les 100 derniers, sans leur contenu.
#[utoipa::path(
    get, path = "/api/echanges/messages", tag = "Dossier patient",
    params(("connexion_id" = Option<i64>, Query), ("statut" = Option<String>, Query), ("avant" = Option<i64>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn messages(State(etat): State<Arc<Etat>>, params: Params) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            "select coalesce(json_agg(m order by m.id desc), '[]')::text from (
                select m.id, m.le, m.sens, c.code as connexion, m.type, m.identifiant, m.statut, m.detail, m.essais
                  from message_hl7 m left join connexion c on c.id = m.connexion_id
                 where ($1::bigint is null or m.connexion_id = $1) and ($2::text is null or m.statut = $2) and ($3::bigint is null or m.id < $3)
                 order by m.id desc limit 100) m",
            &[&params.entier("connexion_id"), &params.brut("statut").filter(|s| !s.is_empty()), &params.entier("avant")],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `GET /api/echanges/message/{id}` : contenu d'un message, un segment par ligne.
#[utoipa::path(
    get, path = "/api/echanges/message/{id}", tag = "Dossier patient", params(("id" = i64, Path)),
    responses((status = 200, body = formes::Message)),
)]
pub async fn message(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let l = c
        .query_opt("select contenu from message_hl7 where id = $1", &[&id])
        .await?
        .ok_or_else(|| Erreur::introuvable("Message introuvable, ou effacé depuis"))?;
    let segments: Vec<&str> = l.get::<_, &str>(0).split(['\r', '\n']).filter(|s| !s.is_empty()).collect();
    Ok(reponse::json(json!({ "segments": segments })))
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Rejeu {
    /// Absent : toutes les erreurs.
    #[serde(deserialize_with = "entier")]
    id: Option<i64>,
}

/// `POST /api/echanges/rejouer` `{ "id" }` ou `{}` : traite de nouveau un message, ou toutes les erreurs (de la plus
/// ancienne à la plus récente).
#[utoipa::path(
    post, path = "/api/echanges/rejouer", tag = "Dossier patient", request_body = Rejeu,
    responses((status = 200, body = formes::RejeuFait)),
)]
pub async fn rejouer(State(etat): State<Arc<Etat>>, Saisie(Rejeu { id: seul }): Saisie<Rejeu>) -> Result<Response, Erreur> {
    let mut c = etat.pool.get().await?;
    let lignes = c
        .query(
            "select m.id, m.contenu, c.id, c.code, coalesce(c.autorite_ipp, '') from message_hl7 m join connexion c on c.id = m.connexion_id
              where m.statut = 'erreur' and m.sens = 'entrant' and ($1::bigint is null or m.id = $1) order by m.id",
            &[&seul],
        )
        .await?;
    // Messages sortants refusés : remis en file, dans leur ordre.
    let a_renvoyer: Vec<i64> = c
        .query(
            "update message_hl7 set statut = 'a_envoyer', essais = essais + 1
              where statut = 'erreur' and sens = 'sortant' and ($1::bigint is null or id = $1) returning id",
            &[&seul],
        )
        .await?
        .iter()
        .map(|l| l.get(0))
        .collect();
    if lignes.is_empty() && a_renvoyer.is_empty() {
        return Err(Erreur::introuvable("Aucun message en erreur à rejouer"));
    }
    let (mut traites, mut erreurs) = (0, 0);
    if !a_renvoyer.is_empty() {
        drop(c); // l'envoi prend ses propres connexions
        envoyer_en_attente(&etat).await?;
        c = etat.pool.get().await?;
        traites = c.query_one("select count(*) from message_hl7 where id = any ($1) and statut = 'envoye'", &[&a_renvoyer]).await?.get(0);
        erreurs = a_renvoyer.len() as i64 - traites;
    }
    for l in &lignes {
        let connexion = Connexion { id: l.get(2), code: l.get(3), autorite_ipp: l.get(4), acquitter_reception: false };
        let mut tx = c.transaction().await?;
        tx.execute("select pg_advisory_xact_lock(7712, $1::bigint::int)", &[&connexion.id]).await?;
        // Repris entre-temps par un renvoi de l'émetteur : plus rien à faire.
        if tx.execute("update message_hl7 set essais = essais + 1 where id = $1 and statut = 'erreur'", &[&l.get::<_, i64>(0)]).await? == 0 {
            continue;
        }
        let Some(m) = Message::lire(l.get(1)) else { continue };
        match traiter(&mut tx, l.get(0), &m, &connexion).await? {
            None => traites += 1,
            Some(_) => erreurs += 1,
        }
        tx.commit().await?;
    }
    Ok(reponse::json(json!({ "traites": traites, "erreurs": erreurs })))
}

/// `GET /api/sejours?q=…&magasin_id=…|uf_id=…[&ouverts=oui]` : séjours d'un texte (n°, IPP, nom, prénom, date de naissance) que
/// ce magasin peut servir, les présents d'abord. `relie` : l'établissement reçoit ses séjours du dossier patient ; sinon la
/// saisie reste libre et il n'y a rien à proposer. `ecart` : pourquoi une sortie d'aujourd'hui serait hors des dates du séjour.
#[utoipa::path(
    get, path = "/api/sejours", tag = "Dossier patient",
    params(("q" = Option<String>, Query), ("magasin_id" = Option<i64>, Query), ("uf_id" = Option<i64>, Query), ("ouverts" = Option<Oui>, Query)),
    responses((status = 200, body = formes::SejoursProposes)),
)]
pub async fn sejours(State(etat): State<Arc<Etat>>, params: Params) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let q = params.texte("q").unwrap_or_default();
    let ouverts = params.oui("ouverts");
    let t: String = c
        .query_one(
            r"with e as (select id from etablissement where etablissement_relie(id)
                          and ($2::bigint is null or proprietaire_admis($2, id))
                          and ($3::bigint is null or id = (select etablissement_id from uf where id = $3)))
              select json_build_object('relie', exists (select 1 from e),
                'regle', (select valeur from parametre where cle = 'sejour_connu'),
                'regle_dates', (select valeur from parametre where cle = 'sejour_dates'),
                'sejours', (select coalesce(json_agg(x), '[]') from (
                  select s.id, s.numero, p.ipp, nom_patient(p) as patient, p.naissance, p.sexe, p.statut_identite, s.statut, s.classe,
                         s.entree_le, s.sortie_le, ecart_dates_sejour(s, now()) as ecart, s.chambre, s.lit, s.uf_id, f.code || ' – ' || f.libelle as uf, f.service_id
                    from sejour s join patient p on p.id = s.patient_id join e on e.id = s.etablissement_id left join uf f on f.id = s.uf_id
                   where $1 <> '' and s.statut <> 'annule' and (not $4 or s.statut <> 'sorti')
                     and (select bool_and(sans_accent(concat_ws(' ', s.numero, p.ipp, p.nom_naissance, p.nom_utilise, p.prenom, to_char(p.naissance, 'DD/MM/YYYY'))) like '%' || mot || '%')
                            from regexp_split_to_table(sans_accent(replace(replace($1, '%', ''), '_', '')), '\s+') mot)
                   order by s.numero = $1 desc, p.ipp = $1 desc, array_position('{en_cours,prevu,sorti}', s.statut), s.entree_le desc nulls last, s.id desc
                   limit 12) x))::text",
            &[&q, &params.entier("magasin_id"), &params.entier("uf_id"), &ouverts],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert_eq!(date_heure("20261217083015").as_deref(), Some("2026-12-17 08:30:15"));
        assert_eq!(date_heure("202612170830+0100").as_deref(), Some("2026-12-17 08:30:00+01:00"));
        assert_eq!(date_heure("19500000"), None);
        assert_eq!(date_heure("1950"), None);
    }

    #[test]
    fn echappements_et_jeux_de_caracteres() {
        let m = Message::lire("MSH|^~\\&|A|B\rPID|||7^^^&350000121&M^PI~2600^^^&1.2.250.1.213.1.4.8&ISO^INS||O\\T\\D^Zo\u{eb}").unwrap();
        assert_eq!(m.valeur("PID", 5, 1), "O&D");
        assert_eq!(ipp(&m, "PID", 3, "").as_deref(), Some("7"));
        assert_eq!(ipp(&m, "PID", 3, "350000121").as_deref(), Some("7"));
        let t = "MSH|^~\\&|A|B|C|D|2026||ADT^A01|1|P|2.5|||||FRA|8859/15|\rPID|é€";
        assert_eq!(decoder(&encoder(t, "8859/15")), t);
        assert_eq!(decoder(t.replace("8859/15", "UNICODE UTF-8").as_bytes()), t.replace("8859/15", "UNICODE UTF-8"));
    }
}
