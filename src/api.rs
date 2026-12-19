//! Routes de l'API et leur description (OpenAPI), tirées des mêmes déclarations : une route s'ajoute ici par `routes!`, qui exige
//! son `#[utoipa::path]`. Les fiches de l'API générique sont décrites d'après `schema::ENTITES`.
//!
//! `GET /api/openapi.json` : la description ; `/documentation` : la même, à lire et à essayer. `front/openapi.json` en est la copie
//! d'où viennent les types des écrans (`serveur --openapi`, voir `front/README.md`).

use std::sync::Arc;

use axum::extract::DefaultBodyLimit;
use axum::middleware;
use axum::routing::{any, get};
use axum::{Json, Router};
use serde_json::{json, Map, Value};
use utoipa::OpenApi;
use utoipa_axum::router::{OpenApiRouter, UtoipaMethodRouterExt};
use utoipa_axum::routes;
use utoipa_swagger_ui::{Config, SwaggerUi};

use crate::schema::{self, composant, Champ, Entite, Genre, Mode};
use crate::socle::{session, Contexte, Etat, Oui, Refus};
use crate::routes::{
    assistant, collecte, commandes, comptes, crud, en_ligne, evolution, facturation, fhir, fichcomp, hl7, indications, officiel, rapports, reception,
    referentiels, registre, route_inconnue, tarifs,
};

#[derive(OpenApi)]
#[openapi(
    info(
        title = "Stocks pharmacie et économat",
        description = "API du serveur. Sans session (`POST /api/session`) ni jeton de programme, toute demande est refusée (401). Tout refus rend un message en français dans `erreur`. Les fiches de base passent toutes par \
            `/api/e/{entite}` : les composants `Fichiers` et `Saisies` donnent la forme de chacune.",
    ),
    components(schemas(Refus, Oui)),
)]
struct Api;

/// Référentiels et catalogues entiers : quelques dizaines de Mo en JSON (EUDAMED arrive par paquets).
fn volumineux() -> DefaultBodyLimit {
    DefaultBodyLimit::max(200 * 1024 * 1024)
}

fn declarer() -> OpenApiRouter<Arc<Etat>> {
    OpenApiRouter::with_openapi(Api::openapi())
        .routes(routes!(comptes::moyens, comptes::connecter, comptes::deconnecter))
        .routes(routes!(comptes::partir_oidc))
        .routes(routes!(comptes::revenir_oidc))
        .routes(routes!(comptes::qui_suis_je))
        .routes(routes!(comptes::changer_mot_de_passe))
        .routes(routes!(comptes::lister, comptes::creer))
        .routes(routes!(comptes::historique))
        .routes(routes!(comptes::modifier))
        .routes(routes!(comptes::reinitialiser))
        .routes(routes!(comptes::droits))
        .routes(routes!(comptes::profils, comptes::creer_profil))
        .routes(routes!(comptes::modifier_profil, comptes::supprimer_profil))
        .routes(routes!(comptes::programmes, comptes::creer_programme))
        .routes(routes!(comptes::activer_programme))
        .routes(routes!(comptes::renouveler_jeton))
        .routes(routes!(crud::schema_json))
        .routes(routes!(crud::parametres, crud::modifier_parametres))
        .routes(routes!(crud::lister, crud::creer))
        .routes(routes!(crud::lire, crud::modifier, crud::supprimer))
        .routes(routes!(crud::valeurs))
        .routes(routes!(crud::journal))
        .routes(routes!(crud::conditionnement_texte))
        .routes(routes!(crud::referencer))
        .routes(routes!(referentiels::sources))
        .routes(routes!(referentiels::reprendre))
        .routes(routes!(reception::recevoir))
        .routes(routes!(reception::lots_connus))
        .routes(routes!(reception::conventions))
        .routes(routes!(reception::preparer))
        .routes(routes!(reception::poser_pret))
        .routes(routes!(indications::possibles))
        .routes(routes!(indications::noter))
        .routes(routes!(indications::delivres))
        .routes(routes!(fichcomp::produire))
        .routes(routes!(fichcomp::noter_facture))
        .routes(routes!(facturation::envoyer))
        .routes(routes!(hl7::poster))
        .routes(routes!(hl7::sejours))
        .routes(routes!(hl7::etat_des_echanges))
        .routes(routes!(hl7::messages))
        .routes(routes!(hl7::message))
        .routes(routes!(hl7::rejouer))
        .routes(routes!(tarifs::lister, tarifs::appliquer))
        .routes(routes!(commandes::a_commander))
        .routes(routes!(commandes::creer))
        .routes(routes!(commandes::attendues))
        .routes(routes!(commandes::detail))
        .routes(routes!(commandes::agir))
        .routes(routes!(commandes::reporter))
        .routes(routes!(commandes::ruptures))
        .routes(routes!(commandes::chaine))
        .routes(routes!(registre::registre))
        .routes(routes!(rapports::rappel))
        .routes(routes!(rapports::cessions))
        .routes(routes!(rapports::vue_stock))
        .routes(routes!(rapports::synthese_magasin))
        .routes(routes!(evolution::quantites))
        .routes(routes!(evolution::valeur))
        .routes(routes!(evolution::pump))
        .routes(routes!(officiel::imports))
        .routes(routes!(officiel::importer).layer(volumineux()))
        .routes(routes!(officiel::carte))
        .routes(routes!(officiel::article))
        .routes(routes!(officiel::reference))
        .routes(routes!(officiel::equivalents))
        .routes(routes!(officiel::rechercher))
        .routes(routes!(officiel::societes))
        .routes(routes!(collecte::lire))
        .routes(routes!(collecte::verifier))
        .routes(routes!(collecte::travail))
        .routes(routes!(collecte::connue))
        .routes(routes!(collecte::regler_source))
        .routes(routes!(collecte::suivre))
        .routes(routes!(collecte::avancer))
        .routes(routes!(collecte::regler_referentiel))
        .routes(routes!(collecte::version))
        .routes(routes!(collecte::lignes))
        .routes(routes!(collecte::decider))
        .routes(routes!(collecte::deposer).layer(volumineux()))
        .routes(routes!(collecte::depot, collecte::depot_range))
        .routes(routes!(officiel::trouver))
        .routes(routes!(en_ligne::identifier))
        .routes(routes!(en_ligne::entreprises))
        .routes(routes!(officiel::unifies))
        .routes(routes!(assistant::medicaments))
        .routes(routes!(assistant::medicament))
        .routes(routes!(assistant::dispositif))
        .routes(routes!(assistant::creer))
        .routes(routes!(referentiels::rechercher))
        .routes(routes!(referentiels::imports))
        .routes(routes!(referentiels::importer).layer(volumineux()))
        .routes(routes!(fhir::creer_jeton, fhir::retirer_jeton))
}

