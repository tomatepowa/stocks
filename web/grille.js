// La grille : la même vue pour toutes les listes, celle d'un fichier comme celles d'une fiche (lignes liées).
// - Une information par colonne, une ligne par fiche, toujours dans le même ordre ; un texte coupé se lit au survol.
//   Un écran plus large montre des colonnes de plus, à leur place (`COLONNES`, « ?1 » : la première à arriver).
// - En-tête : un clic trie, la case dessous filtre. Texte et liens : contient ; listes : une valeur ; dates et nombres :
//   « 12/2026 », « >10 », « 10..20 », « vide ». Tri et filtres se font en base, sur toutes les fiches.
// - « Colonnes » : celles qu'on veut voir, y compris celles des fiches liées (« article_id.famille_id »), gardées sur ce poste.
// Les tableaux déjà entiers à l'écran (lignes d'un document) ont le même en-tête : `activerTableau`.
"use strict";

/** Colonnes d'origine, dans l'ordre ; « ?N » : seulement si l'écran en a la place, N croissant. Un fichier absent d'ici montre celles du schéma (code et nom d'abord). */
const COLONNES = {
  article: ["code", "referentiel_id", "designation", "nature", "famille_id", "dci", "dosage?3", "forme?4", "code_atc?2", "references", "liste", "a_risque", "conservation?1",
    "unite_stock", "compte_comptable?5", "statut"],
  reference: ["code", "designation", "laboratoire", "reference_fabricant", "article_id", "article_id.nature?1", "cip13", "ucd13", "lpp", "cis?3", "unite_stock?2", "rang"],
  article_site: ["article_id", "article_id.designation", "article_id.nature?1", "article_id.famille_id?2", "etablissement_id", "designation_locale", "code_local", "au_livret"],
  article_fournisseur: ["article_id", "article_id.designation", "fournisseur_id", "reference_id", "reference_fournisseur", "rang", "prix_unitaire_ht", "unite_stock",
    "prix_conditionnement", "taux_tva?1", "revente", "date_debut?2", "date_fin?3", "etablissement_id"],
  article_magasin: ["article_id", "article_id.designation", "magasin_id", "emplacement_principal_id", "stock_mini", "point_commande", "stock_maxi", "article_id.unite_stock", "methode",
    "couverture_jours?1", "securite_jours?2", "etablissement_id"],
  conditionnement: ["niveau", "libelle", "quantite", "unite_stock", "article_id", "article_id.designation", "reference_id", "actif"],
  code_barre: ["valeur", "type", "article_id", "article_id.designation", "reference_id", "conditionnement_id", "origine", "actif"],
  fournisseur: ["code", "raison_sociale", "type", "commune", "telephone", "email?1", "delai_livraison", "minimum_commande", "franco_port", "couverture_jours?2", "siret?3"],
  etablissement: ["code", "raison_sociale", "nom_usuel?1", "entite_juridique_id", "pui_id", "finess_geographique", "finess_pmsi?3", "secteur_financement?2", "commune"],
  uf: ["code", "libelle", "activite", "service_id", "pole_id?1", "etablissement_id", "centre_cout", "code_um?2", "date_debut?3", "date_fin?4"],
  prix_modifie: ["le", "utilisateur", "article_id", "article_id.designation", "fournisseur_id", "ancien", "nouveau", "article_id.unite_stock?3", "ecart", "origine", "etablissement_id?1", "magasin_id?2", "commande_id"],
  commande: ["code", "fournisseur_id", "statut", "etablissement_id", "magasin_id", "livraison_id?4", "reference_externe?1", "cree_le?2", "validee_le", "envoyee_le", "livraison_prevue", "montant", "observations?3"],
  commande_ligne: ["commande_id", "article_id", "article_id.designation", "reference_id", "reference_fournisseur?2", "conditionnement_id", "nombre", "quantite", "recu", "reste", "unite_stock",
    "prix_unitaire?1", "suivi", "livraison_prevue", "commande_statut?3"],
  reception: ["code", "le", "fournisseur_id", "document", "commandes", "magasin_id", "etablissement_id", "utilisateur?1", "montant"],
  bon: ["code", "type", "le", "magasin_id", "uf_id", "sejour?1", "magasin_destination_id", "fournisseur_id", "etablissement_id", "utilisateur"],
  stock: ["article_id", "article_id.designation", "article_id.nature?4", "article_id.famille_id?5", "magasin_id", "emplacement_id", "lot", "numero_serie?1", "peremption", "quantite",
    "article_id.unite_stock", "regime?7", "deposant_id?8", "proprietaire_id?2", "etablissement_id?3", "maj_le?6"],
  convention_depot: ["code", "fournisseur_id", "magasin_id", "etablissement_id?1", "date_debut", "date_fin", "ordre_sortie", "produits", "document?2", "actif"],
  convention_depot_ligne: ["convention_id", "article_id", "article_id.designation", "reference_id", "quantite", "depot", "ecart"],
  suivi_depot: ["magasin_id", "article_id", "article_id.designation", "reference_id", "achat", "depot", "depot_armoires?1", "convenu", "ecart", "etat", "fournisseur_id", "convention_id?2", "dernier_achat?3", "ordre_sortie?4"],
  lot: ["lot", "peremption", "article_id", "article_id.designation", "article_id.nature?1", "reference_id", "gtin", "cree_le"],
  mouvement: ["le", "numero", "type", "article_id", "article_id.designation", "lot", "peremption?2", "quantite", "unite_stock", "magasin_source_id", "magasin_destination_id", "uf_id",
    "sejour?4", "regime?8", "deposant_id?9", "valeur_unitaire?10", "cession?1", "hors_regle", "motif?6", "etablissement_id?7", "utilisateur?5"],
  dotation: ["uf_id", "article_id", "article_id.designation", "quantite", "article_id.unite_stock", "etablissement_id", "observations?1", "actif"],
  valorisation: ["article_id", "article_id.designation", "article_id.nature?1", "article_id.famille_id?2", "etablissement_id", "pump", "article_id.unite_stock", "maj_le"],
  magasin: ["code", "libelle", "role", "etablissement_id", "pui_id", "approvisionnement", "magasin_source_id", "uf_id", "speciaux", "par_defaut?1"],
};
/** En-têtes plus courts que le libellé de la fiche (qui se lit au survol). */
const TITRES_COLONNES = {
  quantite: "Quantité", recu: "Reçu", nombre: "Nombre", liste: "Classement", a_risque: "À risque", produit_dangereux: "Dangereux", unite_stock: "Unité",
  laboratoire: "Laboratoire", reference_fabricant: "Réf. fabricant", reference_fournisseur: "Réf. fournisseur", prix_unitaire_ht: "Prix unitaire", prix_conditionnement: "Prix vendu",
  magasin_source_id: "Départ", magasin_destination_id: "Arrivée", proprietaire_id: "Propriétaire", emplacement_principal_id: "Emplacement", rang: "Rang",
  commande_statut: "Commande", suivi: "Avancement", livraison_prevue: "Livraison", au_livret: "Au livret", speciaux: "Frigo, coffre…", peremption: "Péremption",
};
const titreColonne = (e, c) => (e.nom === "magasin" && c.col === "magasin_source_id" ? "Magasin amont"
  : c.lien && !["article", "reference"].includes(c.lien.extra) ? c.libelle : TITRES_COLONNES[c.col.split(".").at(-1)] || c.libelle);

