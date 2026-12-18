//! Mises à jour des référentiels officiels : ce que le collecteur (outils/collecteur.py) doit vérifier, les versions
//! qu'il envoie, leur comparaison avec celles en place, et la décision (appliquer, écarter).

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use deadpool_postgres::{GenericClient, Object, Transaction};
use serde::Deserialize;
use serde_json::json;
use utoipa::ToSchema;

use crate::formes;
use crate::officiel::{self, Import};
use crate::socle::{entier, reponse, Contexte, Erreur, Oui, Params, Saisie};
use crate::Etat;

/// Table où attendent les lignes d'une version à valider.
fn attente(table: &str) -> String {
    format!("_attente_{table}")
}

/// Table des lignes qu'une version en attente ajoute, modifie ou retire (voir `lister_ecarts`).
fn ecarts(table: &str) -> String {
    format!("_ecarts_{table}")
}

async fn effacer_attente(tx: &Transaction<'_>, table: &str) -> Result<(), Erreur> {
    tx.batch_execute(&format!("drop table if exists {}; drop table if exists {}", attente(table), ecarts(table))).await?;
    Ok(())
}

// ------------------------------------------------------------------ Ce qui change pour nos produits

/// Pour un référentiel : la fiche officielle d'un produit (`{t}` : la table, `r` la référence, `a` l'article), en textes,
/// et les colonnes à comparer. `fiche` : une ligne par produit (elle peut manquer) ; sinon un résumé de plusieurs lignes.
struct Comparaison {
    fiche: bool,
    select: &'static str,
    champs: &'static [(&'static str, &'static str)],
    index: &'static [&'static str],
}

fn comparaison(table: &str) -> Option<Comparaison> {
    let c = |fiche, select, champs, index| Some(Comparaison { fiche, select, champs, index });
    match table {
        "ref_cip" => c(
            true,
            "select x.cip13 as cle, replace(x.prix::text, '.', ',') || ' €' as prix, x.etat, x.commercialise, x.taux,
                    case when x.agrement_collectivites then 'oui' when not x.agrement_collectivites then 'non' end as agrement,
                    case when x.surveillance_renforcee then 'oui' when not x.surveillance_renforcee then 'non' end as surveillance,
                    x.specialite, x.titulaire
               from {t} x where x.cip13 = r.cip13 or (r.cip13 is null and x.cip7 = r.cip7) order by x.cip13 limit 1",
            &[("Prix public", "prix"), ("Autorisation", "etat"), ("Commercialisation", "commercialise"),
              ("Agrément collectivités", "agrement"), ("Remboursement", "taux"), ("Surveillance renforcée", "surveillance"),
              ("Spécialité", "specialite"), ("Titulaire", "titulaire")],
            &["cip13", "cip7"],
        ),
        "ref_ucd" => c(
            true,
            "select x.ucd7 as cle, replace(x.prix_ht::text, '.', ',') || ' €' as prix, case when x.en_sus then 'oui' else 'non' end as en_sus,
                    to_char(x.radie_le, 'DD/MM/YYYY') as radie, x.libelle, x.laboratoire
               from {t} x where x.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7)) limit 1",
            &[("Liste en sus", "en_sus"), ("Prix HT de l'UCD", "prix"), ("Radiation", "radie"), ("Libellé", "libelle"),
              ("Laboratoire", "laboratoire")],
            &["ucd7"],
        ),
        "ref_indication" => c(
            false,
            "select string_agg(x.code, ', ' order by x.code) as resume from {t} x
              where x.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7)) and x.inscription <> 'non' and (x.fin is null or x.fin >= current_date)",
            &[("Indications en sus", "resume")],
            &["ucd7"],
        ),
        "ref_acces_derogatoire" => c(
            false,
            "select string_agg(x.code, ', ' order by x.code) as resume from {t} x
              where x.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7)) and (x.fin is null or x.fin >= current_date)",
            &[("Accès dérogatoires", "resume")],
            &["ucd7"],
        ),
        "ref_couteux_had" => c(
            false,
            "select case when count(*) > 0 then 'oui' else 'non' end as resume from {t} x where x.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7))",
            &[("Coûteux de la HAD", "resume")],
            &["ucd7"],
        ),
        "ref_lpp" => c(
            true,
            "select x.code as cle, replace(x.tarif::text, '.', ',') || ' €' as tarif, case when x.en_sus then 'oui' else 'non' end as en_sus,
                    to_char(x.date_fin, 'DD/MM/YYYY') as fin, x.libelle
               from {t} x where x.code = r.lpp limit 1",
            &[("Liste en sus", "en_sus"), ("Tarif LPP", "tarif"), ("Fin de prise en charge", "fin"), ("Libellé", "libelle")],
            &["code"],
        ),
        "ref_atc" => c(
            true,
            "select x.code as cle, x.libelle from {t} x where x.code = a.code_atc limit 1",
            &[("Classe ATC", "libelle")],
            &["code"],
        ),
        "ref_disponibilite" => c(
            false,
            "select string_agg(distinct x.libelle || coalesce(' depuis le ' || to_char(x.debut, 'DD/MM/YYYY'), '')
                        || coalesce(', remise à disposition le ' || to_char(x.remise_dispo, 'DD/MM/YYYY'), ''), ' ; ') as resume
               from {t} x where x.cis = r.cis and (x.cip13 is null or x.cip13 = r.cip13)",
            &[("Disponibilité", "resume")],
            &["cis"],
        ),
        "ref_cpd" => c(
            false,
            "select string_agg(x.condition, ' ; ' order by x.condition) as resume from {t} x where x.cis = r.cis",
            &[("Délivrance", "resume")],
            &["cis"],
        ),
        "ref_generique" => c(
            false,
            "select string_agg(x.libelle || case x.type when 0 then ' (princeps)' else ' (générique)' end, ' ; ' order by x.groupe) as resume
               from {t} x where x.cis = r.cis",
            &[("Groupe générique", "resume")],
            &["cis"],
        ),
        "ref_composition" => c(
            false,
            "select string_agg(distinct x.substance || coalesce(' ' || x.dosage, ''), ' ; ') as resume
               from {t} x where x.cis = r.cis and x.nature = 'SA'",
            &[("Composition", "resume")],
            &["cis"],
        ),
        "ref_avis_has" => c(
            false,
            "select (array_agg(x.valeur || coalesce(' (' || to_char(x.date_avis, 'DD/MM/YYYY') || ')', '')
                        order by x.date_avis desc nulls last, x.valeur, x.dossier) filter (where x.avis = 'SMR'))[1] as smr,
                    (array_agg(x.valeur || coalesce(' (' || to_char(x.date_avis, 'DD/MM/YYYY') || ')', '')
                        order by x.date_avis desc nulls last, x.valeur, x.dossier) filter (where x.avis = 'ASMR'))[1] as asmr
               from {t} x where x.cis = r.cis",
            &[("Dernier SMR", "smr"), ("Dernière ASMR", "asmr")],
            &["cis"],
        ),
        "ref_mitm" => c(
            false,
            "select case when count(*) > 0 then 'oui' else 'non' end as resume from {t} x where x.cis = r.cis",
            &[("Intérêt thérapeutique majeur", "resume")],
            &["cis"],
        ),
        // L'ancienne fiche se trouve par les codes-barres du produit, la nouvelle par le même IUD-ID.
        "ref_eudamed" => c(
            true,
            "select x.primary_di as cle, x.statut, x.classe, x.nom_commercial, x.fabricant from {t} x where {cle} limit 1",
            &[("Statut", "statut"), ("Classe", "classe"), ("Nom commercial", "nom_commercial"), ("Fabricant", "fabricant")],
            &["primary_di"],
        ),
        _ => None,
    }
}

