//! API générique des fichiers de base : liste, création, modification, suppression.
//!
//! Les noms de table et de colonne viennent uniquement de `schema::ENTITES` ; les valeurs passent
//! toujours en paramètres SQL (le corps JSON entier est lu par `json_populate_record`).

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Map, Value};
use tokio_postgres::error::SqlState;
use tokio_postgres::types::ToSql;

use crate::schema::{self, Champ, Entite, Genre};
use crate::Etat;

pub struct Erreur(pub StatusCode, pub String);

impl IntoResponse for Erreur {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "erreur": self.1 }))).into_response()
    }
}

impl From<tokio_postgres::Error> for Erreur {
    fn from(e: tokio_postgres::Error) -> Self {
        let Some(db) = e.as_db_error() else {
            return Erreur(StatusCode::SERVICE_UNAVAILABLE, format!("Base de données injoignable : {e}"));
        };
        let code = db.code();
        let table = db.table().unwrap_or("");
        let libelle = |col: &str| -> String {
            schema::ENTITES
                .iter()
                .find(|e| e.table == table)
                .and_then(|e| e.champ(col))
                .map(|c| c.libelle.to_string())
                .unwrap_or_else(|| col.to_string())
        };
        let (statut, msg) = if *code == SqlState::UNIQUE_VIOLATION {
            // Détail : « Key (col1, col2)=(v1, v2) already exists. »
            let detail = db.detail().unwrap_or("");
            let cles = detail.split_once('(').and_then(|(_, r)| r.split_once(')')).map(|(c, _)| c).unwrap_or("");
            let noms: Vec<String> = cles.split(", ").filter(|c| !c.is_empty()).map(libelle).collect();
            (StatusCode::CONFLICT, format!("Une fiche existe déjà avec la même valeur : {}", noms.join(", ")))
        } else if *code == SqlState::FOREIGN_KEY_VIOLATION {
            let detail = db.detail().unwrap_or("");
            let msg = if detail.contains("still referenced") || detail.contains("toujours référencée")
                || db.message().starts_with("update or delete") || db.message().contains("UPDATE ou DELETE")
            {
                "D'autres fiches sont liées à celle-ci : décochez plutôt « Actif »"
            } else {
                "La fiche liée choisie n'existe pas"
            };
            (StatusCode::CONFLICT, msg.to_string())
        } else if *code == SqlState::NOT_NULL_VIOLATION {
            (StatusCode::BAD_REQUEST, format!("Champ obligatoire : {}", libelle(db.column().unwrap_or("?"))))
        } else if *code == SqlState::CHECK_VIOLATION {
            let contrainte = db.constraint().unwrap_or("");
            let msg = match contrainte {
                "dmi_tracabilite" => "Un DMI doit avoir le lot ou le n° de série obligatoire, à la réception et à la sortie".to_string(),
                "liste_medicament" => "Seul un médicament peut relever des listes I et II ou des stupéfiants".to_string(),
                "mds_tracabilite" => "Un médicament dérivé du sang doit avoir le lot obligatoire à la réception et à la sortie".to_string(),
                "reception_intervention" => "Prêt : indiquez la date prévue de l'intervention".to_string(),
                "convention_depot_ligne_quantite_check" => "Quantité convenue : un nombre supérieur à zéro".to_string(),
                "convention_depot_dates" => "La convention finit avant de commencer".to_string(),
                "commande_ligne_nombre_check" => "Quantité commandée : un nombre supérieur à zéro".to_string(),
                "mouvement_indication_forme" => "Code d'indication : I, S, N, C, R ou D suivi de 6 caractères (ex. I000034)".to_string(),
                "facture_sejour_forme" => "N° de facture : 9 chiffres au plus, différent de zéro".to_string(),
                "connexion_envoi_complet" => "Envoi à la facturation : l'adresse et le port vont ensemble".to_string(),
                "magasin_source_soi" => "Un magasin ne s'approvisionne pas lui-même".to_string(),
                "magasin_pui_economat" => "Un magasin d'économat ne dépend pas d'une PUI".to_string(),
                "magasin_pui_obligatoire" => "Un magasin de PUI doit être rattaché à une PUI".to_string(),
                "classe_dm_nature" => "La classe de DM ne s'applique qu'aux dispositifs médicaux".to_string(),
                c => match c.strip_prefix(&format!("{table}_")).and_then(|c| c.strip_suffix("_check")) {
                    Some(col) if !col.is_empty() && schema::ENTITES.iter().any(|e| e.table == table && e.champ(col).is_some()) => {
                        format!("Valeur invalide : {}", libelle(col))
                    }
                    _ => "Valeurs incohérentes (dates, bornes ou quantités)".to_string(),
                },
            };
            (StatusCode::BAD_REQUEST, msg)
        } else if *code == SqlState::QUERY_CANCELED {
            (StatusCode::SERVICE_UNAVAILABLE, "Calcul trop long, interrompu : réessayez dans un moment".to_string())
        } else {
            (StatusCode::BAD_REQUEST, db.message().to_string())
        };
        Erreur(statut, msg)
    }
}

impl From<deadpool_postgres::PoolError> for Erreur {
    fn from(e: deadpool_postgres::PoolError) -> Self {
        Erreur(StatusCode::SERVICE_UNAVAILABLE, format!("Base de données injoignable : {e}"))
    }
}

fn introuvable() -> Erreur {
    Erreur(StatusCode::NOT_FOUND, "Fichier inconnu".into())
}

fn entite(nom: &str) -> Result<&'static Entite, Erreur> {
    schema::trouver(nom).ok_or_else(introuvable)
}

pub fn json_brut(texte: String, statut: StatusCode) -> Response {
    (statut, [(header::CONTENT_TYPE, "application/json; charset=utf-8")], texte).into_response()
}

