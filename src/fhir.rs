//! API FHIR R4 en lecture : patients, séjours et dispensations de médicaments d'un établissement relié (`Patient`,
//! `Encounter`, `MedicationDispense`). Un jeton par connexion, montré une fois : il n'ouvre que les séjours reçus par cette
//! connexion ou de son établissement. Rien ne s'écrit par ici. Un critère inconnu est refusé, jamais ignoré : une faute de
//! frappe ne doit pas rendre tous les patients.

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path, RawQuery, State};
use axum::http::{header, HeaderMap, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};
use tokio_postgres::types::ToSql;

use crate::formes;
use crate::socle::{reponse, Erreur};
use crate::Etat;

const PAGE: i64 = 50;
const PAGE_MAX: i64 = 200;

/// Ressource exposée : sa requête (colonnes `id` et `ressource`, $1 : la connexion du jeton) et ses critères de recherche,
/// chacun avec sa sorte. Les requêtes filtrent sur des colonnes nommées d'après eux.
struct Ressource {
    nom: &'static str,
    criteres: &'static [(&'static str, Critere)],
    sql: &'static str,
}

#[derive(Clone, Copy, PartialEq)]
enum Critere {
    Identifiant,                          // système|valeur : colonnes « systeme » et « valeurs »
    Reference(&'static str, &'static str), // type visé, colonne
    Code(&'static str),                   // une valeur parmi d'autres, séparées par des virgules
    Debut(&'static str),                  // début d'un des textes de la colonne (tableau)
    Date(&'static str),
    Id,
}
use Critere::{Code, Date, Debut, Id, Identifiant, Reference};

impl Critere {
    fn sorte(self) -> &'static str {
        match self {
            Identifiant | Code(_) | Id => "token",
            Reference(..) => "reference",
            Debut(_) => "string",
            Date(_) => "date",
        }
    }
}

const RESSOURCES: &[Ressource] = &[
    Ressource {
        nom: "Patient",
        criteres: &[("_id", Id), ("identifier", Identifiant), ("name", Debut("noms")), ("birthdate", Date("jour"))],
        sql: r"
select p.id, k.systeme_ipp as systeme, array[p.ipp] as valeurs, array[p.nom_naissance, p.nom_utilise, p.prenom] as noms, p.naissance::timestamp at time zone 'Europe/Paris' as jour,
       jsonb_build_object('resourceType', 'Patient', 'id', p.id::text, 'active', p.fusionne_dans_id is null,
           'identifier', jsonb_build_array(jsonb_build_object('use', 'usual', 'system', k.systeme_ipp, 'value', p.ipp,
               'type', jsonb_build_object('coding', jsonb_build_array(jsonb_build_object('system', 'http://terminology.hl7.org/CodeSystem/v2-0203', 'code', 'PI'))))),
           'name', (select jsonb_agg(jsonb_build_object('use', n.usage, 'family', n.nom, 'given', case when p.prenom is not null then jsonb_build_array(p.prenom) end))
                      from (values ('official', p.nom_naissance), ('usual', case when p.nom_utilise is distinct from p.nom_naissance then p.nom_utilise end)) n(usage, nom)
                     where n.nom is not null),
           'gender', case p.sexe when 'F' then 'female' when 'M' then 'male' when 'O' then 'other' else 'unknown' end,
           'birthDate', p.naissance,
           'link', case when p.fusionne_dans_id is not null then jsonb_build_array(jsonb_build_object('type', 'replaced-by',
               'other', jsonb_build_object('reference', 'Patient/' || p.fusionne_dans_id))) end) as ressource
  from patient p join connexion k on k.id = p.connexion_id join connexion c on c.id = $1
 where p.connexion_id = c.id or exists (select 1 from sejour s where s.patient_id = p.id and s.etablissement_id = c.etablissement_id)",
    },
    Ressource {
        nom: "Encounter",
        criteres: &[("_id", Id), ("identifier", Identifiant), ("patient", Reference("Patient", "patient_id")), ("subject", Reference("Patient", "patient_id")),
                    ("status", Code("etat")), ("date", Date("entree"))],
        sql: r"
select s.id, s.patient_id, k.systeme_sejour as systeme, array[s.numero, s.nda, s.venue] as valeurs, e.etat, s.entree_le as entree,
       jsonb_build_object('resourceType', 'Encounter', 'id', s.id::text, 'status', e.etat,
           'identifier', (select jsonb_agg(jsonb_build_object('system', k.systeme_sejour, 'value', i.valeur,
                   'type', jsonb_build_object('coding', jsonb_build_array(jsonb_build_object('system', 'http://terminology.hl7.org/CodeSystem/v2-0203', 'code', i.sorte)))) order by i.sorte)
               from (values ('AN', s.nda), ('VN', s.venue)) i(sorte, valeur) where i.valeur is not null),
           'class', case when s.classe in ('I', 'O', 'E', 'R')
               then jsonb_build_object('system', 'http://terminology.hl7.org/CodeSystem/v3-ActCode', 'code', case s.classe when 'I' then 'IMP' when 'E' then 'EMER' else 'AMB' end)
               else jsonb_build_object('system', 'http://terminology.hl7.org/CodeSystem/v3-NullFlavor', 'code', 'UNK') end,
           'subject', jsonb_build_object('reference', 'Patient/' || s.patient_id),
           'period', case when s.entree_le is not null then jsonb_build_object('start', s.entree_le, 'end', s.sortie_le) end,
           'location', case when f.id is not null then jsonb_build_array(jsonb_build_object('location', jsonb_build_object('display',
               concat_ws(' ', f.code, f.libelle, 'chambre ' || s.chambre, 'lit ' || s.lit)))) end,
           'serviceProvider', jsonb_build_object('display', coalesce(t.nom_usuel, t.raison_sociale))) as ressource
  from sejour s join connexion k on k.id = s.connexion_id join connexion c on c.id = $1 join etablissement t on t.id = s.etablissement_id
  left join uf f on f.id = s.uf_id
  cross join lateral (select case s.statut when 'prevu' then 'planned' when 'en_cours' then 'in-progress' when 'sorti' then 'finished' else 'cancelled' end as etat) e
 where s.connexion_id = c.id or s.etablissement_id = c.etablissement_id",
    },
    Ressource {
        nom: "MedicationDispense",
        criteres: &[("_id", Id), ("patient", Reference("Patient", "patient_id")), ("subject", Reference("Patient", "patient_id")),
                    ("context", Reference("Encounter", "sejour_id")), ("whenhandedover", Date("le")), ("status", Code("etat"))],
        // Le n° noté sur la sortie est un séjour reçu, ou l'IPP d'un patient (alors sans séjour). Une sortie ne se modifie pas : ce
        // qui en a été rendu se lit dans une note.
        sql: r"
select m.id, q.patient_id, q.sejour_id, m.le, 'completed' as etat,
       jsonb_build_object('resourceType', 'MedicationDispense', 'id', m.id::text,
           'contained', jsonb_build_array(jsonb_build_object('resourceType', 'Medication', 'id', 'medicament',
               'code', jsonb_build_object('text', a.designation, 'coding', (select jsonb_agg(jsonb_build_object('system', x.systeme, 'code', x.code))
                   from (values ('urn:oid:1.2.250.1.213.2.3.2', r.cip13), ('urn:oid:1.2.250.1.213.2.61', coalesce(r.ucd13, u.ucd13)),
                                ('urn:oid:1.2.250.1.213.2.3.1', r.cis), ('http://www.whocc.no/atc', coalesce(a.code_atc, u.code_atc))) x(systeme, code) where x.code is not null)),
               'batch', case when m.lot is not null or m.peremption is not null then jsonb_build_object('lotNumber', m.lot, 'expirationDate', m.peremption) end)),
           'identifier', jsonb_build_array(jsonb_build_object('value', b.code || '-' || m.id)),
           'status', 'completed', 'medicationReference', jsonb_build_object('reference', '#medicament'),
           'subject', jsonb_build_object('reference', 'Patient/' || q.patient_id),
           'context', case when q.sejour_id is not null then jsonb_build_object('reference', 'Encounter/' || q.sejour_id) end,
           'quantity', jsonb_build_object('value', trim_scale(m.quantite), 'unit', a.unite_stock), 'whenHandedOver', m.le,
           'location', jsonb_build_object('display', g.code || ' ' || g.libelle), 'destination', jsonb_build_object('display', f.code || ' ' || f.libelle),
           'note', (select case when sum(z.quantite) > 0 then jsonb_build_array(jsonb_build_object('text',
                       'Rendu depuis par le service, pour ce séjour et ce lot : ' || replace(trim_scale(sum(z.quantite))::text, '.', ',') || ' ' || a.unite_stock)) end
                      from mouvement z where z.type = 'retour_service' and btrim(z.sejour) = btrim(m.sejour) and z.article_id = m.article_id and z.uf_id = m.uf_id
                       and z.lot is not distinct from m.lot and z.numero_serie is not distinct from m.numero_serie and z.le >= m.le)) as ressource
  from connexion c
  cross join lateral (
      select s.numero as note, s.patient_id, s.id as sejour_id, s.etablissement_id from sejour s
       where (s.connexion_id = c.id or s.etablissement_id = c.etablissement_id) and s.statut <> 'annule'
      union all
      select p.ipp, coalesce(p.fusionne_dans_id, p.id), null, v.etablissement_id
        from patient p join (select distinct patient_id, connexion_id, etablissement_id from sejour) v on v.patient_id = coalesce(p.fusionne_dans_id, p.id)
       where (v.connexion_id = c.id or v.etablissement_id = c.etablissement_id)
         and not exists (select 1 from sejour s where s.numero = p.ipp and s.etablissement_id = v.etablissement_id)) q
  join mouvement m on btrim(m.sejour) = q.note and m.type = 'sortie'
  join uf f on f.id = m.uf_id and f.etablissement_id = q.etablissement_id
  join article a on a.id = m.article_id join nature n on n.code = a.nature and n.champs_medicament
  join bon b on b.id = m.bon_id join magasin g on g.id = m.magasin_source_id
  left join reference r on r.id = m.reference_id left join ref_ucd u on u.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7))
 where c.id = $1",
    },
];

