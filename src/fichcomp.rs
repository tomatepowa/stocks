//! Fichiers de facturation des médicaments et des DMI en sus d'un établissement sur une période : FICHCOMP (enregistrements à
//! positions fixes, décrits dans `fichcomp_format`), ou, quand aucun FICHCOMP n'est prévu pour le secteur et l'activité
//! (MCO et SMR privés, liste en sus de la HAD privée), lignes pour la facture du séjour (RSF H, RSF P), à reprendre par le
//! logiciel de facturation. Une délivrance à laquelle il manque une donnée obligatoire est écartée, avec son motif.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use axum::extract::State;
use axum::response::Response;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio_postgres::GenericClient;
use utoipa::ToSchema;

use crate::formes;
use crate::socle::{entier, reponse, Erreur, Params, Saisie};
use crate::Etat;

/// Unités de stock qui ne comptent pas des UCD.
const UNITES_DE_MESURE: &[&str] = &["ml", "cl", "l", "mg", "g", "kg", "µg", "ui", "litre", "gramme", "millilitre"];

/// Date AAAA-MM-JJ (seulement sa forme : la base refuse une date impossible).
fn est_date(v: &str) -> bool {
    v.len() == 10 && v.bytes().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == b'-' } else { c.is_ascii_digit() })
}

/// AAAA-MM-JJ → JJMMAAAA.
fn jjmmaaaa(iso: &str) -> String {
    format!("{}{}{}", &iso[8..10], &iso[5..7], &iso[..4])
}

/// Une délivrance, et ce qui en reste une fois les retours déduits (millièmes d'UCD).
pub struct Delivrance {
    pub v: Value,
    pub reste: i64,
}

impl Delivrance {
    pub fn t(&self, cle: &str) -> &str {
        self.v[cle].as_str().unwrap_or_default()
    }
}

/// Déduit les retours : chacun diminue les délivrances du même séjour et de la même UCD (ou LPP) qui le précèdent, celles du même
/// lot d'abord, la plus récente en premier. Rend les délivrances, et les retours en trop avec la quantité non déduite.
fn deduire_retours(mouvements: Vec<Value>) -> (Vec<Delivrance>, Vec<(Value, i64)>) {
    let mut sorties: Vec<Delivrance> = Vec::new();
    let mut en_trop = Vec::new();
    let mut par_cle: HashMap<(String, String), Vec<usize>> = HashMap::new();
    for v in mouvements {
        let cle = (v["sejour"].as_str().unwrap_or_default().to_string(), v["produit"].as_str().unwrap_or_default().to_string());
        let quantite = v["quantite_m"].as_i64().unwrap_or_default();
        if v["type"] == "sortie" {
            par_cle.entry(cle).or_default().push(sorties.len());
            sorties.push(Delivrance { v, reste: quantite });
            continue;
        }
        let places = if cle.0.is_empty() { Vec::new() } else { par_cle.get(&cle).cloned().unwrap_or_default() };
        let mut a_rendre = quantite;
        for meme_lot in [true, false] {
            for &i in places.iter().rev() {
                if !meme_lot || sorties[i].v["lot"] == v["lot"] {
                    let pris = sorties[i].reste.min(a_rendre);
                    sorties[i].reste -= pris;
                    a_rendre -= pris;
                }
            }
        }
        if a_rendre > 0 {
            en_trop.push((v, a_rendre));
        }
    }
    (sorties, en_trop)
}

/// Montant en millièmes d'euro, arrondi au plus proche : quantité en millièmes, prix en millionièmes d'euro.
fn montant(quantite_m: i64, prix_u: i64) -> i64 {
    ((quantite_m as i128 * prix_u as i128 + 500_000) / 1_000_000) as i64
}

/// Une ligne de fichier : une ou plusieurs délivrances réunies.
#[derive(Clone, Default)]
struct Ligne {
    sejour: String,
    facture: String,
    date: String,
    ucd7: String,
    ucd13: String,
    lpp: String,
    tarif: String,
    lots: BTreeSet<String>,
    indication: String,
    quantite: i64,
    montant: i64,
    prix: i64,
    article: String,
    ufs: BTreeSet<String>,
    bons: BTreeSet<String>,
}

