//! Référentiels officiels (ATC, LPP, UCD, CIP) et codes produits : import, libellés d'un article,
//! recherche, article retrouvé par un code scanné, vue unifiée des codes entre référentiels.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::response::Response;
use serde::Deserialize;
use serde_json::{json, Value};
use utoipa::ToSchema;

use crate::collecte;
use crate::socle::{reponse, Corps, Erreur, Params};
use crate::Etat;

/// Tables des référentiels officiels : seules celles-ci s'importent.
const TABLES: &[&str] = &[
    "ref_atc", "ref_lpp_arbo", "ref_lpp", "ref_ucd", "ref_cip", "ref_generique", "ref_composition", "ref_cpd",
    "ref_disponibilite", "ref_avis_has", "ref_mitm", "ref_eudamed", "ref_indication",
    "ref_acces_derogatoire", "ref_couteux_had",
];

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Import {
    /// Table du référentiel (`ref_cip`, `ref_lpp`…).
    pub table: String,
    pub libelle: Option<String>,
    pub version: Option<String>,
    /// Fichiers dont viennent les lignes.
    pub fichier: Option<String>,
    /// Import par paquets : `debut`, `suite` ou `fin`.
    pub etape: Option<String>,
    /// Envoyé par le collecteur : la version peut attendre une validation.
    pub attente: bool,
    /// Empreinte du contenu, pour ne pas recevoir deux fois le même.
    pub empreinte: Option<String>,
    /// Lignes du référentiel, aux noms de ses colonnes.
    pub lignes: Vec<Value>,
}

impl Import {
    fn lignes_json(&self) -> String {
        serde_json::to_string(&self.lignes).unwrap_or_default()
    }
}

/// `POST /api/officiel/import` `{"table", "libelle", "version", "fichier", "lignes": [...]}` :
/// remplace tout le contenu de la table par les lignes (colonnes de même nom), et note la version.
///
/// Un référentiel trop gros pour un seul envoi (EUDAMED : plusieurs millions de dispositifs) arrive par paquets :
/// `"etape": "debut"` puis `"suite"` les mettent de côté, `"fin"` (avec ou sans lignes) met la table à jour par différence
/// avec tout ce qui a été reçu : la version précédente reste consultable pendant ce temps.
#[utoipa::path(
    post, path = "/api/officiel/import", tag = "Référentiels officiels", request_body = Import,
    responses((status = 200, body = Value)),
)]
pub async fn importer(State(etat): State<Arc<Etat>>, Corps(import): Corps<Import>) -> Result<Response, Erreur> {
    let table = import.table.as_str();
    if !TABLES.contains(&table) {
        return Err(Erreur::invalide(format!("Référentiel inconnu : {table}")));
    }
    if let Some(etape) = &import.etape {
        return importer_par_paquets(etat, table, etape, &import).await;
    }
    let lignes = import.lignes.len() as i32;
    if lignes == 0 {
        return Err(Erreur::invalide("Aucune ligne à importer"));
    }
    let json = import.lignes_json();
    let libelle = import.libelle.as_deref().unwrap_or(table);
    let Import { version, fichier, .. } = &import;
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    remplacer(&tx, table, &format!("from json_populate_recordset(null::{table}, $1::text::json)"), &[&json]).await?;
    noter_import(&tx, table, libelle, version, fichier, lignes as i64, None, None, None).await?;
    collecte::noter_import_direct(&tx, table, libelle, version, fichier, lignes).await?;
    tx.commit().await?;
    drop(c); // rendue avant d'en demander une autre
    imports(State(etat)).await
}

/// Remplace tout le contenu d'un référentiel par les lignes de `depuis` (« from … ») ; rend leur nombre.
pub async fn remplacer(
    tx: &deadpool_postgres::Transaction<'_>, table: &str, depuis: &str, valeurs: &[&(dyn tokio_postgres::types::ToSql + Sync)],
) -> Result<u64, Erreur> {
    tx.batch_execute(&format!("delete from {table}")).await?;
    // Colonnes ordinaires seulement : les colonnes calculées (texte de recherche) se remplissent seules.
    let colonnes = colonnes(tx, table).await?;
    let n = tx.execute(&format!("insert into {table} ({colonnes}) select {colonnes} {depuis}"), valeurs).await?;
    // LPP : chaque code garde le texte de sa branche d'arborescence (titre, chapitres…) pour la recherche.
    if table == "ref_lpp" || table == "ref_lpp_arbo" {
        tx.batch_execute(
            "update ref_lpp r set chapitres = (select string_agg(x.libelle, ' › ' order by x.niveau) from ref_lpp_arbo x
                                               where r.chemin = x.chemin or r.chemin like x.chemin || '.%');
             update ref_lpp set recherche = sans_accent(libelle || ' ' || coalesce(chapitres, ''))",
        )
        .await?;
    }
    Ok(n)
}

/// Clé d'un référentiel (sa clé primaire, s'il en a une) et colonnes comparées d'une version à l'autre : toutes les
/// autres, hors dates de suivi et textes calculés à l'import.
pub async fn cle_et_donnees(c: &impl deadpool_postgres::GenericClient, table: &str) -> Result<(Option<String>, Vec<String>), Erreur> {
    let cle: Option<String> = c
        .query_one(
            "select string_agg(quote_ident(a.attname), ', ' order by array_position(i.indkey::int2[], a.attnum))
               from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey::int2[])
              where i.indrelid = $1::text::regclass and i.indisprimary",
            &[&table],
        )
        .await?
        .get(0);
    let donnees = c
        .query_one(
            "select coalesce(array_agg(quote_ident(column_name) order by ordinal_position), '{}') from information_schema.columns
              where table_schema = current_schema() and table_name = $1 and is_generated = 'NEVER'
                and column_name not in ('ajoute_le', 'modifie_le', 'chapitres', 'recherche')
                and column_name <> all (string_to_array(replace($2, '\"', ''), ', '))",
            &[&table, &cle.as_deref().unwrap_or_default()],
        )
        .await?
        .get(0);
    Ok((cle, donnees))
}