/// Refus, rendu en `OperationOutcome`.
struct Refus(StatusCode, &'static str, String);

impl IntoResponse for Refus {
    fn into_response(self) -> Response {
        let corps = json!({"resourceType": "OperationOutcome", "issue": [{"severity": "error", "code": self.1, "diagnostics": self.2}]});
        let mut r = repondre(self.0, corps.to_string());
        if self.0 == StatusCode::UNAUTHORIZED {
            r.headers_mut().insert(header::WWW_AUTHENTICATE, header::HeaderValue::from_static("Bearer"));
        }
        r
    }
}

impl From<Erreur> for Refus {
    fn from(e: Erreur) -> Self {
        let statut = e.motif.statut();
        Refus(statut, if statut.is_client_error() { "invalid" } else { "exception" }, e.message)
    }
}

impl From<tokio_postgres::Error> for Refus {
    fn from(e: tokio_postgres::Error) -> Self {
        Erreur::from(e).into()
    }
}

impl From<deadpool_postgres::PoolError> for Refus {
    fn from(e: deadpool_postgres::PoolError) -> Self {
        Erreur::from(e).into()
    }
}

fn invalide(m: impl Into<String>) -> Refus {
    Refus(StatusCode::BAD_REQUEST, "invalid", m.into())
}

fn repondre(statut: StatusCode, corps: String) -> Response {
    (statut, [(header::CONTENT_TYPE, "application/fhir+json; charset=utf-8"), (header::CACHE_CONTROL, "no-store")], corps).into_response()
}

/// Paramètres d'une adresse ou d'un formulaire (`a=1&b=x%20y`).
fn parametres(texte: &str) -> Result<Vec<(String, String)>, Refus> {
    let decoder = |t: &str| -> Result<String, Refus> {
        let (o, mut r, mut i) = (t.as_bytes(), Vec::new(), 0);
        while i < o.len() {
            match o[i] {
                b'%' => {
                    let code = t.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()).ok_or_else(|| invalide("Adresse mal codée"))?;
                    r.push(code);
                    i += 2;
                }
                b'+' => r.push(b' '),
                c => r.push(c),
            }
            i += 1;
        }
        String::from_utf8(r).map_err(|_| invalide("Adresse mal codée : UTF-8 attendu"))
    };
    texte.split('&').filter(|p| !p.is_empty()).map(|p| {
        let (k, v) = p.split_once('=').unwrap_or((p, ""));
        Ok((decoder(k)?, decoder(v)?))
    }).collect()
}