/// Un champ d'un enregistrement : alphanumérique à gauche complété d'espaces, numérique à droite complété de zéros.
fn champ(nom: &str, taille: usize, l: &Ligne, finess: &str, type_: &str) -> Result<String, String> {
    let (valeur, numerique) = match nom {
        "finess" => (finess.to_string(), false),
        "type" => (type_.to_string(), false),
        "sejour" => (l.sejour.clone(), false),
        "entree" => (l.sejour.clone(), true),
        "facture" => (l.facture.clone(), true),
        "date" => (jjmmaaaa(&l.date), false),
        "ucd" => (l.ucd13.clone(), false),
        "lpp" => (l.lpp.clone(), false),
        "nombre" => (l.quantite.to_string(), true),
        "nombre_entier" => ((l.quantite / 1000).to_string(), true),
        "montant" => (l.montant.to_string(), true),
        "indication" => (l.indication.clone(), false),
        // Validation par un centre de référence (médicament orphelin), pas encore saisie ; zones réservées.
        _ => (String::new(), false),
    };
    if valeur.len() > taille || !valeur.is_ascii() {
        return Err(format!("« {valeur} » ne tient pas dans le champ « {nom} » ({taille} caractères)"));
    }
    Ok(if numerique { format!("{valeur:0>taille$}") } else { format!("{valeur:<taille$}") })
}

fn decimal(v: i64, decimales: usize) -> String {
    let d = 10_i64.pow(decimales as u32);
    format!("{},{:0decimales$}", v / d, v % d)
}

/// Case d'un CSV. Un texte qu'un tableur prendrait pour une formule est précédé d'une apostrophe.
fn case(v: &str) -> String {
    let v = if v.starts_with(['=', '+', '-', '@']) { format!("'{v}") } else { v.to_string() };
    if v.contains([';', '"', '\n']) { format!("\"{}\"", v.replace('"', "\"\"")) } else { v }
}

fn joindre(s: &BTreeSet<String>) -> String {
    s.iter().cloned().collect::<Vec<_>>().join(", ")
}

/// Lignes pour la facture d'un séjour privé, en CSV (point-virgule, virgule décimale) : les données du RSF H que la
/// pharmacie connaît. Prix au centime ; une fraction d'UCD fait une ligne à part, avec son coefficient de fractionnement.
fn csv_facture(finess: &str, lignes: &[(String, String, Ligne)]) -> (String, usize) {
    let mut t = String::from(
        "FINESS ePMSI;Activité;Nature;N° de séjour;Date;UCD 7;UCD 13;Indication;Coefficient de fractionnement;\
         Prix d'achat unitaire TTC;Quantité;Montant total TTC;Désignation;UF;Bon\r\n",
    );
    let mut n = 0;
    for (activite, nature, l) in lignes {
        let prix = (l.prix + 5_000) / 10_000;
        for (nombre, coefficient) in [(l.quantite / 1000, 10_000), (i64::from(l.quantite % 1000 > 0), l.quantite % 1000 * 10)] {
            if nombre == 0 {
                continue;
            }
            n += 1;
            let total = ((prix as i128 * nombre as i128 * coefficient as i128 + 5_000) / 10_000) as i64;
            let cases = [
                finess.to_string(), activite.clone(), nature.clone(), case(&l.sejour),
                format!("{}/{}/{}", &l.date[8..10], &l.date[5..7], &l.date[..4]), l.ucd7.clone(), l.ucd13.clone(), l.indication.clone(),
                decimal(coefficient, 4), decimal(prix, 2), nombre.to_string(), decimal(total, 2), case(&l.article),
                case(&joindre(&l.ufs)), case(&joindre(&l.bons)),
            ];
            t.push_str(&cases.join(";"));
            t.push_str("\r\n");
        }
    }
    (t, n)
}