/// Une même clé reçue deux fois : la première selon cet ordre est gardée. EUDAMED déclare parfois un dispositif sous la
/// directive puis sous le règlement : la déclaration au règlement (MDR, IVDR) l'emporte.
pub fn preference(table: &str) -> &'static str {
    match table {
        "ref_eudamed" => ", sur_le_marche desc, legislation ~ '^(MDR|IVDR)' desc",
        _ => "",
    }
}

/// Colonnes ordinaires d'une table (les colonnes calculées se remplissent seules).
async fn colonnes(c: &impl deadpool_postgres::GenericClient, table: &str) -> Result<String, Erreur> {
    Ok(c.query_one(
        "select string_agg(quote_ident(column_name), ', ' order by ordinal_position) from information_schema.columns
          where table_schema = current_schema() and table_name = $1 and is_generated = 'NEVER'",
        &[&table],
    )
    .await?
    .get(0))
}

/// Import par paquets : table de côté `_import_{table}`, comparée au référentiel à l'étape « fin ». Envoyée par le
/// collecteur (`"attente": true`), la version passe par `collecte::cloturer`, qui l'applique ou la fait attendre.
async fn importer_par_paquets(etat: Arc<Etat>, table: &str, etape: &str, import: &Import) -> Result<Response, Erreur> {
    let collectee = import.attente;
    let attente = format!("{}{table}", if collectee { "_recu_" } else { "_import_" });
    let mut c = etat.pool.get().await?;
    let cols = colonnes(&c, table).await?;
    if etape == "debut" {
        c.batch_execute(&format!(
            "drop table if exists {attente}; create {} table {attente} as select {cols} from {table} with no data",
            if collectee { "" } else { "unlogged" }  // une version en attente survit à un arrêt brutal de la base
        ))
        .await?;
    } else if !["suite", "fin"].contains(&etape) {
        return Err(Erreur::invalide(format!("Étape inconnue : {etape} (debut, suite ou fin)")));
    }
    let existe: bool = c.query_one("select to_regclass($1) is not null", &[&attente]).await?.get(0);
    if !existe {
        return Err(Erreur::conflit("Import par paquets non commencé (étape « debut » manquante)"));
    }
    if !import.lignes.is_empty() {
        c.execute(
            &format!("insert into {attente} ({cols}) select {cols} from json_populate_recordset(null::{attente}, $1::text::json)"),
            &[&import.lignes_json()],
        )
        .await?;
    }
    if etape != "fin" {
        let n: i64 = c.query_one(&format!("select count(*) from {attente}"), &[]).await?.get(0);
        return Ok(reponse::json(json!({"table": table, "recues": n})));
    }
    let libelle = import.libelle.as_deref().unwrap_or(table);
    let Import { version, fichier, .. } = import;
    let n: i64 = c.query_one(&format!("select count(*) from {attente}"), &[]).await?.get(0);
    if n == 0 {
        return Err(Erreur::invalide("Aucune ligne à importer"));
    }
    if collectee {
        return collecte::cloturer(&mut c, table, &attente, import).await;
    }
    appliquer_differences(&mut c, table, &attente, libelle, version, fichier).await?;
    let tx = c.transaction().await?;
    collecte::noter_import_direct(&tx, table, libelle, version, fichier, n as i32).await?;
    tx.commit().await?;
    drop(c); // rendue avant d'en demander une autre
    imports(State(etat)).await
}