/// Description des fichiers, avec les types de produits et les paramètres généraux du moment : la liste
/// des natures (article, famille, référentiel utilisé) vient de la table des types.
pub async fn schema_json(State(etat): State<Arc<Etat>>) -> Result<Json<Value>, Erreur> {
    let c = etat.pool.get().await?;
    let lire = |t: String| serde_json::from_str::<Value>(&t).unwrap_or(Value::Null);
    let natures = lire(c
        .query_one("select coalesce(json_agg(n order by n.ordre, n.libelle), '[]')::text from nature n", &[])
        .await?
        .get(0));
    let roles = lire(c
        .query_one("select coalesce(json_agg(r order by r.ordre, r.libelle), '[]')::text from role_magasin r", &[])
        .await?
        .get(0));
    let types_emplacement = lire(c
        .query_one("select coalesce(json_agg(r order by r.ordre, r.libelle), '[]')::text from type_emplacement r", &[])
        .await?
        .get(0));
    let statuts = lire(c
        .query_one("select coalesce(json_agg(r order by r.ordre, r.libelle), '[]')::text from statut_article r", &[])
        .await?
        .get(0));
    // Métiers actifs, avec leurs types de produits et les rôles de leurs lieux de travail.
    let metiers = lire(c
        .query_one(
            "select coalesce(json_agg(x order by x.ordre, x.libelle), '[]')::text from (
                select m.*, array(select n.nature from metier_nature n where n.metier_id = m.id order by n.nature) natures,
                       array(select r.role from metier_role r where r.metier_id = m.id order by r.role) roles
                  from metier m where m.actif) x",
            &[],
        )
        .await?
        .get(0));
    let parametres = lire(c
        .query_one("select coalesce(json_object_agg(cle, valeur), '{}')::text from parametre", &[])
        .await?
        .get(0));
    let choix: Vec<Value> = natures
        .as_array()
        .map(|v| v.iter().filter(|n| n["actif"] == json!(true)).map(|n| json!([n["code"], n["libelle"]])).collect())
        .unwrap_or_default();
    // Tous les rôles (un inactif doit rester lisible sur les magasins qui le portent).
    let choix_roles: Vec<Value> = roles
        .as_array()
        .map(|v| v.iter().map(|r| json!([r["code"], r["libelle"]])).collect())
        .unwrap_or_default();
    let choix_types: Vec<Value> = types_emplacement
        .as_array()
        .map(|v| v.iter().map(|r| json!([r["code"], r["libelle"]])).collect())
        .unwrap_or_default();
    let choix_statuts: Vec<Value> = statuts
        .as_array()
        .map(|v| v.iter().map(|r| json!([r["code"], r["libelle"]])).collect())
        .unwrap_or_default();
    let mut d = schema::description();
    for e in d["entites"].as_array_mut().into_iter().flatten() {
        let (magasin, emplacement) = (e["nom"] == "magasin" || e["nom"] == "metier_role", e["nom"] == "emplacement");
        let article = e["nom"] == "article";
        for champ in e["champs"].as_array_mut().into_iter().flatten() {
            if champ["col"] == "nature" && champ["genre"] == "choix" {
                champ["extra"] = json!(choix);
            }
            if magasin && champ["col"] == "role" {
                champ["extra"] = json!(choix_roles);
            }
            if article && champ["col"] == "statut" {
                champ["extra"] = json!(choix_statuts);
            }
            if emplacement && champ["col"] == "type" {
                champ["extra"] = json!(choix_types);
            }
        }
    }
    d["natures"] = natures;
    d["roles_magasin"] = roles;
    d["types_emplacement"] = types_emplacement;
    d["statuts_article"] = statuts;
    d["metiers"] = metiers;
    d["parametres"] = parametres;
    Ok(Json(d))
}

/// `GET /api/parametres` : les paramètres généraux, avec leur libellé et leur aide.
pub async fn parametres(State(etat): State<Arc<Etat>>) -> Result<Response, Erreur> {
    let c = etat.pool.get().await?;
    let texte: String = c
        .query_one("select coalesce(json_agg(p order by p.groupe, p.ordre), '[]')::text from parametre p", &[])
        .await?
        .get(0);
    Ok(json_brut(texte, StatusCode::OK))
}

/// `PUT /api/parametres` `{cle: valeur, …}` : chaque valeur est vérifiée selon son genre.
pub async fn modifier_parametres(
    State(etat): State<Arc<Etat>>,
    Json(corps): Json<Map<String, Value>>,
) -> Result<Response, Erreur> {
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    for (cle, v) in &corps {
        let valeur = match v {
            Value::String(s) => s.trim().to_string(),
            Value::Bool(b) => (if *b { "oui" } else { "non" }).to_string(),
            Value::Number(n) => n.to_string(),
            _ => return Err(Erreur(StatusCode::BAD_REQUEST, format!("Valeur illisible pour « {cle} »"))),
        };
        let ligne = tx
            .query_opt("select libelle, genre, choix from parametre where cle = $1", &[cle])
            .await?
            .ok_or_else(|| Erreur(StatusCode::BAD_REQUEST, format!("Paramètre inconnu : {cle}")))?;
        let (libelle, genre, choix): (String, String, Option<Vec<String>>) = (ligne.get(0), ligne.get(1), ligne.get(2));
        let valide = match genre.as_str() {
            "entier" => valeur.parse::<i64>().map(|n| n >= 0).unwrap_or(false),
            "booleen" => valeur == "oui" || valeur == "non",
            "choix" => choix.unwrap_or_default().contains(&valeur),
            _ => !valeur.is_empty(),
        };
        if !valide {
            return Err(Erreur(StatusCode::BAD_REQUEST, format!("Valeur refusée pour « {libelle} » : {valeur}")));
        }
        tx.execute("update parametre set valeur = $2 where cle = $1", &[cle, &valeur]).await?;
    }
    tx.commit().await?;
    parametres(State(etat)).await
}

