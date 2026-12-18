//! Assistants de création d'après les référentiels : on cherche un produit dans la BDPM, EUDAMED ou la LPP, on
//! relit ce qu'ils en disent, et l'article naît en une fois avec ses produits et ses codes-barres.
//!
//! Rien n'est inventé : seuls les champs que donne un référentiel sont proposés, chacun avec sa source. Les règles
//! (codes attribués, unité de la présentation, boîte de la BDPM, produits équivalents, doublons de codes) restent
//! celles des triggers : l'assistant ne fait qu'écrire ce que l'on aurait saisi fiche par fiche.

use std::sync::Arc;

use axum::extract::State;
use axum::response::Response;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use utoipa::ToSchema;

use crate::crud::nettoyer;
use crate::socle::{reponse, Contexte, entier, Erreur, Params, Saisie};
use crate::{schema, Etat};

/// Mots cherchés, normalisés une seule fois (comme la recherche des référentiels).
const MOTS: &str = r"mots as (select coalesce(array_agg(m), '{}') as a from regexp_split_to_table(sans_accent($1), '[\s,;]+') m where m <> '')";

// ------------------------------------------------------------------ Médicaments

/// `GET /api/assistant/medicaments?q=…[&referentiel_id=…]` : spécialités de la BDPM (une ligne par CIS) dont le nom,
/// le titulaire, la DCI de l'UCD ou un code (CIP 7 ou 13, UCD 7 ou 13) correspond ; avec leurs présentations
/// commercialisées et les articles du référentiel qui en portent déjà une.
#[utoipa::path(
    get, path = "/api/assistant/medicaments", tag = "Assistants",
    params(("q" = String, Query), ("referentiel_id" = Option<i64>, Query)), responses((status = 200, body = Vec<Value>)),
)]
pub async fn medicaments(State(etat): State<Arc<Etat>>, params: Params) -> Result<Response, Erreur> {
    let q = params.texte("q").unwrap_or_default();
    if q.chars().count() < 2 {
        return Ok(reponse::json("[]"));
    }
    let referentiel = params.entier("referentiel_id");
    let sql = format!(
        r"with {MOTS},
        -- Les UCD sont cherchées une seule fois, pas à chaque présentation (118 000 dans le référentiel complet)
        ucd_trouvees as materialized (
            select u.ucd7 from ref_ucd u, mots
             where cardinality(mots.a) > 0 and not exists (select 1 from unnest(mots.a) m where position(m in u.recherche) = 0)
        ),
        trouves as (
            select p.* from ref_cip p, mots
             where p.cip13 = $1 or p.cip7 = $1 or p.ucd7 = $1 or ($1 ~ '^34008[0-9]{{8}}$' and p.ucd7 = substr($1, 6, 7))
                or ($1 ~ '^[0-9]{{4,}}$' and (p.cip13 like $1 || '%' or p.cip7 like $1 || '%'))
                or (cardinality(mots.a) > 0 and $1 !~ '^[0-9]+$'
                    and (not exists (select 1 from unnest(mots.a) m where position(m in p.recherche) = 0)
                         or p.ucd7 in (select ucd7 from ucd_trouvees)))
        ),
        g as (
            select coalesce(t.cis, 'CIP' || t.cip13) as cle, t.cis,
                   mode() within group (order by t.specialite) as specialite,
                   mode() within group (order by t.titulaire) as titulaire,
                   mode() within group (order by t.forme) as forme,
                   count(*) as presentations,
                   count(*) filter (where t.commercialise ilike 'D_claration de commercialisation%') as commercialisees,
                   min(t.cip13) as cip13
              from trouves t group by 1, 2
        )
        select coalesce(json_agg(x order by x.commercialisees > 0 desc, x.specialite), '[]')::text from (
            select g.*,
                   (select json_agg(distinct jsonb_build_object('id', a.id, 'code', a.code, 'designation', a.designation, 'referentiel_id', a.referentiel_id))
                      from reference r join article a on a.id = r.article_id
                     where r.actif and (r.cis = g.cis or r.cip13 = g.cip13)
                       and ($2::bigint is null or a.referentiel_id = $2)) as articles
              from g order by g.commercialisees > 0 desc, g.specialite limit 40) x"
    );
    let c = etat.pool.get().await?;
    let t: String = c.query_one(&sql, &[&q, &referentiel]).await?.get(0);
    Ok(reponse::json(t))
}