/// Met un référentiel à jour d'après la table de côté `attente` (supprimée ensuite) : seules les lignes nouvelles,
/// changées ou disparues du fichier sont écrites, sans bloquer la lecture ; une table qui suit ses changements
/// (`ajoute_le`, `modifie_le`) les date, sauf au premier chargement. Le bilan est noté dans `ref_import`.
pub async fn appliquer_differences(
    c: &mut deadpool_postgres::Object, table: &str, attente: &str, libelle: &str, version: &Option<String>, fichier: &Option<String>,
) -> Result<(), Erreur> {
    let (cle, donnees) = cle_et_donnees(&*c, table).await?;
    let cle = cle.ok_or_else(|| Erreur::invalide(format!("{table} n'a pas de clé : import par paquets impossible")))?;
    let suivi: bool = c
        .query_one(
            "select exists (select from information_schema.columns
                             where table_schema = current_schema() and table_name = $1 and column_name = 'ajoute_le')",
            &[&table],
        )
        .await?
        .get(0);
    let liste = donnees.join(", ");
    let de = |p: &str| donnees.iter().map(|x| format!("{p}.{x}")).collect::<Vec<_>>().join(", ");
    let premier = cle.split(", ").next().unwrap_or_default().to_string();
    let preference = preference(table);
    // Différence calculée à côté, sans toucher au référentiel : les lignes nouvelles ou changées.
    let (neuf, diff) = (format!("_neuf_{table}"), format!("_diff_{table}"));
    collecte::noter_travail(&*c, table, "recherche des différences").await?;
    c.batch_execute(&format!(
        "drop table if exists {neuf}; drop table if exists {diff};
         create unlogged table {neuf} as select distinct on ({cle}) {cle}, {liste} from {attente} order by {cle}{preference};
         drop table {attente};
         create unlogged table {diff} as
           select n.*, t.{premier} is null as nouveau from {neuf} n left join {table} t using ({cle})
            where t.{premier} is null or row({t}) is distinct from row({n})",
        t = de("t"),
        n = de("n"),
    ))
    .await?;
    let avant: i64 = c.query_one(&format!("select count(*) from {table}"), &[]).await?.get(0);
    let total: i64 = c.query_one(&format!("select count(*) from {neuf}"), &[]).await?.get(0);
    // Mise à jour (et non premier chargement) : les dispositifs nouveaux ou changés sont datés.
    let mise_a_jour = suivi && avant * 2 >= total;
    let dates = if suivi {
        format!(
            ", case when {mise_a_jour} and nouveau then current_date end, case when {mise_a_jour} and not nouveau then current_date end"
        )
    } else {
        String::new()
    };
    let (cols_dates, maj_dates) = if suivi { (", ajoute_le, modifie_le", ", modifie_le = excluded.modifie_le") } else { ("", "") };
    let maj = donnees.iter().map(|x| format!("{x} = excluded.{x}")).collect::<Vec<_>>().join(", ");
    let egal = |a: &str, b: &str| cle.split(", ").map(|x| format!("{a}.{x} = {b}.{x}")).collect::<Vec<_>>().join(" and ");
    let ajoutees: i64 = c.query_one(&format!("select count(*) from {diff} where nouveau"), &[]).await?.get(0);
    let modifiees: i64 = c.query_one(&format!("select count(*) from {diff} where not nouveau"), &[]).await?.get(0);
    let retirees: i64 = c
        .query_one(&format!("select count(*) from {table} t where not exists (select from {neuf} n where {})", egal("n", "t")), &[])
        .await?
        .get(0);
    // Beaucoup de changements (premier chargement, refonte du fichier) : écrire ligne à ligne dans une table indexée serait
    // très long. La nouvelle version est construite à côté, indexée d'un coup, puis échangée avec l'ancienne en un instant.
    let reconstruire = (ajoutees + modifiees + retirees) * 10 > avant.max(total) * 3;
    collecte::noter_travail(&*c, table, "écriture des lignes").await?;
    if reconstruire {
        let neuve = format!("{table}_neuve");
        let index: Vec<(String, String, bool)> = c
            .query(
                "select i.indexname::text, i.indexdef, x.indisprimary from pg_indexes i
                   join pg_class k on k.relname = i.indexname join pg_index x on x.indexrelid = k.oid
                  where i.schemaname = current_schema() and i.tablename = $1",
                &[&table],
            )
            .await?
            .iter()
            .map(|r| (r.get(0), r.get(1), r.get(2)))
            .collect();
        let dates_neuves = if suivi {
            format!(
                ", coalesce(t.ajoute_le, case when {mise_a_jour} and d.nouveau then current_date end),
                   case when {mise_a_jour} and d.nouveau = false then current_date else t.modifie_le end"
            )
        } else {
            String::new()
        };
        c.batch_execute(&format!(
            "set maintenance_work_mem = '512MB';
             drop table if exists {neuve};
             create table {neuve} (like {table} including defaults including generated including constraints including comments);
             insert into {neuve} ({cle}, {liste}{cols_dates})
               select {cle_n}, {n}{dates_neuves} from {neuf} n left join {table} t on {e1} left join {diff} d on {e2};",
            cle_n = cle.split(", ").map(|x| format!("n.{x}")).collect::<Vec<_>>().join(", "),
            n = de("n"),
            e1 = egal("t", "n"),
            e2 = egal("d", "n"),
        ))
        .await?;
        for (i, (nom, def, primaire)) in index.iter().enumerate() {
            collecte::noter_travail(&*c, table, &format!("index {} sur {}", i + 1, index.len())).await?;
            let def = def
                .replacen(&format!("INDEX {nom} ON "), &format!("INDEX {nom}_neuve ON "), 1)
                .replacen(&format!(".{table} USING"), &format!(".{neuve} USING"), 1);
            c.batch_execute(&def).await?;
            if *primaire {
                c.batch_execute(&format!("alter table {neuve} add constraint {nom}_neuve primary key using index {nom}_neuve"))
                    .await?;
            }
        }
        collecte::noter_travail(&*c, table, "mise en service").await?;
        c.batch_execute(&format!("analyze {neuve}; reset maintenance_work_mem")).await?;
        // Échange : un instant de verrou, le temps que finissent les lectures en cours.
        let tx = c.transaction().await?;
        let mut echange = format!("set local lock_timeout = '60s'; drop table {table}; alter table {neuve} rename to {table};");
        for (nom, _, _) in &index {
            echange += &format!(" alter index {nom}_neuve rename to {nom};");
        }
        tx.batch_execute(&echange).await?;
        noter_import(&tx, table, libelle, version, fichier, total, Some(ajoutees), Some(modifiees), Some(retirees)).await?;
        tx.commit().await?;
    } else {
        // Seules les lignes touchées sont écrites, verrouillées une à une : la lecture continue pendant ce temps.
        let tx = c.transaction().await?;
        tx.batch_execute(&format!(
            "delete from {table} t where not exists (select from {neuf} n where {e});
             insert into {table} ({cle}, {liste}{cols_dates}) select {cle}, {liste}{dates} from {diff}
             on conflict ({cle}) do update set {maj}{maj_dates}",
            e = egal("n", "t"),
        ))
        .await?;
        noter_import(&tx, table, libelle, version, fichier, total, Some(ajoutees), Some(modifiees), Some(retirees)).await?;
        tx.commit().await?;
    }
    c.batch_execute(&format!("drop table {neuf}; drop table {diff}")).await?;
    Ok(())
}