/// Routes de l'API, sa description et sa documentation.
pub fn routes() -> Router<Arc<Etat>> {
    let (routes, brute) = declarer().split_for_parts();
    let description = Arc::new(completer(brute));
    routes
        .route("/api/openapi.json", get(move |_: Contexte| { let d = description.clone(); async move { Json(Value::clone(&d)) } }))
        .route("/fhir", any(fhir::servir))
        .route("/fhir/", any(fhir::servir))
        .route("/fhir/{*chemin}", any(fhir::servir))
        .route("/api/{*reste}", any(route_inconnue))
        .layer(middleware::from_fn(session::proteger))
        .merge(SwaggerUi::new("/documentation").config(Config::from("/api/openapi.json")))
}

/// Description de l'API, sans serveur ni base.
pub fn description() -> Value {
    completer(declarer().into_openapi())
}

fn reference(nom: &str) -> Value {
    json!({ "$ref": format!("#/components/schemas/{nom}") })
}

/// Ajoute à ce que disent les routes ce qui vaut pour toutes (noms, refus) et les fiches des fichiers.
fn completer(brute: utoipa::openapi::OpenApi) -> Value {
    let mut d = serde_json::to_value(brute).expect("description de l'API");
    for (chemin, methodes) in d["paths"].as_object_mut().into_iter().flatten() {
        for (methode, o) in methodes.as_object_mut().into_iter().flatten() {
            o["operationId"] = json!(nom_operation(methode, chemin));
            // Les commentaires commencent par « `GET /api/…` {corps} : » ; la description le dit déjà.
            let texte = [&o["summary"], &o["description"]].iter().filter_map(|v| v.as_str()).collect::<Vec<_>>().join("\n");
            let texte = sans_adresse(&texte);
            if let Some(o) = o.as_object_mut() {
                o.remove("summary");
                o.remove("description");
                if !texte.is_empty() {
                    o.insert("summary".into(), json!(resume(&texte)));
                    o.insert("description".into(), json!(texte));
                }
            }
            o["responses"]["default"] =
                json!({ "description": "Refus", "content": { "application/json": { "schema": reference("Refus") } } });
        }
    }
    let composants = d["components"]["schemas"].as_object_mut().expect("composants");
    // Les valeurs par défaut d'une structure sont toutes « vide » : elles n'apprennent rien.
    for champs in composants.values_mut().filter_map(|c| c.get_mut("properties")?.as_object_mut()) {
        for champ in champs.values_mut().filter_map(Value::as_object_mut) {
            champ.remove("default");
        }
    }
    let (mut fichiers, mut saisies) = (Map::new(), Map::new());
    for e in schema::ENTITES {
        let nom = composant("Fiche", e.nom);
        fichiers.insert(e.nom.into(), reference(&nom));
        composants.insert(nom, fiche(e));
        if e.mode() != Mode::Lecture {
            let nom = composant("Saisie", e.nom);
            saisies.insert(e.nom.into(), reference(&nom));
            composants.insert(nom, saisie(e));
        }
    }
    for (nom, quoi, champs) in [("Fichiers", "Fiche rendue par `/api/e/{entite}`", fichiers), ("Saisies", "Champs reçus par `/api/e/{entite}`", saisies)] {
        let requis: Vec<&String> = champs.keys().collect();
        composants.insert(nom.into(), json!({ "type": "object", "description": format!("{quoi}, pour chaque fichier."), "required": requis, "properties": champs }));
    }
    d
}