/// `GET /api/e/{entite}/valeurs/{col}?q=texte` : valeurs déjà saisies d'un champ texte (laboratoire,
/// forme…), les plus fréquentes d'abord, pour les proposer dans la recherche (`labo:zim` → ZIMMER…).
pub async fn valeurs(
    State(etat): State<Arc<Etat>>,
    Path((nom, col)): Path<(String, String)>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Response, Erreur> {
    let e = entite(&nom)?;
    let c = e
        .champ(&col)
        .filter(|c| matches!(c.genre, Genre::Texte) && c.derive.is_empty())
        .ok_or_else(introuvable)?;
    let q = params.get("q").map(|s| s.trim().to_string()).unwrap_or_default();
    let sql = format!(
        "select coalesce(json_agg(json_build_object('valeur', v, 'nombre', n) order by n desc, v), '[]')::text
           from (select t.{0} as v, count(*) as n from {1} t
                  where t.{0} is not null and t.{0} <> '' and sans_accent(t.{0}) like '%' || sans_accent($1) || '%'
                  group by t.{0} order by count(*) desc, t.{0} limit 12) x",
        c.col, e.table
    );
    let c = etat.pool.get().await?;
    let texte: String = c.query_one(&sql, &[&q]).await?.get(0);
    Ok(json_brut(texte, StatusCode::OK))
}

/// Liens déduits (ex. établissement d'un emplacement) : colonnes calculées à la lecture.
fn colonnes_derivees(e: &Entite) -> String {
    e.champs
        .iter()
        .filter(|c| !c.derive.is_empty())
        .map(|c| format!(", ({}) as {}", c.derive, c.col))
        .collect()
}

/// Colonne d'une liste : un champ du fichier, ou celui d'une fiche qu'il relie (« article_id.designation »).
/// Rend le champ et son expression SQL, lue sur la ligne `alias`.
fn colonne(e: &'static Entite, nom: &str, alias: &str) -> Option<(&'static Champ, String)> {
    // Un champ déduit s'écrit avec l'alias `t` ; dans la page déjà choisie (`x`), il est devenu une colonne.
    let sur_ligne = |c: &Champ| if c.derive.is_empty() || alias != "t" { format!("{alias}.{}", c.col) } else { format!("({})", c.derive) };
    let Some((lien, sous)) = nom.split_once('.') else {
        return e.champ(nom).map(|c| (c, sur_ligne(c)));
    };
    let (lien, Genre::Ref(cible)) = e.champ(lien).map(|c| (c, &c.genre))? else { return None };
    let cible = schema::trouver(cible)?;
    let c = cible.champ(sous)?;
    let valeur = if c.derive.is_empty() { format!("t.{}", c.col) } else { format!("({})", c.derive) };
    // Le lien est lu avant d'entrer dans la fiche liée, qui s'appelle `t` elle aussi.
    Some((c, format!(
        "(select _cible.v from (select {} as id) _lien cross join lateral (select {valeur} as v from {} t where t.id = _lien.id) _cible)",
        sur_ligne(lien), cible.table
    )))
}

/// Étiquette de la fiche que désigne `valeur`.
fn etiquette_de(cible: &Entite, valeur: &str) -> String {
    format!(
        "(select _cible.v from (select {valeur} as id) _lien cross join lateral (select {} as v from {} t where t.id = _lien.id) _cible)",
        cible.etiquette, cible.table
    )
}

/// Filtre `:col` : « vide », « rempli », ou des bornes (« >=2026-12-01 <2027-01-01 », « >10 », « =5 ») sur une date ou un nombre.
fn condition_bornes(c: &Champ, valeur: &str, bornes: &str) -> Result<String, Erreur> {
    match bornes.trim() {
        "vide" => return Ok(format!("coalesce({valeur}::text, '') = ''")),
        "rempli" => return Ok(format!("coalesce({valeur}::text, '') <> ''")),
        _ => {}
    }
    let refus = || Erreur(StatusCode::BAD_REQUEST, format!("Filtre illisible pour « {} » : {bornes}", c.libelle));
    let date = matches!(c.genre, Genre::Date | Genre::Horodatage);
    if !date && !matches!(c.genre, Genre::Entier | Genre::Decimal) {
        return Err(refus());
    }
    let mut conds = Vec::new();
    for b in bornes.split_whitespace() {
        let op = [">=", "<=", ">", "<", "="].into_iter().find(|op| b.starts_with(op)).ok_or_else(refus)?;
        let v = &b[op.len()..];
        // Seuls des chiffres passent dans la requête ; une date impossible est refusée ici plutôt que par la base.
        let lu = if date { date_sql(v) } else { nombre_sql(v) };
        conds.push(format!("{valeur} {op} {}", lu.ok_or_else(refus)?));
    }
    if conds.is_empty() { Err(refus()) } else { Ok(format!("({})", conds.join(" and "))) }
}

/// Le texte contient le paramètre `$n`, sans tenir compte des majuscules ni des accents (« parace » trouve « Paracétamol »).
fn contient(texte: &str, n: usize) -> String {
    format!("sans_accent({texte}) like '%' || sans_accent(${n}) || '%'")
}

/// Date « 2026-12-31 » qui existe au calendrier.
fn date_sql(v: &str) -> Option<String> {
    let n: Vec<u32> = v.split('-').map(|x| x.parse().ok().filter(|_| x.chars().all(|c| c.is_ascii_digit()))).collect::<Option<_>>()?;
    let &[a, m, j] = n.as_slice() else { return None };
    let jours = match m {
        2 if (a % 4 == 0 && a % 100 != 0) || a % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return None,
    };
    ((1..=9999).contains(&a) && (1..=jours).contains(&j)).then(|| format!("date '{a:04}-{m:02}-{j:02}'"))
}

fn nombre_sql(v: &str) -> Option<String> {
    let chiffres = v.strip_prefix('-').unwrap_or(v);
    let valide = chiffres.len() <= 20
        && chiffres.starts_with(|c: char| c.is_ascii_digit())
        && chiffres.ends_with(|c: char| c.is_ascii_digit())
        && chiffres.chars().all(|c| c.is_ascii_digit() || c == '.')
        && chiffres.matches('.').count() <= 1;
    valide.then(|| format!("({v})"))
}

/// `GET /api/e/{entite}?q=texte&col=valeur&~col=valeur&limit=n&_utilisable_par=etab` : lignes triées par
/// étiquette (5 000 au plus), avec l'étiquette de chaque lien affiché en colonne (`_l_<col>`).
/// `~col` : la valeur, ou vide (ex. : familles d'un référentiel et familles communes).
/// `_utilisable_par` (articles) : articles des référentiels qu'utilise l'établissement.
/// `_reception` (magasins) : magasins pouvant recevoir cet article d'un fournisseur.
/// `_en_stock` (articles) : articles en stock dans ce magasin.
/// `_lieu` : lignes d'une pharmacie ou d'un économat (magasins commandés ensemble) ; `_attendue`, `_peremption`,
/// `_rupture`, `_a_remplir`, `_depuis` : travail en attente (accueil).
/// `%col`, `^col`, `!col`, `:col` : contient (chaque mot ; sur un lien, dans son étiquette), commence par, sauf, bornes
/// (voir `condition_bornes`). Une colonne peut être celle d'une fiche liée : `article_id.designation`.
/// `_cols=a,b.c` : colonnes affichées en plus (fiches liées, étiquettes des liens hors des colonnes d'origine).
/// `tri=col` / `tri=-col` : ordre d'une colonne ; `offset=n` : page suivante (avec `limit`).
/// En-tête `X-Total` : nombre de lignes sans la limite (`limit=0` : seulement ce nombre).
pub async fn lister(
    State(etat): State<Arc<Etat>>,
    Path(nom): Path<String>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Response, Erreur> {
    let e = entite(&nom)?;
    let limite = params.get("limit").and_then(|s| s.parse::<i64>().ok()).unwrap_or(5000).clamp(0, 5000);
    let mut conds: Vec<String> = Vec::new();
    let mut vals: Vec<String> = Vec::new();
    if let Some(q) = params.get("q").filter(|q| !q.trim().is_empty()) {
        let textes: Vec<String> = e
            .champs
            .iter()
            // Les champs déduits n'existent pas dans la table : ils ne servent pas à la recherche.
            .filter(|c| matches!(c.genre, Genre::Texte) && c.derive.is_empty())
            .map(|c| format!("t.{}", c.col))
            .collect();
        // Fiches liées montrées en colonne (prix : article et fournisseur) : un mot peut aussi se trouver dans leur
        // libellé (« zopiclone » trouve les prix de l'article). Les fiches liées qui conviennent sont cherchées une
        // fois (`t` y désigne la fiche liée), puis les lignes qui pointent vers elles.
        let liees: Vec<(&str, &Entite)> = e
            .champs
            .iter()
            .filter(|c| c.liste && c.derive.is_empty())
            .filter_map(|c| match c.genre {
                Genre::Ref(cible) => schema::trouver(cible).filter(|ce| ce.table != e.table).map(|ce| (c.col, ce)),
                _ => None,
            })
            .collect();
        // Chaque mot doit se trouver quelque part, dans n'importe quel ordre : « paracet 500 ».
        for mot in q.split_whitespace().take(8) {
            vals.push(mot.to_string());
            let n = vals.len();
            let champs: Vec<&str> = std::iter::once(e.etiquette).chain(textes.iter().map(String::as_str)).collect();
            let mut ou = vec![contient(&format!("concat_ws(' ', {})", champs.join(", ")), n)];
            for (col, ce) in &liees {
                ou.push(format!("t.{col} in (select t.id from {} t where {})", ce.table, contient(ce.etiquette, n)));
            }
            // Un article se trouve aussi par ses références (laboratoire, nom commercial, CIP, UCD, LPP) et ses codes-barres.
            if e.table == "article" {
                ou.push(format!(
                    "t.id in (select r.article_id from reference r where {})",
                    contient("concat_ws(' ', r.designation, r.laboratoire, r.reference_fabricant, r.cip13, r.cip7, r.ucd13, r.ucd7, r.lpp)", n)
                ));
                ou.push(format!("t.id in (select b.article_id from code_barre b where b.valeur ilike '%' || ${n} || '%')"));
            }
            conds.push(format!("({})", ou.join(" or ")));
        }
    }
    for (k, v) in &params {
        // `%col` : contient ; `^col` : commence par ; `!col` : tout sauf cette valeur ; `:col` : bornes, vide ou rempli.
        if let Some(op) = k.chars().next().filter(|c| matches!(c, '%' | '^' | '!' | ':')) {
            let Some((c, valeur)) = colonne(e, &k[1..], "t") else { continue };
            if op == ':' {
                conds.push(condition_bornes(c, &valeur, v)?);
                continue;
            }
            if op == '%' {
                let cible = match c.genre { Genre::Ref(cible) => schema::trouver(cible), _ => None };
                // Chaque mot, dans n'importe quel ordre ; sur un lien, dans l'étiquette de la fiche liée.
                for mot in v.split_whitespace().take(8) {
                    vals.push(mot.to_string());
                    let n = vals.len();
                    conds.push(match cible {
                        Some(ce) => format!("{valeur} in (select t.id from {} t where {})", ce.table, contient(ce.etiquette, n)),
                        None => contient(&format!("{valeur}::text"), n),
                    });
                }
                continue;
            }
            vals.push(v.clone());
            let n = vals.len();
            conds.push(if op == '^' { format!("sans_accent({valeur}::text) like sans_accent(${n}) || '%'") } else { format!("{valeur}::text is distinct from ${n}") });
            continue;
        }
        // Valeur exacte d'une colonne de fiche liée (type de l'article d'une ligne de stock).
        if k.contains('.') {
            if let Some((_, valeur)) = colonne(e, k, "t") {
                vals.push(v.clone());
                conds.push(format!("{valeur}::text = ${}", vals.len()));
            }
            continue;
        }
        let filtre_special = match (k.as_str(), e.table) {
            ("_reception", "magasin") => Some("magasin_peut_recevoir(t.id, $::text::bigint)"),
            // Magasins qui reçoivent des fournisseurs (livraison d'une commande).
            ("_livrable", "magasin") => Some("(t.type <> 'service' and (t.magasin_source_id is null or t.reception_directe) and $::text <> '')"),
            // Établissements dont ce magasin peut garder le stock ; UF qu'il peut servir.
            ("_admis_magasin", "etablissement") => Some("proprietaire_admis($::text::bigint, t.id)"),
            ("_admis_magasin", "uf") => Some("proprietaire_admis($::text::bigint, t.etablissement_id)"),
            // Magasin par défaut de son établissement, pour la pharmacie (« pui ») ou l'économat (arrivée d'un transfert).
            ("_defaut_site", "magasin") => Some("t.id = magasin_defaut(t.etablissement_id, $::text)"),
            // UF dont ce lieu sert la dotation (au moins un article de son circuit).
            ("_en_dotation", "uf") => Some(
                "exists (select 1 from dotation d join article a on a.id = d.article_id join nature n on n.code = a.nature, magasin m
                          where d.uf_id = t.id and d.actif and a.actif and m.id = $::text::bigint
                            and (n.circuit = 'economat') = (m.type = 'economat'))",
            ),
            ("_en_stock", "article") => Some(
                "exists (select 1 from stock s where s.article_id = t.id and s.magasin_id = $::text::bigint and s.quantite > 0)",
            ),
            ("_en_stock_lieu", "article") => Some(
                "exists (select 1 from stock s where s.article_id = t.id and s.quantite > 0
                          and s.magasin_id in (select magasins_commandes_ensemble($::text::bigint)))",
            ),
            // Magasins d'un lieu de travail : ceux de la pharmacie (ou de l'économat) du site, et les armoires qu'ils approvisionnent.
            ("_lieu", "magasin") => Some(
                "(t.id in (select magasins_commandes_ensemble($::text::bigint))
                  or t.magasin_source_id in (select magasins_commandes_ensemble($::text::bigint)))",
            ),
            ("_lieu", "commande" | "reception" | "stock" | "article_magasin" | "convention_depot" | "suivi_depot") => {
                Some("t.magasin_id in (select magasins_commandes_ensemble($::text::bigint))")
            }
            ("_lieu", "bon") => Some(
                "exists (select 1 from magasins_commandes_ensemble($::text::bigint) x(id)
                          where x.id in (t.magasin_id, t.magasin_destination_id))",
            ),
            ("_lieu", "mouvement") => Some(
                "exists (select 1 from magasins_commandes_ensemble($::text::bigint) x(id)
                          where x.id in (t.magasin_source_id, t.magasin_destination_id))",
            ),
            // Commandes à livrer (« oui ») ou dont la livraison est en retard (« retard »).
            // Articles au livret de l'établissement d'un lieu (pharmacie ou économat).
            ("_livret_lieu", "article") => Some(
                "au_livret(t.id, (select m.etablissement_id from magasin m where m.id = $::text::bigint))",
            ),
            ("_attendue", "commande") => Some(
                "(t.statut in ('validee', 'partielle') and ($::text <> 'retard' or t.livraison_prevue < current_date))",
            ),
            // Commandes validées dont le bon n'est pas encore parti chez le fournisseur.
            ("_a_envoyer", "commande") => Some("(t.statut in ('validee', 'partielle') and t.envoyee_le is null and $::text <> '')"),
            // Commandes dont quelque chose a été reçu (à renvoyer au fournisseur).
            ("_recue", "commande") => Some(
                "($::text <> '' and exists (select 1 from mouvement v join commande_ligne l on l.id = v.commande_ligne_id
                          where l.commande_id = t.id and v.type = 'reception'))",
            ),
            // Prêts en attente de pose : tous (« attente »), ou ceux dont l'intervention est passée (« depasse »).
            ("_pret", "stock") => Some(
                "(t.regime = 'pret' and t.quantite > 0 and ($::text <> 'depasse'
                  or (select r.intervention_le from reception r where r.id = t.pret_id) < current_date))",
            ),
            // Sous convention ou en dépôt (« depot ») : sans les produits seulement achetés.
            ("_suivi", "suivi_depot") => Some("((t.convenu is not null or t.depot > 0) and $::text <> '')"),
            // « du..au » : péremption à partir du premier jour et avant le second, l'un ou l'autre facultatif.
            ("_peremption", "stock") => Some(
                "(t.quantite > 0 and t.peremption >= coalesce(nullif(split_part($::text, '..', 1), '')::date, '-infinity')
                  and t.peremption < coalesce(nullif(split_part($::text, '..', 2), '')::date, 'infinity'))",
            ),
            // Articles suivis par un seuil dans ce lieu et dont il ne reste rien d'utilisable.
            ("_rupture", "article") => Some(
                "(t.actif and refus_statut(t.id, 'commandable') is null
                  and exists (select 1 from article_magasin am where am.article_id = t.id and am.actif
                          and coalesce(am.point_commande, am.stock_mini) > 0
                          and am.magasin_id in (select magasins_commandes_ensemble($::text::bigint)))
                  and not exists (select 1 from stock s where s.article_id = t.id and s.quantite > 0 and s.regime <> 'pret'
                          and (s.peremption is null or s.peremption >= current_date)
                          and s.magasin_id in (select magasins_commandes_ensemble($::text::bigint))))",
            ),
            // Dotations que ce lieu sert : selon le circuit de l'article, sa pharmacie ou son économat.
            ("_servie_par", "dotation") => Some(
                "(t.actif and exists (select 1 from article a join nature n on n.code = a.nature, magasin m
                          where a.id = t.article_id and a.actif and m.id = $::text::bigint
                            and (n.circuit = 'economat') = (m.type = 'economat')))",
            ),
            // Articles sous leur seuil dans les armoires que ce lieu réapprovisionne.
            ("_a_remplir", "article_magasin") => Some(
                "(t.actif and exists (select 1 from magasin m where m.id = t.magasin_id and m.actif and m.type = 'service'
                          and m.magasin_source_id in (select magasins_commandes_ensemble($::text::bigint)))
                  and coalesce((select sum(s.quantite) from stock s where s.article_id = t.article_id and s.magasin_id = t.magasin_id
                          and (s.peremption is null or s.peremption >= current_date)), 0) <= coalesce(t.point_commande, t.stock_mini))",
            ),
            // Articles que leur statut laisse commander, réceptionner ou délivrer (« commandable », « receptionnable », « delivrable »).
            ("_permet", "article") => Some("refus_statut(t.id, $::text) is null"),
            // Types de produits d'un métier (« dm,dmi ») : articles, et ce qui désigne un article.
            ("_natures", "article") => Some("t.nature = any(string_to_array($::text, ','))"),
            ("_natures", "stock" | "lot" | "mouvement" | "article_magasin" | "dotation" | "reference" | "article_site" | "commande_ligne" | "suivi_depot") => Some(
                "t.article_id in (select a.id from article a where a.nature = any(string_to_array($::text, ',')))",
            ),
            ("_pui", "mouvement") => Some(
                "exists (select 1 from magasin m where m.id in (t.magasin_source_id, t.magasin_destination_id) and m.pui_id = $::text::bigint)",
            ),
            ("_depuis", "mouvement") => Some("t.le >= $::text::date"),
            // Articles dont une référence porte ce code (CIP, UCD, GTIN, code-barres) ou ce code LPP ; ou ce laboratoire.
            ("_code", "article") => Some(
                "(t.id in (select ac.article_id from article_code ac where ac.code like $::text || '%')
                  or t.id in (select r.article_id from reference r where r.lpp like $::text || '%'))",
            ),
            ("_labo", "article") => Some(
                "t.id in (select r.article_id from reference r where r.actif and sans_accent(r.laboratoire) like '%' || sans_accent($::text) || '%')",
            ),
            // Articles qu'un fournisseur propose (prix actif), retrouvé par son code ou sa raison sociale.
            ("_fournisseur", "article") => Some(
                "exists (select 1 from article_fournisseur af join fournisseur f on f.id = af.fournisseur_id
                          where af.article_id = t.id and af.actif
                            and (f.code = $::text or sans_accent(f.raison_sociale) like '%' || sans_accent($::text) || '%'))",
            ),
            _ => None,
        };
        if let Some(modele) = filtre_special {
            vals.push(v.clone());
            conds.push(modele.replace('$', &format!("${}", vals.len())));
            continue;
        }
        if k == "_utilisable_magasin" && e.table == "article" {
            vals.push(v.clone());
            conds.push(format!(
                "article_utilisable_magasin(t.id, ${}::text::bigint)",
                vals.len()
            ));
            continue;
        }
        if k == "_utilisable_par" && e.table == "article" {
            vals.push(v.clone());
            conds.push(format!("article_utilisable(t.id, ${}::text::bigint)", vals.len()));
            continue;
        }
        let (col, ou_vide) = match k.strip_prefix('~') {
            Some(col) => (col, true),
            None => (k.as_str(), false),
        };
        if let Some(c) = e.champ(col) {
            vals.push(v.clone());
            // Lien déduit : filtré sur son expression.
            if !c.derive.is_empty() {
                conds.push(format!("({})::text = ${}", c.derive, vals.len()));
                continue;
            }
            conds.push(if ou_vide {
                format!("(t.{0}::text = ${1} or t.{0} is null)", c.col, vals.len())
            } else {
                format!("t.{}::text = ${}", c.col, vals.len())
            });
        }
    }
    let filtre = if conds.is_empty() { String::new() } else { format!("where {}", conds.join(" and ")) };
    // Étiquettes des liens affichés en colonne : calculées ici, sans charger les fichiers liés.
    let demandees: Vec<&str> = params.get("_cols").map(|v| v.split(',').take(60).collect()).unwrap_or_default();
    let mut liens: String = e
        .champs
        .iter()
        .filter_map(|c| match c.genre {
            Genre::Ref(cible) if c.liste || demandees.contains(&c.col) => schema::trouver(cible).map(|ce| {
                format!(", (select {} from {} t where t.id = x.{}) as _l_{}", ce.etiquette, ce.table, c.col, c.col)
            }),
            _ => None,
        })
        .collect();
    // Colonnes des fiches liées, sous leur nom entier (« article_id.designation »).
    for nom in demandees.iter().filter(|n| n.contains('.')) {
        let Some((c, valeur)) = colonne(e, nom, "x") else { continue };
        liens += &format!(", {valeur} as \"{nom}\"");
        if let Genre::Ref(cible) = c.genre {
            if let Some(ce) = schema::trouver(cible) {
                liens += &format!(", {} as \"_l_{nom}\"", etiquette_de(ce, &valeur));
            }
        }
    }
    let derives = colonnes_derivees(e);
    // Fichier avec un ordre d'affichage (formes, rôles…) : dans cet ordre, sinon par étiquette.
    // (L'expression de l'étiquette, pas son alias : le tri sert aussi au rang, où l'alias n'existe pas.)
    let tri_t = if e.champ("ordre").is_some() {
        format!("t.ordre, {}", e.etiquette)
    } else if matches!(e.table, "commande" | "reception" | "bon" | "mouvement" | "sejour") {
        "t.id desc".into() // les plus récentes d'abord
    } else {
        e.etiquette.to_string()
    };
    // Fiches proposées en tête, marquées `_d_abord` : `_d_abord=1,2,3` (ex. : fournisseurs des articles affichés) ;
    // `_d_abord_article=id` (magasins) : ceux où l'article a un seuil ou du stock ;
    // `_d_abord_fournisseur=id` (magasins) : ceux où un article ayant un prix actif chez ce fournisseur a un seuil ou du stock.
    let nombres = |k: &str| {
        params.get(k).map(|v| v.trim_matches(',')).filter(|v| !v.is_empty() && v.chars().all(|c| c.is_ascii_digit() || c == ','))
    };
    let d_abord = if let Some(v) = nombres("_d_abord") {
        format!("t.id = any('{{{v}}}'::bigint[])")
    } else if let Some(v) = nombres("_d_abord_article").filter(|_| e.table == "magasin") {
        format!(
            "(exists (select 1 from article_magasin am where am.magasin_id = t.id and am.article_id = {v} and am.actif)
              or exists (select 1 from stock s where s.magasin_id = t.id and s.article_id = {v} and s.quantite > 0))"
        )
    } else if let Some(v) = params.get("_d_abord_fournisseur").filter(|v| e.table == "magasin" && !v.is_empty() && v.chars().all(|c| c.is_ascii_digit())) {
        format!(
            "exists (select 1 from article_fournisseur af where af.fournisseur_id = {v} and af.actif
                      and (exists (select 1 from article_magasin am where am.magasin_id = t.id and am.article_id = af.article_id and am.actif)
                        or exists (select 1 from stock s where s.magasin_id = t.id and s.article_id = af.article_id and s.quantite > 0)))"
        )
    } else {
        "t.id is null".into() // toujours faux (une constante ne se trie pas)
    };
    // `tri=col` ou `tri=-col` : colonne choisie dans la liste, triée ici pour que les pages se suivent.
    // Un lien se trie sur l'étiquette de la fiche liée, un choix sur son libellé ; les vides en dernier.
    let tri_col = params.get("tri").and_then(|v| {
        let (sens, col) = match v.strip_prefix('-') { Some(c) => ("desc", c), None => ("asc", v.as_str()) };
        let (c, valeur) = colonne(e, col, "t")?;
        let expr = match c.genre {
            Genre::Ref(cible) => etiquette_de(schema::trouver(cible)?, &valeur),
            Genre::Choix(v) => format!(
                "(case {valeur}::text {} else {valeur}::text end)",
                v.iter().map(|(k, l)| format!("when '{}' then '{}'", k.replace('\'', "''"), l.replace('\'', "''"))).collect::<String>()
            ),
            _ => valeur,
        };
        Some(format!("{expr} {sens} nulls last"))
    });
    let tri_t = match &tri_col {
        Some(t) => format!("{t}, {tri_t}"),
        None => tri_t.to_string(),
    };
    // `_rang` : place de la ligne dans cet ordre, gardée jusqu'au JSON. `offset` : pages suivantes.
    let decalage = params.get("offset").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0).max(0);
    // La page est d'abord choisie (identifiants seuls) ; les colonnes déduites, parfois coûteuses, ne sont
    // calculées que pour ses lignes.
    let sql = format!(
        "select coalesce(json_agg(y order by y._rang), '[]')::text from (
            select x.* {liens} from (
                select t.*, {etiq} as _etiquette, {d_abord} as _d_abord {derives}, p._rang
                  from (select t.id, row_number() over (order by {d_abord} desc, {tri_t}) as _rang
                          from {table} t {filtre}
                         order by {d_abord} desc, {tri_t} limit {limite} offset {decalage}) p
                  join {table} t on t.id = p.id) x) y",
        etiq = e.etiquette,
        table = e.table,
    );
    let total_sql = format!("select count(*) from {} t {}", e.table, filtre);
    let c = etat.pool.get().await?;
    let p: Vec<&(dyn ToSql + Sync)> = vals.iter().map(|v| v as &(dyn ToSql + Sync)).collect();
    let texte: String = c.query_one(&sql, &p).await?.get(0);
    let total: i64 = c.query_one(&total_sql, &p).await?.get(0);
    let mut r = json_brut(texte, StatusCode::OK);
    r.headers_mut().insert("x-total", total.into());
    Ok(r)
}