/// DMI en sus pour la facture d'un séjour privé : les données du RSF P que la pharmacie connaît, avec le lot et le n° de série.
fn csv_dmi(finess: &str, lignes: &[(String, String, Ligne)]) -> (String, usize) {
    let mut t = String::from(
        "FINESS ePMSI;Activité;N° de séjour;Date de pose;Code LPP;Quantité;Tarif LPP;Prix d'achat unitaire TTC;Montant total TTC;\
         Désignation;Lot et n° de série;UF;Bon\r\n",
    );
    for (activite, _, l) in lignes {
        let (prix, nombre) = ((l.prix + 5_000) / 10_000, l.quantite / 1000);
        let cases = [
            finess.to_string(), activite.clone(), case(&l.sejour), format!("{}/{}/{}", &l.date[8..10], &l.date[5..7], &l.date[..4]),
            l.lpp.clone(), nombre.to_string(), l.tarif.clone(), decimal(prix, 2), decimal(prix * nombre, 2), case(&l.article),
            case(&joindre(&l.lots)), case(&joindre(&l.ufs)), case(&joindre(&l.bons)),
        ];
        t.push_str(&cases.join(";"));
        t.push_str("\r\n");
    }
    (t, lignes.len())
}

fn nom_rubrique(r: &str) -> &'static str {
    match r {
        "liste" => "Liste en sus",
        "liste_smr" => "Liste en sus du SMR",
        "derogatoire" => "Accès dérogatoires (AAP, AAC, CPC)",
        "dmi" => "DMI en sus",
        _ => "Coûteux hors liste en sus",
    }
}

/// Délivrances de la période ($2 à $3) dans l'établissement $1, et tout ce que ces mêmes séjours ont reçu ou rendu avant
/// et après : un retour fait le mois suivant diminue la délivrance d'origine. Prix TTC de l'UCD en millionièmes d'euro.
const DELIVRANCES: &str = r"
with m as (select * from delivrance_en_sus where etablissement_id = $1),
     s as (select distinct btrim(sejour) as sejour from m where le >= $2::text::date and le < $3::text::date + 1 and btrim(sejour) <> ''),
     x as (select m.* from m where le >= $2::text::date and le < $3::text::date + 1 or btrim(m.sejour) in (select sejour from s)),
     p as (select coalesce((select replace(valeur, ',', '.')::numeric from parametre
                             where cle = 'tva_en_sus' and valeur ~ '^[0-9]+([.,][0-9]+)?$'), 2.1) as tva,
                  coalesce((select replace(valeur, ',', '.')::numeric from parametre
                             where cle = 'tva_dmi_en_sus' and valeur ~ '^[0-9]+([.,][0-9]+)?$'), 5.5) as tva_dmi,
                  (select valeur from parametre where cle = 'prix_en_sus') as prix)