/** Champ d'un fichier, ou d'une fiche qu'il relie (« article_id.designation »). */
function champDe(e, nom) {
  const direct = e.champs.find((c) => c.col === nom);
  if (direct || !nom.includes(".")) return direct;
  const [col, sous] = nom.split("."), lien = e.champs.find((c) => c.col === col && c.genre === "ref");
  const c = lien && etat.entites[lien.extra] && etat.entites[lien.extra].champs.find((x) => x.col === sous);
  return c && { ...c, col: nom, lien, quand: null, libelle: ["article", "reference"].includes(lien.extra) ? c.libelle : `${c.libelle} · ${lien.libelle}` };
}

/** Colonnes d'origine, y compris celles qui attendent un écran plus large. */
function colonnesOrigine(e) {
  if (COLONNES[e.nom]) return COLONNES[e.nom].map((n) => n.split("?")[0]);
  const vues = e.champs.filter((c) => c.liste), nom = vues.find((c) => ["libelle", "raison_sociale"].includes(c.col));
  const rang = (c) => (c.col === "code" ? 0 : c === nom ? 1 : c.genre === "booleen" ? 3 : 2);
  return vues.map((c, i) => [rang(c), i, c]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .flatMap(([, , c]) => (c.col === "article_id" ? ["article_id", "article_id.designation"] : [c.col]));
}

/** Colonnes d'un fichier : celles choisies sur ce poste (toutes montrées), sinon celles du lien qui a ouvert la liste
 *  (`voir`, « _voir= » de l'adresse : une vue précise, comme les poses à régulariser), sinon celles d'origine, où `place`
 *  donne l'ordre d'arrivée de celles qui attendent la place. `sauf` : le rattachement déjà connu. */
function colonnesDe(e, sauf = null, voir = "") {
  const choisies = prefs.lire(`colonnes.${e.nom}`, null) || (voir ? voir.split(",") : null);
  const place = new Map(choisies ? [] : (COLONNES[e.nom] || []).filter((n) => n.includes("?")).map((n) => { const [col, rang] = n.split("?"); return [col, Number(rang)]; }));
  return (choisies || colonnesOrigine(e)).filter((n) => n !== sauf && n.split(".")[0] !== sauf)
    .map((n) => champDe(e, n)).filter(Boolean).map((c) => (place.has(c.col) ? { ...c, place: place.get(c.col) } : c));
}

/** Colonnes que la largeur offerte permet de montrer sans trop resserrer les textes ; une colonne triée ou filtrée reste. */
function colonnesVisibles(g, offerte) {
  const besoin = (c) => { const b = largeurColonne(g.e, c, g.lignes, g.toutes); return b.mini * 0.4 + b.ideal * 0.6; };
  const filtree = (c) => Object.keys(g.m.filtres).some((k) => k.replace(/^[%^!:]/, "") === c.col);
  const tenue = (c) => !c.place || (g.m.tri && g.m.tri.col === c.col) || filtree(c);
  const gardees = new Set(g.toutes.filter(tenue));
  let reste = offerte - [...gardees].reduce((t, c) => t + besoin(c), 0);
  for (const c of g.toutes.filter((x) => !gardees.has(x)).sort((a, b) => a.place - b.place)) {
    reste -= besoin(c);
    if (reste < 0) break;
    gardees.add(c);
  }
  return g.toutes.filter((c) => gardees.has(c));
}

/** Ce que le serveur doit joindre aux lignes : colonnes des fiches liées, étiquettes des liens hors du schéma des listes. */
const colonnesDemandees = (cols) => cols.filter((c) => c.lien || (c.genre === "ref" && !c.liste)).map((c) => c.col).join(",");

// ------------------------------------------------------------------ Contenu d'une cellule

/** Référentiel : son abrégé, plus court que son code, qui se lit au survol. */
function referentielHtml(etiq) {
  const [code] = decouper(etiq), r = etat.referentiels && etat.referentiels.get(code);
  return r && r.abrege ? `<span class="abrege-ref">${esc(r.abrege)}</span>` : codeHtml(code);
}

/** Écart à la convention : « − 2 » manquent, « + 1 » en trop. */
const ecartDepotHtml = (v) => (Number(v) ? `<b class="${Number(v) < 0 ? "ecart-moins" : "ecart-plus"}">${Number(v) < 0 ? "−" : "+"} ${nf.format(Math.abs(Number(v)))}</b>` : "0");

const SUIVI_LIGNE = { attendue: "ac-bas", recue: "suivi-ok" };

/** `cols` : colonnes affichées à côté (un article dont la désignation a sa colonne ne montre que son code). */
function celluleHtml(e, c, l, cols) {
  const v = l[c.col], nom = c.col.split(".").at(-1);
  if (v === null || v === undefined || v === "") return "";
  if (c.genre === "booleen") return !v ? "" : c.badge && !["Paramètres"].includes(e.groupe) ? `<span class="badge petit${nom === "au_livret" ? "" : " alerte"}">${esc(c.badge)}</span>` : "✓";
  if (c.genre === "ref") {
    const etiq = l[`_l_${c.col}`] || `#${v}`;
    if (c.extra === "referentiel") return referentielHtml(etiq);
    if (cols.some((x) => x.col === `${c.col}.designation`)) return codeHtml(decouper(etiq)[0]);
    return avecCodes(etiq);
  }
  if (nom === "code" && !(c.lien && !l[c.col])) return codeHtml(v, l.nature);
  if (["nature", "nature_principale"].includes(nom)) return typeProduitHtml(v);
  if (e.nom === "commande" && nom === "statut") return avancementCommande(l);
  if (e.nom === "article" && nom === "statut") return statutHtml(l).trim() || esc(afficher(c, v));
  if (nom === "suivi") return `<span class="${SUIVI_LIGNE[v] || "discret"}">${v === "attendue" && Number(l.recu) > 0 ? "Reste à livrer" : esc(afficher(c, v))}</span>`;
  if (nom === "regime") return regimeHtml(v);
  if (e.nom === "prix_modifie" && nom === "ecart") return `<span class="badge petit ${seuilPrix() > 0 && Math.abs(Number(v)) > seuilPrix() ? "alerte" : "gris"}" title="Écart inhabituel au-delà de ${seuilPrix()} %">${Number(v) > 0 ? "+" : "−"}${nf.format(Math.abs(Number(v)))} %</span>`;
  if (e.nom === "prix_modifie" && ["ancien", "nouveau"].includes(nom)) return prixFin(v);
  if (nom === "ecart") return ecartDepotHtml(v);
  if (nom === "etat" && e.nom === "suivi_depot") return `<span class="badge petit ${{ a_completer: "alerte", en_exces: "attention", conforme: "ok", hors_convention: "attention" }[v] || "gris"}">${esc(afficher(c, v))}</span>`;
  if (nom === "intervention_le" && l.regime === "pret" && e.nom === "stock" && v < aujourdhuiIso()) return `<span class="badge petit alerte" title="L'intervention est passée : posé, ou à rendre au fournisseur ?">${esc(afficher(c, v))}</span>`;
  if (nom === "montant") return euros(v);
  if (["prix_unitaire_ht", "prix_unitaire", "pump", "valeur_unitaire"].includes(nom)) {
    const courbe = e.nom === "valorisation" ? ` ${minigraphe({ pump: { article_id: l.article_id, etablissement_id: l.etablissement_id } }, `PUMP · ${decouper(l._l_article_id)[1]} · ${decouper(l._l_etablissement_id)[1]}`, "€/unité")}` : "";
    return prixFin(v) + courbe;
  }
  if (e.nom === "stock" && nom === "quantite") {
    return `${esc(afficher(c, v))} ${minigraphe({ article_id: l.article_id, magasin_id: l.magasin_id }, `${decouper(l._l_article_id)[1]} · ${decouper(l._l_magasin_id)[1]}, tous lots`)}`;
  }
  if (c.genre === "choix" && /^aucune?$/.test(v)) return "";
  return avecCodes(String(afficher(c, v)));
}

const NOMBRES = ["decimal", "entier"], DATES = ["date", "horodatage"];
const classeColonne = (c) => (NOMBRES.includes(c.genre) ? "num" : c.genre === "booleen" ? "oui" : "");

// ------------------------------------------------------------------ Largeurs

/** Codes et numéros qui ne se lisent qu'en entier. */
const IDENTIFIANTS = ["cip13", "ucd13", "lpp", "valeur", "gtin", "lot", "numero", "ipp", "finess"];

/** Largeur d'une colonne : { mini, ideal }, d'après son en-tête et les valeurs affichées. Codes, dates et nombres ne se coupent pas. */
function largeurColonne(e, c, lignes, cols) {
  const nom = c.col.split(".").at(-1), codeSeul = c.genre === "ref" && (c.extra === "referentiel" || cols.some((x) => x.col === `${c.col}.designation`));
  let n = 0;
  for (const l of lignes.slice(0, 100)) {
    const t = c.genre === "ref" ? (codeSeul ? decouper(l[`_l_${c.col}`])[0] || "REF000" : l[`_l_${c.col}`]) : afficher(c, l[c.col]);
    n = Math.max(n, String(t ?? "").length);
  }
  const plus = (nom === "code" || nom === "numero" || codeSeul ? 24 : c.genre === "ref" ? 14 : 0) + (["stock", "valorisation"].includes(e.nom) && ["quantite", "pump"].includes(nom) ? 78 : 0)
    + (e.nom === "commande" && nom === "statut" ? 74 : 0) + (["nature", "nature_principale"].includes(nom) ? 22 : 0) + (["montant", "pump"].includes(nom) || /prix_unitaire/.test(nom) ? 18 : 0);
  const entete = Math.max(...titreColonne(e, c).split(/[\s-]/).map((m) => m.length)) * 7 + (NOMBRES.includes(c.genre) ? 40 : 30);
  const contenu = n * 7.3 + 18 + plus;
  const entier = nom === "code" || codeSeul || IDENTIFIANTS.includes(nom) || ["nature", "nature_principale"].includes(nom) || NOMBRES.includes(c.genre) || DATES.includes(c.genre) || c.genre === "booleen";
  const principal = ["designation", "libelle", "raison_sociale"].includes(nom);
  if (c.genre === "booleen") return { mini: entete, ideal: Math.max(entete, c.badge && n ? c.badge.length * 6.5 + 30 : 0) };
  if (entier) { const l = Math.max(entete, contenu); return { mini: l, ideal: l }; }
  const ideal = Math.max(entete, Math.min(contenu, principal ? 420 : 320));
  return { mini: Math.min(ideal, principal ? 140 : c.genre === "ref" ? 98 : Math.max(entete, 84)), ideal, souple: true };
}

/** Répartit la largeur offerte : le surplus va aux textes ; s'il en manque, ils se resserrent jusqu'à leur minimum. */
function repartirLargeurs(besoins, offerte) {
  const somme = (k) => besoins.reduce((t, b) => t + b[k], 0), ideal = somme("ideal"), mini = somme("mini");
  if (mini >= offerte) return besoins.map((b) => b.mini);
  if (ideal > offerte) { const k = (ideal - offerte) / (ideal - mini); return besoins.map((b) => b.ideal - (b.ideal - b.mini) * k); }
  const souples = besoins.filter((b) => b.souple), base = (souples.length ? souples : besoins).reduce((t, b) => t + b.ideal, 0);
  return besoins.map((b) => (b.souple || !souples.length ? b.ideal + ((offerte - ideal) * b.ideal) / base : b.ideal));
}

/** Pose les largeurs. Un tableau lié trop large pour une demi-page prend toute la largeur ; des colonnes ajoutées au point
 *  de ne plus tenir : la grille défile dans son cadre, première colonne et en-tête fixes. */
function ajusterGrille(g) {
  const cadre = g.cadre, section = cadre.closest(".lie"), table = $("table", cadre);
  if (!cadre.isConnected) return;
  const mesurer = (cols) => cols.map((c) => largeurColonne(g.e, c, g.lignes, cols));
  if (section) {
    const fixes = mesurer(g.toutes.filter((c) => !c.place)), ideal = fixes.reduce((t, b) => t + b.ideal, 0), mini = fixes.reduce((t, b) => t + b.mini, 0);
    const pistes = getComputedStyle(section.parentElement).gridTemplateColumns.split(" ").map(parseFloat).filter((x) => x > 0);
    cadre.classList.toggle("large", pistes.length > 1 && (ideal * 0.85 + mini * 0.15) > pistes[0]);
  }
  // La barre de défilement de la page viendra peut-être prendre sa place.
  const marge = g.o.principal && document.documentElement.clientWidth === innerWidth && g.lignes.length > 12 ? 16 : 0;
  const offerte = cadre.clientWidth - marge;
  // Les colonnes ne changent qu'avec la largeur de la page ou le choix fait, pas à chaque filtre tapé.
  if (g.largeurVue !== offerte && g.lignes.length) {
    g.largeurVue = offerte;
    const cols = colonnesVisibles(g, offerte);
    if (cols.map((c) => c.col).join() !== g.cols.map((c) => c.col).join()) { g.cols = cols; dessinerEntete(g); dessinerLignes(g); return; }
  }
  const besoins = mesurer(g.cols), mini = besoins.reduce((t, b) => t + b.mini, 0), deborde = mini > offerte + 1;
  const largeurs = repartirLargeurs(besoins, offerte);
  table.style.width = deborde ? `${Math.ceil(mini)}px` : "100%";
  $("colgroup", table).innerHTML = largeurs.map((l) => `<col style="width:${Math.round(l)}px">`).join("");
  cadre.classList.toggle("deborde", deborde);
  cadre.style.maxHeight = deborde && g.o.principal ? `${Math.max(260, innerHeight - cadre.getBoundingClientRect().top - scrollY - 44)}px` : "";
}

/** Grilles affichées, à remettre à la largeur de la page quand elle change. */
const grillesAffichees = new Set();

function activerEcran() {
  let attente = 0, largeur = 0;
  new ResizeObserver(([x]) => {
    const l = Math.round(x.contentRect.width);
    if (l === largeur) return;
    largeur = l;
    cancelAnimationFrame(attente);
    attente = requestAnimationFrame(() => { for (const g of grillesAffichees) if (g.cadre.isConnected) ajusterGrille(g); else grillesAffichees.delete(g); });
  }).observe($("#page"));
}

// ------------------------------------------------------------------ Filtres des colonnes

const jourUtc = (a, m, j) => new Date(Date.UTC(a, m - 1, j)).toISOString().slice(0, 10);

/** Période que désigne une date tapée (« 2026 », « 12/2026 », « 15/12 », « 15/12/2026 ») : [premier jour, lendemain du dernier]. */
function lirePeriode(t) {
  const n = t.split(/[/.-]/).map(Number), an = (x) => (x < 100 ? 2000 + x : x);
  if (!/^\d+([/.-]\d+){0,2}$/.test(t)) return null;
  let a, m, j;
  if (n.length === 1) { if (t.length !== 4) return null; return [jourUtc(n[0], 1, 1), jourUtc(n[0] + 1, 1, 1)]; }
  if (n.length === 3) [j, m, a] = t.split(/[/.-]/)[0].length === 4 ? [n[2], n[1], n[0]] : [n[0], n[1], an(n[2])];
  else if (n[1] > 12) [m, a] = [n[0], an(n[1])];
  else [j, m, a] = [n[0], n[1], Number(aujourdhuiIso().slice(0, 4))];
  if (m < 1 || m > 12) return null;
  if (!j) return j === 0 ? null : [jourUtc(a, m, 1), jourUtc(a, m + 1, 1)];
  return jourUtc(a, m, j).slice(8) === String(j).padStart(2, "0") ? [jourUtc(a, m, j), jourUtc(a, m, j + 1)] : null;
}

/** Filtre tapé sur une date ou un nombre → bornes du serveur (« >=2026-12-01 <2027-01-01 ») ; "" : rien ; null : illisible. */
function lireBornes(c, texte) {
  const t = texte.trim().toLowerCase().replace("≥", ">=").replace("≤", "<=").replace(/\s*(\.\.|\s(?:à|au)\s)\s*/, "..");
  if (!t) return "";
  if (t === "vide" || t === "rempli") return t;
  const date = DATES.includes(c.genre), lire = (x) => (date ? lirePeriode(x.trim())
    : /^-?\d+(\.\d+)?$/.test(x.replace(/[\s  ]/g, "").replace(",", ".")) ? x.replace(/[\s  ]/g, "").replace(",", ".") : null);
  if (t.includes("..")) {
    const [x, y] = t.split("..").map((s) => (s ? lire(s) : ""));
    if (x === null || y === null || (!x && !y)) return null;
    return [x && `>=${date ? x[0] : x}`, y && (date ? `<${y[1]}` : `<=${y}`)].filter(Boolean).join(" ");
  }
  const [, op, reste] = t.match(/^(>=|<=|>|<|=)?\s*(.*)$/), v = lire(reste);
  if (!v) return null;
  if (!date) return `${op || "="}${v}`;
  return { ">": `>=${v[1]}`, ">=": `>=${v[0]}`, "<": `<${v[0]}`, "<=": `<${v[1]}` }[op] || `>=${v[0]} <${v[1]}`;
}

/** Bornes du serveur → ce qu'on aurait tapé. */
function texteBornes(c, bornes) {
  if (!bornes || /^(vide|rempli)$/.test(bornes)) return bornes || "";
  const p = bornes.split(" ");
  if (!DATES.includes(c.genre)) {
    const fr = (x) => x.replace(".", ",");
    return p.length === 2 ? `${fr(p[0].slice(2))}..${fr(p[1].slice(2))}` : fr(bornes.replace(/^=/, ""));
  }
  const jour = (iso) => iso.split("-").reverse().join("/"), veille = (iso) => new Date(Date.parse(iso) - 864e5).toISOString().slice(0, 10);
  if (p.length === 1) return bornes.startsWith(">=") ? `>=${jour(bornes.slice(2))}` : `<${jour(bornes.slice(1))}`;
  const du = p[0].slice(2), avant = p[1].slice(1);
  for (const t of [du.slice(0, 4), `${du.slice(5, 7)}/${du.slice(0, 4)}`, jour(du)]) {
    const x = lirePeriode(t);
    if (x && x[0] === du && x[1] === avant) return t;
  }
  return `${jour(du)}..${jour(veille(avant))}`;
}

/** Clé du filtre que pose la case d'une colonne. */
const cleColonne = (c) => (["choix", "booleen"].includes(c.genre) ? c.col : NOMBRES.includes(c.genre) || DATES.includes(c.genre) ? `:${c.col}` : `%${c.col}`);

const AIDE_BORNES = { nombre: "Ex. : 10 · >10 · <=5 · 10..20 · vide", date: "Ex. : 15/12/2026 · 12/2026 · 2026 · >=01/12/2026 · 01/12..15/12 · vide" };

function caseFiltre(e, c) {
  const nom = esc(`Filtrer : ${c.libelle}`);
  if (["choix", "booleen"].includes(c.genre)) {
    const choix = c.genre === "booleen" ? [["true", "Oui"], ["false", "Non"]] : c.extra;
    return `<select class="g-filtre" data-filtre="${esc(c.col)}" aria-label="${nom}"><option value=""></option>${choix.map(([k, t]) => `<option value="${esc(k)}">${esc(t)}</option>`).join("")}</select>`;
  }
  const aide = NOMBRES.includes(c.genre) ? AIDE_BORNES.nombre : DATES.includes(c.genre) ? AIDE_BORNES.date : "Contient… (plusieurs mots : chacun doit s'y trouver)";
  return `<input type="text" class="g-filtre" data-filtre="${esc(c.col)}" autocomplete="off" spellcheck="false" aria-label="${nom}" title="${esc(aide)}">`;
}

/** Remet les cases d'accord avec les filtres posés (pastille retirée, menu « Ajouter un filtre »…), sauf celle où l'on tape. */
function accorderFiltres(g) {
  for (const x of $$(".g-filtre", g.cadre)) {
    const c = g.cols.find((k) => k.col === x.dataset.filtre), v = g.m.filtres[cleColonne(c)] ?? "";
    if (x !== document.activeElement) { x.value = cleColonne(c)[0] === ":" ? texteBornes(c, resoudrePeriode(v, jourDePeriode(c.col))) : v; x.classList.remove("refus"); }
    x.classList.toggle("pose", v !== "");
  }
}

// ------------------------------------------------------------------ Grille

/** Nombre de fiches lues à la fois : la suite d'une liste vient en descendant, celle d'un tableau lié par son bouton. */
const PAGE_LISTE = 200, PAGE_LIEE = 50;

/** Dessine la grille d'un fichier dans `zone`. `m` : { filtres, q, tri } ; `o` : `principal` (liste de page), `sauf` (colonne
 *  du rattachement, tue), `base` (filtres qu'on ne retire pas), `visibles` (lignes montrées d'abord), `depart` ({ lignes,
 *  total } déjà lus), `surFiltres` (un filtre a changé), `surCompte(total, montrées)`, `surOuverture`. */
async function creerGrille(zone, e, m, o = {}) {
  const g = { zone, e, m, o, lignes: [], total: 0, visibles: o.visibles || Infinity };
  const choisir = () => { g.toutes = colonnesDe(e, o.sauf, m.voir); g.cols = g.toutes.filter((c) => !c.place); g.largeurVue = null; };
  g.recharger = () => chargerGrille(g);
  g.redessiner = async () => { choisir(); dessinerEntete(g); await chargerGrille(g); };
  choisir();
  dessinerEntete(g);
  grillesAffichees.add(g);
  if (o.depart) { Object.assign(g, o.depart); dessinerLignes(g); } else await chargerGrille(g);
  return g;
}

function dessinerEntete(g) {
  const { e, o } = g, saisie = g.cadre && g.cadre.contains(document.activeElement) ? document.activeElement.dataset.filtre : null;
  // Quelques lignes seulement : le tri suffit, la case de filtre n'apporterait rien.
  const filtrable = o.principal || (o.depart ? o.depart.total : 0) > (o.visibles || 0) || Object.keys(g.m.filtres).length > 0;
  g.zone.innerHTML = `<div class="tableau grille${o.principal ? " principal" : ""}"><table><colgroup></colgroup><thead><tr>${g.cols.map((c) => {
    const titre = titreColonne(e, c);
    return `<th data-col="${esc(c.col)}" class="${classeColonne(c)}"><button type="button" class="g-titre" title="Trier : ${esc(c.lien ? `${c.lien.libelle} › ${c.libelle.split(" · ")[0]}` : c.libelle)}"><span>${esc(titre)}</span><i></i></button>${filtrable ? caseFiltre(e, c) : ""}</th>`;
  }).join("")}</tr></thead><tbody></tbody></table></div><p class="vide g-vide" hidden></p><div class="liste-suite"><button type="button" hidden></button></div>`;
  g.cadre = $(".grille", g.zone);
  if (saisie) { const x = $(`[data-filtre="${CSS.escape(saisie)}"]`, g.cadre); if (x) x.focus(); }
  const poser = (x) => {
    const c = g.cols.find((k) => k.col === x.dataset.filtre), cle = cleColonne(c);
    const v = cle[0] === ":" ? lireBornes(c, x.value) : x.value.trim();
    x.classList.toggle("refus", v === null);
    if (v === null || v === (g.m.filtres[cle] ?? "")) return;
    poserFiltre(g.m, cle, v);
    if (o.surFiltres) o.surFiltres(cle); else g.recharger();
  };
  let minuterie;
  const tete = $("thead", g.cadre);
  tete.addEventListener("input", (ev) => {
    clearTimeout(minuterie);
    if (ev.target.matches("input.g-filtre")) minuterie = setTimeout(() => poser(ev.target), 350);
  });
  tete.addEventListener("change", (ev) => { if (ev.target.matches(".g-filtre")) { clearTimeout(minuterie); poser(ev.target); } });
  tete.addEventListener("keydown", (ev) => {
    if (!ev.target.matches("input.g-filtre")) return;
    if (ev.key === "Enter" || (ev.key === "Escape" && ev.target.value)) {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.key === "Escape") ev.target.value = "";
      clearTimeout(minuterie);
      poser(ev.target);
    }
  });
  tete.addEventListener("click", (ev) => {
    const b = ev.target.closest(".g-titre");
    if (!b) return;
    // Croissant, décroissant, puis l'ordre d'origine.
    const col = b.parentElement.dataset.col, tri = g.m.tri;
    g.m.tri = !tri || tri.col !== col ? { col, sens: 1 } : tri.sens > 0 ? { col, sens: -1 } : null;
    g.recharger();
  });
  $("tbody", g.cadre).addEventListener("click", (ev) => {
    const tr = ev.target.closest("tr[data-id]");
    if (!tr || ev.target.closest("button, a")) return;
    if (o.surOuverture) o.surOuverture();
    location.hash = `#${e.nom}/${tr.dataset.id}`;
  });
  const bouton = $(".liste-suite button", g.zone);
  bouton.addEventListener("click", () => suiteGrille(g));
  // Liste de page : la suite se charge quand son bas approche.
  if (o.principal) {
    g.guet?.disconnect();
    g.guet = new IntersectionObserver((v) => { if (v.some((x) => x.isIntersecting)) suiteGrille(g); }, { rootMargin: "600px" });
    g.guet.observe(bouton.parentElement);
  }
}