/// `POST /api/etablissement/{id}/referencer` `{nature?, famille_id?}` : crée les articles-sites
/// manquants pour les articles actifs des référentiels de l'établissement (les seuils de stock se règlent par magasin).
pub async fn referencer(
    State(etat): State<Arc<Etat>>,
    Path(id): Path<i64>,
    Json(corps): Json<Value>,
) -> Result<Response, Erreur> {
    let texte = |k: &str| -> Option<String> {
        match corps.get(k) {
            Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
            Some(Value::Number(n)) => Some(n.to_string()),
            _ => None,
        }
    };
    let (nature, famille) = (texte("nature"), texte("famille_id"));
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    tx.execute("select set_config('stocks.utilisateur', $1, true)", &[&"poste local"]).await?;
    let n = tx
        .execute(
            "insert into article_site (article_id, etablissement_id)
             select a.id, $1
             from article a
             join etablissement_referentiel er
               on er.referentiel_id = a.referentiel_id and er.nature = a.nature and er.etablissement_id = $1
             where a.actif
               and ($2::text is null or a.nature = $2)
               and ($3::text is null or a.famille_id = $3::text::bigint)
               and not exists (select 1 from article_site s where s.article_id = a.id and s.etablissement_id = $1)",
            &[&id, &nature, &famille],
        )
        .await?;
    tx.commit().await?;
    Ok(json_brut(json!({ "crees": n }).to_string(), StatusCode::OK))
}