/// Majuscule à l'initiale seulement : « PARACÉTAMOL » → « Paracétamol ».
fn initiale(s: &str) -> String {
    let s = s.trim().to_lowercase();
    let mut c = s.chars();
    match c.next() {
        Some(p) => p.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

/// Nombres sans zéros inutiles, comme on les écrit : « 500,00 mg » → « 500 mg », « 0,50 g » → « 0,5 g ».
fn dosage_propre(d: &str) -> String {
    d.split(' ')
        .map(|m| match m.split_once(',') {
            Some((e, f)) if !e.is_empty() && e.chars().all(|c| c.is_ascii_digit()) && !f.is_empty() && f.chars().all(|c| c.is_ascii_digit()) => {
                let f = f.trim_end_matches('0');
                if f.is_empty() { e.to_string() } else { format!("{e},{f}") }
            }
            _ => m.to_string(),
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Substances d'une spécialité, d'après sa composition : pour chaque substance, la fraction thérapeutique si la BDPM en
/// donne une (« morphine » plutôt que « sulfate de morphine »), sinon la substance active. Rend (nom, dosage).
fn substances(compo: &[Value]) -> Vec<(String, Option<String>)> {
    let mut liaisons: Vec<i64> = Vec::new();
    for c in compo {
        let l = c["liaison"].as_i64().unwrap_or(0);
        if !liaisons.contains(&l) {
            liaisons.push(l);
        }
    }
    let mut out = Vec::new();
    for l in liaisons {
        let du_lien: Vec<&Value> = compo.iter().filter(|c| c["liaison"].as_i64().unwrap_or(0) == l).collect();
        let Some(c) = du_lien.iter().find(|c| c["nature"] == "FT").or_else(|| du_lien.first()) else { continue };
        let nom = initiale(c["substance"].as_str().unwrap_or(""));
        if nom.is_empty() || out.iter().any(|(n, _): &(String, Option<String>)| *n == nom) {
            continue;
        }
        // Dosage rapporté au volume ou au poids que donne la BDPM : « pour 1 ml » → « 25 mg/ml », « pour 100 ml » →
        // « 1000 mg/100 ml » (sans lui, une ampoule de 10 ml passerait pour en contenir 1000 mg).
        let dosage = c["dosage"].as_str().map(|d| dosage_propre(d.trim())).filter(|d| !d.is_empty()).map(|d| {
            let r = c["reference_dosage"].as_str().unwrap_or("").trim().to_lowercase();
            let mut mots = r.split_whitespace();
            match (mots.next(), mots.next()) {
                (Some(n), Some(u)) if !d.contains('/') && matches!(u, "ml" | "l" | "g") && n.starts_with(|c: char| c.is_ascii_digit()) => {
                    if n == "1" { format!("{d}/{u}") } else { format!("{d}/{n} {u}") }
                }
                _ => d,
            }
        });
        out.push((nom, dosage));
    }
    out
}

/// Désignation complétée par le récipient et sa contenance : « …, flacon de 4 ml », pour distinguer les articles d'une
/// même spécialité. Inchangée si la contenance y est déjà (« 50 mg poudre… » en flacon de 50 mg) ; le volume d'un dosage
/// (« 1000 mg/100 ml ») ne dit pas celui du récipient.
fn avec_contenance(designation: &str, recipient: Option<&str>) -> String {
    let Some((r, (_, contenance))) = recipient.and_then(|r| r.split_once(" de ").map(|x| (r, x))) else {
        return designation.to_string();
    };
    let d = designation.to_lowercase();
    // « 4 ml » ne se lit ni dans « 0,4 ml » ni dans « 14 ml ».
    let deja = d.match_indices(contenance).any(|(i, _)| !d[..i].ends_with(|c: char| c.is_ascii_digit() || matches!(c, ',' | '.' | '/')));
    if deja { designation.to_string() } else { format!("{designation}, {r}") }
}

/// Proposition d'article pour une spécialité : désignation (DCI, dosage, forme), DCI, dosage, forme, voie, ATC (de
/// l'UCD, sinon de la liste des MITM), classement (d'après les conditions de délivrance) ; `sources` dit d'où vient
/// chaque champ. Un champ qu'aucun référentiel ne donne n'est pas proposé.
fn proposer_medicament(cip: &Value, compo: &[Value], ucd: &Value, bdpm: &Value) -> (Map<String, Value>, Map<String, Value>) {
    let mut a = Map::new();
    let mut s = Map::new();
    let mut poser = |col: &str, v: Option<String>, source: &str| {
        if let Some(v) = v.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
            a.insert(col.into(), json!(v));
            s.insert(col.into(), json!(source));
        }
    };
    let subst = substances(compo);
    let noms: Vec<&str> = subst.iter().map(|(n, _)| n.as_str()).collect();
    let dosages: Vec<&str> = subst.iter().filter_map(|(_, d)| d.as_deref()).collect();
    let dci_ucd = ucd["dci"].as_str().map(initiale).filter(|d| !d.is_empty());
    let dci = dci_ucd.clone().or_else(|| (!noms.is_empty()).then(|| noms.join(" + ")));
    let dosage = (!dosages.is_empty() && dosages.len() == subst.len()).then(|| dosages.join(" / "));
    let forme = cip["forme"].as_str().map(|f| f.trim().to_lowercase());
    let designation = match (&dci, &dosage) {
        (Some(d), _) if !subst.is_empty() || dci_ucd.is_some() => {
            Some([Some(d.clone()), dosage.clone(), forme.clone()].into_iter().flatten().collect::<Vec<_>>().join(" "))
        }
        _ => None,
    };
    match designation {
        Some(d) => poser("designation", Some(d), "BDPM (substances, dosage, forme)"),
        None => poser("designation", cip["specialite"].as_str().map(String::from), "BDPM (spécialité)"),
    }
    poser("dci", dci, if dci_ucd.is_some() { "UCD" } else { "BDPM (composition)" });
    poser("dosage", dosage, "BDPM (composition)");
    poser("forme", forme, "BDPM");
    poser("voie_administration", cip["voies"].as_str().map(|v| v.split(';').map(str::trim).collect::<Vec<_>>().join(", ")), "BDPM");
    match ucd["code_atc"].as_str().filter(|c| !c.trim().is_empty()) {
        Some(atc) => poser("code_atc", Some(atc.to_string()), "UCD"),
        None => poser("code_atc", bdpm["mitm_atc"].as_str().map(String::from), "BDPM (MITM)"),
    }
    poser("liste", bdpm["liste"].as_str().map(String::from), "BDPM (conditions de délivrance)");
    poser("prescription_restreinte", bdpm["prescription"].as_str().map(String::from), "BDPM (conditions de délivrance)");
    (a, s)
}

/// `GET /api/assistant/medicament?cis=…|cip13=…[&referentiel_id=…]` : une spécialité de la BDPM, ses présentations (et
/// l'article qui porte déjà chacune), sa composition, l'UCD, et la proposition d'article ; les articles du référentiel
/// qui ont déjà un produit de la même spécialité, du même groupe générique ou de même composition (`apparentes`).
#[utoipa::path(
    get, path = "/api/assistant/medicament", tag = "Assistants",
    params(("cis" = Option<String>, Query), ("cip13" = Option<String>, Query), ("referentiel_id" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn medicament(State(etat): State<Arc<Etat>>, params: Params) -> Result<Response, Erreur> {
    let referentiel = params.entier("referentiel_id");
    let c = etat.pool.get().await?;
    let mut cis = params.texte("cis");
    let cip13 = params.texte("cip13");
    if cis.is_none() {
        let Some(cip) = &cip13 else {
            return Err(Erreur::invalide("cis ou cip13 attendu"));
        };
        cis = c.query_opt("select cis from ref_cip where cip13 = $1 or cip7 = $1", &[cip]).await?.and_then(|r| r.get(0));
    }
    let t: String = c
        .query_one(
            r"select json_build_object(
                'presentations', (select coalesce(json_agg(json_build_object(
                    'cip13', p.cip13, 'cip7', p.cip7, 'ucd7', p.ucd7, 'specialite', p.specialite, 'presentation', p.presentation,
                    'titulaire', p.titulaire, 'forme', p.forme, 'voies', p.voies, 'etat', p.commercialise, 'prix', p.prix,
                    'commercialise', coalesce(p.commercialise ilike 'D_claration de commercialisation%', false),
                    'agrement', p.agrement_collectivites,
                    'dispo', (select json_build_object('statut', d.statut, 'libelle', d.libelle, 'debut', d.debut, 'lien', d.lien)
                                from disponibilite_bdpm(p.cis, p.cip13) d where d.cis is not null),
                    'unite', (presentation_unites(p.presentation)).unite, 'quantite', (presentation_unites(p.presentation)).quantite,
                    'contenance', (select replace(x.volume::text, '.', ',') || ' ' || x.unite from presentation_contenance(p.presentation) x
                                    where x.volume is not null),
                    -- Récipient et contenance tels qu'écrits (« flacon de 4 ml »), pour la désignation. Rien si un autre
                    -- récipient, un solvant ou un accessoire s'intercale : le volume ne serait peut-être pas le sien.
                    'recipient', (select u.unite || ' de ' || replace(m[2], '.', ',') || ' ' || lower(m[3])
                                    from presentation_unites(p.presentation) u,
                                         regexp_match(p.presentation, u.unite || '(?:\(s\)|s)?(?![a-zàâçéèêëîïôûù])([^0-9+]*)\sde\s+([0-9]+(?:[,.][0-9]+)?)\s*(ml|cl|dl|l|mg|g|kg)(?![a-zàâçéèêëîïôûù])', 'i') m
                                   where m[1] !~* '(avec (?!syst.me de s.curit.)|solvant| et )'),
                    'ucd', (select json_build_object('ucd7', u.ucd7, 'ucd13', u.ucd13, 'libelle', u.libelle, 'dci', u.dci,
                                                     'code_atc', u.code_atc, 'en_sus', u.en_sus, 'en_sus_smr', en_sus_smr(u.ucd7), 'radie_le', u.radie_le)
                              from ref_ucd u where u.ucd7 = p.ucd7),
                    'deja', (select coalesce(json_agg(json_build_object('id', a.id, 'code', a.code, 'designation', a.designation,
                                                                    'referentiel_id', a.referentiel_id)), '[]')
                               from reference r join article a on a.id = r.article_id
                              where r.actif and r.cip13 = p.cip13 and ($3::bigint is null or a.referentiel_id = $3)))
                    order by coalesce(p.commercialise ilike 'D_claration de commercialisation%', false) desc, p.cip13), '[]')
                    from ref_cip p where ($1::text is not null and p.cis = $1) or ($1::text is null and (p.cip13 = $2 or p.cip7 = $2))),
                'composition', (select coalesce(json_agg(to_json(x) order by x.liaison, x.nature desc), '[]') from ref_composition x where x.cis = $1),
                'groupe', (select g.libelle from ref_generique g where g.cis = $1 order by g.type limit 1),
                'princeps', exists (select 1 from ref_generique g where g.cis = $1 and g.type = 0),
                'liste', liste_bdpm($1),
                'prescription', prescription_bdpm($1),
                'cpd', (select json_agg(x.condition order by x.condition) from ref_cpd x where x.cis = $1),
                'mitm_atc', (select m.code_atc from ref_mitm m where m.cis = $1),
                'mitm', exists (select from ref_mitm m where m.cis = $1),
                'surveillance_renforcee', (select bool_or(p.surveillance_renforcee) from ref_cip p where p.cis = $1),
                'apparentes', (select coalesce(json_agg(y order by y.rang, y.code), '[]') from (
                    select distinct on (a.id) a.id, a.code, a.designation, a.referentiel_id, e.niveau,
                           case e.niveau when 'specialite' then 1 when 'groupe' then 2 else 3 end as rang
                      from reference r join article a on a.id = r.article_id
                     cross join lateral (select equivalence_cis(r.cis, $1) as niveau) e
                     where r.actif and a.actif and r.cis is not null and e.niveau is not null
                       and ($3::bigint is null or a.referentiel_id = $3)
                     order by a.id, rang) y)
            )::text",
            &[&cis, &cip13, &referentiel],
        )
        .await?
        .get(0);
    let mut v: Value = serde_json::from_str(&t).unwrap_or_default();
    let presentations = v["presentations"].as_array().cloned().unwrap_or_default();
    if presentations.is_empty() {
        return Err(Erreur::introuvable("Spécialité absente de la BDPM importée"));
    }
    // La présentation choisie, sinon la première commercialisée, donne la forme, la voie et l'UCD.
    let base = presentations
        .iter()
        .find(|p| cip13.is_some() && (p["cip13"].as_str() == cip13.as_deref() || p["cip7"].as_str() == cip13.as_deref()))
        .unwrap_or(&presentations[0])
        .clone();
    let compo = v["composition"].as_array().cloned().unwrap_or_default();
    let ucd = presentations.iter().map(|p| &p["ucd"]).find(|u| !u.is_null()).cloned().unwrap_or(Value::Null);
    let (mut article, sources) = proposer_medicament(&base, &compo, &ucd, &v);
    // Chaque présentation porte la désignation qu'aurait son article : l'écran suit celles que l'on coche.
    if let Some(d) = article.get("designation").and_then(Value::as_str).map(String::from) {
        for p in v["presentations"].as_array_mut().into_iter().flatten() {
            p["designation"] = json!(avec_contenance(&d, p["recipient"].as_str()));
        }
        article.insert("designation".into(), json!(avec_contenance(&d, base["recipient"].as_str())));
        v["designation_sans_contenance"] = json!(d);
    }
    let atc = match article.get("code_atc").and_then(Value::as_str) {
        Some(code) => c.query_opt("select libelle from ref_atc where code = $1", &[&code]).await?.map(|r| r.get::<_, String>(0)),
        None => None,
    };
    v["cis"] = json!(cis);
    v["specialite"] = base["specialite"].clone();
    v["titulaire"] = base["titulaire"].clone();
    v["article"] = Value::Object(article);
    v["sources"] = Value::Object(sources);
    v["atc_libelle"] = json!(atc);
    for liste in ["en_sus", "en_sus_smr"] {
        v[liste] = json!(presentations.iter().any(|p| p["ucd"][liste] == json!(true)));
    }
    Ok(reponse::json(v))
}

// ------------------------------------------------------------------ Dispositifs

/// Ligne de marque de la LPP : le fabricant suit la dernière virgule, collé (« CERAMIQUE,STRYKER »), ou le début du
/// libellé est celui d'un code générique.
///
/// `GET /api/assistant/dispositif?di=…[&referentiel_id=…]` : un dispositif d'EUDAMED (par l'IUD-ID de n'importe quel
/// niveau), sa gamme (même IUD-ID de base : les tailles d'un implant…), l'article qui porte déjà chacun, et les codes
/// LPP dont le fabricant est le sien. `?lpp=…` : un code de la LPP, son fabricant (fin du libellé d'une ligne de
/// marque) et les articles qui le portent déjà.
#[utoipa::path(
    get, path = "/api/assistant/dispositif", tag = "Assistants",
    params(("di" = Option<String>, Query), ("lpp" = Option<String>, Query), ("referentiel_id" = Option<i64>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn dispositif(State(etat): State<Arc<Etat>>, params: Params) -> Result<Response, Erreur> {
    let referentiel = params.entier("referentiel_id");
    let c = etat.pool.get().await?;
    if let Some(lpp) = params.texte("lpp") {
        let t: Option<String> = c
            .query_opt(
                r"select json_build_object(
                    'lpp', json_build_object('code', l.code, 'libelle', l.libelle, 'tarif', l.tarif, 'date_fin', l.date_fin,
                                             'en_sus', l.en_sus, 'chapitre', (select x.libelle from ref_lpp_arbo x where x.chemin = l.chemin),
                                             'titre', nullif(split_part(l.chemin, '.', 1), '')),
                    'fabricant', case when (l.libelle ~ ',[^ ,][^,]*$' or (l.libelle like '%,%' and exists (select 1 from ref_lpp g where g.libelle = regexp_replace(l.libelle, ',[^,]*$', '')))) then nullif(btrim(regexp_replace(l.libelle, '^.*,', '')), '') end,
                    'generique', case when (l.libelle ~ ',[^ ,][^,]*$' or (l.libelle like '%,%' and exists (select 1 from ref_lpp g where g.libelle = regexp_replace(l.libelle, ',[^,]*$', '')))) then regexp_replace(l.libelle, ',[^,]*$', '') end,
                    'deja', (select coalesce(json_agg(distinct jsonb_build_object('id', a.id, 'code', a.code, 'designation', a.designation, 'referentiel_id', a.referentiel_id)), '[]')
                               from reference r join article a on a.id = r.article_id
                              where r.actif and r.lpp = l.code and ($2::bigint is null or a.referentiel_id = $2)))::text
                  from ref_lpp l where l.code = $1",
                &[&lpp, &referentiel],
            )
            .await?
            .map(|r| r.get(0));
        return t
            .map(reponse::json)
            .ok_or_else(|| Erreur::introuvable("Code absent de la LPP importée"));
    }
    let Some(di) = params.texte("di") else {
        return Err(Erreur::invalide("di ou lpp attendu"));
    };
    let t: Option<String> = c
        .query_opt(
            r"with d as (
                select e.* from ref_eudamed e
                 where e.primary_di = $1 or e.cles @> array[cle_code('iud_id', $1)]
                 order by e.primary_di = $1 desc limit 1
            ),
            fiche as (
                select e.*, (select coalesce(json_agg(distinct jsonb_build_object('id', a.id, 'code', a.code, 'designation', a.designation,
                                                                                   'referentiel_id', a.referentiel_id)), '[]')
                               from article_code ac join article a on a.id = ac.article_id
                              where ac.cle = any(e.cles) and ($2::bigint is null or ac.referentiel_id = $2)) as deja
                  from ref_eudamed e, d
                 where e.primary_di = d.primary_di or (d.basic_udi is not null and e.basic_udi = d.basic_udi)
            ),
            fab as (select upper(regexp_replace(sans_accent(coalesce(d.fabricant, '')), '[^a-z0-9]', '', 'g')) as cle,
                           upper(regexp_replace(sans_accent(split_part(btrim(coalesce(d.fabricant, '')), ' ', 1)), '[^a-z0-9]', '', 'g')) as mot
                      from d)
            select json_build_object(
                'dispositif', (select to_jsonb(f) - 'cles' - 'recherche' from fiche f, d where f.primary_di = d.primary_di),
                'gamme', (select coalesce(json_agg(to_jsonb(f) - 'cles' - 'recherche' - 'ajoute_le' - 'modifie_le'
                                                   order by f.sur_le_marche desc, f.reference_fabricant, f.primary_di), '[]')
                            from (select * from fiche limit 200) f),
                'lpp', (select coalesce(json_agg(x order by x.en_sus desc, x.libelle), '[]') from (
                    select l.code, l.libelle, l.tarif, l.en_sus, l.date_fin from ref_lpp l, fab
                     where l.date_fin is null and length(fab.mot) >= 3 and (l.libelle ~ ',[^ ,][^,]*$' or (l.libelle like '%,%' and exists (select 1 from ref_lpp g where g.libelle = regexp_replace(l.libelle, ',[^,]*$', ''))))
                       and (position(upper(regexp_replace(sans_accent(regexp_replace(l.libelle, '^.*,', '')), '[^a-z0-9]', '', 'g')) in fab.cle) > 0
                            or position(fab.mot in upper(regexp_replace(sans_accent(regexp_replace(l.libelle, '^.*,', '')), '[^a-z0-9]', '', 'g'))) > 0)
                       and length(btrim(regexp_replace(l.libelle, '^.*,', ''))) >= 3
                     limit 30) x),
                'deja_reference', (select coalesce(json_agg(distinct jsonb_build_object('id', a.id, 'code', a.code, 'designation', a.designation, 'referentiel_id', a.referentiel_id)), '[]')
                                     from reference r join article a on a.id = r.article_id, d
                                    where r.actif and d.reference_fabricant is not null
                                      and lower(r.reference_fabricant) = lower(d.reference_fabricant)
                                      and ($2::bigint is null or a.referentiel_id = $2)))::text
              from d",
            &[&di, &referentiel],
        )
        .await?
        .map(|r| r.get(0));
    t.map(reponse::json)
        .ok_or_else(|| Erreur::introuvable("Dispositif absent d'EUDAMED importé"))
}

// ------------------------------------------------------------------ Création

/// Insère une fiche de l'entité `nom` (colonnes connues du schéma, valeurs vides ignorées) ; rend sa ligne.
async fn inserer(tx: &deadpool_postgres::Transaction<'_>, nom: &str, corps: &Value) -> Result<Value, tokio_postgres::Error> {
    let e = schema::trouver(nom).expect("entité connue");
    let mut m = nettoyer(e, corps.clone()).unwrap_or_default();
    m.retain(|_, v| !v.is_null());
    let cols: Vec<String> = m.keys().cloned().collect();
    let sql = if cols.is_empty() {
        format!("insert into {} as t default values returning row_to_json(t)::text", e.table)
    } else {
        format!(
            "insert into {table} as t ({cols}) select {rcols} from json_populate_record(null::{table}, $1::text::json) r
             returning row_to_json(t)::text",
            table = e.table,
            cols = cols.join(", "),
            rcols = cols.iter().map(|c| format!("r.{c}")).collect::<Vec<_>>().join(", "),
        )
    };
    let corps = Value::Object(m).to_string();
    let r = if cols.is_empty() { tx.query_one(&sql, &[]).await? } else { tx.query_one(&sql, &[&corps]).await? };
    Ok(serde_json::from_str(&r.get::<_, String>(0)).unwrap_or_default())
}

/// Valeurs qu'un nouvel article prend de son type de produit quand on ne les précise pas.
const TYPE: &[&str] =
    &["lot_entree", "lot_sortie", "serie_entree", "serie_sortie", "peremption_entree", "peremption_sortie", "conservation", "compte_comptable"];

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Creation {
    articles: Vec<ArticleACreer>,
    /// Produit que la BDPM ne dit pas équivalent, vérifié.
    _confirme: bool,
}

#[derive(Default, Deserialize, Serialize, ToSchema)]
#[serde(default)]
pub struct ArticleACreer {
    /// Champs de l'article (voir `SaisieArticle`).
    article: Map<String, Value>,
    produits: Vec<ProduitACreer>,
    /// Établissement où le référencer aussitôt.
    #[serde(deserialize_with = "entier")]
    etablissement_id: Option<i64>,
}

#[derive(Default, Deserialize, Serialize, ToSchema)]
#[serde(default)]
pub struct ProduitACreer {
    /// Champs du produit (voir `SaisieReference`) ; aucun : le produit vierge créé avec l'article suffit.
    reference: Map<String, Value>,
    codes_barres: Vec<CodeBarre>,
}

#[derive(Default, Deserialize, Serialize, ToSchema)]
#[serde(default)]
pub struct CodeBarre {
    /// `gtin` par défaut.
    r#type: Option<String>,
    valeur: String,
}

/// `POST /api/assistant/creer` `{"articles": [{"article": {…}, "produits": [{"reference": {…}, "codes_barres":
/// [{"type", "valeur"}]}], "etablissement_id"?}], "_confirme"?}` : crée les articles, leurs produits et leurs
/// codes-barres, et, avec `etablissement_id`, les référence dans cet établissement (s'il utilise ce référentiel pour
/// cette nature). Tout passe ou rien. Une question de la base (« À confirmer : … ») revient telle quelle.
#[utoipa::path(post, path = "/api/assistant/creer", tag = "Assistants", request_body = Creation, responses((status = 201, body = Value)))]
pub async fn creer(State(etat): State<Arc<Etat>>, ctx: Contexte, Saisie(Creation { articles, _confirme }): Saisie<Creation>) -> Result<Response, Erreur> {
    if articles.is_empty() {
        return Err(Erreur::invalide("Aucun article à créer"));
    }
    let mut c = etat.pool.get().await?;
    let tx = ctx.transaction(&mut c).await?;
    if _confirme {
        tx.execute("select set_config('stocks.confirme', 'oui', true)", &[]).await?;
    }
    let plusieurs = articles.len() > 1;
    let mut crees = Vec::new();
    for (n, x) in articles.into_iter().enumerate() {
        let nom = x.article.get("designation").and_then(Value::as_str).unwrap_or("").to_string();
        let echec = |e: tokio_postgres::Error| {
            let e = Erreur::from(e);
            if e.message.starts_with("À confirmer") || !plusieurs {
                e
            } else {
                e.preciser(|msg| format!("Article {} ({nom}) : {msg}. Rien n'a été créé.", n + 1))
            }
        };
        // Comme la fiche saisie à la main : la traçabilité, la conservation et le compte non précisés sont ceux du type.
        let mut article = x.article;
        let nature = article.get("nature").and_then(Value::as_str).unwrap_or("").to_string();
        if let Some(r) = tx.query_opt("select to_jsonb(n)::text from nature n where n.code = $1", &[&nature]).await.map_err(echec)? {
            let n: Value = serde_json::from_str(&r.get::<_, String>(0)).unwrap_or_default();
            for col in TYPE {
                if !article.contains_key(*col) && !n[*col].is_null() {
                    article.insert((*col).into(), n[*col].clone());
                }
            }
        }
        let a = inserer(&tx, "article", &Value::Object(article)).await.map_err(echec)?;
        let id = a["id"].as_i64().unwrap_or_default();
        for p in x.produits {
            let mut r = p.reference;
            // Sans aucun champ, le produit vierge créé avec l'article suffit.
            let reference = if r.is_empty() {
                tx.query_one("select reference_retenue($1)", &[&id]).await.map_err(echec)?.get::<_, i64>(0)
            } else {
                r.insert("article_id".into(), json!(id));
                inserer(&tx, "reference", &Value::Object(r)).await.map_err(echec)?["id"].as_i64().unwrap_or_default()
            };
            for b in p.codes_barres {
                if b.valeur.is_empty() {
                    continue;
                }
                let deja: bool = tx
                    .query_one("select exists (select 1 from code_barre where article_id = $1 and valeur = $2)", &[&id, &b.valeur])
                    .await
                    .map_err(echec)?
                    .get(0);
                if !deja {
                    let ty = b.r#type.as_deref().unwrap_or("gtin");
                    inserer(&tx, "code_barre", &json!({"reference_id": reference, "type": ty, "valeur": b.valeur})).await.map_err(echec)?;
                }
            }
        }
        let mut reference_site = false;
        if let Some(etab) = x.etablissement_id {
            reference_site = tx
                .execute(
                    "insert into article_site (article_id, etablissement_id)
                     select a.id, $2 from article a
                      where a.id = $1 and exists (select 1 from etablissement_referentiel er where er.etablissement_id = $2
                                                    and er.referentiel_id = a.referentiel_id and er.nature = a.nature)
                     on conflict (article_id, etablissement_id) do nothing",
                    &[&id, &etab],
                )
                .await
                .map_err(echec)?
                > 0;
        }
        let ligne: String = tx
            .query_one(
                "select json_build_object('id', a.id, 'code', a.code, 'designation', a.designation, 'unite_stock', a.unite_stock,
                        'produits', (select count(*) from reference r where r.article_id = a.id and r.actif),
                        'codes_barres', (select count(*) from code_barre b where b.article_id = a.id),
                        'reference_site', $2::boolean)::text from article a where a.id = $1",
                &[&id, &reference_site],
            )
            .await
            .map_err(echec)?
            .get(0);
        crees.push(serde_json::from_str::<Value>(&ligne).unwrap_or_default());
    }
    tx.commit().await?;
    Ok(reponse::cree(json!({ "articles": crees })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dosages() {
        assert_eq!(dosage_propre("500,00 mg"), "500 mg");
        assert_eq!(dosage_propre("0,50 g"), "0,5 g");
        assert_eq!(dosage_propre("4 000 UI"), "4 000 UI");
        assert_eq!(initiale("PARACÉTAMOL"), "Paracétamol");
    }
}