/// Note ce que la version en attente change pour nos produits actifs.
async fn noter_changements(c: &impl GenericClient, table: &str, version: i64) -> Result<(), Erreur> {
    let Some(k) = comparaison(table) else { return Ok(()) };
    let ancienne = k.select.replace("{t}", table).replace(
        "{cle}",
        "x.cles && (select array_agg(cle_code('iud_id', b.valeur)) from code_barre b
                     where b.reference_id = r.id and b.actif and b.type in ('gtin', 'iud_id'))",
    );
    let nouvelle = k.select.replace("{t}", &attente(table)).replace("{cle}", "x.primary_di = o.cle");
    let mut valeurs: Vec<String> = k
        .champs
        .iter()
        .enumerate()
        .map(|(i, (nom, col))| format!("({}, '{}', o.{col}, n.{col})", i + 2, nom.replace('\'', "''")))
        .collect();
    let mut filtre = "v.avant is distinct from v.apres".to_string();
    if k.fiche {
        // Produit apparu ou disparu : une seule ligne, pas chacun de ses champs.
        valeurs.insert(0, "(1, 'Présence au référentiel', case when o.cle is null then 'absent' else 'oui' end,
                             case when n.cle is null then 'absent' else 'oui' end)".into());
        filtre += " and (v.ordre = 1 or (o.cle is not null and n.cle is not null))";
    }
    c.execute(
        &format!(
            "insert into collecte_changement (version_id, reference_id, ordre, champ, avant, apres)
             select $1, r.id, v.ordre, v.champ, v.avant, v.apres
               from reference r join article a on a.id = r.article_id
               left join lateral ({ancienne}) o on true
               left join lateral ({nouvelle}) n on true
              cross join lateral (values {v}) v(ordre, champ, avant, apres)
              where r.actif and a.actif and {filtre}",
            v = valeurs.join(", ")
        ),
        &[&version],
    )
    .await?;
    Ok(())
}

// ------------------------------------------------------------------ Réception d'une version

/// Lignes ajoutées, modifiées et retirées par la table `neuve`. Sans clé primaire, une ligne changée compte comme une
/// ligne retirée et une ajoutée.
async fn compter(c: &impl GenericClient, table: &str, neuve: &str) -> Result<(i64, i64, i64), Erreur> {
    let (cle, donnees) = officiel::cle_et_donnees(c, table).await?;
    let Some(cle) = cle else {
        let cols = donnees.join(", ");
        let l = c
            .query_one(
                &format!(
                    "select (select count(*) from (select {cols} from {neuve} except all select {cols} from {table}) x),
                            (select count(*) from (select {cols} from {table} except all select {cols} from {neuve}) x)"
                ),
                &[],
            )
            .await?;
        return Ok((l.get(0), 0, l.get(1)));
    };
    let premier = cle.split(", ").next().unwrap_or_default();
    let de = |p: &str| donnees.iter().map(|x| format!("{p}.{x}")).collect::<Vec<_>>().join(", ");
    // Table réduite à sa clé : rien à modifier.
    let change = if donnees.is_empty() { "false".to_string() } else { format!("row({}) is distinct from row({})", de("t"), de("n")) };
    let l = c
        .query_one(
            &format!(
                "select count(*) filter (where t.{premier} is null),
                        count(*) filter (where t.{premier} is not null and n.{premier} is not null and {change}),
                        count(*) filter (where n.{premier} is null)
                   from {table} t full join {neuve} n using ({cle})"
            ),
            &[],
        )
        .await?;
    Ok((l.get(0), l.get(1), l.get(2)))
}