function adresseGrille(g, depart = 0) {
  const p = parametresListe({ ...g.m.filtres, ...(g.o.base || {}) }), demandees = colonnesDemandees(g.toutes);
  if (g.m.q && g.m.q.trim()) p.set("q", g.m.q.trim());
  if (g.m.tri) p.set("tri", (g.m.tri.sens < 0 ? "-" : "") + g.m.tri.col);
  if (demandees) p.set("_cols", demandees);
  p.set("limit", g.o.principal ? PAGE_LISTE : PAGE_LIEE);
  if (depart) p.set("offset", depart);
  return `/api/e/${g.e.nom}?${p}`;
}

async function chargerGrille(g) {
  const jeton = (g.jeton = {});
  if (g.o.avantLecture) g.o.avantLecture();
  let r;
  try { r = await apiListe(adresseGrille(g)); }
  catch (err) { if (g.jeton === jeton) montrerVide(g, err.message, true); return; }
  if (g.jeton !== jeton) return;  // une autre recherche est partie entre-temps
  Object.assign(g, r);
  dessinerLignes(g);
}

function montrerVide(g, texte, erreur = false) {
  const p = $(".g-vide", g.zone);
  if (!p) return;
  p.hidden = !texte;
  p.className = erreur ? "message erreur g-vide" : "vide g-vide";
  p.textContent = texte || "";
}

