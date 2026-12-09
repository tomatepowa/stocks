//! Serveur de gestion des stocks pharmacie et économat : API et pages web.
//!
//! Au démarrage, applique les migrations de `migrations/` qui manquent, puis sert l'API
//! (`/api/…`) et les pages de `web/`.

mod assistant;
mod commandes;
mod crud;
mod en_ligne;
mod evolution;
mod gs1;
mod officiel;
mod rapports;
mod reception;
mod referentiels;
mod registre;
mod schema;
mod tarifs;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use axum::extract::DefaultBodyLimit;
use axum::routing::{any, get, post};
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

    /// Dossier des pages.
    #[arg(long, default_value = concat!(env!("CARGO_MANIFEST_DIR"), "/web"))]
    web: PathBuf,
}

pub struct Etat {
    pub pool: Pool,
    /// Client HTTP des sources en ligne.
    pub http: reqwest::Client,
}

/// Migrations, dans l'ordre ; une migration appliquée ne se modifie plus, on en ajoute une nouvelle.
const MIGRATIONS: &[(&str, &str)] = &[
    ("001_schema", include_str!("../migrations/001_schema.sql")),
    ("002_risque_medicament", include_str!("../migrations/002_risque_medicament.sql")),
    ("003_produit_dangereux", include_str!("../migrations/003_produit_dangereux.sql")),
    ("004_pump_historique", include_str!("../migrations/004_pump_historique.sql")),
    ("005_eudamed_en_ligne", include_str!("../migrations/005_eudamed_en_ligne.sql")),
    ("006_eudamed_difference", include_str!("../migrations/006_eudamed_difference.sql")),
    ("007_produit_vocabulaire", include_str!("../migrations/007_produit_vocabulaire.sql")),
    ("008_retour_au_prix_recu", include_str!("../migrations/008_retour_au_prix_recu.sql")),
    ("009_protections_lot_gtin", include_str!("../migrations/009_protections_lot_gtin.sql")),
    ("010_achat_groupe_envoi", include_str!("../migrations/010_achat_groupe_envoi.sql")),
    ("011_emplacements_speciaux", include_str!("../migrations/011_emplacements_speciaux.sql")),
    ("012_stupefiants_avec_le_reste", include_str!("../migrations/012_stupefiants_avec_le_reste.sql")),
    ("013_fenetres_par_dessus", include_str!("../migrations/013_fenetres_par_dessus.sql")),
    ("014_niveau_par_conditionnement", include_str!("../migrations/014_niveau_par_conditionnement.sql")),
    ("015_fuseau_de_la_base", include_str!("../migrations/015_fuseau_de_la_base.sql")),
    ("016_conditionnement_actif", include_str!("../migrations/016_conditionnement_actif.sql")),
    ("017_bdpm_complements", include_str!("../migrations/017_bdpm_complements.sql")),
    ("018_prescription_hospitaliere", include_str!("../migrations/018_prescription_hospitaliere.sql")),
    ("019_reapprovisionnement", include_str!("../migrations/019_reapprovisionnement.sql")),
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

    let etat = Arc::new(Etat { pool, http: en_ligne::client() });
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
        .route("/api/bon", post(reception::preparer))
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
        .route("/api/{*reste}", any(crud::route_inconnue))
        .with_state(etat)
        // Pages : le navigateur revérifie chaque fichier (sans le retélécharger s'il n'a pas changé),
        // pour qu'une mise à jour soit vue tout de suite.
        .fallback_service(SetResponseHeader::overriding(
            // Une adresse lisible (/articles/MED000005) ouvre la page, qui affiche la fiche demandée.
            ServeDir::new(&cli.web).fallback(ServeFile::new(cli.web.join("index.html"))),
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache"),
        ));

    let adresse = format!("{}:{}", cli.hote, cli.port);
    let ecoute = tokio::net::TcpListener::bind(&adresse).await.with_context(|| format!("écoute sur {adresse}"))?;
    println!("stocks : http://{adresse}");
    axum::serve(ecoute, app).await?;
    Ok(())
}