/// Au-delà (premier chargement, refonte d'un très gros référentiel), les lignes ne sont pas listées une à une.
const ECARTS_MAX: i64 = 200_000;

/// Code et désignation d'une ligne, lus dans `j` (la ligne en JSON) : certains référentiels n'ont qu'un code CIS ou UCD.
fn designation(table: &str) -> (&'static str, &'static str) {
    const PAR_CIS: &str = "(select min(x.specialite) from ref_cip x where x.cis = j->>'cis')";
    const PAR_UCD: &str = "(select x.libelle from ref_ucd x where x.ucd7 = j->>'ucd7')";
    match table {
        "ref_cip" => ("j->>'cip13'", "concat_ws(' · ', j->>'specialite', nullif(j->>'presentation', j->>'specialite'))"),
        "ref_ucd" | "ref_couteux_had" => ("j->>'ucd7'", "j->>'libelle'"),
        "ref_indication" => ("j->>'ucd7'", PAR_UCD),
        "ref_acces_derogatoire" => ("j->>'ucd7'", "coalesce(j->>'produit', j->>'libelle')"),
        "ref_lpp_arbo" => ("j->>'chemin'", "j->>'libelle'"),
        "ref_mitm" => ("j->>'cis'", "j->>'denomination'"),
        "ref_eudamed" => ("j->>'primary_di'", "coalesce(j->>'nom_commercial', j->>'designation')"),
        "ref_disponibilite" | "ref_cpd" | "ref_generique" | "ref_composition" | "ref_avis_has" => ("j->>'cis'", PAR_CIS),
        _ => ("j->>'code'", "j->>'libelle'"),
    }
}

/// Garde de côté les lignes qu'apporte, change ou retire la version en attente, pour les montrer avant de l'appliquer.
/// Faux si elles sont trop nombreuses. Sans clé primaire, une ligne changée est une ligne retirée et une ajoutée.
async fn lister_ecarts(tx: &Transaction<'_>, table: &str, total: i64) -> Result<bool, Erreur> {
    if total > ECARTS_MAX {
        return Ok(false);
    }
    let liste = ecarts(table);
    if tx.query_one("select to_regclass($1) is not null", &[&liste]).await?.get(0) {
        return Ok(true);
    }
    let neuve = attente(table);
    let (cle, donnees) = officiel::cle_et_donnees(tx, table).await?;
    let json = |p: &str| format!("to_jsonb({p}) - '{{recherche,chapitres,cles,ajoute_le,modifie_le}}'::text[]");
    let source = match &cle {
        Some(cle) => {
            let premier = cle.split(", ").next().unwrap_or_default();
            let de = |p: &str| donnees.iter().map(|x| format!("{p}.{x}")).collect::<Vec<_>>().join(", ");
            let change = if donnees.is_empty() { "false".to_string() } else { format!("row({}) is distinct from row({})", de("t"), de("n")) };
            format!(
                "select case when t.{premier} is null then 'ajoutee' when n.{premier} is null then 'retiree' else 'modifiee' end as genre,
                        case when t.{premier} is not null then {} end as avant, case when n.{premier} is not null then {} end as apres
                   from {table} t full join {neuve} n using ({cle})
                  where t.{premier} is null or n.{premier} is null or {change}",
                json("t"), json("n")
            )
        }
        None => {
            let cols = donnees.join(", ");
            format!(
                "select 'ajoutee' as genre, null::jsonb as avant, {} as apres from (select {cols} from {neuve} except all select {cols} from {table}) x
                 union all
                 select 'retiree', {}, null from (select {cols} from {table} except all select {cols} from {neuve}) x",
                json("x"), json("x")
            )
        }
    };
    let (code, nom) = designation(table);
    tx.batch_execute(&format!(
        "create table {liste} as
         select row_number() over (order by d.nom, d.code, d.genre desc, d.j::text) as rang, d.genre, d.code, d.nom, d.avant, d.apres,
                sans_accent(concat_ws(' ', d.nom, (select string_agg(v.value, ' ') from jsonb_each_text(d.j) v))) as recherche
           from (select e.*, {code} as code, {nom} as nom
                   from (select s.*, coalesce(s.apres, s.avant) as j from ({source}) s) e) d"
    ))
    .await?;
    Ok(true)
}

