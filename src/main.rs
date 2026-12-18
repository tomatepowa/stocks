//! Serveur de gestion des stocks pharmacie et économat : API et pages web.
//!
//! Au démarrage, applique les migrations de `migrations/` qui manquent, puis sert l'API
//! (`/api/…`) et les pages de `web/`.

mod annuaire;
mod api;
mod assistant;
mod collecte;
mod commandes;
mod comptes;
mod crud;
mod en_ligne;
mod evolution;
mod facturation;
mod fhir;
mod fichcomp;
mod formes;
mod gs1;
mod hl7;
mod indications;
mod liste;
mod officiel;
mod rapports;
mod reception;
mod referentiels;
mod registre;
mod routes;
mod schema;
mod socle;
mod tarifs;

use std::path::PathBuf;
use std::time::Duration;

use anyhow::{Context, Result};
use clap::Parser;
use deadpool_postgres::{Manager, Pool};
use tokio_postgres::NoTls;
use axum::http::{header, HeaderValue};
use tower_http::services::{ServeDir, ServeFile};
use tower_http::set_header::SetResponseHeader;

use socle::Etat;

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

    /// Écrit la description OpenAPI de l'API et s'arrête, sans base (copie des écrans : `front/openapi.json`).
    #[arg(long)]
    openapi: bool,

    /// Les pages sont servies en HTTPS (par un serveur placé devant) : le cookie de session ne part alors jamais en clair.
    #[arg(long, env = "STOCKS_HTTPS")]
    https: bool,

    #[command(flatten)]
    annuaires: annuaire::Reglages,

    /// Crée le compte `IDENTIFIANT` avec tous les droits, ou le rétablit si plus personne ne peut entrer ; écrit son mot de passe
    /// provisoire et s'arrête.
    #[arg(long, value_name = "IDENTIFIANT")]
    compte_secours: Option<String>,

    /// Avec `--compte-secours` : mot de passe lu sur l'entrée standard, au lieu d'un provisoire (installations automatiques).
    #[arg(long, requires = "compte_secours")]
    mot_de_passe_lu: bool,

    /// Crée ou remplace le jeton d'un programme (`collecteur` ou `dossier_patient`), l'écrit et s'arrête.
    #[arg(long, value_name = "PROGRAMME")]
    jeton: Option<String>,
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
    ("023_mouvement_en_etapes", include_str!("../migrations/023_mouvement_en_etapes.sql")),
    ("024_comptes", include_str!("../migrations/024_comptes.sql")),
    ("025_perimetre", include_str!("../migrations/025_perimetre.sql")),
    ("026_annuaire", include_str!("../migrations/026_annuaire.sql")),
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
    if cli.openapi {
        println!("{}", serde_json::to_string_pretty(&api::description())?);
        return Ok(());
    }
    let mut config: tokio_postgres::Config = cli.db.parse().context("chaîne de connexion")?;
    // Journées du registre et des exports : celles de Paris, quel que soit le fuseau du serveur.
    // Sans compilation JIT : sur les listes (beaucoup de sous-requêtes, peu de lignes), elle coûtait
    // plusieurs secondes pour une requête de 0,1 s.
    config.options("-c TimeZone=Europe/Paris -c jit=off");
    let pool = Pool::builder(Manager::new(config, NoTls)).max_size(16).build()?;
    migrer(&pool).await?;

    let annuaires = cli.annuaires.lire().map_err(anyhow::Error::msg)?;
    let etat = Etat::nouveau(pool, en_ligne::client(), cli.port_hl7, cli.https, annuaires);
    let en_clair = |e: socle::Erreur| anyhow::anyhow!(e.message);
    if let Some(identifiant) = &cli.compte_secours {
        let choisi = if cli.mot_de_passe_lu { Some(std::io::stdin().lines().next().transpose()?.unwrap_or_default()) } else { None };
        match comptes::compte_de_secours(&etat, identifiant, choisi).await.map_err(en_clair)? {
            Some(m) => println!("Compte « {identifiant} » prêt, avec tous les droits.\nMot de passe provisoire, à changer à la première connexion : {m}"),
            None => println!("Compte « {identifiant} » prêt, avec tous les droits."),
        }
        return Ok(());
    }
    if let Some(programme) = &cli.jeton {
        println!("{}", comptes::jeton_de_programme(&etat, programme).await.map_err(en_clair)?);
        return Ok(());
    }
    if comptes::aucun_compte(&etat).await.map_err(en_clair)? {
        println!("Aucun compte : créer le premier par « stocks --compte-secours IDENTIFIANT » (docker compose exec serveur …)");
    }
    if let Some(port) = cli.port_hl7 {
        let adresse = format!("{}:{port}", cli.hote);
        let ecoute = tokio::net::TcpListener::bind(&adresse).await.with_context(|| format!("écoute HL7 sur {adresse}"))?;
        println!("HL7 (MLLP) : {adresse}");
        tokio::spawn(hl7::ecouter(etat.clone(), ecoute));
    }
    tokio::spawn(hl7::entretenir(etat.clone()));
    let app = api::routes()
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
