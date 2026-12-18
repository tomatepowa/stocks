//! Envoi des délivrances en sus au logiciel de facturation (HL7 v2.5, DFT^P03) : celles qui vont sur la facture du séjour,
//! complètes, d'un séjour reçu du dossier patient. `facturation_envoi` garde ce qui est parti : un nouvel envoi ne porte que
//! la différence (retour, indication corrigée), en crédit s'il le faut. Un message par séjour, une ligne FT1 par délivrance.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use axum::extract::State;
use axum::response::Response;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio_postgres::GenericClient;
use utoipa::ToSchema;

use crate::fichcomp::{lire_periode, motifs, Delivrance, Periode};
use crate::hl7::{echapper, envoyer_en_attente};
use crate::formes;
use crate::socle::{entier, reponse, Erreur, Saisie};
use crate::Etat;

/// Une ligne à envoyer : quantité en millièmes, négative pour un crédit ; prix TTC en millionièmes d'euro.
struct Ligne {
    delivrance: Value,
    indication: String,
    quantite: i64,
    prix: i64,
}

#[derive(Default)]
pub struct Envoi {
    connexion: Option<(i64, String, String, String)>, // id, code, MSH-5, MSH-6
    sejours: BTreeMap<String, Vec<Ligne>>,
    inconnus: BTreeSet<String>,
}

impl Envoi {
    pub fn resume(&self) -> Value {
        json!({"connexion": self.connexion.as_ref().map(|c| &c.1), "sejours": self.sejours.len(),
               "lignes": self.sejours.values().map(Vec::len).sum::<usize>(), "inconnus": self.inconnus})
    }
}

/// Quantités déjà facturées d'une délivrance, par indication et prix.
type Connu = BTreeMap<(String, i64), i64>;

/// Ce qui sépare ce que la facturation sait d'une délivrance de ce qu'elle doit savoir : (indication, quantité, prix), les
/// crédits au prix facturé.
fn differences(connu: &Connu, indication: &str, quantite: i64, prix: i64) -> Vec<(String, i64, i64)> {
    let mut reste = quantite;
    let mut lignes = Vec::new();
    for ((i, p), &q) in connu.iter().filter(|(_, q)| **q > 0) {
        let garde = if i == indication { q.min(reste) } else { 0 };
        reste -= garde;
        if q > garde {
            lignes.push((i.clone(), garde - q, *p));
        }
    }
    if reste > 0 {
        lignes.push((indication.to_string(), reste, prix));
    }
    lignes
}

/// Lignes à envoyer pour cette période, sans rien écrire. Sans connexion de facturation active : rien.
pub async fn a_envoyer(c: &impl GenericClient, etab: i64, p: &Periode) -> Result<Envoi, Erreur> {
    let mut envoi = Envoi::default();
    let Some(l) = c
        .query_opt(
            "select id, code, coalesce(envoi_application, ''), coalesce(envoi_site, '') from connexion
              where etablissement_id = $1 and actif and envoi_adresse is not null order by id limit 1",
            &[&etab],
        )
        .await?
    else {
        return Ok(envoi);
    };
    envoi.connexion = Some((l.get(0), l.get(1), l.get(2), l.get(3)));
    let ids: Vec<i64> = p.sorties.iter().filter_map(|d| d.v["id"].as_i64()).collect();
    let mut connu: HashMap<i64, Connu> = HashMap::new();
    for l in c
        .query(
            "select mouvement_id, indication, prix_u, sum(quantite_m)::bigint from facturation_envoi where mouvement_id = any ($1) group by 1, 2, 3",
            &[&ids],
        )
        .await?
    {
        connu.entry(l.get(0)).or_default().insert((l.get(1), l.get(2)), l.get(3));
    }
    let numeros: Vec<&str> = p.sorties.iter().map(|d| d.t("sejour")).collect();
    let recus: BTreeSet<String> = c
        .query("select numero from sejour where etablissement_id = $1 and statut <> 'annule' and numero = any ($2)", &[&etab, &numeros])
        .await?
        .iter()
        .map(|l| l.get(0))
        .collect();
    let vide = Connu::new();
    for d in &p.sorties {
        let deja = connu.get(&d.v["id"].as_i64().unwrap_or_default()).unwrap_or(&vide);
        // Hors de la période : seulement ce qui est déjà parti, pour créditer un retour fait depuis.
        if d.v["dans"] != true && deja.is_empty() {
            continue;
        }
        let f = p.format(d.t("activite"), d.t("rubrique"));
        let due = f.is_none() && !d.v["rubrique"].is_null() && d.reste > 0 && motifs(d, f).is_empty();
        let lignes = differences(deja, d.t("indication"), if due { d.reste } else { 0 }, d.v["prix_u"].as_i64().unwrap_or_default());
        if lignes.is_empty() {
            continue;
        }
        if !recus.contains(d.t("sejour")) {
            envoi.inconnus.insert(d.t("sejour").into());
            continue;
        }
        envoi.sejours.entry(d.t("sejour").into()).or_default().extend(
            lignes.into_iter().map(|(indication, quantite, prix)| Ligne { delivrance: d.v.clone(), indication, quantite, prix }),
        );
    }
    Ok(envoi)
}