/// Dernier paquet reçu du collecteur : la version est comparée à celle en place, puis appliquée d'office (rien de
/// changé, ou référentiel réglé ainsi) ou mise en attente.
pub async fn cloturer(c: &mut Object, table: &str, recu: &str, import: &Import) -> Result<Response, Erreur> {
    let libelle = import.libelle.as_deref().unwrap_or(table);
    let Import { version, fichier, empreinte, .. } = import;
    let neuve = attente(table);
    let tx = c.transaction().await?;
    verrouiller(&tx, table).await?;
    remplacer_attente(&tx, table).await?;
    let (cle, _) = officiel::cle_et_donnees(&tx, table).await?;
    match &cle {
        // Une même clé reçue deux fois : une seule ligne gardée.
        Some(cle) => {
            tx.batch_execute(&format!(
                "create table {neuve} as select distinct on ({cle}) * from {recu} order by {cle}{}; drop table {recu}",
                officiel::preference(table)
            ))
            .await?
        }
        None => tx.batch_execute(&format!("alter table {recu} rename to {neuve}")).await?,
    }
    for col in comparaison(table).map(|k| k.index).unwrap_or_default() {
        tx.batch_execute(&format!("create index on {neuve} ({col})")).await?;
    }
    tx.batch_execute(&format!("analyze {neuve}")).await?;

    let lignes: i64 = tx.query_one(&format!("select count(*) from {neuve}"), &[]).await?.get(0);
    let avant: i64 = tx.query_one(&format!("select count(*) from {table}"), &[]).await?.get(0);
    let (ajoutees, modifiees, retirees) = compter(&tx, table, &neuve).await?;
    let baisse: i64 = tx
        .query_one("select coalesce(nullif(parametre_texte('collecte_baisse_max'), ''), '20')::bigint", &[])
        .await?
        .get(0);
    let alerte = (lignes * 100 < avant * (100 - baisse.min(100)))
        .then(|| format!("{lignes} lignes au lieu de {avant} : le fichier est peut-être incomplet"));
    let id: i64 = tx
        .query_one(
            "insert into collecte_version (referentiel, libelle, version, fichier, empreinte, lignes, ajoutees, modifiees, retirees, alerte, statut)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'en_attente') returning id",
            &[&table, &libelle, &version, &fichier, &empreinte, &(lignes as i32), &(ajoutees as i32), &(modifiees as i32),
              &(retirees as i32), &alerte],
        )
        .await?
        .get(0);
    noter_changements(&tx, table, id).await?;
    let changees = ajoutees + modifiees + retirees;
    let auto: bool = tx
        .query_one("select application = 'auto' from collecte_referentiel where referentiel = $1", &[&table])
        .await?
        .get(0);
    let appliquee = alerte.is_none() && (auto || changees == 0);
    if !appliquee {
        lister_ecarts(&tx, table, changees).await?;
    }
    tx.commit().await?;

    if appliquee {
        appliquer_version(c, id, "automatique").await?;
    }
    Ok(reponse::json(json!({"version_id": id, "lignes": lignes, "ajoutees": ajoutees, "modifiees": modifiees, "retirees": retirees,
                            "alerte": alerte, "appliquee": appliquee})))
}

/// Une seule version d'un même référentiel traitée à la fois.
async fn verrouiller(tx: &Transaction<'_>, table: &str) -> Result<(), Erreur> {
    tx.execute("select pg_advisory_xact_lock(hashtext('collecte ' || $1))", &[&table]).await?;
    Ok(())
}

/// La version en attente cède la place à une plus récente.
async fn remplacer_attente(tx: &Transaction<'_>, table: &str) -> Result<(), Erreur> {
    tx.execute(
        "update collecte_version set statut = 'remplacee', decidee_le = now() where referentiel = $1 and statut = 'en_attente'",
        &[&table],
    )
    .await?;
    effacer_attente(tx, table).await
}

/// Référentiel importé directement (outils/import_officiel.py) : noté dans l'historique, la version qui attendait n'a
/// plus lieu d'être.
pub async fn noter_import_direct(
    tx: &Transaction<'_>, table: &str, libelle: &str, version: &Option<String>, fichier: &Option<String>, lignes: i32,
) -> Result<(), Erreur> {
    remplacer_attente(tx, table).await?;
    tx.execute(
        "insert into collecte_version (referentiel, libelle, version, fichier, lignes, statut, decidee_le, decidee_par)
         values ($1, $2, $3, $4, $5, 'appliquee', now(), 'import')",
        &[&table, &libelle, version, fichier, &lignes],
    )
    .await?;
    Ok(())
}

async fn appliquer_version(c: &mut Object, id: i64, par: &str) -> Result<(), Erreur> {
    let tx = c.transaction().await?;
    let l = tx
        .query_opt("select referentiel, libelle, version, fichier, ajoutees, modifiees, retirees from collecte_version where id = $1", &[&id])
        .await?
        .ok_or_else(|| Erreur::introuvable("Version introuvable"))?;
    let table: String = l.get(0);
    let (libelle, version, fichier): (String, Option<String>, Option<String>) = (l.get(1), l.get(2), l.get(3));
    verrouiller(&tx, &table).await?;
    let statut: String = tx.query_one("select statut from collecte_version where id = $1", &[&id]).await?.get(0);
    if statut != "en_attente" {
        return Err(Erreur::conflit("Cette version a déjà été traitée"));
    }
    let neuve = attente(&table);
    tx.execute("update collecte_version set statut = 'appliquee', decidee_le = now(), decidee_par = $2 where id = $1", &[&id, &par]).await?;
    if table == "ref_eudamed" {
        // Plusieurs millions de lignes : mise à jour par différence, hors de cette transaction. En cas d'échec, la
        // version est perdue mais l'ancienne reste en place ; la prochaine vérification la renverra.
        let recu = format!("_import_{table}");
        tx.batch_execute(&format!("drop table if exists {recu}; alter table {neuve} rename to {recu}")).await?;
        effacer_attente(&tx, &table).await?;
        tx.commit().await?;
        let r = officiel::appliquer_differences(c, &table, &recu, &libelle, &version, &fichier).await;
        if r.is_err() {
            c.execute("delete from collecte_version where id = $1", &[&id]).await?;
        }
        return r;
    }
    let lignes = officiel::remplacer(&tx, &table, &format!("from {neuve}"), &[]).await?;
    officiel::noter_import(&tx, &table, &libelle, &version, &fichier, lignes as i64,
        l.get::<_, Option<i32>>(4).map(i64::from), l.get::<_, Option<i32>>(5).map(i64::from), l.get::<_, Option<i32>>(6).map(i64::from)).await?;
    effacer_attente(&tx, &table).await?;
    tx.commit().await?;
    Ok(())
}

