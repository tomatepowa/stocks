//! API générique des fichiers de base : lecture d'une fiche, création, modification, suppression ; les listes sont dans `liste.rs`.
//!
//! Les noms de table et de colonne viennent uniquement de `schema::ENTITES` ; les valeurs passent
//! toujours en paramètres SQL (le corps JSON entier est lu par `json_populate_record`). Chaque fichier déclare dans `schema.rs` le
//! droit de le lire et celui d'y écrire.

use deadpool_postgres::Object;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use utoipa::ToSchema;

use crate::reception::droit_du_mouvement;
use crate::schema::{self, Ecriture, Entite, Extra, Genre, GenreDecrit};
use crate::socle::{entier, Contexte, Droit, Erreur, Params};

fn introuvable() -> Erreur {
    Erreur::introuvable("Fichier inconnu")
}

pub(crate) fn entite(nom: &str) -> Result<&'static Entite, Erreur> {
    schema::trouver(nom).ok_or_else(introuvable)
}

/// Description des fichiers, avec les types de produits et les paramètres généraux du moment : la liste
/// des natures (article, famille, référentiel utilisé) vient de la table des types.
pub async fn description(ctx: &Contexte) -> Result<schema::Description, Erreur> {
    let c = ctx.base(Droit::Ouvrir).await?;
    let lire = |t: String| serde_json::from_str::<Value>(&t).unwrap_or(Value::Null);
    let natures = lire(c
        .query_one("select coalesce(json_agg(n order by n.ordre, n.libelle), '[]')::text from nature n", &[])
        .await?
        .get(0));
    let roles_magasin = lire(c
        .query_one("select coalesce(json_agg(r order by r.ordre, r.libelle), '[]')::text from role_magasin r", &[])
        .await?
        .get(0));
    let types_emplacement = lire(c
        .query_one("select coalesce(json_agg(r order by r.ordre, r.libelle), '[]')::text from type_emplacement r", &[])
        .await?
        .get(0));
    let statuts_article = lire(c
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
    // Choix réglés en base ; un rôle, un type ou un statut inactif reste lisible sur les fiches qui le portent.
    let choix = |fiches: &Value, actifs: bool| {
        let texte = |v: &Value| v.as_str().unwrap_or_default().to_string();
        let l = fiches.as_array().into_iter().flatten().filter(|f| !actifs || f["actif"] == json!(true));
        Some(Extra::Choix(l.map(|f| (texte(&f["code"]), texte(&f["libelle"]))).collect()))
    };
    let mut entites = schema::description();
    for e in &mut entites {
        for champ in &mut e.champs {
            match (e.nom, champ.col) {
                (_, "nature") if champ.genre == GenreDecrit::Choix => champ.extra = choix(&natures, true),
                ("magasin" | "metier_role", "role") => champ.extra = choix(&roles_magasin, false),
                ("article", "statut") => champ.extra = choix(&statuts_article, false),
                ("emplacement", "type") => champ.extra = choix(&types_emplacement, false),
                _ => {}
            }
        }
    }
    Ok(schema::Description { entites, natures, roles_magasin, types_emplacement, statuts_article, metiers, parametres })
}

/// Les paramètres généraux, avec leur libellé et leur aide.
pub async fn parametres(ctx: &Contexte) -> Result<String, Erreur> {
    lire_parametres(&ctx.base(Droit::Ouvrir).await?).await
}

async fn lire_parametres(c: &Object) -> Result<String, Erreur> {
    Ok(c.query_one("select coalesce(json_agg(p order by p.groupe, p.ordre), '[]')::text from parametre p", &[]).await?.get(0))
}

/// Change des paramètres généraux : chaque valeur est vérifiée selon son genre.
pub async fn modifier_parametres(ctx: &Contexte, corps: Map<String, Value>) -> Result<String, Erreur> {
    let mut c = ctx.base(Droit::ReglagesGerer).await?;
    let tx = c.transaction().await?;
    for (cle, v) in &corps {
        let valeur = match v {
            Value::String(s) => s.trim().to_string(),
            Value::Bool(b) => (if *b { "oui" } else { "non" }).to_string(),
            Value::Number(n) => n.to_string(),
            _ => return Err(Erreur::invalide(format!("Valeur illisible pour « {cle} »"))),
        };
        let ligne = tx
            .query_opt("select libelle, genre, choix from parametre where cle = $1", &[cle])
            .await?
            .ok_or_else(|| Erreur::invalide(format!("Paramètre inconnu : {cle}")))?;
        let (libelle, genre, choix): (String, String, Option<Vec<String>>) = (ligne.get(0), ligne.get(1), ligne.get(2));
        let valide = match genre.as_str() {
            "entier" => valeur.parse::<i64>().map(|n| n >= 0).unwrap_or(false),
            "booleen" => valeur == "oui" || valeur == "non",
            "choix" => choix.unwrap_or_default().contains(&valeur),
            _ => !valeur.is_empty(),
        };
        if !valide {
            return Err(Erreur::invalide(format!("Valeur refusée pour « {libelle} » : {valeur}")));
        }
        tx.execute("update parametre set valeur = $2 where cle = $1", &[cle, &valeur]).await?;
    }
    tx.commit().await?;
    lire_parametres(&c).await
}

/// Valeurs déjà saisies d'un champ texte (laboratoire, forme…), les plus fréquentes d'abord.
pub async fn valeurs(ctx: &Contexte, nom: &str, col: &str, params: &Params) -> Result<String, Erreur> {
    let e = entite(nom)?;
    let base = ctx.base(e.lecture).await?;
    let c = e
        .champ(col)
        .filter(|c| matches!(c.genre, Genre::Texte) && c.derive.is_empty())
        .ok_or_else(introuvable)?;
    let q = params.texte("q").unwrap_or_default();
    let sql = format!(
        "select coalesce(json_agg(json_build_object('valeur', v, 'nombre', n) order by n desc, v), '[]')::text
           from (select t.{0} as v, count(*) as n from {1} t
                  where t.{0} is not null and t.{0} <> '' and sans_accent(t.{0}) like '%' || sans_accent($1) || '%'
                  group by t.{0} order by count(*) desc, t.{0} limit 12) x",
        c.col, e.table
    );
    Ok(base.query_one(&sql, &[&q]).await?.get(0))
}

/// Liens déduits (ex. établissement d'un emplacement) : colonnes calculées à la lecture.
pub(crate) fn colonnes_derivees(e: &Entite) -> String {
    e.champs
        .iter()
        .filter(|c| !c.derive.is_empty())
        .map(|c| format!(", ({}) as {}", c.derive, c.col))
        .collect()
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct Referencement {
    /// Type de produit ; absent : tous.
    nature: Option<String>,
    #[serde(deserialize_with = "entier")]
    famille_id: Option<i64>,
}

/// Crée les articles-sites manquants pour les articles actifs des référentiels de l'établissement ; rend leur nombre.
pub async fn referencer(ctx: &Contexte, id: i64, Referencement { nature, famille_id }: Referencement) -> Result<Value, Erreur> {
    let mut c = ctx.base(Droit::LivretGerer).await?;
    let tx = ctx.transaction(&mut c).await?;
    let n = tx
        .execute(
            "insert into article_site (article_id, etablissement_id)
             select a.id, $1
             from article a
             join etablissement_referentiel er
               on er.referentiel_id = a.referentiel_id and er.nature = a.nature and er.etablissement_id = $1
             where a.actif
               and ($2::text is null or a.nature = $2)
               and ($3::bigint is null or a.famille_id = $3)
               and not exists (select 1 from article_site s where s.article_id = a.id and s.etablissement_id = $1)",
            &[&id, &nature, &famille_id],
        )
        .await?;
    tx.commit().await?;
    Ok(json!({ "crees": n }))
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
        0 => Err(Erreur::introuvable(format!("Aucune fiche ne porte le code {code}"))),
        2 if exact(0) == exact(1) => Err(Erreur::conflit(format!("Plusieurs fiches portent le code {code}"))),
        _ => Ok(lignes[0].get(0)),
    }
}

/// Colonnes tues à qui n'a qu'un périmètre. Un patient peut avoir des séjours dans plusieurs établissements : la date du dernier message
/// reçu pour lui dirait qu'il est passé ailleurs.
pub(crate) fn colonnes_tues(ctx: &Contexte, e: &Entite) -> &'static [&'static str] {
    if e.table == "patient" && !ctx.peut_partout(e.lecture) { &["maj_le", "traits_le"] } else { &[] }
}

