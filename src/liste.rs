//! Liste d'un fichier de l'API générique : ce que demande l'adresse (recherche, filtres, colonnes liées, tri, page) devient une
//! requête, morceau par morceau. Les noms de table et de colonne viennent uniquement de `schema::ENTITES` ; les valeurs passent
//! toujours en paramètres SQL.
//!
//! - `q` : mots cherchés dans l'étiquette, les textes et les fiches liées (`recherche`) ;
//! - `col=valeur`, `~col` (ou vide), `%col`, `^col`, `!col`, `:col` (contient, commence par, sauf, bornes) : `Filtre::critere` ; une
//!   colonne peut être celle d'une fiche liée, `article_id.designation` (`Filtre::colonne`) ;
//! - `_lieu`, `_en_stock`, `_rupture`… : filtres propres à un fichier (`filtre_special`) ;
//! - `_cols=a,b.c` : colonnes affichées en plus (`colonnes_liees`) ;
//! - `_d_abord…` : fiches proposées en tête (`d_abord`) ; `tri=col`, `tri=-col` (`tri_choisi`), sinon l'ordre du fichier
//!   (`ordre_habituel`) ; `limit`, `offset` : la page.

use tokio_postgres::types::ToSql;

use crate::crud::{colonnes_derivees, colonnes_tues, entite, json_sans};
use crate::schema::{self, Champ, Entite, Genre};
use crate::socle::{Contexte, Erreur, Params};

/// Lignes d'un fichier, triées, avec l'étiquette de chaque lien affiché en colonne (`_l_<col>`) ; et leur nombre sans la limite.
pub async fn lister(ctx: &Contexte, nom: &str, params: &Params) -> Result<(String, i64), Erreur> {
    let e = entite(nom)?;
    let c = ctx.base(e.lecture).await?;
    let mut f = Filtre { e, ctx, conditions: Vec::new(), valeurs: Vec::new() };
    if let Some(q) = params.brut("q") {
        f.recherche(q);
    }
    for (cle, valeur) in params.tous() {
        f.critere(cle, valeur)?;
    }
    let filtre = if f.conditions.is_empty() { String::new() } else { format!("where {}", f.conditions.join(" and ")) };
    let liens = f.colonnes_liees(params)?;
    let d_abord = d_abord(e, params);
    let tri = match f.tri_choisi(params)? {
        Some(choisi) => format!("{choisi}, {}", ordre_habituel(e)),
        None => ordre_habituel(e),
    };
    let limite = params.entier("limit").unwrap_or(5000).clamp(0, 5000);
    let decalage = params.entier("offset").unwrap_or(0).max(0);
    // `_rang` : place de la ligne dans cet ordre, gardée jusqu'au JSON. La page est d'abord choisie (identifiants seuls) ; les
    // colonnes déduites, parfois coûteuses, ne sont calculées que pour ses lignes.
    let sql = format!(
        "select coalesce(json_agg({ligne} order by y._rang), '[]')::text from (
            select x.* {liens} from (
                select t.*, {etiq} as _etiquette, {d_abord} as _d_abord {derives}, p._rang
                  from (select t.id, row_number() over (order by {d_abord} desc, {tri}) as _rang
                          from {table} t {filtre}
                         order by {d_abord} desc, {tri} limit {limite} offset {decalage}) p
                  join {table} t on t.id = p.id) x) y",
        ligne = json_sans("y", colonnes_tues(ctx, e)),
        etiq = e.etiquette,
        table = e.table,
        derives = colonnes_derivees(e),
    );
    let p: Vec<&(dyn ToSql + Sync)> = f.valeurs.iter().map(|v| v as &(dyn ToSql + Sync)).collect();
    let lignes: String = c.query_one(&sql, &p).await?.get(0);
    let total: i64 = c.query_one(&format!("select count(*) from {} t {filtre}", e.table), &p).await?.get(0);
    Ok((lignes, total))
}

/// Conditions d'une liste, et les valeurs qu'elles attendent.
struct Filtre<'a> {
    e: &'static Entite,
    ctx: &'a Contexte,
    conditions: Vec<String>,
    valeurs: Vec<String>,
}