// ------------------------------------------------------------------ Pages

/// Source à vérifier maintenant : demandée, ou échue (rythme et heure des réglages ; reprise 4 h après un échec).
const A_FAIRE: &str = "(s.en_cours_depuis is null or s.en_cours_depuis < now() - interval '6 hours')
    and (s.demandee_le is not null
         or (parametre_texte('collecte_active') = 'oui' and s.actif and s.rythme_jours is not null
             and (s.verifiee_le is null
                  or (s.erreur is not null and s.verifiee_le < now() - interval '4 hours')
                  or (current_date >= s.verifiee_le::date + s.rythme_jours
                      and extract(hour from now()) >= least(parametre_texte('collecte_heure')::int, 23)))))";

/// `GET /api/collecte` : le collecteur, chaque source, ses fichiers et ses référentiels (version en place, version en
/// attente), les dernières décisions. `?compte=oui` : seulement le nombre de versions à valider.
#[utoipa::path(
    get, path = "/api/collecte", tag = "Mises à jour des référentiels", params(("compte" = Option<Oui>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn lire(State(etat): State<Arc<Etat>>, p: Params) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    if p.brut("compte").is_some() {
        let n: i64 = c.query_one("select count(*) from collecte_version where statut = 'en_attente'", &[]).await?.get(0);
        return Ok(reponse::json(json!({"total": n})));
    }
    let t: String = c
        .query_one(
            &format!(
                "with v as (
                    select v.*, (select count(distinct r.article_id) from collecte_changement x join reference r on r.id = x.reference_id
                                  where x.version_id = v.id) as articles
                      from collecte_version v
                 )
                 select json_build_object(
                    'active', parametre_texte('collecte_active') = 'oui',
                    'heure', parametre_texte('collecte_heure'),
                    'vu_le', (select vu_le from collecte_etat),
                    'repond', (select coalesce(vu_le > now() - interval '3 minutes', false) from collecte_etat),
                    'depots', (select coalesce(json_agg(nom order by depose_le), '[]') from collecte_depot),
                    'sources', (select json_agg(json_build_object('source', s.source, 'libelle', s.libelle, 'actif', s.actif,
                            'rythme_jours', s.rythme_jours, 'verifiee_le', s.verifiee_le, 'erreur', s.erreur, 'bilan', s.bilan,
                            'en_cours', s.en_cours_depuis is not null and s.en_cours_depuis > now() - interval '6 hours',
                            'demandee', s.demandee_le is not null, 'a_faire', {A_FAIRE},
                            'avancement', case when s.en_cours_depuis is not null and s.etape is not null then
                                json_build_object('etape', s.etape, 'detail', s.etape_detail, 'fait', s.fait, 'total', s.total,
                                    'lignes', s.lignes_envoyees, 'secondes', extract(epoch from now() - s.etape_depuis)::int,
                                    'immobile', extract(epoch from now() - s.avance_le)::int) end,
                            'fichiers', (select json_agg(json_build_object('exemple', f.exemple, 'automatique', f.automatique,
                                                'adresse', f.adresse) order by f.automatique desc, f.exemple)
                                           from collecte_fichier f where s.source = any(f.sources)),
                            'referentiels', (select json_agg(json_build_object('referentiel', x.referentiel, 'libelle', x.libelle,
                                                'application', x.application, 'en_place', to_json(i), 'attente', to_json(v)) order by x.ordre)
                                               from collecte_referentiel x
                                               left join ref_import i on i.source = x.referentiel
                                               left join v on v.referentiel = x.referentiel and v.statut = 'en_attente'
                                              where x.source = s.source)) order by s.ordre) from collecte_source s),
                    'historique', (select coalesce(json_agg(h order by h.decidee_le desc), '[]') from (
                            select v.id, x.libelle, v.version, v.statut, v.lignes, v.ajoutees, v.modifiees, v.retirees, v.articles,
                                   v.decidee_le, v.decidee_par
                              from v join collecte_referentiel x using (referentiel)
                             where v.statut in ('appliquee', 'ecartee') and coalesce(v.ajoutees + v.modifiees + v.retirees, 1) > 0
                             order by v.decidee_le desc limit 30) h)
                 )::text"
            ),
            &[],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `GET /api/collecte/version/{id}` : la version et ce qu'elle change pour nos produits.
#[utoipa::path(
    get, path = "/api/collecte/version/{id}", tag = "Mises à jour des référentiels", params(("id" = i64, Path)),
    responses((status = 200, body = Value)),
)]
pub async fn version(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let t: Option<String> = c
        .query_opt(
            "select json_build_object('version', to_json(v), 'libelle', x.libelle,
                'changements', (select coalesce(json_agg(json_build_object('article_id', a.id, 'article', a.code, 'designation', a.designation,
                        'reference_id', r.id, 'produit', r.code, 'laboratoire', r.laboratoire,
                        'champ', k.champ, 'avant', k.avant, 'apres', k.apres) order by a.designation, a.id, r.id, k.ordre), '[]')
                      from collecte_changement k join reference r on r.id = k.reference_id join article a on a.id = r.article_id
                     where k.version_id = v.id))::text
               from collecte_version v join collecte_referentiel x using (referentiel) where v.id = $1",
            &[&id],
        )
        .await?
        .map(|l| l.get(0));
    t.map(reponse::json).ok_or_else(|| Erreur::introuvable("Version introuvable"))
}