pub async fn route_inconnue() -> Erreur {
    Erreur(StatusCode::NOT_FOUND, "Adresse inconnue".into())
}

/// Code comparé sans tenir compte des majuscules ni des zéros des numéros (« med5 » : MED000005).
fn souple(expr: &str) -> String {
    format!(r"regexp_replace(upper({expr}), '(^|[^0-9])0+([0-9])', '\1\2', 'g')")
}

/// Identifiant d'une fiche d'après son code ou, si elle n'en a pas, d'après ceux de ce qu'elle relie (`Entite::adresse`).
async fn id_du_code(c: &deadpool_postgres::Object, e: &Entite, code: &str) -> Result<i64, Erreur> {
    let adresse = e.adresse();
    if adresse.is_empty() {
        return Err(introuvable());
    }
    // Une adresse composée commence par le code de l'article : on ne compare que les fiches de cet article.
    let article = if e.champ("code").is_none() && e.champ("article_id").is_some() {
        format!("t.article_id in (select a.id from article a where starts_with({}, {} || '-')) and", souple("$1"), souple("a.code"))
    } else {
        String::new()
    };
    let lignes = c
        .query(
            &format!(
                "select t.id, upper({adresse}) = upper($1::text) from {} t where {article} {} = {} order by 2 desc limit 2",
                e.table,
                souple(&adresse),
                souple("$1")
            ),
            &[&code],
        )
        .await?;
    let exact = |i: usize| lignes[i].get::<_, bool>(1);
    match lignes.len() {
        0 => Err(Erreur(StatusCode::NOT_FOUND, format!("Aucune fiche ne porte le code {code}"))),
        2 if exact(0) == exact(1) => Err(Erreur(StatusCode::CONFLICT, format!("Plusieurs fiches portent le code {code}"))),
        _ => Ok(lignes[0].get(0)),
    }
}