function ligneHtml(g, l) {
  return `<tr data-id="${l.id}"${l.actif === false ? ` class="inactif"` : ""}>${g.cols.map((c) => {
    const contenu = celluleHtml(g.e, c, l, g.cols);
    const texte = c.genre === "ref" ? l[`_l_${c.col}`] : afficher(c, l[c.col]);
    const classe = [classeColonne(c), c.col === "peremption" ? classePeremption(l.peremption) : ""].filter(Boolean).join(" ");
    return `<td${classe ? ` class="${classe}"` : ""}${texte && !["booleen", ...DATES, ...NOMBRES].includes(c.genre) ? ` title="${esc(texte)}"` : ""}>${contenu}</td>`;
  }).join("")}</tr>`;
}

function dessinerLignes(g) {
  if (!g.cadre.isConnected) return;
  const montrees = g.lignes.slice(0, g.visibles);
  $("tbody", g.cadre).innerHTML = montrees.map((l) => ligneHtml(g, l)).join("");
  for (const th of $$("th[data-col]", g.cadre)) {
    const tri = g.m.tri && g.m.tri.col === th.dataset.col ? g.m.tri.sens : 0;
    th.setAttribute("aria-sort", tri > 0 ? "ascending" : tri < 0 ? "descending" : "none");
  }
  accorderFiltres(g);
  const filtre = Object.keys(g.m.filtres).length > 0 || !!(g.m.q || "").trim();
  montrerVide(g, g.lignes.length ? "" : `Aucune fiche${filtre ? " pour ces critères" : ""}.`);
  ajusterGrille(g);
  majSuite(g);
}