/// Version importée d'un référentiel et bilan de la mise à jour par différence.
#[allow(clippy::too_many_arguments)]
pub async fn noter_import(
    tx: &deadpool_postgres::Transaction<'_>, table: &str, libelle: &str, version: &Option<String>, fichier: &Option<String>,
    total: i64, ajoutees: Option<i64>, modifiees: Option<i64>, retirees: Option<i64>,
) -> Result<(), Erreur> {
    tx.execute(
        "insert into ref_import (source, libelle, version, fichier, lignes, ajoutees, modifiees, retirees)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (source) do update set libelle = excluded.libelle, version = excluded.version, fichier = excluded.fichier,
            lignes = excluded.lignes, ajoutees = excluded.ajoutees, modifiees = excluded.modifiees,
            retirees = excluded.retirees, importe_le = now()",
        &[&table, &libelle, version, fichier, &(total as i32), &ajoutees.map(|n| n as i32), &modifiees.map(|n| n as i32),
          &retirees.map(|n| n as i32)],
    )
    .await?;
    Ok(())
}

/// `GET /api/officiel` : chaque référentiel officiel importé, sa version et sa date.
#[utoipa::path(get, path = "/api/officiel", tag = "Référentiels officiels", responses((status = 200, body = Vec<Value>)))]
pub async fn imports(State(etat): State<Arc<Etat>>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one("select coalesce(json_agg(r order by r.source), '[]')::text from ref_import r", &[])
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `GET /api/officiel/carte` : carte des référentiels, qui utilise quoi. Les référentiels officiels et les catalogues des centrales, les
/// référentiels articles (avec, pour chaque source, le nombre de leurs produits qu'elle reconnaît), et les
/// établissements qui utilisent chaque référentiel articles.
#[utoipa::path(get, path = "/api/officiel/carte", tag = "Référentiels officiels", responses((status = 200, body = Value)))]
pub async fn carte(State(etat): State<Arc<Etat>>) -> Result<Response, Erreur> {
    let mut c = etat.pool.get().await?;
    let c = c.transaction().await?;
    // Page fermée, la requête continuerait en base : elle s'arrête d'elle-même.
    c.batch_execute("set local statement_timeout = '30s'").await?;
    let t: String = c
        .query_one(
            // EUDAMED (8 millions de lignes) : compter les dispositifs de chaque code-barres, pas `exists`. La base croit
            // en trouver des milliers ; avec `exists` elle relit la table en espérant tomber vite sur le premier, sans l'index.
            "with eudamed as materialized (
                select distinct b.reference_id from code_barre b
                 where b.actif and b.type in ('gtin', 'iud_id')
                   and (select count(*) from ref_eudamed e where e.cles @> array[cle_code('iud_id', b.valeur)]) > 0
             ),
             p as (
                select a.referentiel_id as rid,
                       exists(select 1 from ref_cip x where x.cip13 = r.cip13)
                         or exists(select 1 from ref_cip x where x.cip7 = r.cip7) as ref_cip,
                       exists(select 1 from ref_ucd x where x.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7))) as ref_ucd,
                       exists(select 1 from ref_lpp x where x.code = r.lpp) as ref_lpp,
                       exists(select 1 from ref_atc x where x.code = a.code_atc) as ref_atc,
                       exists(select 1 from ref_generique x where x.cis = r.cis) as ref_generique,
                       exists(select 1 from ref_composition x where x.cis = r.cis) as ref_composition,
                       exists(select 1 from ref_cpd x where x.cis = r.cis) as ref_cpd,
                       (disponibilite_bdpm(r.cis, r.cip13)).cis is not null as ref_disponibilite,
                       exists(select 1 from ref_avis_has x where x.cis = r.cis) as ref_avis_has,
                       exists(select 1 from ref_mitm x where x.cis = r.cis) as ref_mitm,
                       exists(select 1 from ref_indication x where x.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7))) as ref_indication,
                       exists(select 1 from ref_acces_derogatoire x where x.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7))) as ref_acces_derogatoire,
                       exists(select 1 from ref_couteux_had x where x.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7))) as ref_couteux_had,
                       exists(select 1 from eudamed x where x.reference_id = r.id) as ref_eudamed
                  from reference r join article a on a.id = r.article_id
                 where r.actif and a.actif
             ),
             liens as (
                select p.rid, v.source, count(*) as n
                  from p, lateral (values ('ref_cip', p.ref_cip), ('ref_ucd', p.ref_ucd), ('ref_lpp', p.ref_lpp),
                        ('ref_atc', p.ref_atc), ('ref_generique', p.ref_generique), ('ref_composition', p.ref_composition),
                        ('ref_cpd', p.ref_cpd), ('ref_disponibilite', p.ref_disponibilite), ('ref_avis_has', p.ref_avis_has),
                        ('ref_mitm', p.ref_mitm), ('ref_eudamed', p.ref_eudamed), ('ref_indication', p.ref_indication),
                        ('ref_acces_derogatoire', p.ref_acces_derogatoire), ('ref_couteux_had', p.ref_couteux_had)) v(source, reconnu)
                 where v.reconnu group by 1, 2
                union all
                select a.referentiel_id, 'centrale:' || x.source_id, count(*)
                  from article_code_externe x join article a on a.id = x.article_id
                 where a.actif group by 1, 2
             )
             select json_build_object(
                'officiels', (select coalesce(json_agg(i order by i.source), '[]') from ref_import i),
                'centrales', (select coalesce(json_agg(json_build_object('id', s.id, 'code', s.code, 'libelle', s.libelle,
                                    'type', s.type, 'actif', s.actif,
                                    'lignes', (select count(*) from catalogue_produit x where x.source_id = s.id),
                                    'importe_le', (select max(x.importe_le) from catalogue_produit x where x.source_id = s.id))
                                  order by s.libelle), '[]') from source_externe s),
                'referentiels', (select coalesce(json_agg(json_build_object('id', f.id, 'code', f.code, 'libelle', f.libelle,
                                    'actif', f.actif,
                                    'articles', (select count(*) from article a where a.referentiel_id = f.id and a.actif),
                                    'produits', (select count(*) from p where p.rid = f.id),
                                    'sans_officiel', (select count(*) from p where p.rid = f.id
                                                       and not (p.ref_cip or p.ref_ucd or p.ref_lpp or p.ref_eudamed)))
                                  order by f.code), '[]') from referentiel f),
                'liens', (select coalesce(json_agg(json_build_object('referentiel_id', l.rid, 'source', l.source, 'n', l.n)), '[]')
                            from liens l),
                'etablissements', (select coalesce(json_agg(json_build_object('id', e.id, 'code', e.code,
                                    'nom', coalesce(e.nom_usuel, e.raison_sociale), 'actif', e.actif,
                                    'utilise', (select coalesce(json_agg(json_build_object('referentiel_id', er.referentiel_id,
                                                  'nature', er.nature) order by er.nature), '[]')
                                                  from etablissement_referentiel er where er.etablissement_id = e.id))
                                  order by e.code), '[]') from etablissement e)
             )::text",
            &[],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `GET /api/officiel/article/{id}` : la classe ATC de l'article et ses niveaux ; d'après la BDPM, pour ses produits
