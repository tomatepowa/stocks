//! Serveur de gestion des stocks pharmacie et économat : API et pages web.
//!
//! Au démarrage, applique les migrations de `migrations/` qui manquent, puis sert l'API
//! (`/api/…`) et les pages de `web/`.

mod assistant;
mod collecte;
mod commandes;
mod crud;
mod en_ligne;
mod evolution;
mod facturation;
mod fhir;
mod fichcomp;
mod gs1;
mod hl7;
mod indications;
mod officiel;
mod rapports;
mod reception;
mod referentiels;
mod registre;
mod schema;
mod socle;
mod tarifs;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use axum::extract::DefaultBodyLimit;
use axum::routing::{any, get, post, put};
use axum::Router;
use clap::Parser;
use deadpool_postgres::{Manager, Pool};
use tokio_postgres::NoTls;
use axum::http::{header, HeaderValue};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::set_header::SetResponseHeader;

#[derive(Parser)]
#[command(about = "Serveur de gestion des stocks pharmacie et économat")]
struct Cli {
    /// Chaîne de connexion PostgreSQL.
    #[arg(
        long,
        env = "DATABASE_URL",
        default_value = "host=localhost port=5433 user=stocks password=stocks_dev dbname=stocks"
    )]
    db: String,

    /// Port d'écoute.
    #[arg(long, default_value_t = 8090)]
    port: u16,

    /// Adresse d'écoute : 127.0.0.1 (ce poste seulement), 0.0.0.0 dans le conteneur Docker.
    #[arg(long, default_value = "127.0.0.1")]
    hote: String,

    /// Port d'écoute des messages HL7 (MLLP) du dossier patient ; absent : pas d'écoute (`POST /api/hl7` reste possible).
    #[arg(long, env = "PORT_HL7_ECOUTE")]
    port_hl7: Option<u16>,

    /// Dossier des pages.
    #[arg(long, default_value = concat!(env!("CARGO_MANIFEST_DIR"), "/web"))]
    web: PathBuf,

    /// Dossier des écrans Vue construits (`npm run construire` dans `front/`), servis sous `/ecrans` ; absent : 404.
    #[arg(long, default_value = concat!(env!("CARGO_MANIFEST_DIR"), "/front/dist"))]
    ecrans: PathBuf,
}

pub struct Etat {
    pub pool: Pool,
    /// Client HTTP des sources en ligne.
    pub http: reqwest::Client,
    /// Port d'écoute HL7, s'il y en a un.
    pub port_hl7: Option<u16>,
}

/// Migrations, dans l'ordre ; une migration appliquée ne se modifie plus, on en ajoute une nouvelle.
const MIGRATIONS: &[(&str, &str)] = &[
    ("001_schema", include_str!("../migrations/001_schema.sql")),
    ("002_lot_ou_serie", include_str!("../migrations/002_lot_ou_serie.sql")),
    ("003_contenance_unite", include_str!("../migrations/003_contenance_unite.sql")),
    ("004_collecte", include_str!("../migrations/004_collecte.sql")),
    ("005_indications", include_str!("../migrations/005_indications.sql")),
    ("006_dotation", include_str!("../migrations/006_dotation.sql")),
    ("007_statut_article", include_str!("../migrations/007_statut_article.sql")),
    ("008_en_sus_smr", include_str!("../migrations/008_en_sus_smr.sql")),
    ("009_fichcomp", include_str!("../migrations/009_fichcomp.sql")),
    ("010_patients", include_str!("../migrations/010_patients.sql")),
    ("011_facturation", include_str!("../migrations/011_facturation.sql")),
    ("012_fhir", include_str!("../migrations/012_fhir.sql")),
    ("013_sauvegarde_restaurable", include_str!("../migrations/013_sauvegarde_restaurable.sql")),
    ("014_avancement_collecte", include_str!("../migrations/014_avancement_collecte.sql")),
    ("015_niveau_commande", include_str!("../migrations/015_niveau_commande.sql")),
    ("016_magasin_par_defaut", include_str!("../migrations/016_magasin_par_defaut.sql")),
    ("017_produit_du_lot", include_str!("../migrations/017_produit_du_lot.sql")),
    ("017_dates_sejour", include_str!("../migrations/017_dates_sejour.sql")),
    ("018_recherche_sans_accent", include_str!("../migrations/018_recherche_sans_accent.sql")),
    ("019_metiers", include_str!("../migrations/019_metiers.sql")),
    ("020_depot_pret", include_str!("../migrations/020_depot_pret.sql")),
    ("021_pret_a_la_pose", include_str!("../migrations/021_pret_a_la_pose.sql")),
    ("022_convention_depot", include_str!("../migrations/022_convention_depot.sql")),
];

