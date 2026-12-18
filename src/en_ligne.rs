//! Identification d'un code scanné et sources consultées en ligne.
//!
//! Un code lu (GS1, HIBC ou simple) est cherché d'abord dans les référentiels importés (BDPM pour un CIP, EUDAMED pour
//! un dispositif), puis, s'ils ne le connaissent pas et que le paramètre `consultation_en_ligne` le permet, auprès de
//! sources publiques : GUDID (base américaine des dispositifs, que les grands fabricants renseignent aussi pour
//! l'Europe), Open Beauty Facts, Open Products Facts et Open Food Facts (hygiène, entretien, alimentaire). Le
//! répertoire des entreprises (INSEE) complète les fiches fournisseurs. Seuls le code ou le nom cherché quittent
//! le serveur. Chaque réponse est gardée (`ref_en_ligne`) pour ne pas redemander, et pour dire d'où vient l'information.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::response::Response;
use serde_json::{json, Value};

use crate::socle::{reponse, Erreur, Params};
use crate::{gs1, Etat};

/// Client HTTP commun : délais courts (une source lente ne doit pas bloquer une réception), proxy de l'établissement
/// pris dans HTTPS_PROXY, certificats du système (une autorité interne installée sur le serveur est reconnue).
pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(10))
        .build()
        .expect("client HTTP")
}

struct Reglages {
    actif: bool,
    agent: String,
    jours: i32,
}

async fn reglages(etat: &Etat) -> Result<Reglages, Erreur> {
    let c = etat.pool.get().await?;
    let p: HashMap<String, String> = c
        .query("select cle, valeur from parametre where cle in ('consultation_en_ligne', 'contact_en_ligne', 'cache_en_ligne_jours')", &[])
        .await?
        .iter()
        .map(|l| (l.get(0), l.get(1)))
        .collect();
    let contact = p.get("contact_en_ligne").filter(|c| c.contains('@')).map(|c| format!(" ({c})")).unwrap_or_default();
    Ok(Reglages {
        actif: p.get("consultation_en_ligne").map(|v| v == "oui").unwrap_or(false),
        agent: format!("StocksPUI/{} (gestion des stocks hospitaliers){contact}", env!("CARGO_PKG_VERSION")),
        jours: p.get("cache_en_ligne_jours").and_then(|v| v.parse().ok()).unwrap_or(30),
    })
}

/// Réponse d'une source : `trouve`, les données retenues, ou l'erreur rencontrée (non gardée : on réessaiera).
struct Reponse {
    trouve: bool,
    donnees: Value,
    erreur: Option<String>,
    le: Option<String>,
}

impl Reponse {
    fn json(&self, source: &str) -> Value {
        json!({"source": source, "libelle": libelle_source(source), "trouve": self.trouve, "donnees": self.donnees,
               "erreur": self.erreur, "consulte_le": self.le})
    }
}

fn libelle_source(source: &str) -> &'static str {
    match source {
        "gudid" => "GUDID (FDA, dispositifs médicaux)",
        "openbeautyfacts" => "Open Beauty Facts",
        "openproductsfacts" => "Open Products Facts",
        "openfoodfacts" => "Open Food Facts",
        "entreprises" => "Répertoire des entreprises (INSEE)",
        _ => "Source en ligne",
    }
}

