//! Lecture d'un code scanné : DataMatrix ou GS1-128 (identifiants d'application entre parenthèses, ou bruts séparés
//! par le caractère GS), code HIBC des dispositifs (« +… »), ou simple code-barres (EAN-13, CIP, code interne).
//! Même lecture que `lireCodeScanne` des pages, pour l'API.

use serde_json::{json, Value};

/// Identifiants d'application GS1 de longueur fixe (sans séparateur après eux).
fn longueur_fixe(ai: &str) -> Option<usize> {
    match ai {
        "00" => Some(18),
        "01" | "02" => Some(14),
        "11" | "12" | "13" | "15" | "16" | "17" => Some(6),
        "20" => Some(2),
        _ => None,
    }
}

/// Identifiants à 3 chiffres de longueur variable que l'on rencontre sur les produits de santé.
const AI_TROIS: &[&str] = &["240", "241", "710", "711", "712", "713", "714"];

#[derive(Debug, Default, PartialEq)]
pub struct Lu {
    /// Ce qui désigne le produit : le GTIN (01), sinon le DI d'un code HIBC, sinon le code tel quel.
    pub code: String,
    pub gtin: Option<String>,
    pub lot: Option<String>,
    pub serie: Option<String>,
    /// Péremption (17) au format AAAA-MM-JJ ; jour « 00 » : dernier jour du mois.
    pub peremption: Option<String>,
    /// Les identifiants lus, dans l'ordre du code.
    pub ai: Vec<(String, String)>,
    /// Norme reconnue : gs1, hibc ou simple.
    pub norme: &'static str,
}

impl Lu {
    pub fn json(&self) -> Value {
        json!({
            "code": self.code, "gtin": self.gtin, "lot": self.lot, "serie": self.serie, "peremption": self.peremption,
            "norme": self.norme,
            // GTIN ou code numérique : sa clé de contrôle est-elle juste ? (faute de lecture, code mal recopié)
            "cle_valide": (self.code.len() >= 8 && self.code.bytes().all(|b| b.is_ascii_digit())).then(|| cle_gs1_valide(&self.code)),
            "ai": self.ai.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(),
        })
    }
}

/// AAMMJJ → AAAA-MM-JJ (jour 00 : fin du mois).
fn date_gs1(v: &str) -> Option<String> {
    if v.len() != 6 || !v.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let a = 2000 + v[0..2].parse::<i32>().ok()?;
    let m = v[2..4].parse::<u32>().ok()?;
    if !(1..=12).contains(&m) {
        return None;
    }
    let mut j = v[4..6].parse::<u32>().ok()?;
    if j == 0 {
        let bissextile = (a % 4 == 0 && a % 100 != 0) || a % 400 == 0;
        j = match m {
            2 if bissextile => 29,
            2 => 28,
            4 | 6 | 9 | 11 => 30,
            _ => 31,
        };
    }
    Some(format!("{a}-{m:02}-{j:02}"))
}

/// Clé de contrôle GS1 (modulo 10) d'un GTIN, EAN ou SSCC.
pub fn cle_gs1_valide(code: &str) -> bool {
    if code.len() < 8 || code.len() > 18 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let chiffres: Vec<u32> = code.bytes().map(|b| (b - b'0') as u32).collect();
    let (corps, cle) = chiffres.split_at(chiffres.len() - 1);
    let somme: u32 = corps.iter().rev().enumerate().map(|(i, c)| if i % 2 == 0 { c * 3 } else { *c }).sum();
    (10 - somme % 10) % 10 == cle[0]
}