/// `GET /api/collecte/version/{id}/lignes?genre=modifiee&q=…&depart=0` : les lignes qu'une version en attente ajoute,
/// modifie ou retire, par cent ; `total` : celles qui répondent à la recherche, dans chaque genre.
#[utoipa::path(
    get, path = "/api/collecte/version/{id}/lignes", tag = "Mises à jour des référentiels",
    params(("id" = i64, Path), ("genre" = Option<String>, Query), ("q" = Option<String>, Query), ("depart" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn lignes(
    State(etat): State<Arc<Etat>>, Path(id): Path<i64>, p: Params,
) -> Result<Response, Erreur> {
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    let table: String = tx
        .query_opt("select referentiel from collecte_version where id = $1", &[&id])
        .await?
        .ok_or_else(|| Erreur::introuvable("Version introuvable"))?
        .get(0);
    verrouiller(&tx, &table).await?;
    let l = tx
        .query_one("select statut, (coalesce(ajoutees, 0) + coalesce(modifiees, 0) + coalesce(retirees, 0))::bigint from collecte_version where id = $1", &[&id])
        .await?;
    if l.get::<_, String>(0) != "en_attente" {
        return Err(Erreur::conflit("Cette version a déjà été traitée"));
    }
    if !lister_ecarts(&tx, &table, l.get(1)).await? {
        return Ok(reponse::json(json!({"trop": true, "lignes": [], "total": {}})));
    }
    let genre = p.brut("genre").unwrap_or("modifiee");
    let depart: i64 = p.entier("depart").unwrap_or(0).max(0);
    let t: String = tx
        .query_one(
            &format!(
                "with mots as (select coalesce(array_agg('%' || replace(replace(replace(m, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'), '{{}}') as m
                                 from regexp_split_to_table(sans_accent($2), '\\s+') m where m <> ''),
                      trouvees as (select e.* from {} e, mots where e.recherche like all (mots.m))
                 select json_build_object(
                    'total', (select coalesce(json_object_agg(genre, n), '{{}}') from (select genre, count(*) as n from trouvees group by genre) x),
                    'lignes', (select coalesce(json_agg(json_build_object('code', x.code, 'nom', x.nom, 'avant', x.avant, 'apres', x.apres) order by x.rang), '[]')
                                 from (select * from trouvees where genre = $1 order by rang limit 100 offset $3) x))::text",
                ecarts(&table)
            ),
            &[&genre, &p.brut("q").unwrap_or_default(), &depart],
        )
        .await?
        .get(0);
    tx.commit().await?;
    Ok(reponse::json(t))
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Decision {
    /// Baisse anormale du fichier vérifiée.
    _confirme: bool,
}

/// `POST /api/collecte/version/{id}/{action}` : décide d'une version en attente. `appliquer` (confirmer si le fichier a anormalement baissé) ou `ecarter`.
#[utoipa::path(
    post, path = "/api/collecte/version/{id}/{action}", tag = "Mises à jour des référentiels",
    params(("id" = i64, Path), ("action" = String, Path)), request_body = Decision, responses((status = 200, body = formes::Fait)),
)]
pub async fn decider(
    State(etat): State<Arc<Etat>>, ctx: Contexte, Path((id, action)): Path<(i64, String)>, Saisie(corps): Saisie<Decision>,
) -> Result<Response, Erreur> {
    let mut c = etat.pool.get().await?;
    match action.as_str() {
        "appliquer" => {
            let alerte: Option<String> = c
                .query_opt("select alerte from collecte_version where id = $1 and statut = 'en_attente'", &[&id])
                .await?
                .and_then(|l| l.get(0));
            if let (Some(a), false) = (alerte, corps._confirme) {
                return Err(Erreur::conflit(format!("À confirmer : {a}. Appliquer quand même cette version ?")));
            }
            appliquer_version(&mut c, id, ctx.auteur()).await?;
        }
        "ecarter" => {
            let tx = c.transaction().await?;
            let table: String = tx
                .query_opt("select referentiel from collecte_version where id = $1", &[&id])
                .await?
                .ok_or_else(|| Erreur::introuvable("Version introuvable"))?
                .get(0);
            verrouiller(&tx, &table).await?;
            tx.execute(
                "update collecte_version set statut = 'ecartee', decidee_le = now(), decidee_par = $2 where id = $1",
                &[&id, &ctx.auteur()],
            )
            .await?;
            effacer_attente(&tx, &table).await?;
            tx.commit().await?;
        }
        _ => return Err(Erreur::invalide(format!("Action inconnue : {action}"))),
    }
    Ok(reponse::fait())
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct ReglageSource {
    actif: Option<bool>,
    /// De 1 à 366.
    #[serde(deserialize_with = "entier")]
    rythme_jours: Option<i64>,
}

/// `PUT /api/collecte/source/{source}` `{"actif", "rythme_jours"}` : source suivie ou non, et à quel rythme.
#[utoipa::path(
    put, path = "/api/collecte/source/{source}", tag = "Mises à jour des référentiels", params(("source" = String, Path)),
    request_body = ReglageSource, responses((status = 200, body = formes::Fait)),
)]
pub async fn regler_source(State(etat): State<Arc<Etat>>, Path(source): Path<String>, Saisie(corps): Saisie<ReglageSource>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let rythme = corps.rythme_jours.map(|n| n.clamp(1, 366) as i16);
    let n = c
        .execute(
            "update collecte_source set actif = coalesce($2, actif),
                    rythme_jours = case when rythme_jours is null then null else coalesce($3, rythme_jours) end where source = $1",
            &[&source, &corps.actif, &rythme],
        )
        .await?;
    if n == 0 { Err(Erreur::invalide("Source inconnue")) } else { Ok(reponse::fait()) }
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct ReglageReferentiel {
    /// `validation` ou `auto`.
    application: String,
}

/// `PUT /api/collecte/referentiel/{table}` `{"application": "validation" | "auto"}` : nouvelles versions de ce référentiel
/// à valider, ou appliquées d'office.
#[utoipa::path(
    put, path = "/api/collecte/referentiel/{table}", tag = "Mises à jour des référentiels", params(("table" = String, Path)),
    request_body = ReglageReferentiel, responses((status = 200, body = formes::Fait)),
)]
pub async fn regler_referentiel(State(etat): State<Arc<Etat>>, Path(table): Path<String>, Saisie(ReglageReferentiel { application: mode }): Saisie<ReglageReferentiel>) -> Result<Response, Erreur> {
    if !["validation", "auto"].contains(&mode.as_str()) {
        return Err(Erreur::invalide("Application : « validation » ou « auto »"));
    }
    let c = etat.pool.get().await?;
    let n = c.execute("update collecte_referentiel set application = $2 where referentiel = $1", &[&table, &mode]).await?;
    if n == 0 { Err(Erreur::invalide("Référentiel inconnu")) } else { Ok(reponse::fait()) }
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Verification {
    /// Absente : toutes les sources actives.
    source: Option<String>,
}

/// `POST /api/collecte/verifier` `{"source"}` (sans source : toutes) : à vérifier au prochain passage du collecteur.
#[utoipa::path(
    post, path = "/api/collecte/verifier", tag = "Mises à jour des référentiels", request_body = Verification,
    responses((status = 200, body = formes::Fait)),
)]
pub async fn verifier(State(etat): State<Arc<Etat>>, Saisie(Verification { source }): Saisie<Verification>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    c.execute(
        "update collecte_source set demandee_le = now() where source = $1 or ($1 is null and actif and rythme_jours is not null)",
        &[&source],
    )
    .await?;
    Ok(reponse::fait())
}