/// Interroge une source (ou relit sa réponse gardée) : GET `url`, JSON, puis `extraire` retient ce qui sert (None :
/// la source ne connaît pas la clé). Un 404 vaut « inconnu ».
async fn consulter(
    etat: &Etat,
    r: &Reglages,
    source: &str,
    cle: &str,
    url: &str,
    extraire: impl Fn(&Value) -> Option<Value>,
) -> Result<Reponse, Erreur> {
    let c = etat.pool.get().await?;
    if let Some(l) = c
        .query_opt(
            "select trouve, coalesce(donnees, 'null')::text, to_char(consulte_le, 'YYYY-MM-DD\"T\"HH24:MI:SSOF') from ref_en_ligne
              where source = $1 and cle = $2 and consulte_le > now() - make_interval(days => $3)",
            &[&source, &cle, &r.jours],
        )
        .await?
    {
        let t: String = l.get(1);
        return Ok(Reponse { trouve: l.get(0), donnees: serde_json::from_str(&t).unwrap_or(Value::Null), erreur: None, le: l.get(2) });
    }
    let echec = |e: String| Ok(Reponse { trouve: false, donnees: Value::Null, erreur: Some(e), le: None });
    let rep = match etat.http.get(url).header("User-Agent", &r.agent).header("Accept", "application/json").send().await {
        Ok(rep) => rep,
        Err(e) if e.is_timeout() => return echec("la source n'a pas répondu à temps".into()),
        Err(e) => return echec(format!("source injoignable ({})", cause(&e))),
    };
    let statut = rep.status();
    let donnees = if statut == reqwest::StatusCode::NOT_FOUND {
        None
    } else if !statut.is_success() {
        return echec(format!("la source a répondu {statut}"));
    } else {
        match rep.json::<Value>().await {
            Ok(v) => extraire(&v),
            Err(_) => return echec("réponse illisible".into()),
        }
    };
    let trouve = donnees.is_some();
    let texte = donnees.as_ref().map(|d| d.to_string());
    c.execute(
        "insert into ref_en_ligne (source, cle, trouve, donnees) values ($1, $2, $3, $4::text::jsonb)
         on conflict (source, cle) do update set trouve = excluded.trouve, donnees = excluded.donnees, consulte_le = now()",
        &[&source, &cle, &trouve, &texte],
    )
    .await?;
    Ok(Reponse { trouve, donnees: donnees.unwrap_or(Value::Null), erreur: None, le: Some("à l'instant".into()) })
}

/// Cause la plus profonde d'une erreur réseau (certificat refusé, nom inconnu…), en clair.
fn cause(e: &reqwest::Error) -> String {
    let mut s: &dyn std::error::Error = e;
    while let Some(x) = s.source() {
        s = x;
    }
    s.to_string()
}