pub fn lire(texte: &str) -> Lu {
    const GS: char = '\u{1d}';
    let mut s = texte.trim().to_string();
    // Préfixe d'identification de la douchette (]d2 DataMatrix, ]C1 GS1-128, ]Q3 QR).
    for p in ["]d2", "]C1", "]Q3"] {
        if let Some(r) = s.strip_prefix(p) {
            s = r.to_string();
        }
    }
    let s = s.replace("<GS>", "\u{1d}").replace('|', "\u{1d}");
    let brut: String = s.chars().filter(|c| *c != GS).collect();
    let mut lu = Lu { code: brut.clone(), norme: "simple", ..Default::default() };

    if s.starts_with('(') {
        // « (01)03401234567890(17)270630(10)AB12 »
        for morceau in s.split('(').skip(1) {
            if let Some((ai, valeur)) = morceau.split_once(')') {
                if (2..=4).contains(&ai.len()) && ai.bytes().all(|b| b.is_ascii_digit()) {
                    lu.ai.push((ai.to_string(), valeur.trim().trim_matches(GS).to_string()));
                }
            }
        }
    } else if s.trim_start_matches(GS).len() >= 16
        && (s.trim_start_matches(GS).starts_with("01") || s.trim_start_matches(GS).starts_with("02"))
        && s.trim_start_matches(GS)[2..16].bytes().all(|b| b.is_ascii_digit())
    {
        // Brut : identifiants de longueur fixe à la suite, les autres terminés par GS.
        let mut reste = s.trim_start_matches(GS);
        while reste.len() >= 2 {
            let deux = &reste[..2];
            if let Some(n) = longueur_fixe(deux) {
                let fin = (2 + n).min(reste.len());
                lu.ai.push((deux.to_string(), reste[2..fin].to_string()));
                reste = &reste[fin..];
            } else {
                let ai = AI_TROIS.iter().find(|p| reste.starts_with(*p)).map(|p| p.to_string()).unwrap_or_else(|| deux.to_string());
                let apres = &reste[ai.len()..];
                let fin = apres.find(GS).unwrap_or(apres.len());
                lu.ai.push((ai, apres[..fin].to_string()));
                reste = &apres[fin..];
            }
            reste = reste.trim_start_matches(GS);
        }
    } else if let Some(hibc) = brut.strip_prefix('+') {
        // HIBC (dispositifs) : « +LIC(4) produit(1 à 18) unité(1) / données secondaires » + caractère de contrôle.
        // Le DI enregistré (EUDAMED, GUDID) est « + » suivi de tout ce qui précède le « / » et le contrôle.
        lu.norme = "hibc";
        let primaire = hibc.split('/').next().unwrap_or(hibc);
        let primaire = if hibc.contains('/') { primaire } else { &primaire[..primaire.len().saturating_sub(1)] };
        if primaire.len() >= 6 && !primaire.starts_with('$') {
            lu.code = format!("+{primaire}");
        }
        return lu;
    } else {
        return lu;
    }

    lu.norme = "gs1";
    let valeur = |k: &str| lu.ai.iter().find(|(a, _)| a == k).map(|(_, v)| v.clone()).filter(|v| !v.is_empty());
    lu.gtin = valeur("01").or_else(|| valeur("02"));
    lu.lot = valeur("10");
    lu.serie = valeur("21");
    lu.peremption = valeur("17").and_then(|v| date_gs1(&v));
    if let Some(g) = &lu.gtin {
        lu.code = g.clone();
    }
    lu
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parentheses() {
        let l = lire("(01)05600434540209(17)290600(10)LOT 42(21)S1");
        assert_eq!(l.norme, "gs1");
        assert_eq!(l.gtin.as_deref(), Some("05600434540209"));
        assert_eq!(l.code, "05600434540209");
        assert_eq!(l.peremption.as_deref(), Some("2029-06-30"));
        assert_eq!(l.lot.as_deref(), Some("LOT 42"));
        assert_eq!(l.serie.as_deref(), Some("S1"));
    }

    #[test]
    fn brut_avec_separateur() {
        let l = lire("]d2010560043454020917280229\u{1d}10AB12\u{1d}21XYZ");
        assert_eq!(l.gtin.as_deref(), Some("05600434540209"));
        assert_eq!(l.peremption.as_deref(), Some("2028-02-29"));
        assert_eq!(l.lot.as_deref(), Some("AB12"));
        assert_eq!(l.serie.as_deref(), Some("XYZ"));
        // Lot en dernier, sans séparateur final.
        let l = lire("01056004345402091728020010AB12");
        assert_eq!((l.lot.as_deref(), l.peremption.as_deref()), (Some("AB12"), Some("2028-02-29")));
        let l = lire("0105600434540209<GS>10AB");
        assert_eq!(l.lot.as_deref(), Some("AB"));
    }

    #[test]
    fn simple_et_hibc() {
        let l = lire(" 3400932922277 ");
        assert_eq!((l.norme, l.code.as_str(), l.gtin.as_deref()), ("simple", "3400932922277", None));
        let l = lire("+H123ABC01234567890/$$420020216LOT123BC");
        assert_eq!((l.norme, l.code.as_str()), ("hibc", "+H123ABC01234567890"));
        let l = lire("+G375IMC2010901081");
        assert_eq!(l.code, "+G375IMC201090108");
    }

    #[test]
    fn cle() {
        assert!(cle_gs1_valide("05600434540209"));
        assert!(cle_gs1_valide("3400932922277"));
        assert!(!cle_gs1_valide("3400932922278"));
    }
}