fn coder(t: &str) -> String {
    t.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// Date d'un critère : préfixe éventuel (ge, le, gt, lt, eq), puis un jour ou un instant avec son fuseau.
fn critere_date(v: &str) -> Result<(&str, &str, bool), Refus> {
    let (prefixe, date) = match v.get(..2) {
        Some(p @ ("ge" | "le" | "gt" | "lt" | "eq")) => (p, &v[2..]),
        _ => ("eq", v),
    };
    let chiffres = |t: &str, modele: &str| t.len() == modele.len() && t.bytes().zip(modele.bytes()).all(|(a, b)| if b == b'0' { a.is_ascii_digit() } else { a == b });
    let instant = || {
        let reste = date.get(19..).unwrap_or_default();
        let fuseau = reste.trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
        chiffres(date.get(..19).unwrap_or_default(), "0000-00-00T00:00:00") && (fuseau == "Z" || chiffres(fuseau, "+00:00") || chiffres(fuseau, "-00:00"))
    };
    if chiffres(date, "0000-00-00") {
        Ok((prefixe, date, true))
    } else if instant() {
        Ok((prefixe, date, false))
    } else {
        Err(invalide(format!("Date « {v} » : AAAA-MM-JJ, ou un instant avec son fuseau, précédé au besoin de ge, gt, le, lt")))
    }
}

/// Conditions SQL des critères demandés ; les valeurs passent en paramètres, à partir de $2.
fn conditions(r: &Ressource, demandes: &[(String, String)]) -> Result<(Vec<String>, Vec<String>), Refus> {
    let (mut ou, mut valeurs): (Vec<String>, Vec<String>) = (Vec::new(), Vec::new());
    let mut place = |v: &str| {
        valeurs.push(v.to_string());
        format!("${}::text", valeurs.len() + 1)
    };
    for (nom, v) in demandes {
        let Some((_, critere)) = r.criteres.iter().find(|(n, _)| n == nom) else {
            let connus: Vec<&str> = r.criteres.iter().map(|(n, _)| *n).chain(["_count"]).collect();
            return Err(Refus(StatusCode::BAD_REQUEST, "not-supported", format!("Critère « {nom} » non pris en charge pour {} ; possibles : {}", r.nom, connus.join(", "))));
        };
        if v.is_empty() {
            return Err(invalide(format!("Critère « {nom} » vide")));
        }
        ou.push(match *critere {
            Id => format!("id::text = any (string_to_array({}, ','))", place(v)),
            Identifiant => match v.split_once('|') {
                Some((s, x)) => {
                    let systeme = if s.is_empty() { "systeme is null".to_string() } else { format!("systeme = {}", place(s)) };
                    if x.is_empty() { systeme } else { format!("{systeme} and {} = any (valeurs)", place(x)) }
                }
                None => format!("{} = any (valeurs)", place(v)),
            },
            Reference(type_, colonne) => {
                let id = v.strip_prefix(type_).and_then(|x| x.strip_prefix('/')).unwrap_or(v);
                format!("{colonne}::text = {}", place(id))
            }
            Code(colonne) => format!("{colonne} = any (string_to_array({}, ','))", place(v)),
            Debut(colonne) => format!("exists (select 1 from unnest({colonne}) t where starts_with(upper(t), upper({})))", place(v)),
            Date(colonne) => {
                let (prefixe, date, jour) = critere_date(v)?;
                let d = if jour { format!("({}::date)::timestamptz", place(date)) } else { format!("{}::timestamptz", place(date)) };
                let fin = if jour { format!("({d} + interval '1 day')") } else { d.clone() };
                match (prefixe, jour) {
                    ("ge", _) => format!("{colonne} >= {d}"),
                    ("lt", _) => format!("{colonne} < {d}"),
                    ("gt", true) => format!("{colonne} >= {fin}"),
                    ("gt", false) => format!("{colonne} > {d}"),
                    ("le", true) => format!("{colonne} < {fin}"),
                    ("le", false) => format!("{colonne} <= {d}"),
                    (_, true) => format!("{colonne} >= {d} and {colonne} < {fin}"),
                    (_, false) => format!("{colonne} = {d}"),
                }
            }
        });
    }
    Ok((ou, valeurs))
}

/// Connexion active à laquelle appartient le jeton présenté.
async fn connexion_du_jeton(c: &deadpool_postgres::Object, entetes: &HeaderMap) -> Result<i64, Refus> {
    let refus = || Refus(StatusCode::UNAUTHORIZED, "login", "Jeton absent, inconnu, ou connexion inactive".into());
    let jeton = entetes
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split_once(' '))
        .filter(|(genre, _)| genre.eq_ignore_ascii_case("bearer"))
        .map(|(_, j)| j.trim().as_bytes())
        .ok_or_else(refus)?;
    let l = c
        .query_opt(
            "select c.id from connexion_jeton j join connexion c on c.id = j.connexion_id and c.actif where j.empreinte = encode(sha256($1), 'hex')",
            &[&jeton],
        )
        .await?
        .ok_or_else(refus)?;
    Ok(l.get(0))
}