/// `POST /api/collecte/depot?nom=…` (le fichier en corps) : fichier déposé à la main, reconnu à son nom.
#[utoipa::path(
    post, path = "/api/collecte/depot", tag = "Mises à jour des référentiels", params(("nom" = String, Query)),
    request_body(content = Vec<u8>, content_type = "application/octet-stream"), responses((status = 200, body = formes::Fait)),
)]
pub async fn deposer(State(etat): State<Arc<Etat>>, p: Params, contenu: Bytes) -> Result<Response, Erreur> {
    let nom = p.brut("nom").map(str::trim).unwrap_or_default();
    if contenu.is_empty() {
        return Err(Erreur::invalide("Fichier vide"));
    }
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    let sources: Vec<String> = tx
        .query_opt("select sources from collecte_fichier where $1 ~* ('^' || motif || '$')", &[&nom])
        .await?
        .ok_or_else(|| Erreur::invalide(format!("Fichier non reconnu : {nom}. Gardez le nom d'origine du téléchargement.")))?
        .get(0);
    tx.execute(
        "insert into collecte_depot (nom, contenu) values ($1, $2)
         on conflict (nom) do update set contenu = excluded.contenu, depose_le = now()",
        &[&nom, &contenu.as_ref()],
    )
    .await?;
    tx.execute("update collecte_source set demandee_le = now() where source = any($1)", &[&sources]).await?;
    tx.commit().await?;
    Ok(reponse::fait())
}

// ------------------------------------------------------------------ Côté collecteur

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Presence {
    /// Rien en cours chez le collecteur.
    libre: bool,
}

/// `POST /api/collecte/travail` : le collecteur signale sa présence, et reçoit les fichiers déposés et les sources à
/// vérifier, avec les fichiers dont vient chaque version en place. `{"libre": true}` : il n'a rien en cours ; une
/// vérification encore notée en cours a été interrompue (collecteur ou serveur relancé), elle est à refaire.
#[utoipa::path(post, path = "/api/collecte/travail", tag = "Collecteur", request_body = Presence, responses((status = 200, body = Value)))]
pub async fn travail(State(etat): State<Arc<Etat>>, Saisie(Presence { libre }): Saisie<Presence>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    c.execute("update collecte_etat set vu_le = now()", &[]).await?;
    if libre {
        c.execute(
            "update collecte_source set en_cours_depuis = null, etape = null, demandee_le = coalesce(demandee_le, now())
              where en_cours_depuis is not null",
            &[],
        )
        .await?;
    }
    let t: String = c
        .query_one(
            &format!(
                "select json_build_object(
                    'depots', (select coalesce(json_agg(json_build_object('id', id, 'nom', nom) order by id), '[]') from collecte_depot),
                    'sources', (select coalesce(json_agg(s.source order by s.ordre), '[]') from collecte_source s where {A_FAIRE}),
                    'fichiers_en_place', (select coalesce(json_object_agg(source, fichier), '{{}}') from ref_import)
                 )::text"
            ),
            &[],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `GET /api/collecte/depot/{id}` : le fichier déposé ; `DELETE` : le collecteur l'a rangé.
#[utoipa::path(
    get, path = "/api/collecte/depot/{id}", tag = "Collecteur", params(("id" = i64, Path)),
    responses((status = 200, body = Vec<u8>, content_type = "application/octet-stream")),
)]
pub async fn depot(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let l = c
        .query_opt("select contenu from collecte_depot where id = $1", &[&id])
        .await?
        .ok_or_else(|| Erreur::introuvable("Fichier déposé introuvable"))?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], l.get::<_, Vec<u8>>(0)).into_response())
}