impl Filtre<'_> {
    /// Garde une valeur ; rend son numéro de paramètre.
    fn valeur(&mut self, v: &str) -> usize {
        self.valeurs.push(v.to_string());
        self.valeurs.len()
    }

    /// Fichier que relie ce champ, si l'on a le droit de le lire.
    fn cible_lisible(&self, c: &Champ) -> Option<&'static Entite> {
        let Genre::Ref(cible) = c.genre else { return None };
        schema::trouver(cible).filter(|ce| self.ctx.peut_comme(ce.lecture, self.e.lecture))
    }

    /// Colonne d'une liste : un champ du fichier, ou celui d'une fiche qu'il relie (« article_id.designation »), refusé sans le droit
    /// de la lire. Rend le champ et son expression SQL, lue sur la ligne `alias`.
    fn colonne(&self, nom: &str, alias: &str) -> Result<Option<(&'static Champ, String)>, Erreur> {
        // Un champ déduit s'écrit avec l'alias `t` ; dans la page déjà choisie (`x`), il est devenu une colonne.
        let sur_ligne = |c: &Champ| if c.derive.is_empty() || alias != "t" { format!("{alias}.{}", c.col) } else { format!("({})", c.derive) };
        let Some((lien, sous)) = nom.split_once('.') else {
            return Ok(self.e.champ(nom).filter(|_| !colonnes_tues(self.ctx, self.e).contains(&nom)).map(|c| (c, sur_ligne(c))));
        };
        let Some(lien) = self.e.champ(lien) else { return Ok(None) };
        let Genre::Ref(cible) = lien.genre else { return Ok(None) };
        let Some(cible) = schema::trouver(cible) else { return Ok(None) };
        let Some(c) = cible.champ(sous).filter(|_| !colonnes_tues(self.ctx, cible).contains(&sous)) else { return Ok(None) };
        self.ctx.exiger_comme(cible.lecture, self.e.lecture)?;
        let valeur = if c.derive.is_empty() { format!("t.{}", c.col) } else { format!("({})", c.derive) };
        Ok(Some((c, dans_fiche_liee(cible, &sur_ligne(lien), &valeur))))
    }

    /// Chaque mot doit se trouver quelque part, dans n'importe quel ordre : « paracet 500 ».
    fn recherche(&mut self, q: &str) {
        let e = self.e;
        // Les champs déduits n'existent pas dans la table : ils ne servent pas à la recherche.
        let textes = e.champs.iter().filter(|c| matches!(c.genre, Genre::Texte) && c.derive.is_empty()).map(|c| format!("t.{}", c.col));
        let champs = std::iter::once(e.etiquette.to_string()).chain(textes).collect::<Vec<_>>().join(", ");
        // Fiches liées montrées en colonne (prix : article et fournisseur) : un mot peut aussi se trouver dans leur
        // libellé (« zopiclone » trouve les prix de l'article). Les fiches liées qui conviennent sont cherchées une
        // fois (`t` y désigne la fiche liée), puis les lignes qui pointent vers elles.
        let liees: Vec<(&str, &Entite)> = e
            .champs
            .iter()
            .filter(|c| c.liste && c.derive.is_empty())
            .filter_map(|c| self.cible_lisible(c).filter(|ce| ce.table != e.table).map(|ce| (c.col, ce)))
            .collect();
        for mot in q.split_whitespace().take(8) {
            let n = self.valeur(mot);
            let mut ou = vec![contient(&format!("concat_ws(' ', {champs})"), n)];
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
            self.conditions.push(format!("({})", ou.join(" or ")));
        }
    }

    /// Un paramètre de l'adresse ; ce qui n'est ni un filtre connu ni une colonne du fichier est ignoré.
    fn critere(&mut self, cle: &str, v: &str) -> Result<(), Erreur> {
        let signe = cle.chars().next().filter(|c| matches!(c, '%' | '^' | '!' | ':'));
        if let Some(signe) = signe {
            return self.critere_signe(signe, &cle[1..], v);
        }
        // Valeur exacte d'une colonne de fiche liée (type de l'article d'une ligne de stock).
        if cle.contains('.') {
            if let Some((_, colonne)) = self.colonne(cle, "t")? {
                let n = self.valeur(v);
                self.conditions.push(format!("{colonne}::text = ${n}"));
            }
            return Ok(());
        }
        if let Some(modele) = filtre_special(cle, self.e.table) {
            let n = self.valeur(v);
            self.conditions.push(modele.replace('$', &format!("${n}")));
            return Ok(());
        }
        let (col, ou_vide) = match cle.strip_prefix('~') {
            Some(col) => (col, true),
            None => (cle, false),
        };
        if let Some(c) = self.e.champ(col) {
            let n = self.valeur(v);
            self.conditions.push(if !c.derive.is_empty() {
                format!("({})::text = ${n}", c.derive) // lien déduit : filtré sur son expression
            } else if ou_vide {
                format!("(t.{0}::text = ${n} or t.{0} is null)", c.col)
            } else {
                format!("t.{}::text = ${n}", c.col)
            });
        }
        Ok(())
    }

    /// `%col` : contient ; `^col` : commence par ; `!col` : tout sauf cette valeur ; `:col` : bornes, vide ou rempli.
    fn critere_signe(&mut self, signe: char, col: &str, v: &str) -> Result<(), Erreur> {
        let Some((c, colonne)) = self.colonne(col, "t")? else { return Ok(()) };
        match signe {
            ':' => self.conditions.push(condition_bornes(c, &colonne, v)?),
            '%' => {
                // Chaque mot, dans n'importe quel ordre ; sur un lien, dans l'étiquette de la fiche liée.
                let cible = match c.genre {
                    Genre::Ref(cible) => schema::trouver(cible),
                    _ => None,
                };
                if let Some(ce) = cible {
                    self.ctx.exiger_comme(ce.lecture, self.e.lecture)?;
                }
                for mot in v.split_whitespace().take(8) {
                    let n = self.valeur(mot);
                    self.conditions.push(match cible {
                        Some(ce) => format!("{colonne} in (select t.id from {} t where {})", ce.table, contient(ce.etiquette, n)),
                        None => contient(&format!("{colonne}::text"), n),
                    });
                }
            }
            _ => {
                let n = self.valeur(v);
                self.conditions.push(if signe == '^' {
                    format!("sans_accent({colonne}::text) like sans_accent(${n}) || '%'")
                } else {
                    format!("{colonne}::text is distinct from ${n}")
                });
            }
        }
        Ok(())
    }

    /// Étiquettes des liens affichés en colonne, calculées ici sans charger les fichiers liés, et colonnes des fiches liées
    /// demandées par `_cols`, sous leur nom entier (« article_id.designation »).
    fn colonnes_liees(&self, params: &Params) -> Result<String, Erreur> {
        let demandees: Vec<&str> = params.brut("_cols").map(|v| v.split(',').take(60).collect()).unwrap_or_default();
        let mut liens = String::new();
        for c in self.e.champs.iter().filter(|c| c.liste || demandees.contains(&c.col)) {
            if let Some(ce) = self.cible_lisible(c) {
                liens += &format!(", (select {} from {} t where t.id = x.{}) as _l_{}", ce.etiquette, ce.table, c.col, c.col);
            }
        }
        for nom in demandees.iter().filter(|n| n.contains('.')) {
            let Some((c, valeur)) = self.colonne(nom, "x")? else { continue };
            liens += &format!(", {valeur} as \"{nom}\"");
            if let Some(ce) = self.cible_lisible(c) {
                liens += &format!(", {} as \"_l_{nom}\"", dans_fiche_liee(ce, &valeur, ce.etiquette));
            }
        }
        Ok(liens)
    }

    /// `tri=col` ou `tri=-col` : colonne choisie dans la liste, triée ici pour que les pages se suivent. Un lien se trie sur
    /// l'étiquette de la fiche liée, un choix sur son libellé ; les vides en dernier.
    fn tri_choisi(&self, params: &Params) -> Result<Option<String>, Erreur> {
        let Some(v) = params.brut("tri") else { return Ok(None) };
        let (sens, col) = match v.strip_prefix('-') {
            Some(c) => ("desc", c),
            None => ("asc", v),
        };
        let Some((c, valeur)) = self.colonne(col, "t")? else { return Ok(None) };
        let expr = match c.genre {
            Genre::Ref(cible) => {
                let Some(ce) = schema::trouver(cible) else { return Ok(None) };
                self.ctx.exiger_comme(ce.lecture, self.e.lecture)?;
                dans_fiche_liee(ce, &valeur, ce.etiquette)
            }
            Genre::Choix(v) => format!(
                "(case {valeur}::text {} else {valeur}::text end)",
                v.iter().map(|(k, l)| format!("when '{}' then '{}'", k.replace('\'', "''"), l.replace('\'', "''"))).collect::<String>()
            ),
            _ => valeur,
        };
        Ok(Some(format!("{expr} {sens} nulls last")))
    }
}