/// Ce que l'API sait faire (public : aucune donnée).
fn capacites(base: &str) -> Value {
    let ressources: Vec<Value> = RESSOURCES
        .iter()
        .map(|r| {
            let criteres: Vec<Value> = r.criteres.iter().map(|(n, c)| json!({"name": n, "type": c.sorte()})).collect();
            json!({"type": r.nom, "interaction": [{"code": "read"}, {"code": "search-type"}], "searchParam": criteres})
        })
        .collect();
    json!({"resourceType": "CapabilityStatement", "status": "active", "date": "2026-12-17", "kind": "instance", "fhirVersion": "4.0.1", "format": ["json"],
           "software": {"name": "Stocks pharmacie et économat", "version": env!("CARGO_PKG_VERSION")},
           "implementation": {"description": "Séjours et dispensations de la pharmacie, en lecture", "url": base},
           "rest": [{"mode": "server", "security": {"description": "Authorization: Bearer, un jeton par connexion"}, "resource": ressources}]})
}

async fn repondre_a(etat: &Etat, methode: &Method, chemin: &str, requete: &str, entetes: &HeaderMap, corps: &[u8]) -> Result<Response, Refus> {
    let lire = |h: &str| entetes.get(h).and_then(|v| v.to_str().ok());
    let base = format!("{}://{}/fhir", if lire("x-forwarded-proto") == Some("https") { "https" } else { "http" }, lire("host").unwrap_or("localhost"));
    let parties: Vec<&str> = chemin.trim_matches('/').split('/').collect();
    if methode == Method::GET && parties == ["metadata"] {
        return Ok(repondre(StatusCode::OK, capacites(&base).to_string()));
    }
    let c = etat.pool.get().await?;
    let connexion = connexion_du_jeton(&c, entetes).await?;
    let trouver = |nom: &str| {
        RESSOURCES.iter().find(|r| r.nom == nom).ok_or_else(|| Refus(StatusCode::NOT_FOUND, "not-supported", format!("Ressource « {nom} » non exposée")))
    };
    let (r, mut demandes) = match (methode, parties.as_slice()) {
        (&Method::GET, [type_]) => (trouver(type_)?, parametres(requete)?),
        // Recherche par formulaire : les critères (un nom, un IPP) ne passent pas dans l'adresse.
        (&Method::POST, [type_, "_search"]) => {
            let mut p = parametres(requete)?;
            p.extend(parametres(std::str::from_utf8(corps).map_err(|_| invalide("Formulaire illisible"))?)?);
            (trouver(type_)?, p)
        }
        (&Method::GET, [type_, id]) => {
            let r = trouver(type_)?;
            let l = c.query_opt(&format!("select jsonb_strip_nulls(ressource)::text from ({}) x where id::text = $2", r.sql), &[&connexion, id]).await?;
            let l = l.ok_or_else(|| Refus(StatusCode::NOT_FOUND, "not-found", format!("{type_}/{id} introuvable")))?;
            return Ok(repondre(StatusCode::OK, l.get(0)));
        }
        (&Method::GET | &Method::POST, _) => return Err(Refus(StatusCode::NOT_FOUND, "not-found", "Adresse inconnue".into())),
        _ => return Err(Refus(StatusCode::METHOD_NOT_ALLOWED, "not-supported", "API en lecture seule".into())),
    };

    // Pages : de la plus petite à la plus grande clé ; la suivante reprend après la dernière rendue.
    let (mut nombre, mut apres) = (PAGE, 0_i64);
    demandes.retain(|(k, v)| k != "_format" || !v.contains("json"));
    for (k, v) in &demandes {
        match k.as_str() {
            "_count" => nombre = v.parse::<i64>().ok().filter(|n| *n >= 0).ok_or_else(|| invalide("_count : un nombre"))?.min(PAGE_MAX),
            "_apres" => apres = v.parse().map_err(|_| invalide("_apres : un nombre"))?,
            _ => {}
        }
    }
    demandes.retain(|(k, _)| k != "_count" && k != "_apres");
    let (ou, valeurs) = conditions(r, &demandes)?;
    let filtre = if ou.is_empty() { "true".to_string() } else { ou.iter().map(|x| format!("({x})")).collect::<Vec<_>>().join(" and ") };
    let mut p: Vec<&(dyn ToSql + Sync)> = vec![&connexion];
    p.extend(valeurs.iter().map(|v| v as &(dyn ToSql + Sync)));
    let total: i64 = c.query_one(&format!("select count(*) from ({}) x where {filtre}", r.sql), &p).await?.get(0);
    let (a, n) = (p.len() + 1, p.len() + 2);
    let limite = nombre + 1;
    p.extend([&apres as &(dyn ToSql + Sync), &limite]);
    let mut lignes = c
        .query(&format!("select id, jsonb_strip_nulls(ressource)::text from ({}) x where {filtre} and id > ${a} order by id limit ${n}", r.sql), &p)
        .await?;
    let suite = lignes.len() as i64 > nombre;
    lignes.truncate(nombre as usize);
    let adresse = |plus: &[(&str, String)]| {
        let q: Vec<String> = demandes.iter().map(|(k, v)| (k.as_str(), v.clone())).chain(plus.iter().cloned()).map(|(k, v)| format!("{}={}", coder(k), coder(&v))).collect();
        format!("{base}/{}{}{}", r.nom, if q.is_empty() { "" } else { "?" }, q.join("&"))
    };
    let mut liens = vec![json!({"relation": "self", "url": adresse(&[("_count", nombre.to_string())])})];
    if let (true, Some(l)) = (suite, lignes.last()) {
        liens.push(json!({"relation": "next", "url": adresse(&[("_count", nombre.to_string()), ("_apres", l.get::<_, i64>(0).to_string())])}));
    }
    let entrees: Vec<Value> = lignes
        .iter()
        .map(|l| {
            let ressource: Value = serde_json::from_str(l.get(1)).unwrap_or_default();
            json!({"fullUrl": format!("{base}/{}/{}", r.nom, l.get::<_, i64>(0)), "resource": ressource, "search": {"mode": "match"}})
        })
        .collect();
    let mut b = json!({"resourceType": "Bundle", "type": "searchset", "total": total, "link": liens});
    if !entrees.is_empty() {
        b["entry"] = entrees.into(); // un tableau vide n'est pas permis
    }
    Ok(repondre(StatusCode::OK, b.to_string()))
}