/// « GET /api/e/{entite}/{id} » : `get_e_entite_id`.
fn nom_operation(methode: &str, chemin: &str) -> String {
    let mots = chemin.trim_start_matches("/api/").split(['/', '_', '.']).map(|m| m.trim_matches(['{', '}']));
    std::iter::once(methode).chain(mots).collect::<Vec<_>>().join("_")
}

/// « `GET /api/…?q=` (précision) : texte » : le texte.
fn sans_adresse(texte: &str) -> String {
    let verbe = ["`GET ", "`POST ", "`PUT ", "`DELETE "].iter().any(|v| texte.starts_with(v));
    let debut = if verbe { hors_code(&texte.replace('\n', " "), " : ").map_or(0, |i| i + 3) } else { 0 };
    let mut lettres = texte[debut..].trim().chars();
    lettres.next().map_or_else(String::new, |l| l.to_uppercase().chain(lettres).collect())
}

/// Où se trouve `motif`, en dehors du code (`…`) et des parenthèses.
fn hors_code(texte: &str, motif: &str) -> Option<usize> {
    let (mut code, mut niveau) = (false, 0);
    texte.char_indices().find_map(|(i, c)| {
        match c {
            '`' => code = !code,
            '(' if !code => niveau += 1,
            ')' if !code => niveau -= 1,
            _ => {}
        }
        (!code && niveau == 0 && texte[i..].starts_with(motif)).then_some(i)
    })
}

/// Première phrase, sur une ligne.
fn resume(texte: &str) -> String {
    let ligne = texte.split("\n\n").next().unwrap_or_default().replace('\n', " ");
    let fin = [". ", " ; ", " : "].iter().filter_map(|s| hors_code(&ligne, s)).min().unwrap_or(ligne.len());
    ligne[..fin].trim_end_matches('.').to_string()
}

/// Valeur d'un champ, sans dire si elle peut manquer. Les choix réglés en base (natures, rôles, statuts) sont de simples textes.
fn valeur(c: &Champ, e: &Entite) -> Value {
    let regles_en_base = matches!((e.nom, c.col), (_, "nature" | "nature_principale") | ("magasin" | "metier_role", "role") | ("article", "statut") | ("emplacement", "type"));
    match &c.genre {
        Genre::Texte | Genre::TexteLong | Genre::Horodatage => json!({ "type": "string" }),
        Genre::Date => json!({ "type": "string", "format": "date" }),
        Genre::Entier | Genre::Ref(_) => json!({ "type": "integer" }),
        Genre::Decimal => json!({ "type": "number" }),
        Genre::Booleen => json!({ "type": "boolean" }),
        Genre::Choix(_) if regles_en_base => json!({ "type": "string" }),
        Genre::Choix(v) if v.iter().all(|(k, _)| matches!(*k, "true" | "false")) => json!({ "type": "boolean" }),
        Genre::Choix(v) => match v.iter().map(|(k, _)| k.parse::<i64>()).collect::<Result<Vec<_>, _>>() {
            Ok(nombres) if !nombres.is_empty() => json!({ "type": "integer", "enum": nombres }),
            _ if v.is_empty() => json!({ "type": "string" }),
            _ => json!({ "type": "string", "enum": v.iter().map(|(k, _)| *k).collect::<Vec<_>>() }),
        },
    }
}