/// `GET /api/e/{entite}/{id}` : une fiche, par son identifiant ou son code, avec son étiquette.
pub async fn lire(
    State(etat): State<Arc<Etat>>,
    Path((nom, cle)): Path<(String, String)>,
) -> Result<Response, Erreur> {
    let e = entite(&nom)?;
    // Ce qui désigne la fiche dans l'adresse de sa page ; rien si une autre fiche y répondrait aussi.
    let adresse = match e.adresse() {
        a if a.is_empty() || e.champ("code").is_some() => if a.is_empty() { "null".into() } else { a },
        a => {
            let (col, meme) = if e.champ("article_id").is_some() { (", t.article_id", "o.article_id = t.article_id and") } else { ("", "") };
            format!("(select case when count(*) = 1 then min(o.a) end from (select {a} as a {col} from {} t) o where {meme} o.a = {a})", e.table)
        }
    };
    let sql = format!(
        "select row_to_json(x)::text from (select t.*, {etiq} as _etiquette, {adresse} as _adresse {derives} from {table} t where t.id = $1) x",
        etiq = e.etiquette,
        table = e.table,
        derives = colonnes_derivees(e),
    );
    let c = etat.pool.get().await?;
    let id = match cle.parse::<i64>() {
        Ok(id) => id,
        Err(_) => id_du_code(&c, e, cle.trim()).await?,
    };
    let ligne = c.query_opt(&sql, &[&id]).await?.ok_or_else(introuvable)?;
    Ok(json_brut(ligne.get(0), StatusCode::OK))
}