select coalesce(json_agg(json_build_object(
           'id', x.id, 'type', x.type, 'le', x.le::date, 'sejour', coalesce(btrim(x.sejour), ''), 'lot', concat_ws(' · ', x.lot, 'n° ' || x.numero_serie), 'bon', b.code, 'uf', f.code,
           'activite', x.activite, 'rubrique', x.rubrique, 'indication', coalesce(x.indication, ''), 'ucd7', x.ucd7, 'lpp', x.lpp, 'produit', coalesce(x.ucd7, x.lpp),
           'tarif', replace(to_char(q.tarif, 'FM999999990.00'), '.', ','), 'tva_absente', t.taux_tva is null,
           'ucd13', coalesce(u.ucd13, r.ucd13, ''), 'article_id', x.article_id, 'article', a.code || ' – ' || a.designation,
           'unite', a.unite_stock, 'quantite_m', round(x.quantite * 1000)::bigint,
           'dans', x.le >= $2::text::date and x.le < $3::text::date + 1,
           'prix_u', round(h.ht * (1 + coalesce(t.taux_tva, case when x.rubrique = 'dmi' then p.tva_dmi else p.tva end) / 100) * 1000000)::bigint,
           'facture', coalesce(g.facture, ''),
           'terminee', case when x.rubrique = 'derogatoire'
                then exists (select 1 from ref_acces_derogatoire i where i.ucd7 = x.ucd7 and i.code = x.indication
                                and (i.debut > x.le::date or i.fin < x.le::date))
                else exists (select 1 from ref_indication i where i.ucd7 = x.ucd7 and i.code = x.indication)
                     and not exists (select 1 from ref_indication i where i.ucd7 = x.ucd7 and i.code = x.indication and i.inscription <> 'non'
                                        and coalesce(i.debut, x.le::date) <= x.le::date and coalesce(i.fin, x.le::date) >= x.le::date) end)
           order by x.le, x.id), '[]')::text
  from x cross join p
  join article a on a.id = x.article_id join bon b on b.id = x.bon_id join uf f on f.id = x.uf_id
  left join reference r on r.id = x.reference_id
  left join ref_ucd u on u.ucd7 = x.ucd7 left join ref_lpp q on q.code = x.lpp
  -- Réception du lot délivré ; sans elle, la dernière du même propriétaire.
  left join lateral (
      select q.prix_unitaire, q.fournisseur_id from mouvement q
       where p.prix = 'achat' and q.type = 'reception' and q.article_id = x.article_id and q.le <= x.le
         and (q.lot = x.lot or q.proprietaire_destination_id = x.proprietaire_id)
       order by (q.lot is not null and x.lot is not null and q.lot = x.lot) desc, (q.proprietaire_destination_id is not distinct from x.proprietaire_id) desc,
                (q.reference_id is not distinct from x.reference_id) desc, q.le desc, q.id desc limit 1) k on true
  cross join lateral (select coalesce(k.prix_unitaire, x.valeur_unitaire, 0) as ht) h
  left join lateral (
      select n.taux_tva from article_fournisseur n where n.article_id = x.article_id and n.taux_tva is not null
       order by (n.reference_id is not distinct from x.reference_id) desc, (n.fournisseur_id is not distinct from k.fournisseur_id) desc,
                n.actif desc, n.rang, n.id desc limit 1) t on true
  left join facture_sejour g on g.etablissement_id = $1 and g.sejour = btrim(x.sejour) and x.le::date between g.du and g.au";

/// Délivrances en sus d'un établissement sur une période, retours déduits, et formats en vigueur à la fin de la période.
pub struct Periode {
    nom: String,
    secteur: String,
    finess: Option<String>,
    regroupement: String,
    formats: Vec<Value>,
    pub sorties: Vec<Delivrance>,
    en_trop: Vec<(Value, i64)>,
}

impl Periode {
    /// FICHCOMP prévu pour cette activité et cette rubrique ; aucun : la délivrance va sur la facture du séjour.
    pub fn format(&self, activite: &str, rubrique: &str) -> Option<&Value> {
        self.formats.iter().find(|f| f["activite"] == activite && f["rubrique"] == rubrique)
    }
}

pub async fn lire_periode(c: &impl GenericClient, etab: i64, du: &str, au: &str) -> Result<Periode, Erreur> {
    if !est_date(du) || !est_date(au) {
        return Err(Erreur::invalide("Indiquez la période (du, au)"));
    }
    if du > au {
        return Err(Erreur::invalide("La période finit avant de commencer"));
    }
    let e = c
        .query_opt(
            "select raison_sociale, secteur_financement, finess_pmsi,
                    (select valeur from parametre where cle = 'fichcomp_regroupement') from etablissement where id = $1",
            &[&etab],
        )
        .await?
        .ok_or_else(|| Erreur::introuvable("Établissement introuvable"))?;
    let secteur: String = e.get(1);
    let illisible = |_| Erreur::interne("Réponse de la base illisible");
    let t: String = c
        .query_one(
            "select coalesce(json_agg(f), '[]')::text from (select distinct on (activite, rubrique) * from fichcomp_format
              where secteur = $1 and depuis <= $2::text::date order by activite, rubrique, depuis desc) f",
            &[&secteur, &au],
        )
        .await?
        .get(0);
    let formats = serde_json::from_str(&t).map_err(illisible)?;
    let t: String = c.query_one(DELIVRANCES, &[&etab, &du, &au]).await?.get(0);
    let (sorties, en_trop) = deduire_retours(serde_json::from_str(&t).map_err(illisible)?);
    Ok(Periode { nom: e.get(0), secteur, finess: e.get(2), regroupement: e.get::<_, Option<String>>(3).unwrap_or_default(), formats, sorties, en_trop })
}

