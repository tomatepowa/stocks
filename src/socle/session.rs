//! Qui demande : la session d'une personne (cookie) ou le jeton d'un programme (`Authorization: Bearer`). Seule l'empreinte d'un
//! jeton est en base ; tout est relu à chaque demande : un compte désactivé ou un profil changé vaut aussitôt.

use axum::extract::Request;
use axum::http::{header, HeaderMap, HeaderValue, Method};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use deadpool_postgres::Object;

use super::{Droit, Droits, Erreur, Motif};

/// Compte pour lequel la page affichée a été dessinée : si une autre personne s'est connectée entre-temps dans ce navigateur, la
/// demande est refusée plutôt que notée à son nom.
const ENTETE_COMPTE: &str = "x-compte";

/// Personne connectée.
#[derive(Clone, Debug)]
pub struct Personne {
    pub compte_id: i64,
    pub session_id: i64,
    /// Mot de passe provisoire : il ne sert qu'à en choisir un autre.
    pub provisoire: bool,
}

/// Auteur noté sur ce que fait la demande, ses droits, et la personne si c'en est une.
pub struct Identite {
    pub auteur: String,
    pub droits: Droits,
    pub personne: Option<Personne>,
}

pub fn non_identifie(message: &str) -> Erreur {
    Erreur { motif: Motif::NonIdentifie, message: message.into() }
}

/// Droits d'un programme, d'après son genre en base.
fn droits_du_programme(genre: &str) -> &'static [Droit] {
    match genre {
        "collecteur" => &[Droit::Collecter],
        "dossier_patient" => &[Droit::EchangesRecevoir],
        _ => &[],
    }
}

/// Un cookie ne dit pas de quel port il vient : avec le port dans son nom, deux serveurs du même poste ne se gênent pas.
fn nom_du_cookie(entetes: &HeaderMap) -> String {
    let hote = entetes.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or_default();
    match hote.rsplit_once(':') {
        Some((_, port)) if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) => format!("stocks_session_{port}"),
        _ => "stocks_session".into(),
    }
}

/// Cookie de la session ; `None` : l'efface.
pub fn cookie(entetes: &HeaderMap, jeton: Option<&str>, https: bool) -> HeaderValue {
    let secure = if https { "; Secure" } else { "" };
    let fin = if jeton.is_none() { "; Max-Age=0" } else { "" };
    let texte = format!("{}={}; Path=/; HttpOnly; SameSite=Strict{secure}{fin}", nom_du_cookie(entetes), jeton.unwrap_or_default());
    HeaderValue::from_str(&texte).expect("cookie en ASCII")
}

pub fn jeton_de_session(entetes: &HeaderMap) -> Option<String> {
    let nom = nom_du_cookie(entetes);
    let cookies = entetes.get_all(header::COOKIE).into_iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(';'));
    cookies.filter_map(|c| c.trim().split_once('=')).find(|(n, v)| *n == nom && !v.is_empty()).map(|(_, v)| v.to_string())
}

pub fn jeton_de_programme(entetes: &HeaderMap) -> Option<&str> {
    let (genre, jeton) = entetes.get(header::AUTHORIZATION)?.to_str().ok()?.split_once(' ')?;
    genre.eq_ignore_ascii_case("bearer").then_some(jeton.trim())
}

pub async fn programme(c: &Object, jeton: &str) -> Result<Identite, Erreur> {
    let requete = c
        .prepare_cached(
            "with j as (select j.programme_id, j.vu_le, p.genre, p.libelle from programme_jeton j join programme p on p.id = j.programme_id
                         where p.actif and j.empreinte = encode(sha256($1), 'hex')),
                  vu as (update programme_jeton x set vu_le = now() from j
                          where x.programme_id = j.programme_id and coalesce(j.vu_le < now() - interval '1 minute', true))
             select genre, libelle from j",
        )
        .await?;
    let l = c.query_opt(&requete, &[&jeton.as_bytes()]).await?.ok_or_else(|| non_identifie("Jeton inconnu ou retiré"))?;
    Ok(Identite { auteur: l.get(1), droits: Droits::Seulement(droits_du_programme(l.get(0))), personne: None })
}