/// `valeur` (alias `t`) lue dans la fiche que désigne `id` : l'identifiant est lu avant d'entrer dans cette fiche, qui s'appelle
/// `t` elle aussi.
fn dans_fiche_liee(cible: &Entite, id: &str, valeur: &str) -> String {
    format!(
        "(select _cible.v from (select {id} as id) _lien cross join lateral (select {valeur} as v from {} t where t.id = _lien.id) _cible)",
        cible.table
    )
}

/// Fichier avec un ordre d'affichage (formes, rôles…) : dans cet ordre, sinon par étiquette.
/// (L'expression de l'étiquette, pas son alias : le tri sert aussi au rang, où l'alias n'existe pas.)
fn ordre_habituel(e: &Entite) -> String {
    if e.champ("ordre").is_some() {
        format!("t.ordre, {}", e.etiquette)
    } else if matches!(e.table, "commande" | "reception" | "bon" | "mouvement" | "sejour" | "prix_modifie") {
        "t.id desc".into() // les plus récentes d'abord
    } else {
        e.etiquette.to_string()
    }
}

/// Fiches proposées en tête, marquées `_d_abord` : `_d_abord=1,2,3` (ex. : fournisseurs des articles affichés) ;
/// `_d_abord_article=id` (magasins) : ceux où l'article a un seuil ou du stock ;
/// `_d_abord_fournisseur=id` (magasins) : ceux où un article ayant un prix actif chez ce fournisseur a un seuil ou du stock.
fn d_abord(e: &Entite, params: &Params) -> String {
    let nombres = |k: &str| {
        params.brut(k).map(|v| v.trim_matches(',')).filter(|v| !v.is_empty() && v.chars().all(|c| c.is_ascii_digit() || c == ','))
    };
    if let Some(v) = nombres("_d_abord") {
        format!("t.id = any('{{{v}}}'::bigint[])")
    } else if let Some(v) = nombres("_d_abord_article").filter(|_| e.table == "magasin") {
        format!(
            "(exists (select 1 from article_magasin am where am.magasin_id = t.id and am.article_id = {v} and am.actif)
              or exists (select 1 from stock s where s.magasin_id = t.id and s.article_id = {v} and s.quantite > 0))"
        )
    } else if let Some(v) = params.brut("_d_abord_fournisseur").filter(|v| e.table == "magasin" && !v.is_empty() && v.chars().all(|c| c.is_ascii_digit())) {
        format!(
            "exists (select 1 from article_fournisseur af where af.fournisseur_id = {v} and af.actif
                      and (exists (select 1 from article_magasin am where am.magasin_id = t.id and am.article_id = af.article_id and am.actif)
                        or exists (select 1 from stock s where s.magasin_id = t.id and s.article_id = af.article_id and s.quantite > 0)))"
        )
    } else {
        "t.id is null".into() // toujours faux (une constante ne se trie pas)
    }
}