function majSuite(g) {
  const bouton = $(".liste-suite button", g.zone), montrees = Math.min(g.visibles, g.lignes.length), reste = g.total - montrees;
  bouton.hidden = reste <= 0;
  bouton.parentElement.hidden = reste <= 0 && !g.o.principal;
  const plus = g.lignes.length > g.visibles ? g.lignes.length - g.visibles : Math.min(reste, g.o.principal ? PAGE_LISTE : PAGE_LIEE);
  bouton.textContent = `Afficher ${nf.format(plus)} de plus${reste > plus ? ` (${nf.format(reste)} restantes)` : ""}`;
  if (g.o.surCompte) g.o.surCompte(g.total, montrees);
}

/** La suite des lignes : celles déjà lues, puis la page suivante. Les colonnes gardent leur largeur. */
async function suiteGrille(g) {
  if (g.enCours || !g.cadre.isConnected) return;
  if (g.lignes.length > g.visibles) { g.visibles = Infinity; dessinerLignes(g); return; }
  if (!g.lignes.length || g.lignes.length >= g.total) return;
  const jeton = g.jeton;
  g.enCours = true;
  try {
    const r = await apiListe(adresseGrille(g, g.lignes.length));
    if (g.jeton !== jeton || !g.cadre.isConnected) return;
    g.lignes = [...g.lignes, ...r.lignes];
    if (!r.lignes.length) g.total = g.lignes.length;
    $("tbody", g.cadre).insertAdjacentHTML("beforeend", r.lignes.map((l) => ligneHtml(g, l)).join(""));
    majSuite(g);
  } catch (err) { $(".liste-suite button", g.zone).textContent = err.message; }
  finally { g.enCours = false; }
}