/// Toutes les adresses sous `/fhir`.
pub async fn servir(State(etat): State<Arc<Etat>>, methode: Method, uri: Uri, RawQuery(requete): RawQuery, entetes: HeaderMap, corps: Bytes) -> Response {
    let chemin = uri.path().strip_prefix("/fhir").unwrap_or_default();
    repondre_a(&etat, &methode, chemin, requete.as_deref().unwrap_or_default(), &entetes, &corps).await.unwrap_or_else(|r| r.into_response())
}

/// `POST /api/connexion/{id}/jeton` : nouveau jeton de la connexion, rendu cette seule fois ; l'ancien ne vaut plus rien.
#[utoipa::path(
    post, path = "/api/connexion/{id}/jeton", tag = "Dossier patient", params(("id" = i64, Path)),
    responses((status = 201, body = formes::Jeton)),
)]
pub async fn creer_jeton(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    // Deux tirages du générateur cryptographique de la base : 244 bits.
    let jeton: String = c.query_one("select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')", &[]).await?.get(0);
    c.execute(
        "insert into connexion_jeton (connexion_id, empreinte) values ($1, encode(sha256($2), 'hex'))
         on conflict (connexion_id) do update set empreinte = excluded.empreinte, cree_le = now()",
        &[&id, &jeton.as_bytes()],
    )
    .await?;
    Ok(reponse::cree(json!({ "jeton": jeton })))
}