fn ou_nul(mut v: Value) -> Value {
    v["type"] = json!([v["type"], "null"]);
    if let Some(choix) = v.get_mut("enum").and_then(Value::as_array_mut) {
        choix.push(Value::Null);
    }
    v
}

fn decrire(mut v: Value, c: &Champ) -> Value {
    v["description"] = json!(if let Genre::Ref(cible) = c.genre { format!("{} (`{cible}`)", c.libelle) } else { c.libelle.to_string() });
    v
}

/// Fiche lue : les colonnes de sa table, toujours là ; ce que la lecture y ajoute peut manquer selon la route.
fn fiche(e: &Entite) -> Value {
    let mut champs = Map::from_iter([("id".to_string(), json!({ "type": "integer" }))]);
    let mut requis = vec!["id"];
    for c in e.champs {
        let deduit = !c.derive.is_empty();
        let toujours = !deduit && (c.requis || c.col == "code" || matches!(c.genre, Genre::Booleen));
        let v = valeur(c, e);
        champs.insert(c.col.into(), decrire(if toujours { v } else { ou_nul(v) }, c));
        if !deduit {
            requis.push(c.col);
        }
        if let Genre::Ref(_) = c.genre {
            champs.insert(format!("_l_{}", c.col), json!({ "type": ["string", "null"], "description": "Étiquette de la fiche liée (listes)." }));
        }
    }
    let texte = |d: &str| json!({ "type": ["string", "null"], "description": d });
    champs.insert("_etiquette".into(), texte("Ce qui nomme la fiche dans une liste de choix."));
    champs.insert("_adresse".into(), texte("Ce qui la désigne dans l'adresse de sa page (une fiche seule)."));
    champs.insert("_d_abord".into(), json!({ "type": "boolean", "description": "Proposée en tête (listes)." }));
    json!({ "type": "object", "description": e.libelle, "required": requis, "properties": champs })
}

/// Fiche saisie : tout peut manquer (la base complète ou refuse).
fn saisie(e: &Entite) -> Value {
    let mut champs: Map<String, Value> =
        e.champs.iter().filter(|c| !c.calcule && c.col != "code").map(|c| (c.col.to_string(), decrire(ou_nul(valeur(c, e)), c))).collect();
    champs.insert("_confirme".into(), json!({ "type": "boolean", "description": "Ce que la base demande de confirmer a été vérifié." }));
    let requis: Vec<&str> = e.champs.iter().filter(|c| c.requis && !c.calcule).map(|c| c.libelle).collect();
    let aide = if requis.is_empty() { String::new() } else { format!(" À la création, il faut : {}.", requis.join(", ")) };
    json!({ "type": "object", "description": format!("{}, à enregistrer.{aide}", e.libelle), "properties": champs })
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::*;

    /// Refaire la copie : `npm run openapi (dans front/)`.
    #[test]
    fn copie_des_ecrans_a_jour() {
        let copie: Value = serde_json::from_str(include_str!("../front/openapi.json")).unwrap();
        assert!(copie == description(), "front/openapi.json n'est plus à jour : npm run openapi (dans front/)");
    }

    #[test]
    fn description_complete() {
        let d = description();
        let mut noms = BTreeSet::new();
        for (chemin, methodes) in d["paths"].as_object().unwrap() {
            for (methode, o) in methodes.as_object().unwrap() {
                assert!(noms.insert(o["operationId"].as_str().unwrap().to_string()), "deux opérations du même nom : {methode} {chemin}");
                assert!(o["summary"].as_str().is_some_and(|s| !s.is_empty() && !s.starts_with('`')), "sans résumé : {methode} {chemin}");
                assert!(o["tags"].as_array().is_some_and(|t| t.len() == 1 && t[0] != "crate"), "sans thème : {methode} {chemin}");
            }
        }
        // Chaque composant cité existe.
        let texte = d.to_string();
        for nom in texte.split("\"#/components/schemas/").skip(1).map(|r| r.split('"').next().unwrap()) {
            assert!(d["components"]["schemas"].get(nom).is_some(), "composant absent : {nom}");
        }
    }

    #[test]
    fn noms_et_resumes() {
        assert_eq!(nom_operation("get", "/api/e/{entite}/{id}"), "get_e_entite_id");
        assert_eq!(resume(&sans_adresse("`POST /api/bon` `{type : lignes}` (tout ou rien) :\nenregistre un bon.\nSuite.")), "Enregistre un bon");
        assert_eq!(sans_adresse("Les sources."), "Les sources.");
    }
}