fn texte(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

// ------------------------------------------------------------------ GUDID

/// Fiche GUDID d'un DI : nom, modèle, référence catalogue, fabricant, terme GMDN, stérilité, usage unique, latex,
/// statut de distribution, et les conditionnements (DI et quantité contenue).
fn extraire_gudid(v: &Value) -> Option<Value> {
    let d = &v["gudid"]["device"];
    if !d.is_object() {
        return None;
    }
    let ids: Vec<Value> = d["identifiers"]["identifier"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|i| json!({"di": i["deviceId"], "type": i["deviceIdType"], "quantite": i["pkgQuantity"], "contient": i["containsDINumber"],
                         "conditionnement": i["pkgType"]}))
        .collect();
    let gmdn = d["gmdnTerms"]["gmdn"].as_array().and_then(|g| g.first()).cloned().unwrap_or(Value::Null);
    Some(json!({
        "nom_commercial": texte(&d["brandName"]),
        "designation": texte(&d["deviceDescription"]),
        "modele": texte(&d["versionModelNumber"]),
        "reference_fabricant": texte(&d["catalogNumber"]),
        "fabricant": texte(&d["companyName"]),
        "gmdn": texte(&gmdn["gmdnPTName"]),
        "implantable": gmdn["implantable"],
        "sterile": d["sterilization"]["deviceSterile"],
        "sterilisation_avant_usage": d["sterilization"]["sterilizationPriorToUse"],
        "usage_unique": d["singleUse"],
        "latex": d["labeledContainsNRL"],
        "lot": d["lotBatch"], "serie": d["serialNumber"], "peremption": d["expirationDate"],
        "statut": texte(&d["deviceCommDistributionStatus"]),
        "identifiants": ids,
    }))
}

// ------------------------------------------------------------------ Open Facts

const OPEN_FACTS: &[&str] = &["openbeautyfacts", "openproductsfacts", "openfoodfacts"];

fn extraire_open_facts(v: &Value) -> Option<Value> {
    if v["status"].as_i64() != Some(1) {
        return None;
    }
    let p = &v["product"];
    Some(json!({
        "nom": texte(&p["product_name_fr"]).or_else(|| texte(&p["product_name"])),
        "marque": texte(&p["brands"]),
        "quantite": texte(&p["quantity"]),
        "categories": p["categories_tags"].as_array().map(|c| c.iter().take(6).cloned().collect::<Vec<_>>()),
        "image": texte(&p["image_front_url"]),
        "adresse": format!("https://world.{}.org/product/{}", v["_source"].as_str().unwrap_or_default(), texte(&p["code"]).unwrap_or_default()),
    }))
}

// ------------------------------------------------------------------ Identification d'un code

/// Clés à essayer pour un GTIN lu : tel quel, et sur 13 chiffres s'il commence par 0 (EAN-13 des bases grand public).
fn ean(code: &str) -> Option<String> {
    if !(8..=14).contains(&code.len()) || !code.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(if code.len() == 14 && code.starts_with('0') { code[1..].to_string() } else { code.to_string() })
}

/// `GET /api/identifier?code=…[&en_ligne=auto|oui|non]` : ce que l'on sait d'un code scanné. `lu` : sa lecture (GTIN,
/// lot, péremption, série) ; `cip` : la présentation de la BDPM ; `eudamed` : le dispositif (et le niveau qui porte le
/// code) ; `en_ligne` : chaque source interrogée ; `proposition` : de quoi préremplir un article et sa référence.
/// En ligne « auto » : seulement si les référentiels importés ne connaissent pas le code.
#[utoipa::path(
    get, path = "/api/identifier", tag = "Codes", params(("code" = String, Query), ("en_ligne" = Option<String>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn identifier(State(etat): State<Arc<Etat>>, params: Params) -> Result<Response, Erreur> {
    let brut = params.texte("code")
        .ok_or_else(|| Erreur::invalide("Code à identifier"))?;
    let mut lu = gs1::lire(&brut);
    let r = reglages(&etat).await?;
    let mode = params.brut("en_ligne").unwrap_or("auto").to_string();

    // HIBC : le DI se lit mieux par le décodeur de GUDID quand la structure est inhabituelle.
    let c = etat.pool.get().await?;
    let officiel: String = c
        .query_one(
            "with cle as (select cle_code('iud_id', $1) as k)
             select json_build_object(
                'cip', (select to_json(p) from ref_cip p
                         where $1 ~ '^0?[0-9]{13}$' and p.cip13 = right($1, 13) and right($1, 13) like '340%'),
                'eudamed', (select to_jsonb(e) - 'cles' - 'recherche'
                                   || jsonb_build_object('niveau', case when cle_code('iud_id', e.primary_di) = cle.k then 'principal'
                                                                       when cle_code('iud_id', e.unite_utilisation) = cle.k then 'unite'
                                                                       else 'conditionnement' end)
                              from ref_eudamed e, cle where e.cles @> array[cle.k]
                             order by cle_code('iud_id', e.primary_di) = cle.k desc, e.sur_le_marche desc limit 1),
                'imports', (select json_object_agg(source, json_build_object('version', version, 'le', importe_le)) from ref_import
                             where source in ('ref_cip', 'ref_eudamed'))
             )::text from cle",
            &[&lu.code],
        )
        .await?
        .get(0);
    drop(c);
    let officiel: Value = serde_json::from_str(&officiel).unwrap_or(Value::Null);
    let connu = !officiel["cip"].is_null() || !officiel["eudamed"].is_null();

    let mut sources: Vec<Value> = Vec::new();
    let interroger = r.actif && (mode == "oui" || (mode == "auto" && !connu));
    if interroger {
        if lu.norme == "hibc" {
            let url = format!("https://accessgudid.nlm.nih.gov/api/v3/parse_udi.json?udi={}", encoder(&brut));
            let p = consulter(&etat, &r, "gudid_lecture", &brut, &url, |v| texte(&v["di"]).map(|d| json!(d))).await?;
            if let Some(di) = p.donnees.as_str() {
                lu.code = di.to_string();
            }
        }
        let numerique = lu.code.bytes().all(|b| b.is_ascii_digit());
        // CIP français (340…) : ni GUDID ni Open Facts ne les connaissent.
        if !(numerique && ean(&lu.code).is_some_and(|e| e.starts_with("340"))) {
            let url = format!("https://accessgudid.nlm.nih.gov/api/v3/devices/lookup.json?di={}", encoder(&lu.code));
            let g = consulter(&etat, &r, "gudid", &lu.code, &url, extraire_gudid).await?;
            let trouve = g.trouve;
            sources.push(g.json("gudid"));
            if let (false, Some(e)) = (trouve, ean(&lu.code)) {
                for s in OPEN_FACTS {
                    let url = format!(
                        "https://world.{s}.org/api/v2/product/{e}.json?fields=code,product_name,product_name_fr,brands,quantity,categories_tags,image_front_url"
                    );
                    let nom = s.to_string();
                    let o = consulter(&etat, &r, s, &e, &url, move |v| {
                        let mut v = v.clone();
                        v["_source"] = json!(nom);
                        extraire_open_facts(&v)
                    })
                    .await?;
                    let fin = o.trouve;
                    sources.push(o.json(s));
                    if fin {
                        break;
                    }
                }
            }
        }
    }

    let proposition = proposer(&officiel, &sources);
    let t = json!({
        "lu": lu.json(), "cip": officiel["cip"], "eudamed": officiel["eudamed"], "imports": officiel["imports"],
        "en_ligne": sources, "consultation_en_ligne": r.actif, "proposition": proposition,
    });
    Ok(reponse::json(t))
}

/// Ce que l'on reprendrait pour créer l'article et sa référence, de la source la plus sûre : BDPM, EUDAMED, GUDID,
/// puis Open Facts.
fn proposer(officiel: &Value, sources: &[Value]) -> Value {
    let c = &officiel["cip"];
    if !c.is_null() {
        return json!({"source": "BDPM", "designation": c["specialite"], "laboratoire": c["titulaire"], "cip13": c["cip13"],
                      "cip7": c["cip7"], "ucd7": c["ucd7"], "champs": "@medicament"});
    }
    let e = &officiel["eudamed"];
    if !e.is_null() {
        let nom = [&e["nom_commercial"], &e["designation"]].iter().filter_map(|v| texte(v)).collect::<Vec<_>>();
        let nom = if nom.len() == 2 && nom[1].to_lowercase().contains(&nom[0].to_lowercase()) { vec![nom[1].clone()] } else { nom };
        return json!({"source": "EUDAMED", "designation": nom.join(" – "), "laboratoire": e["fabricant"],
                      "reference_fabricant": e["reference_fabricant"], "classe_dm": e["classe_dm"], "sterile": e["sterile"],
                      "implantable": e["implantable"], "iud_id": e["primary_di"], "champs": "@dm"});
    }
    for s in sources.iter().filter(|s| s["trouve"] == json!(true)) {
        let d = &s["donnees"];
        if s["source"] == "gudid" {
            let nom = [&d["nom_commercial"], &d["designation"]].iter().filter_map(|v| texte(v)).collect::<Vec<_>>().join(" – ");
            return json!({"source": "GUDID", "designation": nom, "laboratoire": d["fabricant"],
                          "reference_fabricant": d["reference_fabricant"].as_str().or(d["modele"].as_str()),
                          "sterile": d["sterile"], "usage_unique": d["usage_unique"], "implantable": d["implantable"], "champs": "@dm"});
        }
        let nom = [texte(&d["nom"]), texte(&d["quantite"])].into_iter().flatten().collect::<Vec<_>>().join(", ");
        return json!({"source": s["libelle"], "designation": nom, "laboratoire": d["marque"], "champs": "economat"});
    }
    Value::Null
}

/// Encodage d'un paramètre d'adresse (caractères hors lettres et chiffres en %XX).
fn encoder(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

// ------------------------------------------------------------------ Entreprises

/// Adresse postale d'un établissement du répertoire : numéro, voie, complément (sans code postal ni commune).
fn voie(s: &Value) -> Option<String> {
    let parties: Vec<String> = ["numero_voie", "indice_repetition", "type_voie", "libelle_voie"]
        .iter()
        .filter_map(|k| texte(&s[*k]))
        .collect();
    let mut a = parties.join(" ");
    if let Some(c) = texte(&s["complement_adresse"]) {
        a = if a.is_empty() { c } else { format!("{c}, {a}") };
    }
    (!a.is_empty()).then_some(a)
}

fn extraire_entreprises(v: &Value) -> Option<Value> {
    let l: Vec<Value> = v["results"]
        .as_array()?
        .iter()
        // Sociétés seulement : un entrepreneur individuel (nature juridique 1000) est une personne, pas un fournisseur.
        .filter(|e| !e["nature_juridique"].as_str().is_some_and(|n| n.starts_with('1')))
        .map(|e| {
            let s = &e["siege"];
            json!({
                "siren": e["siren"], "siret": s["siret"], "nom": texte(&e["nom_raison_sociale"]).or_else(|| texte(&e["nom_complet"])),
                "nom_complet": e["nom_complet"], "sigle": e["sigle"],
                "adresse": voie(s), "code_postal": s["code_postal"],
                "commune": texte(&s["libelle_commune"]).or_else(|| texte(&s["libelle_commune_etranger"])),
                "pays": s["libelle_pays_etranger"],
                "naf": e["activite_principale"], "categorie": e["categorie_entreprise"],
                "actif": e["etat_administratif"] == json!("A"), "etablissements_ouverts": e["nombre_etablissements_ouverts"],
            })
        })
        .collect();
    (!l.is_empty()).then(|| json!(l))
}

/// `GET /api/en_ligne/entreprises?q=nom, SIREN ou SIRET` : sociétés du répertoire des entreprises (INSEE), avec leur
/// siège (SIRET, adresse), leur activité et si elles sont en activité. Ni les dirigeants ni les entrepreneurs individuels
/// (des personnes) ne sont repris.
#[utoipa::path(get, path = "/api/en_ligne/entreprises", tag = "Codes", params(("q" = String, Query)), responses((status = 200, body = Value)))]
pub async fn entreprises(State(etat): State<Arc<Etat>>, params: Params) -> Result<Response, Erreur> {
    let q = params.brut("q").map(|q| q.split_whitespace().collect::<Vec<_>>().join(" ")).unwrap_or_default();
    if q.chars().count() < 3 {
        return Err(Erreur::invalide("Au moins 3 caractères (nom, SIREN ou SIRET)"));
    }
    let r = reglages(&etat).await?;
    if !r.actif {
        return Err(Erreur::conflit("Consultation en ligne désactivée (Paramètres, Sources en ligne)"));
    }
    // Un SIRET se cherche par son SIREN (9 premiers chiffres) ; le siège est rendu.
    let cherche: String = q.chars().filter(|c| !c.is_whitespace()).collect();
    let q = if cherche.len() == 14 && cherche.bytes().all(|b| b.is_ascii_digit()) { cherche[..9].to_string() } else { q };
    let url = format!("https://recherche-entreprises.api.gouv.fr/search?q={}&per_page=10", encoder(&q));
    let rep = consulter(&etat, &r, "entreprises", &q.to_lowercase(), &url, extraire_entreprises).await?;
    if let Some(e) = rep.erreur {
        return Err(Erreur::source_externe(format!("Répertoire des entreprises : {e}")));
    }
    Ok(reponse::json(rep.json("entreprises")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ean_et_encodage() {
        assert_eq!(ean("00887517294364").as_deref(), Some("0887517294364"));
        assert_eq!(ean("3400932922277").as_deref(), Some("3400932922277"));
        assert_eq!(ean("+H123"), None);
        assert_eq!(encoder("a b/é"), "a%20b%2F%C3%A9");
    }
}