/// `DELETE /api/connexion/{id}/jeton` : l'API FHIR ne répond plus à cette connexion.
#[utoipa::path(
    delete, path = "/api/connexion/{id}/jeton", tag = "Dossier patient", params(("id" = i64, Path)),
    responses((status = 200, body = formes::Retires)),
)]
pub async fn retirer_jeton(State(etat): State<Arc<Etat>>, Path(id): Path<i64>) -> Result<Json<Value>, Erreur> {
    let n = etat.pool.get().await?.execute("delete from connexion_jeton where connexion_id = $1", &[&id]).await?;
    Ok(Json(json!({ "retires": n })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_et_adresses() {
        let d = |v: &str| critere_date(v).ok().map(|(p, d, j)| (p.to_string(), d.to_string(), j));
        assert_eq!(d("ge2026-12-01"), Some(("ge".into(), "2026-12-01".into(), true)));
        assert_eq!(d("2026-12-01T08:00:00+01:00"), Some(("eq".into(), "2026-12-01T08:00:00+01:00".into(), false)));
        assert_eq!(d("2026-12-01T08:00:00.5Z").map(|x| x.2), Some(false));
        for faux in ["2026", "ge", "2026-12-01T08:00:00", "é", "2026-12-01' or 1=1"] {
            assert_eq!(d(faux), None, "{faux}");
        }
        assert_eq!(parametres("a=x%20y&b=%C3%A9+z").ok(), Some(vec![("a".into(), "x y".into()), ("b".into(), "é z".into())]));
        assert!(parametres("a=%é").is_err() && parametres("a=%FF").is_err());
        assert_eq!(coder("urn:x|é"), "urn%3Ax%7C%C3%A9");
    }
}