/// actifs : ruptures et tensions en cours, classement (listes, stupéfiants), intérêt thérapeutique majeur.
#[utoipa::path(
    get, path = "/api/officiel/article/{id}", tag = "Référentiels officiels", params(("id" = i64, Path)),
    responses((status = 200, body = Value)),
)]
pub async fn article(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            "select json_build_object(
                'atc', (select json_agg(r order by r.niveau) from ref_atc r
                         where a.code_atc is not null and a.code_atc like r.code || '%'),
                'disponibilites', (select json_agg(json_build_object('reference_id', r.id, 'code', r.code, 'cip13', r.cip13,
                                       'statut', d.statut, 'libelle', d.libelle, 'debut', d.debut, 'mise_a_jour', d.mise_a_jour,
                                       'lien', d.lien) order by d.statut, r.code)
                                     from reference r cross join lateral disponibilite_bdpm(r.cis, r.cip13) d
                                    where r.article_id = a.id and r.actif and d.cis is not null),
                'listes', (select json_agg(distinct liste_bdpm(r.cis)) from reference r
                            where r.article_id = a.id and r.actif and liste_bdpm(r.cis) is not null),
                'mitm', exists (select from reference r join ref_mitm m on m.cis = r.cis where r.article_id = a.id and r.actif),
                'imports', (select json_object_agg(source, json_build_object('version', version, 'le', importe_le)) from ref_import)
             )::text
             from article a where a.id = $1",
            &[&id],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `GET /api/officiel/reference/{id}` : ce que disent les référentiels officiels des codes d'une référence
/// (ligne LPP et son chapitre, UCD, présentation CIP, groupe générique ; et pour la spécialité : conditions de
/// prescription et de délivrance, classement qui s'en déduit, disponibilité en cours, derniers SMR et ASMR, MITM).
#[utoipa::path(
    get, path = "/api/officiel/reference/{id}", tag = "Référentiels officiels", params(("id" = i64, Path)),
    responses((status = 200, body = Value)),
)]
pub async fn reference(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            "select json_build_object(
                'lpp', (select json_build_object('ligne', to_json(l),
                            'arbo', (select json_agg(x order by x.niveau) from ref_lpp_arbo x
                                      where l.chemin = x.chemin or l.chemin like x.chemin || '.%'))
                          from ref_lpp l where l.code = a.lpp),
                'ucd', (select to_jsonb(u) || jsonb_build_object('en_sus_smr', en_sus_smr(u.ucd7)) from ref_ucd u where u.ucd7 = a.ucd7 or u.ucd13 = a.ucd13 limit 1),
                'cip', (select to_json(p) from ref_cip p where p.cip13 = a.cip13 or p.cip7 = a.cip7 limit 1),
                'generique', (select json_build_object('groupe', g.groupe, 'libelle', g.libelle, 'type', g.type)
                                from ref_generique g where g.cis = a.cis order by g.type limit 1),
                'cpd', (select json_agg(x.condition order by x.condition) from ref_cpd x where x.cis = a.cis),
                'liste', liste_bdpm(a.cis),
                'prescription', prescription_bdpm(a.cis),
                'disponibilite', (select to_json(d) from disponibilite_bdpm(a.cis, a.cip13) d where d.cis is not null),
                'avis', (select json_agg(v order by v.avis desc) from (
                            select distinct on (h.avis) h.* from ref_avis_has h where h.cis = a.cis
                             order by h.avis, h.date_avis desc nulls last) v),
                'mitm', (select to_json(m) from ref_mitm m where m.cis = a.cis),
                -- Dispositif d'EUDAMED désigné par un code-barres de la référence (IUD-ID, GTIN d'un conditionnement).
                'eudamed', (select to_jsonb(e) - 'cles' - 'recherche' || jsonb_build_object('code', b.valeur)
                              from code_barre b join ref_eudamed e on e.cles @> array[cle_code('iud_id', b.valeur)]
                             where b.reference_id = a.id and b.actif and b.type in ('gtin', 'iud_id')
                             order by b.type = 'iud_id' desc, b.conditionnement_id nulls first limit 1),
                'imports', (select json_object_agg(source, json_build_object('version', version, 'le', importe_le)) from ref_import)
             )::text
             from reference a where a.id = $1",
            &[&id],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// Filtre des dispositifs d'EUDAMED (8 millions de lignes) sur les mots cherchés : une condition `like` par mot, la seule
/// forme que l'index trigramme sait servir (un `not exists` sur la liste des mots relit toute la table : 19 s). Les motifs
/// sont les paramètres $2, $3… L'index demande trois lettres ou chiffres de suite : sans un tel mot (« ch 12 »), pas de
/// recherche par mots, il reste l'IUD-ID et la référence exacts.
fn filtre_eudamed(mots: &[String]) -> (String, Vec<String>) {
    if !mots.iter().any(|m| m.split(|c: char| !c.is_alphanumeric()).any(|x| x.chars().count() >= 3)) {
        return (String::new(), Vec::new());
    }
    let motifs: Vec<String> =
        mots.iter().map(|m| format!("%{}%", m.replace('\\', r"\\").replace('%', r"\%").replace('_', r"\_"))).collect();
    let conditions: Vec<String> = (2..motifs.len() + 2).map(|n| format!("r.recherche like ${n}")).collect();
    (format!("or ({})", conditions.join(" and ")), motifs)
}