/// `POST /api/conditionnement` `{ texte: "boîte de 14", reference_id | article_id }` (ou « 14 », « carton de 10 »,
/// « carton de 10 boîtes de 14 ») : le niveau de conditionnement ainsi décrit du produit (sinon du produit retenu de
/// l'article), retrouvé ou créé par la base, comme le rend `GET /api/e/conditionnement/{id}`.
pub async fn conditionnement_texte(State(etat): State<Arc<Etat>>, Json(corps): Json<Value>) -> Result<Response, Erreur> {
    let texte = corps.get("texte").and_then(Value::as_str).unwrap_or("").to_string();
    let nombre = |k: &str| corps.get(k).and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));
    let (reference, article) = (nombre("reference_id"), nombre("article_id"));
    let id: i64 = etat
        .pool
        .get()
        .await?
        .query_one("select conditionnement_texte($1, coalesce($2, reference_retenue($3)))", &[&texte, &reference, &article])
        .await?
        .get(0);
    lire(State(etat), Path(("conditionnement".into(), id.to_string()))).await
}

/// Garde les clés connues de l'entité ; une chaîne vide devient nulle.
pub(crate) fn nettoyer(e: &Entite, corps: Value) -> Result<Map<String, Value>, Erreur> {
    let Value::Object(obj) = corps else {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Objet JSON attendu".into()));
    };
    let mut out = Map::new();
    for (k, v) in obj {
        // Le code vient toujours du compteur et ne se modifie pas : jamais lu dans le corps.
        if k == "code" || e.champ(&k).is_some_and(|c| c.calcule) {
            continue;
        }
        if e.champ(&k).is_some() {
            let v = match v {
                Value::String(s) if s.trim().is_empty() => Value::Null,
                Value::String(s) => Value::String(s.trim().to_string()),
                v => v,
            };
            out.insert(k, v);
        }
    }
    if out.is_empty() {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Aucun champ reconnu".into()));
    }
    Ok(out)
}