pub async fn personne(c: &Object, jeton: &str, entetes: &HeaderMap) -> Result<Identite, Erreur> {
    let requete = c
        .prepare_cached(
            "with s as (
                select s.id, s.compte_id, s.vue_le, nom_du_compte(c) nom, coalesce(x.provisoire, false) provisoire
                  from session s join compte c on c.id = s.compte_id left join compte_secret x on x.compte_id = c.id
                 where s.empreinte = encode(sha256($1), 'hex') and compte_utilisable(c)
                   and s.vue_le > now() - make_interval(mins => (select valeur::int from parametre where cle = 'session_inactivite_min'))
                   and s.ouverte_le > now() - make_interval(hours => (select valeur::int from parametre where cle = 'session_duree_h'))),
             vue as (update session x set vue_le = now() from s where x.id = s.id and s.vue_le < now() - interval '1 minute')
             select s.id, s.compte_id, s.nom, s.provisoire,
                    exists (select 1 from compte_profil cp join profil p on p.id = cp.profil_id where cp.compte_id = s.compte_id and p.tous_droits),
                    array(select distinct d.droit from compte_profil cp join profil_droit d on d.profil_id = cp.profil_id
                           where cp.compte_id = s.compte_id)
               from s",
        )
        .await?;
    let l = c.query_opt(&requete, &[&jeton.as_bytes()]).await?.ok_or_else(|| non_identifie("Votre session a expiré : reconnectez-vous"))?;
    let personne = Personne { compte_id: l.get(1), session_id: l.get(0), provisoire: l.get(3) };
    if entetes.get(ENTETE_COMPTE).is_some_and(|v| v.as_bytes() != personne.compte_id.to_string().as_bytes()) {
        return Err(non_identifie("Une autre personne s'est connectée sur ce poste"));
    }
    let droits = if l.get(4) { Droits::Tous } else { Droits::nommes(&l.get::<_, Vec<String>>(5)) };
    Ok(Identite { auteur: l.get(2), droits, personne: Some(personne) })
}

/// Vient d'une page d'un autre site (ou d'un autre port) : le navigateur y joindrait le cookie à l'insu de la personne. Un
/// programme n'envoie ni l'un ni l'autre de ces en-têtes.
fn d_un_autre_site(entetes: &HeaderMap) -> bool {
    let lire = |nom: &str| entetes.get(nom).map(|v| v.to_str().unwrap_or("?"));
    if let Some(site) = lire("sec-fetch-site") {
        return !matches!(site, "same-origin" | "none");
    }
    let hote = lire("host").unwrap_or_default();
    lire("origin").is_some_and(|o| o.split_once("://").map(|(_, h)| h) != Some(hote))
}

/// Refuse une écriture demandée par un autre site ; rien de ce que rend l'API ne reste dans le navigateur.
pub async fn proteger(demande: Request, suite: Next) -> Response {
    let lecture = matches!(*demande.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    if !lecture && d_un_autre_site(demande.headers()) {
        return Erreur { motif: Motif::DroitManquant, message: "Demande venue d'un autre site : refusée".into() }.into_response();
    }
    let mut r = suite.run(demande).await;
    r.headers_mut().entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entetes(l: &[(&'static str, &str)]) -> HeaderMap {
        l.iter().map(|(n, v)| (header::HeaderName::from_static(n), HeaderValue::from_str(v).unwrap())).collect()
    }

    #[test]
    fn cookies() {
        let e = entetes(&[("host", "127.0.0.1:8090"), ("cookie", "a=b; stocks_session=x; stocks_session_8090=abc")]);
        assert_eq!(jeton_de_session(&e).as_deref(), Some("abc"));
        assert_eq!(jeton_de_session(&entetes(&[("host", "stocks.clinique.fr"), ("cookie", "stocks_session=x")])).as_deref(), Some("x"));
        assert_eq!(cookie(&e, Some("abc"), false), "stocks_session_8090=abc; Path=/; HttpOnly; SameSite=Strict");
        assert_eq!(cookie(&entetes(&[]), None, true), "stocks_session=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0");
        assert_eq!(jeton_de_programme(&entetes(&[("authorization", "bearer  abc")])), Some("abc"));
    }

    #[test]
    fn autres_sites() {
        let h = ("host", "127.0.0.1:8090");
        for (e, refuse) in [
            (vec![h], false),
            (vec![h, ("sec-fetch-site", "same-origin")], false),
            (vec![h, ("sec-fetch-site", "same-site")], true),
            (vec![h, ("sec-fetch-site", "cross-site")], true),
            (vec![h, ("origin", "http://127.0.0.1:8090")], false),
            (vec![h, ("origin", "http://127.0.0.1:9000")], true),
            (vec![h, ("origin", "null")], true),
        ] {
            assert_eq!(d_un_autre_site(&entetes(&e)), refuse, "{e:?}");
        }
    }
}