/// Décimal HL7 (point, sans zéros inutiles) d'un nombre entier d'unités de 10^-`decimales`.
fn nombre(v: i64, decimales: u32) -> String {
    let d = 10_i64.pow(decimales);
    let t = format!("{}.{:0l$}", v / d, v % d, l = decimales as usize);
    t.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// Un segment, d'après ses champs numérotés (déjà échappés).
fn segment(nom: &str, champs: &[(usize, String)]) -> String {
    let dernier = champs.iter().map(|c| c.0).max().unwrap_or_default();
    let mut t = nom.to_string();
    for n in 1..=dernier {
        t.push('|');
        t.push_str(champs.iter().find(|c| c.0 == n).map_or("", |c| c.1.as_str()));
    }
    t.push('\r');
    t
}

/// Segments d'une ligne. FT1 : CG facturé, CD crédité ; UCD ou LPP, quantité, montants TTC en euros, UF. Ce que FT1 ne prévoit
/// pas (rubrique, indication, lot et n° de série, tarif LPP) suit dans un segment propre, ZFT, qu'un destinataire peut ignorer.
fn segments(n: usize, l: &Ligne) -> String {
    let d = Delivrance { v: l.delivrance.clone(), reste: 0 };
    let (code, systeme) = if d.t("rubrique") == "dmi" { (d.t("lpp"), "LPP") } else { (d.t("ucd13"), "UCD") };
    let (quantite, centimes, facture) = (l.quantite.abs(), (l.prix + 5_000) / 10_000, l.quantite > 0);
    let total = ((centimes as i128 * quantite as i128 + 500) / 1000) as i64;
    let ft1 = [
        (1, n.to_string()),
        (2, format!("{}{}", if facture { "F" } else { "C" }, d.v["id"])),
        (4, d.t("le").replace('-', "")),
        (6, if facture { "CG" } else { "CD" }.to_string()),
        (7, format!("{}^{}^{systeme}", echapper(code), echapper(d.t("article")))),
        (10, nombre(quantite, 3)),
        (11, format!("{}&EUR", nombre(total, 2))),
        (12, format!("{}&EUR", nombre(centimes, 2))),
        (13, echapper(d.t("uf"))),
    ];
    let zft = [
        (1, n.to_string()),
        (2, echapper(d.t("rubrique"))),
        (3, echapper(&l.indication)),
        (4, echapper(d.t("lot"))),
        (5, d.t("tarif").replace(',', ".")),
    ];
    segment("FT1", &ft1) + &segment("ZFT", &zft)
}

#[derive(Default, Deserialize, ToSchema)]
#[serde(default)]
pub struct PeriodeAEnvoyer {
    #[serde(deserialize_with = "entier")]
    etablissement_id: Option<i64>,
    du: String,
    au: String,
}

/// `POST /api/facturation/envoyer` `{"etablissement_id", "du", "au"}` : met les messages en file et les envoie.
#[utoipa::path(
    post, path = "/api/facturation/envoyer", tag = "Produits en sus", request_body = PeriodeAEnvoyer,
    responses((status = 200, body = formes::EnvoiFait)),
)]
pub async fn envoyer(State(etat): State<Arc<Etat>>, Saisie(corps): Saisie<PeriodeAEnvoyer>) -> Result<Response, Erreur> {
    let etab = corps.etablissement_id.ok_or_else(|| Erreur::invalide("Choisissez un établissement"))?;
    let (du, au) = (corps.du.as_str(), corps.au.as_str());
    let mut c = etat.pool.get().await?;
    let tx = c.transaction().await?;
    // Deux demandes à la fois ne facturent pas deux fois : la seconde attend, puis ne trouve plus rien à envoyer.
    tx.execute("select pg_advisory_xact_lock(7714, $1::bigint::int)", &[&etab]).await?;
    let p = lire_periode(&*tx, etab, du, au).await?;
    let envoi = a_envoyer(&*tx, etab, &p).await?;
    let Some((connexion, code, application, site)) = &envoi.connexion else {
        return Err(Erreur::invalide("Aucune connexion active de cet établissement n'indique où envoyer (Réglages › Connexions)"));
    };
    if envoi.sejours.is_empty() {
        return Err(Erreur::invalide("Rien à envoyer sur cette période"));
    }
    let mut messages: Vec<i64> = Vec::new();
    for (numero, lignes) in &envoi.sejours {
        let s = tx
            .query_one(
                "select p.ipp, coalesce(c.autorite_ipp, ''), coalesce(p.nom_naissance, p.nom_utilise, ''), coalesce(p.prenom, ''),
                        coalesce(to_char(p.naissance, 'YYYYMMDD'), ''), coalesce(p.sexe, 'U'), coalesce(s.nda, ''), coalesce(s.venue, ''),
                        coalesce(s.classe, 'N'), to_char(clock_timestamp(), 'YYYYMMDDHH24MISS')
                   from sejour s join patient p on p.id = s.patient_id join connexion c on c.id = s.connexion_id
                  where s.etablissement_id = $1 and s.numero = $2 and s.statut <> 'annule' order by s.id desc limit 1",
                &[&etab, &numero],
            )
            .await?;
        let v = |i: usize| echapper(s.get::<_, &str>(i));
        let maintenant = v(9);
        let id: i64 = tx
            .query_one(
                "insert into message_hl7 (sens, connexion_id, type, statut, essais, contenu) values ('sortant', $1, 'DFT^P03', 'a_envoyer', 0, '') returning id",
                &[connexion],
            )
            .await?
            .get(0);
        let mut t = format!(
            "MSH|^~\\&|STOCKS|{}|{}|{}|{maintenant}||DFT^P03^DFT_P03|STK{id}|P|2.5|||||FRA|UNICODE UTF-8\r",
            echapper(code), echapper(application), echapper(site),
        );
        t += &segment("EVN", &[(2, maintenant.clone())]);
        t += &segment("PID", &[(1, "1".into()), (3, format!("{}^^^{}^PI", v(0), v(1))), (5, format!("{}^{}^^^^^L", v(2), v(3))), (7, v(4)), (8, v(5)), (18, v(6))]);
        t += &segment("PV1", &[(1, "1".into()), (2, v(8)), (19, v(7))]);
        for (n, l) in lignes.iter().enumerate() {
            t += &segments(n + 1, l);
            tx.execute(
                "insert into facturation_envoi (mouvement_id, connexion_id, message_id, indication, quantite_m, prix_u) values ($1, $2, $3, $4, $5, $6)",
                &[&l.delivrance["id"].as_i64(), connexion, &id, &l.indication, &l.quantite, &l.prix],
            )
            .await?;
        }
        tx.execute("update message_hl7 set contenu = $2, identifiant = 'STK' || id where id = $1", &[&id, &t]).await?;
        messages.push(id);
    }
    tx.commit().await?;
    drop(c); // l'envoi prend ses propres connexions
    envoyer_en_attente(&etat).await?;
    let c = etat.pool.get().await?;
    let attente: i64 = c.query_one("select count(*) from message_hl7 where id = any ($1) and statut <> 'envoye'", &[&messages]).await?.get(0);
    Ok(reponse::json(json!({"messages": messages.len(), "en_attente": attente})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seule_la_difference_part() {
        let connu = Connu::from([(("I1".into(), 10), 3000)]);
        assert_eq!(differences(&Connu::new(), "I1", 3000, 10), vec![("I1".into(), 3000, 10)]);
        assert!(differences(&connu, "I1", 3000, 10).is_empty());
        assert_eq!(differences(&connu, "I1", 1000, 99), vec![("I1".into(), -2000, 10)]);
        assert_eq!(differences(&connu, "I2", 3000, 10), vec![("I1".into(), -3000, 10), ("I2".into(), 3000, 10)]);
        assert!(differences(&Connu::from([(("I1".into(), 10), 0)]), "I1", 0, 10).is_empty());
    }

    #[test]
    fn ecriture_des_segments() {
        assert_eq!((nombre(1500, 3), nombre(2000, 3), nombre(16336, 2)), ("1.5".into(), "2".into(), "163.36".into()));
        assert_eq!(segment("PV1", &[(1, "1".into()), (4, "X".into())]), "PV1|1|||X\r");
    }
}