/// `GET /api/officiel/recherche?type=cip|ucd|lpp|atc|eudamed&q=…` : 25 lignes du référentiel dont le code
/// commence par la recherche ou dont le libellé la contient.
#[utoipa::path(
    get, path = "/api/officiel/recherche", tag = "Référentiels officiels",
    params(("type" = String, Query), ("q" = Option<String>, Query), ("limite" = Option<i64>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn rechercher(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let q = params.texte("q").unwrap_or_default();
    let sql = match params.brut("type") {
        Some("cip") => "select to_json(r) as j from ref_cip r, mots
                         where r.cip13 like $1 || '%' or r.cip7 like $1 || '%'
                            or not exists (select 1 from unnest(mots.a) m where position(m in r.recherche) = 0)
                         order by r.etat nulls last, r.specialite limit 25",
        Some("ucd") => "select (to_jsonb(r) || jsonb_build_object('en_sus_smr', en_sus_smr(r.ucd7)))::json as j from ref_ucd r, mots
                         where r.ucd7 like $1 || '%' or r.ucd13 like $1 || '%'
                            or not exists (select 1 from unnest(mots.a) m where position(m in r.recherche) = 0)
                         order by r.radie_le nulls first, r.libelle limit 25",
        Some("lpp") => "select json_build_object('code', r.code, 'libelle', r.libelle, 'tarif', r.tarif, 'date_fin', r.date_fin,
                                'en_sus', r.en_sus, 'chapitre', (select x.libelle from ref_lpp_arbo x where x.chemin = r.chemin)) as j
                          from ref_lpp r, mots
                         where r.code like $1 || '%'
                            or not exists (select 1 from unnest(mots.a) m where position(m in r.recherche) = 0)
                         order by contient_mots(r.libelle, $1) desc, r.date_fin nulls first, r.en_sus desc, r.libelle limit 25",
        // Dispositifs : IUD-ID (de tout niveau) ou référence du fabricant exacts, sinon les mots du nom, du modèle, du
        // fabricant. Ceux qui sont sur le marché de l'Union d'abord. Mis en forme après le tri : un mot courant trouve
        // des centaines de milliers de dispositifs.
        Some("eudamed") => "select to_jsonb(e) - 'cles' - 'recherche' as j from (select r.* from ref_eudamed r
                             where r.cles @> array[cle_code('iud_id', $1)]
                                or lower(r.reference_fabricant) = lower($1)
                                {mots}
                             order by r.cles @> array[cle_code('iud_id', $1)] desc, lower(r.reference_fabricant) = lower($1) desc,
                                      r.sur_le_marche desc, r.nom_commercial, r.reference_fabricant limit 25) e",
        Some("atc") => "select to_json(r) as j from ref_atc r
                         where r.code ilike $1 || '%' or contient_mots(r.libelle, $1)
                         order by r.code limit 25",
        _ => return Err(Erreur::invalide("Type de référentiel : cip, ucd, lpp, atc ou eudamed")),
    };
    // 25 propositions par défaut (listes de choix) ; jusqu'à 500 pour les outils.
    let limite: i64 = params.entier("limite").unwrap_or(25).clamp(1, 500);
    let mut sql = sql.replace("limit 25", &format!("limit {limite}"));
    let mut c = etat.pool.get().await?;
    let c = c.transaction().await?;
    let mut motifs = Vec::new();
    if params.brut("type").is_some_and(|t| t == "eudamed") {
        // Un mot courant (« set ») désigne trop de pages pour la mémoire par défaut : l'index serait délaissé (7 s au lieu de 1).
        c.batch_execute("set local work_mem = '32MB'").await?;
        let mots: Vec<String> = c
            .query_one(
                r"select coalesce(array_agg(distinct m), '{}') from regexp_split_to_table(sans_accent($1), '[\s,;]+') m where m <> ''",
                &[&q],
            )
            .await?
            .get(0);
        let (filtre, m) = filtre_eudamed(&mots);
        sql = sql.replace("{mots}", &filtre);
        motifs = m;
    }
    let mut valeurs: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = vec![&q];
    valeurs.extend(motifs.iter().map(|m| m as &(dyn tokio_postgres::types::ToSql + Sync)));
    let t: String = c
        // Les mots cherchés, normalisés une seule fois (pas à chaque ligne du référentiel).
        .query_one(
            &format!(
                r"with mots as (select coalesce(array_agg(m), '{{}}') as a
                                 from regexp_split_to_table(sans_accent($1), '[\s,;]+') m where m <> '')
                 select coalesce(json_agg(j), '[]')::text from ({sql}) x"
            ),
            &valeurs,
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `GET /api/codes/trouver?code=…[&magasin_id=…]` : articles qui portent ce code (GTIN, EAN, CIP,
/// UCD, IUD-ID, code-barres), limités à ceux qu'utilise le magasin s'il est donné.
#[utoipa::path(
    get, path = "/api/codes/trouver", tag = "Codes", params(("code" = String, Query), ("magasin_id" = Option<i64>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn trouver(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let code = params.texte("code").ok_or_else(|| Erreur::invalide("Code à rechercher"))?;
    let magasin: Option<i64> = params.entier("magasin_id");
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            "select coalesce(json_agg(distinct jsonb_build_object(
                    'id', a.id, 'code', a.code, 'designation', a.designation, 'nature', a.nature,
                    'referentiel', (select coalesce(r.abrege, r.code) from referentiel r where r.id = a.referentiel_id),
                    'conditionnement', (select jsonb_build_object('id', k.id, 'libelle', k.libelle, 'quantite', k.quantite)
                                         from code_barre b join conditionnement k on k.id = b.conditionnement_id
                                        where b.article_id = a.id and b.actif
                                          and cle_code(b.type, b.valeur) in (cle_code('gtin', $1), cle_code('autre', $1)) limit 1),
                    'quantite', coalesce((select k.quantite from code_barre b join conditionnement k on k.id = b.conditionnement_id
                                          where b.article_id = a.id and b.actif
                                            and cle_code(b.type, b.valeur) in (cle_code('gtin', $1), cle_code('autre', $1)) limit 1), 1),
                    'reference_id', ac.reference_id,
                    'reference', (select r.code || coalesce(' – ' || r.laboratoire, '') from reference r where r.id = ac.reference_id),
                    'etiquette', a.code || ' – ' || a.designation)), '[]')::text
               from article_code ac join article a on a.id = ac.article_id
              where ac.cle in (cle_code('gtin', $1), cle_code('ucd7', $1), cle_code('ucd13', $1), cle_code('cip7', $1),
                               cle_code('autre', $1))
                and a.actif
                and ($2::bigint is null or article_utilisable_magasin(a.id, $2))",
            &[&code, &magasin],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `GET /api/codes_unifies[?q=…]` : les codes portés par des articles de plusieurs référentiels
/// (ou, avec une recherche, ceux dont le code ou l'article correspond), avec chaque article, son
/// référentiel, son stock et ce qu'en dit le référentiel officiel.
#[utoipa::path(
    get, path = "/api/codes_unifies", tag = "Codes", params(("q" = Option<String>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn unifies(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let q = params.texte("q");
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            "with partages as (
                select cle from article_code group by cle having count(distinct referentiel_id) > 1
            ),
            choisis as (
                select distinct ac.cle from article_code ac join article a on a.id = ac.article_id
                 where case when $1::text is null then ac.cle in (select cle from partages)
                            else ac.code ilike $1 || '%' or sans_accent(a.designation) like '%' || sans_accent($1) || '%' or a.code ilike $1 || '%' end
                 limit 400
            )
            select coalesce(json_agg(json_build_object(
                    'cle', ac.cle, 'type', ac.type, 'code', ac.code, 'article_id', a.id, 'article', a.code,
                    'designation', a.designation, 'nature', a.nature, 'actif', a.actif,
                    'referentiel', (select coalesce(r.abrege, r.code) || ' – ' || r.libelle from referentiel r where r.id = a.referentiel_id),
                    'stock', (select coalesce(sum(s.quantite), 0) from stock s where s.article_id = a.id),
                    'officiel', case
                        when ac.type in ('ucd7', 'ucd13') then (select u.libelle from ref_ucd u where u.ucd7 = substr(ac.cle, 5))
                        when ac.type in ('gtin', 'cip13') then (select coalesce(p.specialite || ' – ', '') || coalesce(p.presentation, '')
                                                                  from ref_cip p where p.cip13 = right(ac.cle, 13) and ac.cle like 'GTIN:0%')
                        when ac.type = 'cip7' then (select coalesce(p.specialite || ' – ', '') || coalesce(p.presentation, '')
                                                      from ref_cip p where p.cip7 = ac.code limit 1)
                    end)
                    order by ac.cle, a.referentiel_id), '[]')::text
              from article_code ac join article a on a.id = ac.article_id
             where ac.cle in (select cle from choisis)",
            &[&q],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `GET /api/officiel/societes[?q=…][&limite=…]` : sociétés nommées par les référentiels officiels,
/// titulaires d'AMM (présentations CIP de la BDPM) et fabricants de la LPP (nom en fin de libellé,
/// quand le début est exactement le libellé d'un code générique), regroupées par nom normalisé, avec
/// leur poids (présentations commercialisées, codes LPP, dont en sus) et la fiche fournisseur qui
/// porte déjà ce nom, s'il y en a une.
#[utoipa::path(
    get, path = "/api/officiel/societes", tag = "Référentiels officiels",
    params(("q" = Option<String>, Query), ("limite" = Option<i64>, Query)), responses((status = 200, body = Vec<Value>)),
)]
pub async fn societes(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let q = params.texte("q");
    let limite: i64 = params.entier("limite").unwrap_or(300).clamp(1, 3000);
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            r"with lpp as (
                select btrim(regexp_replace(l.libelle, '^.*,', '')) as nom, l.en_sus, l.libelle, split_part(l.chemin, '.', 1) as titre
                  from ref_lpp l
                 where l.libelle like '%,%'
                   and exists (select 1 from ref_lpp g where g.libelle = regexp_replace(l.libelle, ',[^,]*$', ''))
            ),
            tout as (
                select btrim(titulaire) as nom, 'cip' as source,
                       (commercialise ilike 'D%claration de commercialisation')::int as actif, 0 as sus,
                       coalesce(specialite, presentation) as exemple, null::text as titre
                  from ref_cip where btrim(coalesce(titulaire, '')) <> ''
                union all
                select nom, 'lpp', 0, en_sus::int, libelle, nullif(titre, '') from lpp where length(nom) >= 2
            ),
            g as (
                select upper(regexp_replace(sans_accent(nom), '[^a-z0-9]', '', 'g')) as cle,
                       mode() within group (order by nom) as nom,
                       array_agg(distinct source) as sources,
                       count(*) filter (where source = 'cip') as presentations,
                       sum(actif) as commercialisees,
                       count(*) filter (where source = 'lpp') as codes_lpp,
                       sum(sus) as en_sus,
                       coalesce(array_agg(distinct titre) filter (where titre is not null), '{}') as titres_lpp,
                       (array_agg(exemple order by actif desc, sus desc))[1:2] as exemples
                  from tout group by 1
            )
            select coalesce(json_agg(x), '[]')::text from (
                select g.*, (select f.id from fournisseur f
                              where upper(regexp_replace(sans_accent(f.raison_sociale), '[^a-z0-9]', '', 'g')) = g.cle
                              limit 1) as fournisseur_id
                  from g
                 where g.cle <> '' and ($1::text is null or sans_accent(g.nom) like '%' || sans_accent($1) || '%')
                 order by g.en_sus desc, g.commercialisees desc, g.codes_lpp desc, g.nom
                 limit $2
            ) x",
            &[&q, &limite],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

/// `GET /api/officiel/equivalents?article_id=…` ou `?cip13=…` : présentations de la BDPM interchangeables avec les
/// références de l'article (ou avec ce CIP) : même spécialité (autre boîte), même groupe du répertoire des génériques,
/// ou mêmes substances, dosages et forme. Les présentations déjà références d'un article du même référentiel sont
/// signalées ; l'unité de la boîte est comparée à l'unité de stock de l'article.
#[utoipa::path(
    get, path = "/api/officiel/equivalents", tag = "Référentiels officiels",
    params(("article_id" = Option<i64>, Query), ("cip13" = Option<String>, Query), ("limite" = Option<i64>, Query)),
    responses((status = 200, body = Vec<Value>)),
)]
pub async fn equivalents(
    State(etat): State<Arc<Etat>>,
    params: Params,
) -> Result<Response, Erreur> {
    let article: Option<i64> = params.entier("article_id");
    let cip = params.texte("cip13");
    if article.is_none() && cip.is_none() {
        return Err(Erreur::invalide("article_id ou cip13 attendu"));
    }
    let limite: i64 = params.entier("limite").unwrap_or(60).clamp(1, 300);
    let c = etat.pool.get().await?;
    let t: String = c
        .query_one(
            "with base as (
                select distinct p.cis from ref_cip p
                 where p.cis is not null
                   and (p.cip13 = $2 or p.cip13 in (select r.cip13 from reference r where r.article_id = $1 and r.actif))
            ),
            proches as (
                select x.cis, min(case e.niveau when 'specialite' then 1 when 'groupe' then 2 else 3 end) as rang,
                       (array_agg(e.niveau order by case e.niveau when 'specialite' then 1 when 'groupe' then 2 else 3 end))[1] as niveau
                  from (select distinct g2.cis from ref_generique g1 join ref_generique g2 on g2.groupe = g1.groupe
                         where g1.cis in (select cis from base)
                        union
                        select b.cis from base b
                        union
                        select c2.cis from ref_composition c1 join ref_composition c2 on c2.code_substance = c1.code_substance
                         where c1.cis in (select cis from base)) x
                 cross join base b
                 cross join lateral (select equivalence_cis(b.cis, x.cis) as niveau) e
                 where e.niveau is not null
                 group by x.cis
            )
            select coalesce(json_agg(j order by (j ->> 'rang')::int, j ->> 'commercialise' desc, j ->> 'specialite', j ->> 'cip13'), '[]')::text from (
                select json_build_object(
                    'cip13', p.cip13, 'cip7', p.cip7, 'cis', p.cis, 'ucd7', p.ucd7, 'specialite', p.specialite,
                    'presentation', p.presentation, 'titulaire', p.titulaire, 'forme', p.forme,
                    'commercialise', p.commercialise ilike 'D_claration de commercialisation%', 'etat', p.commercialise,
                    'niveau', q.niveau, 'rang', q.rang,
                    'groupe', (select g.libelle from ref_generique g where g.cis = p.cis order by g.type limit 1),
                    'princeps', exists (select 1 from ref_generique g where g.cis = p.cis and g.type = 0),
                    'unite', (presentation_unites(p.presentation)).unite,
                    'quantite', (presentation_unites(p.presentation)).quantite,
                    'meme_unite', $1::bigint is null or (select unite_normalisee((presentation_unites(p.presentation)).unite)
                                                              = unite_normalisee(a.unite_stock) from article a where a.id = $1),
                    'reference', (select json_build_object('id', r.id, 'code', r.code, 'article_id', r.article_id, 'article', a.code,
                                                           'ici', r.article_id = $1)
                                    from reference r join article a on a.id = r.article_id
                                   where r.cip13 = p.cip13
                                     and ($1::bigint is null or a.referentiel_id = (select referentiel_id from article where id = $1))
                                   order by r.article_id = $1 desc limit 1)) as j
                  from proches q join ref_cip p on p.cis = q.cis
                 where p.cip13 is not null and p.cip13 is distinct from $2
                 order by q.rang, p.commercialise ilike 'D_claration de commercialisation%' desc, p.specialite
                 limit $3) x",
            &[&article, &cip, &limite],
        )
        .await?
        .get(0);
    Ok(reponse::json(t))
}

#[cfg(test)]
mod tests {
    use super::filtre_eudamed;

    fn filtre(q: &str) -> (String, Vec<String>) {
        filtre_eudamed(&q.split(' ').map(String::from).collect::<Vec<_>>())
    }

    #[test]
    fn eudamed_une_condition_par_mot() {
        let (sql, motifs) = filtre("sonde ch");
        assert_eq!(sql, "or (r.recherche like $2 and r.recherche like $3)");
        assert_eq!(motifs, ["%sonde%", "%ch%"]);
        assert_eq!(filtre("100% a_b").1, [r"%100\%%", r"%a\_b%"], "signes de « like » pris à la lettre");
    }

    #[test]
    fn eudamed_mots_trop_courts_pour_l_index() {
        for q in ["ch 12", "a-b", ""] {
            assert_eq!(filtre(q), (String::new(), vec![]), "{q}");
        }
    }
}