async fn migrer(pool: &Pool) -> Result<()> {
    // La base peut démarrer après le serveur (docker compose) : on attend jusqu'à une minute.
    let mut client = None;
    for essai in 0..60 {
        match pool.get().await {
            Ok(c) => {
                client = Some(c);
                break;
            }
            Err(e) if essai == 59 => return Err(e).context("connexion à la base"),
            Err(_) => tokio::time::sleep(Duration::from_secs(1)).await,
        }
    }
    let mut c = client.unwrap();
    c.batch_execute(
        "create table if not exists _migration (nom text primary key, appliquee_le timestamptz not null default now())",
    )
    .await?;
    for (nom, sql) in MIGRATIONS {
        if c.query_opt("select 1 from _migration where nom = $1", &[nom]).await?.is_some() {
            continue;
        }
        let tx = c.transaction().await?;
        tx.batch_execute(sql).await.with_context(|| format!("migration {nom}"))?;
        tx.execute("insert into _migration (nom) values ($1)", &[nom]).await?;
        tx.commit().await?;
        println!("migration appliquée : {nom}");
    }
    Ok(())
}

/// Pages : le navigateur revérifie chaque fichier (sans le retélécharger s'il n'a pas changé), pour qu'une mise à jour
/// soit vue tout de suite.
fn sans_cache<S>(service: S) -> SetResponseHeader<S, HeaderValue> {
    SetResponseHeader::overriding(service, header::CACHE_CONTROL, HeaderValue::from_static("no-cache"))
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    let mut config: tokio_postgres::Config = cli.db.parse().context("chaîne de connexion")?;
    // Journées du registre et des exports : celles de Paris, quel que soit le fuseau du serveur.
    // Sans compilation JIT : sur les listes (beaucoup de sous-requêtes, peu de lignes), elle coûtait
    // plusieurs secondes pour une requête de 0,1 s.
    config.options("-c TimeZone=Europe/Paris -c jit=off");
    let pool = Pool::builder(Manager::new(config, NoTls)).max_size(16).build()?;
    migrer(&pool).await?;

    let etat = Arc::new(Etat { pool, http: en_ligne::client(), port_hl7: cli.port_hl7 });
    if let Some(port) = cli.port_hl7 {
        let adresse = format!("{}:{port}", cli.hote);
        let ecoute = tokio::net::TcpListener::bind(&adresse).await.with_context(|| format!("écoute HL7 sur {adresse}"))?;
        println!("HL7 (MLLP) : {adresse}");
        tokio::spawn(hl7::ecouter(etat.clone(), ecoute));
    }
    tokio::spawn(hl7::entretenir(etat.clone()));
    let app = Router::new()
        .route("/api/schema", get(crud::schema_json))
        .route("/api/parametres", get(crud::parametres).put(crud::modifier_parametres))
        .route("/api/e/{entite}", get(crud::lister).post(crud::creer))
        .route("/api/e/{entite}/{id}", get(crud::lire).put(crud::modifier).delete(crud::supprimer))
        .route("/api/e/{entite}/valeurs/{col}", get(crud::valeurs))
        .route("/api/journal/{entite}/{id}", get(crud::journal))
        .route("/api/conditionnement", post(crud::conditionnement_texte))
        .route("/api/etablissement/{id}/referencer", post(crud::referencer))
        .route("/api/article/{id}/sources", get(referentiels::sources))
        .route("/api/article/{id}/reprendre", post(referentiels::reprendre))
        .route("/api/reception", post(reception::recevoir))
        .route("/api/reception/lots", get(reception::lots_connus))
        .route("/api/conventions", get(reception::conventions))
        .route("/api/bon", post(reception::preparer))
        .route("/api/pose_pret", post(reception::poser_pret))
        .route("/api/indications", get(indications::possibles))
        .route("/api/mouvement/{id}/indication", put(indications::noter))
        .route("/api/en_sus", get(indications::delivres))
        .route("/api/fichcomp", get(fichcomp::produire))
        .route("/api/fichcomp/facture", put(fichcomp::noter_facture))
        .route("/api/facturation/envoyer", post(facturation::envoyer))
        .route("/api/hl7", post(hl7::poster))
        .route("/api/sejours", get(hl7::sejours))
        .route("/api/echanges", get(hl7::etat_des_echanges))
        .route("/api/echanges/messages", get(hl7::messages))
        .route("/api/echanges/message/{id}", get(hl7::message))
        .route("/api/echanges/rejouer", post(hl7::rejouer))
        .route("/api/tarifs", get(tarifs::lister).post(tarifs::appliquer))
        .route("/api/achats", get(commandes::a_commander))
        .route("/api/commandes", post(commandes::creer))
        .route("/api/commandes/attendues", get(commandes::attendues))
        .route("/api/commandes/{id}", get(commandes::detail))
        .route("/api/commandes/{id}/{action}", post(commandes::agir))
        .route("/api/ruptures", get(commandes::ruptures))
        .route("/api/chaine/{document}/{id}", get(commandes::chaine))
        .route("/api/registre", get(registre::registre))
        .route("/api/rappel", get(rapports::rappel))
        .route("/api/cessions", get(rapports::cessions))
        .route("/api/vue_stock", get(rapports::vue_stock))
        .route("/api/magasin/{id}/synthese", get(rapports::synthese_magasin))
        .route("/api/evolution", post(evolution::quantites))
        .route("/api/evolution/valeur", get(evolution::valeur))
        .route("/api/evolution/pump", post(evolution::pump))
        .route("/api/officiel", get(officiel::imports))
        .route(
            "/api/officiel/import",
            // Le référentiel CIP complet pèse quelques dizaines de Mo en JSON ; EUDAMED arrive par paquets.
            post(officiel::importer).layer(DefaultBodyLimit::max(200 * 1024 * 1024)),
        )
        .route("/api/officiel/carte", get(officiel::carte))
        .route("/api/officiel/article/{id}", get(officiel::article))
        .route("/api/officiel/reference/{id}", get(officiel::reference))
        .route("/api/officiel/equivalents", get(officiel::equivalents))
        .route("/api/officiel/recherche", get(officiel::rechercher))
        .route("/api/officiel/societes", get(officiel::societes))
        .route("/api/collecte", get(collecte::lire))
        .route("/api/collecte/verifier", post(collecte::verifier))
        .route("/api/collecte/travail", post(collecte::travail))
        .route("/api/collecte/connue", get(collecte::connue))
        .route("/api/collecte/source/{source}", put(collecte::regler_source))
        .route("/api/collecte/source/{source}/etat", post(collecte::suivre))
        .route("/api/collecte/source/{source}/avancement", post(collecte::avancer))
        .route("/api/collecte/referentiel/{table}", put(collecte::regler_referentiel))
        .route("/api/collecte/version/{id}", get(collecte::version))
        .route("/api/collecte/version/{id}/lignes", get(collecte::lignes))
        .route("/api/collecte/version/{id}/{action}", post(collecte::decider))
        .route("/api/collecte/depot", post(collecte::deposer).layer(DefaultBodyLimit::max(200 * 1024 * 1024)))
        .route("/api/collecte/depot/{id}", get(collecte::depot).delete(collecte::depot_range))
        .route("/api/codes/trouver", get(officiel::trouver))
        .route("/api/identifier", get(en_ligne::identifier))
        .route("/api/en_ligne/entreprises", get(en_ligne::entreprises))
        .route("/api/codes_unifies", get(officiel::unifies))
        .route("/api/assistant/medicaments", get(assistant::medicaments))
        .route("/api/assistant/medicament", get(assistant::medicament))
        .route("/api/assistant/dispositif", get(assistant::dispositif))
        .route("/api/assistant/creer", post(assistant::creer))
        .route("/api/catalogue", get(referentiels::rechercher))
        .route("/api/catalogue/imports", get(referentiels::imports))
        .route(
            "/api/catalogue/import",
            // Un catalogue complet peut peser plusieurs dizaines de Mo.
            post(referentiels::importer).layer(DefaultBodyLimit::max(200 * 1024 * 1024)),
        )
        .route("/api/connexion/{id}/jeton", post(fhir::creer_jeton).delete(fhir::retirer_jeton))
        .route("/fhir", any(fhir::servir))
        .route("/fhir/", any(fhir::servir))
        .route("/fhir/{*chemin}", any(fhir::servir))
        .route("/api/{*reste}", any(crud::route_inconnue))
        .with_state(etat)
        .nest_service("/ecrans", sans_cache(ServeDir::new(&cli.ecrans)))
        // Une adresse lisible (/articles/MED000005) ouvre la page, qui affiche la fiche demandée.
        .fallback_service(sans_cache(ServeDir::new(&cli.web).fallback(ServeFile::new(cli.web.join("index.html")))));

    let adresse = format!("{}:{}", cli.hote, cli.port);
    let ecoute = tokio::net::TcpListener::bind(&adresse).await.with_context(|| format!("écoute sur {adresse}"))?;
    println!("stocks : http://{adresse}");
    axum::serve(ecoute, app).await?;
    Ok(())
}