// ------------------------------------------------------------------ Choix des colonnes

/** Ouvre ou ferme, sous le bouton, le choix des colonnes d'un fichier. `g` : la grille affichée, redessinée à chaque choix. */
function ouvrirColonnes(bouton, e, g) {
  const ouvert = $(".menu-colonnes");
  if (ouvert) { ouvert.fermer(); if (ouvert.bouton === bouton) return; }
  const boite = document.createElement("div"), attendent = new Set(g ? g.toutes.filter((c) => !g.cols.includes(c)).map((c) => c.col) : []);
  // D'origine : ce que cet écran montre (les colonnes qui attendent la place se proposent à droite).
  const origine = colonnesOrigine(e).filter((n) => !(COLONNES[e.nom] || []).some((x) => x.startsWith(`${n}?`)) || (prefs.lire(`colonnes.${e.nom}`, null) === null && !attendent.has(n)));
  boite.className = "menu-colonnes";
  boite.bouton = bouton;
  boite.innerHTML = `<div class="mc-gauche"><h4>Colonnes affichées</h4><ol></ol><button type="button" class="petit mc-origine">Remettre celles d'origine</button></div>
    <div class="mc-droite"><input type="search" placeholder="Ajouter une colonne : famille, prix, commune…" autocomplete="off"><div class="mc-choix"></div></div>`;
  const liste = $("ol", boite), zone = $(".mc-choix", boite), champ = $("input", boite);
  let noms = prefs.lire(`colonnes.${e.nom}`, null) ? colonnesDe(e).map((c) => c.col) : [...origine];
  const enregistrer = () => {
    prefs.ecrire(`colonnes.${e.nom}`, noms.join() === origine.join() ? null : noms);
    dessiner();
    if (g) g.redessiner();
  };
  const groupes = () => {
    const r = [{ titre: e.libelle, cols: e.champs }];
    for (const l of e.champs) if (l.genre === "ref" && l.extra !== e.nom) r.push({ titre: l.libelle, cols: etat.entites[l.extra].champs.map((c) => champDe(e, `${l.col}.${c.col}`)) });
    return r;
  };
  const dessiner = () => {
    liste.innerHTML = noms.map((n, i) => {
      const c = champDe(e, n);
      return `<li data-col="${esc(n)}"><span title="${esc(c.libelle)}">${esc(c.lien && ["article", "reference"].includes(c.lien.extra) ? `${c.libelle} · ${c.lien.libelle}` : c.libelle)}</span>
        <button type="button" class="discret icone" data-bouge="-1" title="Plus à gauche"${i ? "" : " disabled"}>↑</button><button type="button" class="discret icone" data-bouge="1" title="Plus à droite"${i < noms.length - 1 ? "" : " disabled"}>↓</button>
        <button type="button" class="discret icone" data-retire title="Ne plus afficher"${noms.length > 1 ? "" : " disabled"}>✕</button></li>`;
    }).join("");
    $(".mc-origine", boite).hidden = noms.join() === origine.join();
    const p = plier(champ.value);
    zone.innerHTML = groupes().map(({ titre, cols }) => {
      const libres = cols.filter((c) => !noms.includes(c.col) && (!p || plier(`${c.libelle} ${titre}`).includes(p)));
      return libres.length ? `<div class="mf-groupe"><h4>${esc(titre)}</h4>${libres.map((c) => `<button type="button" data-ajoute="${esc(c.col)}" title="${esc(c.aide || "")}">＋ ${esc(c.lien ? c.libelle.split(" · ")[0] : c.libelle)}</button>`).join("")}</div>` : "";
    }).join("") || `<p class="note">Aucune colonne de ce nom</p>`;
  };
  boite.addEventListener("click", (ev) => {
    const b = ev.target.closest("button"), n = b && b.closest("li") && b.closest("li").dataset.col;
    if (!b) return;
    ev.stopPropagation();
    if (b.dataset.ajoute) noms.push(b.dataset.ajoute);
    else if (b.classList.contains("mc-origine")) { prefs.ecrire(`colonnes.${e.nom}`, null); boite.fermer(); if (g) g.redessiner(); return; }
    else if ("retire" in b.dataset) noms = noms.filter((x) => x !== n);
    else if (b.dataset.bouge) { const i = noms.indexOf(n), j = i + Number(b.dataset.bouge); [noms[i], noms[j]] = [noms[j], noms[i]]; }
    enregistrer();
  });
  champ.addEventListener("input", dessiner);
  const dehors = (ev) => { if (!boite.contains(ev.target) && !bouton.contains(ev.target)) boite.fermer(); };
  const touche = (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); boite.fermer(); bouton.focus(); } };
  boite.fermer = () => { boite.remove(); document.removeEventListener("pointerdown", dehors, true); bouton.setAttribute("aria-expanded", "false"); };
  boite.addEventListener("keydown", touche);
  document.addEventListener("pointerdown", dehors, true);
  bouton.setAttribute("aria-expanded", "true");
  bouton.parentElement.append(boite);
  dessiner();
  champ.focus();
}