fn prevu(f: Option<&Value>, nom: &str) -> bool {
    f.and_then(|f| f["champs"].as_array()).is_some_and(|l| l.iter().any(|c| c[0] == nom))
}

fn n_entree(sejour: &str) -> bool {
    !sejour.is_empty() && sejour.len() <= 9 && sejour.bytes().all(|b| b.is_ascii_digit())
}

/// Ce qui empêche de déclarer ou de facturer une délivrance (vide : rien).
pub fn motifs(d: &Delivrance, f: Option<&Value>) -> Vec<String> {
    let (activite, rubrique, sejour) = (d.t("activite"), d.t("rubrique"), d.t("sejour"));
    let mut motifs: Vec<String> = Vec::new();
    if sejour.is_empty() {
        motifs.push("n° de séjour manquant".into());
    } else if prevu(f, "entree") {
        if !n_entree(sejour) {
            motifs.push(format!("n° d'entrée « {sejour} » : 9 chiffres au plus"));
        } else if d.t("facture").is_empty() {
            motifs.push("n° de facture manquant".into());
        }
    } else if prevu(f, "sejour") && (sejour.len() > 20 || !sejour.bytes().all(|b| b.is_ascii_alphanumeric() || b == b' ')) {
        motifs.push(format!("n° de séjour « {sejour} » : 20 lettres ou chiffres au plus"));
    }
    if rubrique == "dmi" {
        if d.reste % 1000 != 0 {
            motifs.push("quantité non entière".into());
        }
        return motifs;
    }
    // Sur la facture (RSF H) : indication obligatoire en MCO et en HAD, facultative en SMR.
    if d.t("indication").is_empty() && f.map_or(activite != "SMR" && rubrique != "couteux", |f| f["indication"] == "obligatoire") {
        motifs.push("indication manquante".into());
    }
    if d.t("ucd13").is_empty() {
        motifs.push(format!("UCD {} inconnue du référentiel", d.t("ucd7")));
    }
    if UNITES_DE_MESURE.contains(&d.t("unite").to_lowercase().as_str()) {
        motifs.push(format!("article géré en {} : le nombre d'UCD ne s'en déduit pas", d.t("unite")));
    }
    motifs
}