/// `DELETE /api/collecte/depot/{id}` : fichier déposé traité, à oublier.
#[utoipa::path(
    delete, path = "/api/collecte/depot/{id}", tag = "Collecteur", params(("id" = i64, Path)),
    responses((status = 200, body = formes::Fait)),
)]
pub async fn depot_range(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Response, Erreur> {
    etat.pool.get().await?.execute("delete from collecte_depot where id = $1", &[&id]).await?;
    Ok(reponse::fait())
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct EtatVerification {
    /// `debut` ou `fin`.
    etape: String,
    erreur: Option<String>,
    bilan: Option<String>,
}

/// `POST /api/collecte/source/{source}/etat` `{"etape": "debut" | "fin", "erreur", "bilan"}` : début ou fin de la vérification
/// d'une source.
#[utoipa::path(
    post, path = "/api/collecte/source/{source}/etat", tag = "Collecteur", params(("source" = String, Path)),
    request_body = EtatVerification, responses((status = 200, body = formes::Fait)),
)]
pub async fn suivre(State(etat): State<Arc<Etat>>, Path(source): Path<String>, Saisie(corps): Saisie<EtatVerification>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    match corps.etape.as_str() {
        "debut" => {
            c.execute("update collecte_source set en_cours_depuis = now(), demandee_le = null, etape = null where source = $1", &[&source]).await?
        }
        "fin" => {
            c.execute(
                "update collecte_source set en_cours_depuis = null, etape = null, verifiee_le = now(), erreur = $2, bilan = $3 where source = $1",
                &[&source, &corps.erreur, &corps.bilan],
            )
            .await?
        }
        _ => return Err(Erreur::invalide("Étape : « debut » ou « fin »")),
    };
    Ok(reponse::fait())
}

/// Où en est la vérification en cours. Sans `total`, la durée est inconnue. Une étape (ou son détail) qui change repart
/// de zéro ; `avance_le` ne bouge que si quelque chose a progressé.
const AVANCER: &str = "update collecte_source s
    set etape_depuis = case when (s.etape, s.etape_detail) is distinct from ($2, $3) then now() else s.etape_depuis end,
        avance_le = case when (s.etape, s.etape_detail, s.fait, s.lignes_envoyees) is distinct from ($2, $3, $4, $6) then now() else s.avance_le end,
        etape = $2, etape_detail = $3, fait = $4, total = $5, lignes_envoyees = $6
  where s.source = $1 and s.en_cours_depuis is not null";

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Avancement {
    /// `telechargement`, `lecture`, `envoi`, `comparaison` ou `mise_en_place`.
    etape: String,
    detail: Option<String>,
    #[serde(deserialize_with = "entier")]
    fait: Option<i64>,
    #[serde(deserialize_with = "entier")]
    total: Option<i64>,
    #[serde(deserialize_with = "entier")]
    lignes: Option<i64>,
}

/// `POST /api/collecte/source/{source}/avancement` `{"etape", "detail", "fait", "total", "lignes"}` : où en est la vérification
/// d'une source.
#[utoipa::path(
    post, path = "/api/collecte/source/{source}/avancement", tag = "Collecteur", params(("source" = String, Path)),
    request_body = Avancement, responses((status = 200, body = formes::Fait)),
)]
pub async fn avancer(State(etat): State<Arc<Etat>>, Path(source): Path<String>, Saisie(corps): Saisie<Avancement>) -> Result<Response, Erreur> {
    if !["telechargement", "lecture", "envoi", "comparaison", "mise_en_place"].contains(&corps.etape.as_str()) {
        return Err(Erreur::invalide("Étape : « telechargement », « lecture », « envoi », « comparaison » ou « mise_en_place »"));
    }
    etat.pool
        .get()
        .await?
        .execute(
            AVANCER,
            &[&source, &corps.etape, &corps.detail, &corps.fait, &corps.total, &corps.lignes],
        )
        .await?;
    Ok(reponse::fait())
}

/// Mise en place d'un très gros référentiel : le travail en cours (sans effet si sa source n'est pas en vérification).
pub async fn noter_travail(c: &impl GenericClient, table: &str, travail: &str) -> Result<(), Erreur> {
    let source: Option<String> =
        c.query_opt("select source from collecte_referentiel where referentiel = $1", &[&table]).await?.map(|l| l.get(0));
    c.execute(AVANCER, &[&source, &"mise_en_place", &travail, &None::<i64>, &None::<i64>, &None::<i64>]).await?;
    Ok(())
}

/// `GET /api/collecte/connue?referentiel=…&empreinte=…` : ce contenu est-il celui de la dernière version reçue (en
/// attente, appliquée ou écartée) ? Il n'est alors pas renvoyé.
#[utoipa::path(
    get, path = "/api/collecte/connue", tag = "Collecteur", params(("referentiel" = String, Query), ("empreinte" = String, Query)),
    responses((status = 200, body = formes::Connue)),
)]
pub async fn connue(State(etat): State<Arc<Etat>>, p: Params) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let oui: bool = c
        .query_one(
            "select coalesce((select empreinte = $2 from collecte_version where referentiel = $1 order by id desc limit 1), false)",
            &[&p.brut("referentiel"), &p.brut("empreinte")],
        )
        .await?
        .get(0);
    Ok(reponse::json(json!({"connue": oui})))
}