const boutonColonnes = (classe = "") => `<button type="button" class="bouton-colonnes ${classe}" aria-expanded="false" title="Choisir les colonnes affichées, et leur ordre">▥ Colonnes</button>`;

// ------------------------------------------------------------------ Tableau déjà entier à l'écran (lignes d'un document)

/** Donne à un tableau fixe l'en-tête de la grille : tri au clic et, au-delà de quelques lignes, une case de filtre par
 *  colonne. Une cellule se trie sur `data-v` s'il existe, sinon sur son texte. `<th data-fixe>` : colonne de boutons. */
function activerTableau(table) {
  if (!table) return;
  const tetes = $$("thead th", table), corps = $("tbody", table), lignes = $$("tr", corps), filtrable = lignes.length > LIGNES_VISIBLES;
  const valeur = (tr, i) => { const td = tr.children[i]; return td.dataset.v ?? ($("input", td) ? $("input", td).value : td.textContent.trim()); };
  let tri = null;
  const ranger = () => {
    for (const x of $$("tr.ligne-detail", corps)) x.remove();
    const ordre = tri ? [...lignes].sort((a, b) => {
      const x = valeur(a, tri.i), y = valeur(b, tri.i);
      if (x === "" || y === "") return (x === "") - (y === "");
      return (tetes[tri.i].classList.contains("num") ? nombreTexte(x) - nombreTexte(y) : x.localeCompare(y, "fr", { numeric: true })) * tri.sens;
    }) : lignes;
    const mots = tetes.map((th) => plier($(".g-filtre", th)?.value).split(/\s+/).filter(Boolean));
    for (const tr of ordre) {
      tr.hidden = mots.some((ms, i) => ms.length && !ms.every((x) => plier(tr.children[i].textContent).includes(x)));
      corps.append(tr);
    }
    tetes.forEach((th, i) => th.setAttribute("aria-sort", tri && tri.i === i ? (tri.sens > 0 ? "ascending" : "descending") : "none"));
  };
  table.classList.add("grille-fixe");
  tetes.forEach((th, i) => {
    if ("fixe" in th.dataset) return;
    const titre = th.innerHTML;
    th.innerHTML = `<button type="button" class="g-titre" title="Trier"><span>${titre}</span><i></i></button>${filtrable ? `<input type="text" class="g-filtre" autocomplete="off" spellcheck="false" aria-label="Filtrer : ${esc(th.textContent)}">` : ""}`;
    $(".g-titre", th).addEventListener("click", () => {
      tri = !tri || tri.i !== i ? { i, sens: 1 } : tri.sens > 0 ? { i, sens: -1 } : null;
      ranger();
    });
    $(".g-filtre", th)?.addEventListener("input", (ev) => { ev.target.classList.toggle("pose", !!ev.target.value.trim()); ranger(); });
  });
}

/** « 1 234,5 boîtes » → 1234.5 */
const nombreTexte = (t) => parseFloat(String(t).replace(/[\s  ]/g, "").replace("−", "-").replace(",", ".")) || 0;
