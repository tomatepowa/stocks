//! Routes : lire la demande, appeler l'opération, répondre. Un fichier par module d'opérations, du même nom. Pas de SQL ni de règle
//! ici ; le droit est exigé par l'opération (`Contexte::base`). Les adresses sont rassemblées dans `api.rs`.

pub mod assistant;
pub mod collecte;
pub mod commandes;
pub mod crud;
pub mod en_ligne;
pub mod evolution;
pub mod facturation;
pub mod fhir;
pub mod fichcomp;
pub mod hl7;
pub mod indications;
pub mod officiel;
pub mod rapports;
pub mod reception;
pub mod referentiels;
pub mod registre;
pub mod tarifs;

use crate::socle::Erreur;

pub async fn route_inconnue() -> Erreur {
    Erreur::introuvable("Adresse inconnue")
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use axum::Router;
    use tower::ServiceExt;

    use crate::api;
    use crate::schema::{Genre, Mode, ENTITES};
    use crate::socle::{etat_d_essai, Droit, Droits};

    /// Serveur dont le poste n'a que ces droits.
    fn serveur(droits: &'static [Droit]) -> Router {
        api::routes().with_state(etat_d_essai(Droits::Seulement(droits)))
    }

    /// Ce qu'il répond.
    async fn demander(serveur: &Router, methode: &str, adresse: &str, corps: &str) -> StatusCode {
        let demande = Request::builder()
            .method(methode)
            .uri(adresse)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(corps.to_string()))
            .unwrap();
        serveur.clone().oneshot(demande).await.unwrap().status()
    }

    /// Chaque route de l'API et son thème ; celles des fichiers une fois par fichier, avec le mode de celui-ci.
    fn routes() -> Vec<(String, String, String, Option<Mode>)> {
        let mut routes = Vec::new();
        for (chemin, methodes) in api::description()["paths"].as_object().unwrap() {
            for (methode, o) in methodes.as_object().unwrap() {
                let theme = o["tags"][0].as_str().unwrap().to_string();
                let methode = methode.to_uppercase();
                let adresse = chemin.replace("{action}", if chemin.contains("collecte") { "appliquer" } else { "valider" }).replace("{document}", "commande");
                if !chemin.contains("{entite}") {
                    routes.push((methode, sans_accolades(&adresse), theme, None));
                    continue;
                }
                for e in ENTITES {
                    let texte = e.champs.iter().find(|c| matches!(c.genre, Genre::Texte) && c.derive.is_empty());
                    if chemin.contains("{col}") && texte.is_none() {
                        continue;
                    }
                    let adresse = adresse.replace("{entite}", e.nom).replace("{col}", texte.map_or("", |c| c.col));
                    routes.push((methode.clone(), sans_accolades(&adresse), theme.clone(), Some(e.mode())));
                }
            }
        }
        routes
    }

    /// Les autres morceaux d'une adresse (`{id}`, `{source}`…) : « 1 ».
    fn sans_accolades(adresse: &str) -> String {
        adresse.split('/').map(|m| if m.starts_with('{') { "1" } else { m }).collect::<Vec<_>>().join("/")
    }

    #[tokio::test]
    async fn sans_droit_tout_est_refuse() {
        let (routes, serveur) = (routes(), serveur(&[]));
        assert!(routes.len() > 300, "{} routes seulement", routes.len());
        for (methode, adresse, _, mode) in routes {
            let attendu = match (methode.as_str(), mode) {
                ("POST", Some(Mode::Lecture)) | ("PUT" | "DELETE", Some(Mode::Lecture | Mode::Ajout)) => StatusCode::METHOD_NOT_ALLOWED,
                _ => StatusCode::FORBIDDEN,
            };
            assert_eq!(demander(&serveur, &methode, &adresse, "{}").await, attendu, "{methode} {adresse} : droit non exigé");
        }
        assert_eq!(demander(&serveur, "GET", "/fhir/Patient", "").await, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn le_collecteur_n_a_besoin_que_de_son_droit() {
        let seul = serveur(&[Droit::Collecter]);
        for (methode, adresse, theme, _) in routes() {
            if theme == "Collecteur" {
                let corps = if adresse.ends_with("avancement") { r#"{"etape":"lecture"}"# } else { "{}" };
                assert_eq!(demander(&seul, &methode, &adresse, corps).await, StatusCode::SERVICE_UNAVAILABLE, "{methode} {adresse}");
            }
        }
        let import = |attente: bool| format!(r#"{{"table":"ref_cip","attente":{attente},"etape":"debut"}}"#);
        assert_eq!(demander(&seul, "POST", "/api/officiel/import", &import(true)).await, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(demander(&seul, "POST", "/api/officiel/import", &import(false)).await, StatusCode::FORBIDDEN);
    }

    /// Le droit d'un mouvement ou d'une commande dépend de ce qu'on demande.
    #[tokio::test]
    async fn droits_selon_la_demande() {
        let permis = StatusCode::SERVICE_UNAVAILABLE;
        let refuse = StatusCode::FORBIDDEN;
        let delivrer = serveur(&[Droit::Delivrer]);
        for (genre, attendu) in [("sortie", permis), ("retour_service", permis), ("destruction", refuse), ("transfert", refuse), ("inconnu", refuse)] {
            let corps = format!(r#"{{"type":"{genre}","lignes":[{{"article_id":1}}]}}"#);
            assert_eq!(demander(&delivrer, "POST", "/api/bon", &corps).await, attendu, "bon : {genre}");
            assert_eq!(demander(&delivrer, "POST", "/api/e/mouvement", &corps).await, attendu, "mouvement : {genre}");
        }
        let preparer = serveur(&[Droit::CommandesPreparer]);
        for (action, attendu) in [("envoyer", permis), ("solder", permis), ("valider", refuse), ("annuler", refuse)] {
            assert_eq!(demander(&preparer, "POST", &format!("/api/commandes/1/{action}"), "").await, attendu, "{action}");
        }
        for (valider, attendu) in [(false, permis), (true, refuse)] {
            let corps = format!(r#"{{"valider":{valider},"lignes":[{{"article_id":1}}]}}"#);
            assert_eq!(demander(&preparer, "POST", "/api/commandes", &corps).await, attendu, "valider : {valider}");
        }
        // Un message du dossier patient porte des identités.
        let echanges = serveur(&[Droit::EchangesGerer]);
        assert_eq!(demander(&echanges, "GET", "/api/echanges/messages", "").await, permis);
        assert_eq!(demander(&echanges, "GET", "/api/echanges/message/1", "").await, refuse);
    }

    /// Une opération ne connaît pas HTTP ; une route ne touche pas à la base.
    #[test]
    fn couches() {
        let lire = |dossier: &str| {
            let dossier = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(dossier);
            let fichiers = std::fs::read_dir(dossier).unwrap().map(|f| f.unwrap().path()).filter(|f| f.extension().is_some_and(|e| e == "rs"));
            fichiers.map(|f| (f.file_name().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(&f).unwrap())).collect::<Vec<_>>()
        };
        for (nom, code) in lire("") {
            if !["main.rs", "api.rs"].contains(&nom.as_str()) {
                assert!(!code.contains("axum"), "{nom} : une opération ne connaît pas HTTP");
            }
        }
        for (nom, code) in lire("routes") {
            let code = code.split("#[cfg(test)]").next().unwrap();
            for interdit in [".base(", ".transaction(", ".query", ".execute(", "\"select ", "\"insert ", "\"update ", "\"delete "] {
                assert!(!code.contains(interdit), "routes/{nom} : « {interdit} » n'a rien à faire dans une route");
            }
        }
    }
}