/// `GET /api/fichcomp?etablissement_id=…&du=…&au=…[&regroupement=administration|sejour]` : fichiers FICHCOMP, lignes pour les
/// factures et délivrances écartées d'un établissement sur une période.
#[utoipa::path(
    get, path = "/api/fichcomp", tag = "Produits en sus",
    params(("etablissement_id" = i64, Query), ("du" = String, Query), ("au" = String, Query), ("regroupement" = Option<String>, Query)),
    responses((status = 200, body = Value)),
)]
pub async fn produire(State(etat): State<Arc<Etat>>, params: Params) -> Result<Response, Erreur> {
    let etab: i64 = params.entier("etablissement_id").ok_or_else(|| Erreur::invalide("Choisissez un établissement"))?;
    let jour = |cle: &str| params.brut(cle).filter(|v| est_date(v)).map(String::from).ok_or_else(|| Erreur::invalide("Indiquez la période (du, au)"));
    let (du, au) = (jour("du")?, jour("au")?);
    let c = etat.pool.get().await?;
    let p = lire_periode(&**c, etab, &du, &au).await?;
    let finess = &p.finess;
    let regroupement = params.brut("regroupement").filter(|v| !v.is_empty()).map(String::from).unwrap_or_else(|| p.regroupement.clone());

    let (mut ecartees, mut avertissements) = (Vec::new(), Vec::new());
    let resume = |v: &Value, quantite: i64, motifs: Vec<String>| {
        let mut r = json!({"quantite": quantite as f64 / 1000.0, "motifs": motifs});
        for cle in ["id", "type", "le", "bon", "sejour", "uf", "activite", "rubrique", "article_id", "article", "unite"] {
            r[cle] = v[cle].clone();
        }
        r
    };
    for (v, reste) in &p.en_trop {
        if v["dans"] == true && !v["rubrique"].is_null() {
            let motif = if v["sejour"] == "" { "retour sans séjour : déduit d'aucune délivrance" } else { "retour supérieur à ce que le séjour a reçu" };
            avertissements.push(resume(v, *reste, vec![motif.into()]));
        }
    }

    let mut groupes: BTreeMap<(String, String), BTreeMap<Vec<String>, Ligne>> = BTreeMap::new();
    let mut sejours: BTreeMap<(String, String), (String, String, i64)> = BTreeMap::new(); // (séjour, facture) → du, au, délivrances
    for d in p.sorties.iter().filter(|d| d.reste > 0 && d.v["dans"] == true && !d.v["rubrique"].is_null()) {
        let (activite, rubrique, sejour, indication, facture) = (d.t("activite"), d.t("rubrique"), d.t("sejour"), d.t("indication"), d.t("facture"));
        let prix = d.v["prix_u"].as_i64().unwrap_or_default();
        let f = p.format(activite, rubrique);
        if prevu(f, "entree") && n_entree(sejour) {
            let s = sejours.entry((sejour.into(), facture.into())).or_insert((d.t("le").into(), String::new(), 0));
            s.1 = d.t("le").into();
            s.2 += 1;
        }
        let motifs = motifs(d, f);
        if !motifs.is_empty() {
            ecartees.push(resume(&d.v, d.reste, motifs));
            continue;
        }
        let mut doutes: Vec<String> = Vec::new();
        if indication.is_empty() && rubrique != "couteux" && rubrique != "dmi" {
            doutes.push("sans indication (facultative en SMR)".into());
        }
        if d.v["terminee"] == true {
            doutes.push(format!("indication {indication} non prise en charge à cette date"));
        }
        if rubrique == "dmi" && d.v["tva_absente"] == true {
            doutes.push("taux de TVA absent du tarif : celui des paramètres est pris".into());
        }
        if prix == 0 {
            doutes.push("prix nul".into());
        }
        if !doutes.is_empty() {
            avertissements.push(resume(&d.v, d.reste, doutes));
        }
        // Un dispositif se déclare à sa date de pose, quel que soit le regroupement.
        let jour = if regroupement == "sejour" && rubrique != "dmi" { "" } else { d.t("le") };
        let code = if f.is_some_and(|f| f["indication"] == "absente") { "" } else { indication };
        let mut cle: Vec<String> = [sejour, jour, d.t("produit"), code, facture].map(String::from).into();
        if f.is_none() {
            cle.push(prix.to_string()); // la facture porte le prix unitaire : un prix par ligne
        }
        let l = groupes.entry((activite.into(), rubrique.into())).or_default().entry(cle).or_default();
        l.sejour = sejour.into();
        l.facture = facture.into();
        l.date = d.t("le").into(); // les délivrances arrivent dans l'ordre : la dernière reste
        l.ucd7 = d.t("ucd7").into();
        l.ucd13 = d.t("ucd13").into();
        l.lpp = d.t("lpp").into();
        l.tarif = d.t("tarif").into();
        l.lots.insert(d.t("lot").into());
        l.indication = code.into();
        l.quantite += d.reste;
        l.montant += montant(d.reste, prix);
        l.prix = prix;
        l.article = d.t("article").into();
        l.ufs.insert(d.t("uf").into());
        l.bons.insert(d.t("bon").into());
    }

    let mois = format!("{}M{}", &au[..4], &au[5..7]);
    let finess_nom = finess.as_deref().unwrap_or("sans-finess");
    let (mut fichiers, mut facture, mut dmi) = (Vec::new(), Vec::new(), Vec::new());
    for ((activite, rubrique), lignes) in &groupes {
        let Some(f) = p.format(activite, rubrique) else {
            let ou = if rubrique == "dmi" { &mut dmi } else { &mut facture };
            ou.extend(lignes.values().map(|l| (activite.clone(), nom_rubrique(rubrique).to_string(), l.clone())));
            continue;
        };
        let (type_, libelle) = (f["type"].as_str().unwrap_or_default(), f["libelle"].as_str().unwrap_or_default());
        let champs: Vec<(&str, usize)> = f["champs"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|c| (c[0].as_str().unwrap_or_default(), c[1].as_u64().unwrap_or_default() as usize))
            .collect();
        let mut contenu = String::new();
        for l in lignes.values() {
            for (nom, taille) in &champs {
                contenu.push_str(&champ(nom, *taille, l, finess.as_deref().unwrap_or_default(), type_).map_err(Erreur::invalide)?);
            }
            contenu.push_str("\r\n");
        }
        fichiers.push(json!({
            "activite": activite, "rubrique": rubrique, "nature": nom_rubrique(rubrique), "type": type_, "libelle": libelle,
            "longueur": champs.iter().map(|c| c.1).sum::<usize>(), "lignes": lignes.len(),
            "montant": lignes.values().map(|l| l.montant).sum::<i64>() as f64 / 1000.0,
            "nom": format!("FICHCOMP_{finess_nom}_{activite}_{type_}_{}_{mois}.txt", libelle.replace(' ', "-")),
            // Sans n° FINESS, aucun fichier n'est recevable : rien à télécharger.
            "contenu": finess.as_ref().map(|_| contenu),
        }));
    }
    type Ecrire = fn(&str, &[(String, String, Ligne)]) -> (String, usize);
    let csv = |lignes: &[(String, String, Ligne)], genre: &str, ecrire: Ecrire| {
        if lignes.is_empty() {
            return Value::Null;
        }
        let (contenu, n) = ecrire(finess.as_deref().unwrap_or_default(), lignes);
        json!({"lignes": n, "montant": lignes.iter().map(|(_, _, l)| l.montant).sum::<i64>() as f64 / 1000.0,
               "nom": format!("lignes_facture{genre}_{finess_nom}_{mois}.csv"), "contenu": contenu})
    };
    let (facture, facture_dmi) = (csv(&facture, "", csv_facture), csv(&dmi, "_dmi", csv_dmi));
    let envoi = crate::facturation::a_envoyer(&**c, etab, &p).await?;
    let sejours: Vec<Value> =
        sejours.iter().map(|((s, f), (du, au, n))| json!({"sejour": s, "facture": f, "du": du, "au": au, "delivrances": n})).collect();
    let t = json!({"etablissement": p.nom, "secteur": p.secteur, "finess": finess, "du": du, "au": au, "regroupement": regroupement,
                   "fichiers": fichiers, "facture": facture, "facture_dmi": facture_dmi, "envoi": envoi.resume(), "ecartees": ecartees, "avertissements": avertissements, "sejours": sejours});
    Ok(reponse::json(t))
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct FactureSejour {
    #[serde(deserialize_with = "entier")]
    etablissement_id: Option<i64>,
    sejour: String,
    du: String,
    au: String,
    /// 9 chiffres au plus ; vide : retiré.
    facture: String,
}

/// `PUT /api/fichcomp/facture` `{"etablissement_id", "sejour", "du", "au", "facture"}` : n° de facture des délivrances du
/// séjour sur ces jours ; vide : retiré.
#[utoipa::path(
    put, path = "/api/fichcomp/facture", tag = "Produits en sus", request_body = FactureSejour,
    responses((status = 200, body = formes::Fait)),
)]
pub async fn noter_facture(State(etat): State<Arc<Etat>>, Saisie(corps): Saisie<FactureSejour>) -> Result<Response, Erreur> {
    let FactureSejour { etablissement_id, sejour, du, au, facture } = corps;
    let etab = etablissement_id.ok_or_else(|| Erreur::invalide("Établissement manquant"))?;
    if sejour.is_empty() || !est_date(&du) || !est_date(&au) {
        return Err(Erreur::invalide("Séjour et période obligatoires"));
    }
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    tx.execute(
        "delete from facture_sejour where etablissement_id = $1 and sejour = $2 and du <= $4::text::date and au >= $3::text::date",
        &[&etab, &sejour, &du, &au],
    )
    .await?;
    if !facture.is_empty() {
        tx.execute(
            "insert into facture_sejour (etablissement_id, sejour, du, au, facture) values ($1, $2, $3::text::date, $4::text::date, $5)",
            &[&etab, &sejour, &du, &au, &facture],
        )
        .await?;
    }
    tx.commit().await?;
    Ok(reponse::fait())
}