/// Le JSON d'une ligne, sans ces colonnes.
pub(crate) fn json_sans(ligne: &str, tues: &[&str]) -> String {
    if tues.is_empty() { format!("row_to_json({ligne})") } else { format!("(to_jsonb({ligne}) - '{{{}}}'::text[])", tues.join(",")) }
}

/// Une fiche, par son identifiant ou son code, avec son étiquette.
pub async fn lire(ctx: &Contexte, nom: &str, cle: &str) -> Result<String, Erreur> {
    let e = entite(nom)?;
    fiche(&ctx.base(e.lecture).await?, e, cle, colonnes_tues(ctx, e)).await
}

async fn fiche(c: &Object, e: &Entite, cle: &str, tues: &[&str]) -> Result<String, Erreur> {
    // Ce qui désigne la fiche dans l'adresse de sa page ; rien si une autre fiche y répondrait aussi.
    let adresse = match e.adresse() {
        a if a.is_empty() || e.champ("code").is_some() => if a.is_empty() { "null".into() } else { a },
        a => {
            let (col, meme) = if e.champ("article_id").is_some() { (", t.article_id", "o.article_id = t.article_id and") } else { ("", "") };
            format!("(select case when count(*) = 1 then min(o.a) end from (select {a} as a {col} from {} t) o where {meme} o.a = {a})", e.table)
        }
    };
    let sql = format!(
        "select {ligne}::text from (select t.*, {etiq} as _etiquette, {adresse} as _adresse {derives} from {table} t where t.id = $1) x",
        ligne = json_sans("x", tues),
        etiq = e.etiquette,
        table = e.table,
        derives = colonnes_derivees(e),
    );
    let id = match cle.parse::<i64>() {
        Ok(id) => id,
        Err(_) => id_du_code(c, e, cle.trim()).await?,
    };
    Ok(c.query_opt(&sql, &[&id]).await?.ok_or_else(introuvable)?.get(0))
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct ConditionnementTexte {
    /// « boîte de 14 », « 14 », « carton de 10 »…
    texte: String,
    #[serde(deserialize_with = "entier")]
    reference_id: Option<i64>,
    #[serde(deserialize_with = "entier")]
    article_id: Option<i64>,
}

/// Le niveau de conditionnement que décrit un texte (« boîte de 14 »), retrouvé ou créé par la base chez le produit (sinon chez le
/// produit retenu de l'article) : sa fiche.
pub async fn conditionnement_texte(ctx: &Contexte, corps: ConditionnementTexte) -> Result<String, Erreur> {
    let c = ctx.base(Droit::ArticlesGerer).await?;
    let id: i64 = c
        .query_one("select conditionnement_texte($1, coalesce($2, reference_retenue($3)))", &[&corps.texte, &corps.reference_id, &corps.article_id])
        .await?
        .get(0);
    fiche(&c, entite("conditionnement")?, &id.to_string(), &[]).await
}

/// Garde les clés connues de l'entité ; une chaîne vide devient nulle.
pub(crate) fn nettoyer(e: &Entite, corps: Value) -> Result<Map<String, Value>, Erreur> {
    let Value::Object(obj) = corps else {
        return Err(Erreur::invalide("Objet JSON attendu"));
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
        return Err(Erreur::invalide("Aucun champ reconnu"));
    }
    Ok(out)
}

/// `confirme` : ce que la base demande de confirmer (prix très différent, référence non équivalente…) a été vérifié.
async fn ecrire(ctx: &Contexte, droit: Droit, sql: &str, corps: &Map<String, Value>, id: Option<i64>, confirme: bool) -> Result<String, Erreur> {
    let mut c = ctx.base(droit).await?;
    let tx = ctx.transaction(&mut c).await?;
    if confirme {
        tx.execute("select set_config('stocks.prix_confirme', 'oui', true), set_config('stocks.confirme', 'oui', true)", &[]).await?;
    }
    let corps = Value::Object(corps.clone()).to_string();
    let ligne = match id {
        Some(id) => tx.query_opt(sql, &[&corps, &id]).await?,
        None => tx.query_opt(sql, &[&corps]).await?,
    };
    tx.commit().await?;
    Ok(ligne.ok_or_else(introuvable)?.get(0))
}

/// Crée une fiche ; les champs absents prennent leur valeur par défaut.
pub async fn creer(ctx: &Contexte, nom: &str, corps: Value) -> Result<String, Erreur> {
    let e = entite(nom)?;
    let droit = match e.ecriture {
        Ecriture::Saisie(droit) => droit,
        // Type absent ou inconnu : la base refuse, en disant pourquoi.
        Ecriture::ParType => corps["type"].as_str().and_then(droit_du_mouvement).unwrap_or(e.lecture),
        Ecriture::Calcule => return Err(Erreur::non_permis("Ce fichier est calculé : il ne se saisit pas")),
    };
    ctx.exiger(droit)?;
    let confirme = corps.get("_confirme") == Some(&json!(true));
    // Un champ laissé vide à la création prend la valeur par défaut de la base.
    let mut corps = nettoyer(e, corps)?;
    corps.retain(|_, v| !v.is_null());
    if corps.is_empty() {
        return Err(Erreur::invalide("Fiche vide"));
    }
    let cols: Vec<&str> = corps.keys().map(|k| k.as_str()).collect();
    let sql = format!(
        "insert into {table} as t ({cols}) select {rcols} from json_populate_record(null::{table}, $1::text::json) r
         returning row_to_json(t)::text",
        table = e.table,
        cols = cols.join(", "),
        rcols = cols.iter().map(|c| format!("r.{c}")).collect::<Vec<_>>().join(", "),
    );
    ecrire(ctx, droit, &sql, &corps, None, confirme).await
}

/// Modifie les champs envoyés.
pub async fn modifier(ctx: &Contexte, nom: &str, id: i64, corps: Value) -> Result<String, Erreur> {
    let e = entite(nom)?;
    let Ecriture::Saisie(droit) = e.ecriture else {
        return Err(Erreur::non_permis("Ces fiches ne se modifient pas"));
    };
    ctx.exiger(droit)?;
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
    ecrire(ctx, droit, &sql, &corps, Some(id), prix_confirme).await
}

/// Supprime une fiche ; refusé si d'autres fiches y sont liées (désactiver à la place).
pub async fn supprimer(ctx: &Contexte, nom: &str, id: i64) -> Result<(), Erreur> {
    let e = entite(nom)?;
    let Ecriture::Saisie(droit) = e.ecriture else {
        return Err(Erreur::non_permis("Ces fiches ne se suppriment pas"));
    };
    let mut c = ctx.base(droit).await?;
    let tx = ctx.transaction(&mut c).await?;
    let n = tx.execute(&format!("delete from {} where id = $1", e.table), &[&id]).await?;
    tx.commit().await?;
    if n == 0 {
        return Err(introuvable());
    }
    Ok(())
}

/// Historique d'une fiche, du plus récent au plus ancien : il montre ce que montre la fiche, il faut donc aussi pouvoir la lire.
pub async fn journal(ctx: &Contexte, nom: &str, id: i64) -> Result<String, Erreur> {
    let e = entite(nom)?;
    let c = ctx.base_pour(&[Droit::JournalLire, e.lecture]).await?;
    // Le journal n'a pas de périmètre : c'est la fiche qui en a un.
    c.query_opt(&format!("select 1 from {} where id = $1", e.table), &[&id]).await?.ok_or_else(introuvable)?;
    let texte: String = c
        .query_one(
            "select coalesce(json_agg(j order by j.id desc), '[]')::text from (
                select id, le, utilisateur, operation, avant, apres from journal
                where table_nom = $1 and ligne_id = $2) j",
            &[&e.table, &id],
        )
        .await?
        .get(0);
    Ok(texte)
}