/// Filtres propres à un fichier, souvent un travail en attente (accueil) ou ce qui peut être choisi dans un contexte. `$` : leur valeur.
fn filtre_special(cle: &str, table: &str) -> Option<&'static str> {
    match (cle, table) {
        ("_reception", "magasin") => Some("magasin_peut_recevoir(t.id, $::text::bigint)"),
        // Magasins où se livre une commande.
        ("_livrable", "magasin") => Some("(t.type <> 'service' and (t.magasin_source_id is null or t.reception_directe) and $::text <> '')"),
        // Magasins qui commandent : ceux qui reçoivent des fournisseurs, l'arsenal du bloc compris.
        ("_commande", "magasin") => Some("((t.magasin_source_id is null or t.reception_directe) and $::text <> '')"),
        // Magasins qui reçoivent des fournisseurs, l'arsenal du bloc compris (dépôt d'un fournisseur).
        ("_recoit", "magasin") => Some("((t.magasin_source_id is null or t.reception_directe) and $::text <> '')"),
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
        // Articles au livret de l'établissement d'un lieu (pharmacie ou économat).
        ("_livret_lieu", "article") => Some(
            "au_livret(t.id, (select m.etablissement_id from magasin m where m.id = $::text::bigint))",
        ),
        // Commandes dont le colis arrive dans ce lieu, même commandées pour un autre (arsenal livré à la pharmacie).
        ("_livree", "commande") => Some("t.livraison_id in (select magasins_commandes_ensemble($::text::bigint))"),
        // Prix modifiés sur les commandes d'un magasin de service (bloc), ou très loin de l'ancien (réglage « ecart_prix_alerte »).
        ("_service", "prix_modifie") => Some("($::text <> '' and exists (select 1 from magasin m where m.id = t.magasin_id and m.type = 'service'))"),
        ("_gros", "prix_modifie") => Some("($::text <> '' and abs(t.ecart) > coalesce(parametre_texte('ecart_prix_alerte'), '20')::numeric)"),
        // Commandes à livrer (« oui ») ou dont la livraison est en retard (« retard »).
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
        ("_natures", "stock" | "lot" | "mouvement" | "article_magasin" | "dotation" | "reference" | "article_site" | "commande_ligne" | "suivi_depot" | "prix_modifie") => Some(
            "t.article_id in (select a.id from article a where a.nature = any(string_to_array($::text, ',')))",
        ),
        ("_pui", "mouvement") => Some(
            "exists (select 1 from magasin m where m.id in (t.magasin_source_id, t.magasin_destination_id) and m.pui_id = $::text::bigint)",
        ),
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
        // Articles des référentiels qu'utilise cet établissement ; articles qu'un magasin peut tenir.
        ("_utilisable_par", "article") => Some("article_utilisable(t.id, $::text::bigint)"),
        ("_utilisable_magasin", "article") => Some("article_utilisable_magasin(t.id, $::text::bigint)"),
        _ => None,
    }
}