/// `confirme` : ce que la base demande de confirmer (prix très différent, référence non équivalente…) a été vérifié.
async fn ecrire(etat: &Etat, sql: &str, corps: &Map<String, Value>, id: Option<i64>, confirme: bool) -> Result<Option<String>, Erreur> {
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    // Pas encore d'authentification : l'auteur du journal est le poste local.
    tx.execute("select set_config('stocks.utilisateur', $1, true)", &[&"poste local"]).await?;
    if confirme {
        tx.execute("select set_config('stocks.prix_confirme', 'oui', true), set_config('stocks.confirme', 'oui', true)", &[]).await?;
    }
    let corps = Value::Object(corps.clone()).to_string();
    let ligne = match id {
        Some(id) => tx.query_opt(sql, &[&corps, &id]).await?,
        None => tx.query_opt(sql, &[&corps]).await?,
    };
    tx.commit().await?;
    Ok(ligne.map(|l| l.get(0)))
}

/// `POST /api/e/{entite}` : crée une ligne ; les champs absents prennent leur valeur par défaut.
pub async fn creer(
    State(etat): State<Arc<Etat>>,
    Path(nom): Path<String>,
    Json(corps): Json<Value>,
) -> Result<Response, Erreur> {
    let e = entite(&nom)?;
    if schema::mode(e.nom) == "lecture" {
        return Err(Erreur(StatusCode::METHOD_NOT_ALLOWED, "Ce fichier est calculé : il ne se saisit pas".into()));
    }
    let confirme = corps.get("_confirme") == Some(&json!(true));
    // Un champ laissé vide à la création prend la valeur par défaut de la base.
    let mut corps = nettoyer(e, corps)?;
    corps.retain(|_, v| !v.is_null());
    if corps.is_empty() {
        return Err(Erreur(StatusCode::BAD_REQUEST, "Fiche vide".into()));
    }
    let cols: Vec<&str> = corps.keys().map(|k| k.as_str()).collect();
    let sql = format!(
        "insert into {table} as t ({cols}) select {rcols} from json_populate_record(null::{table}, $1::text::json) r
         returning row_to_json(t)::text",
        table = e.table,
        cols = cols.join(", "),
        rcols = cols.iter().map(|c| format!("r.{c}")).collect::<Vec<_>>().join(", "),
    );
    let ligne = ecrire(&etat, &sql, &corps, None, confirme).await?.ok_or_else(introuvable)?;
    Ok(json_brut(ligne, StatusCode::CREATED))
}

/// `PUT /api/e/{entite}/{id}` : modifie les champs envoyés. `_prix_confirme` (tarif très différent de l'ancien) ou
/// `_confirme` (ce que la base demande de confirmer) : vérifié.
pub async fn modifier(
    State(etat): State<Arc<Etat>>,
    Path((nom, id)): Path<(String, i64)>,
    Json(corps): Json<Value>,
) -> Result<Response, Erreur> {
    let e = entite(&nom)?;
    if schema::mode(e.nom) != "normal" {
        return Err(Erreur(StatusCode::METHOD_NOT_ALLOWED, "Ces fiches ne se modifient pas".into()));
    }
    let prix_confirme = corps.get("_prix_confirme") == Some(&json!(true)) || corps.get("_confirme") == Some(&json!(true));
    let corps = nettoyer(e, corps)?;
    let cols: Vec<&str> = corps.keys().map(|k| k.as_str()).collect();
    let sql = format!(
        "update {table} as t set ({cols}) = (select {rcols} from json_populate_record(null::{table}, $1::text::json) r)
         where t.id = $2 returning row_to_json(t)::text",
        table = e.table,
        cols = cols.join(", "),
        rcols = cols.iter().map(|c| format!("r.{c}")).collect::<Vec<_>>().join(", "),
    );
    let ligne = ecrire(&etat, &sql, &corps, Some(id), prix_confirme).await?.ok_or_else(introuvable)?;
    Ok(json_brut(ligne, StatusCode::OK))
}

/// `DELETE /api/e/{entite}/{id}` : refusé si d'autres fiches y sont liées (désactiver à la place).
pub async fn supprimer(
    State(etat): State<Arc<Etat>>,
    Path((nom, id)): Path<(String, i64)>,
) -> Result<StatusCode, Erreur> {
    let e = entite(&nom)?;
    if schema::mode(e.nom) != "normal" {
        return Err(Erreur(StatusCode::METHOD_NOT_ALLOWED, "Ces fiches ne se suppriment pas".into()));
    }
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    tx.execute("select set_config('stocks.utilisateur', $1, true)", &[&"poste local"]).await?;
    let n = tx.execute(&format!("delete from {} where id = $1", e.table), &[&id]).await?;
    tx.commit().await?;
    if n == 0 {
        return Err(introuvable());
    }
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/journal/{entite}/{id}` : historique d'une fiche, du plus récent au plus ancien.
pub async fn journal(
    State(etat): State<Arc<Etat>>,
    Path((nom, id)): Path<(String, i64)>,
) -> Result<Response, Erreur> {
    let e = entite(&nom)?;
    let c = etat.pool.get().await?;
    let texte: String = c
        .query_one(
            "select coalesce(json_agg(j order by j.id desc), '[]')::text from (
                select id, le, utilisateur, operation, avant, apres from journal
                where table_nom = $1 and ligne_id = $2) j",
            &[&e.table, &id],
        )
        .await?
        .get(0);
    Ok(json_brut(texte, StatusCode::OK))
}