/// Filtre `:col` : « vide », « rempli », ou des bornes (« >=2026-12-01 <2027-01-01 », « >10 », « =5 ») sur une date ou un nombre.
fn condition_bornes(c: &Champ, valeur: &str, bornes: &str) -> Result<String, Erreur> {
    match bornes.trim() {
        "vide" => return Ok(format!("coalesce({valeur}::text, '') = ''")),
        "rempli" => return Ok(format!("coalesce({valeur}::text, '') <> ''")),
        _ => {}
    }
    let refus = || Erreur::invalide(format!("Filtre illisible pour « {} » : {bornes}", c.libelle));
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::socle::{etat_d_essai, Droit, Motif};

    fn filtre<T>(nom: &str, droits: &'static [Droit], faire: impl FnOnce(&mut Filtre) -> T) -> T {
        let ctx = Contexte::technique(&etat_d_essai(None), "essai", droits);
        faire(&mut Filtre { e: entite(nom).ok().unwrap(), ctx: &ctx, conditions: Vec::new(), valeurs: Vec::new() })
    }

    /// Une liste ne montre pas, et ne laisse pas deviner par un filtre ou un tri, ce qu'on n'a pas le droit de lire.
    #[test]
    fn fiches_liees_selon_les_droits() {
        let refuse = |r: Result<(), Erreur>| r.is_err_and(|e| e.motif == Motif::DroitManquant);
        let tri = |v: &str| Params::essai(&[("tri", v)]);
        for cle in ["article_id.designation", "%article_id", "!article_id.nature", ":article_id.nature"] {
            assert!(refuse(filtre("stock", &[Droit::StockLire], |f| f.critere(cle, "x"))), "{cle}");
        }
        assert!(refuse(filtre("stock", &[Droit::StockLire], |f| f.tri_choisi(&tri("article_id")).map(|_| ()))));
        assert!(filtre("stock", &[Droit::StockLire, Droit::ArticlesLire], |f| f.tri_choisi(&tri("-article_id"))).is_ok_and(|t| t.is_some()));
        let liens = |droits| filtre("stock", droits, |f| f.colonnes_liees(&Params::essai(&[])).ok().unwrap());
        assert!(!liens(&[Droit::StockLire]).contains("_l_article_id"));
        assert!(liens(&[Droit::StockLire, Droit::ArticlesLire]).contains("_l_article_id"));
    }

    #[test]
    fn criteres() {
        let conditions = |cle: &str, v: &str| filtre("article", &[Droit::ArticlesLire], |f| {
            f.critere(cle, v).map(|_| (f.conditions.join(" and "), f.valeurs.clone())).map_err(|e| e.message)
        });
        assert_eq!(conditions("nature", "dm"), Ok(("t.nature::text = $1".into(), vec!["dm".into()])));
        assert_eq!(conditions("~famille_id", "3"), Ok(("(t.famille_id::text = $1 or t.famille_id is null)".into(), vec!["3".into()])));
        assert_eq!(conditions("!nature", "dm"), Ok(("t.nature::text is distinct from $1".into(), vec!["dm".into()])));
        assert_eq!(conditions(":famille_id", "vide"), Ok(("coalesce(t.famille_id::text, '') = ''".into(), vec![])));
        assert_eq!(conditions("_permet", "commandable"), Ok(("refus_statut(t.id, $1::text) is null".into(), vec!["commandable".into()])));
        assert_eq!(conditions("inconnu", "x"), Ok((String::new(), vec![])));
        assert!(conditions(":nature", ">1").is_err_and(|m| m.contains("Filtre illisible")));
    }

    #[test]
    fn bornes() {
        assert_eq!(date_sql("2028-02-29").as_deref(), Some("date '2028-02-29'"));
        assert_eq!((date_sql("2026-02-29"), date_sql("2026-13-01"), date_sql("2026-1")), (None, None, None));
        assert_eq!(nombre_sql("-2.5").as_deref(), Some("(-2.5)"));
        assert_eq!((nombre_sql("1;2"), nombre_sql("1."), nombre_sql("--1")), (None, None, None));
    }
}
