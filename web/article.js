// Fiche d'un article, en trois questions, rien d'affiché deux fois :
// - « Article » : ce que l'on gère, en une carte compacte (lecture ; « Modifier » ouvre le formulaire complet) ;
// - « Produits et prix » : chaque produit → ses boîtes et leurs codes-barres → les prix des fournisseurs.
//   Chaque produit a ses niveaux de conditionnement (boîte de 14, carton de 10 boîtes, palette), un par niveau.
//   Un seul produit sans laboratoire ni code (produit vierge) : ce niveau disparaît, on voit directement les boîtes ;
// - « Établissements et magasins » : ceux qui ont du stock ou un seuil, en lignes ; les autres sur une ligne.
// En tête, le parcours (acheter, en commande, en stock, distribué) ; à la fin, sur une ligne, le reste (mouvements,
// risques par service, codes des centrales, historique).
"use strict";

/** Fichiers qui sont des morceaux d'un article, et la section de sa fiche qui les montre. */
const MORCEAUX_ARTICLE = { reference: "s-produits", article_fournisseur: "s-produits", conditionnement: "s-produits", code_barre: "s-produits",
  article_site: "s-sites", article_magasin: "s-sites", valorisation: "s-sites" };

/** Lieu de travail, puis les autres lieux du même établissement (l'économat pour un article qui n'est pas de pharmacie). */
const lieuxVoisins = () => [etat.lieu, ...(etat.lieux || []).filter((l) => l !== etat.lieu && l.etablissement_id === (etat.lieu || {}).etablissement_id)].filter(Boolean);

/** Magasins comptés ensemble pour un lieu : même règle que la base (`magasins_commandes_ensemble`). */
async function magasinsDuLieu(lieu) {
  const r = await api(`/api/e/magasin?etablissement_id=${lieu.etablissement_id}&type=${lieu.type}&actif=true`);
  return r.filter((m) => m.pui_id === lieu.pui_id).map((m) => m.id);
}

/** Lignes de stock d'un article réparties par produit, dans le lieu (`ici`) et dans tout le groupe : la somme des produits et
 *  de `sansProduit` fait toujours le total. Le produit se lit dans le lot ; un stock sans lot, ou un n° de lot porté par
 *  deux produits que la péremption ne départage pas, reste sans produit (sauf si l'article n'en a qu'un). */
function repartirStock(stock, lots, refs, magasinsIci) {
  const jour = aujourdhuiIso(), ici = new Set(magasinsIci), vide = () => ({ ici: 0, groupe: 0 });
  const r = { total: vide(), perimesIci: 0, parProduit: {}, sansProduit: vide() };
  const produitDe = (s) => {
    if (refs.length === 1) return refs[0].id;
    const memes = lots.filter((l) => s.lot && l.lot === s.lot && l.reference_id);
    const choix = [memes, memes.filter((l) => l.peremption === s.peremption)].map((ls) => [...new Set(ls.map((l) => l.reference_id))]);
    return (choix.find((c) => c.length === 1) || [null])[0];
  };
  for (const s of stock) {
    const q = Number(s.quantite), p = produitDe(s), la = ici.has(s.magasin_id);
    for (const t of [r.total, p ? (r.parProduit[p] ??= vide()) : r.sansProduit]) { t.groupe += q; if (la) t.ici += q; }
    if (la && s.peremption && s.peremption < jour) r.perimesIci += q;
  }
  return r;
}

/** Parcours de l'article dans le lieu de travail (ou l'économat, la pharmacie du même établissement s'il n'y est pas géré). */
async function dessinerParcoursArticle(a) {
  const zone = $("#parcours-article");
  const voisins = lieuxVoisins();
  let x, lieu;
  for (lieu of voisins) {
    const r = await api(`/api/achats?${new URLSearchParams({ magasin_id: lieu.id, etablissement_id: lieu.etablissement_id, catalogue: "oui", q: a.code })}`).catch(() => ({ lignes: [] }));
    x = r.lignes.find((l) => l.id === a.id);
    if (x) break;
  }
  if (!x) return;
  // Tout ce qui est présent, périmés compris, comme dans le reste de la fiche ; `x.stock`, le disponible, sert aux alertes.
  const [lignes, magasins] = await Promise.all([api(`/api/e/stock?article_id=${a.id}`), magasinsDuLieu(lieu)]);
  const present = repartirStock(lignes, [], [], magasins);
  if (!zone || !zone.isConnected || etat.fiche !== a) return;
  const o = x.offres[0], u = x.unite, q = (n) => enUnites(n, u), stock = Number(x.stock), sorties = Number(x.sorties);
  const jours = sorties > 0 ? Math.floor(stock / (sorties / 30)) : null;
  const carte = (lien, titre, fort, detail, alerte) => `<a href="${esc(lien)}" class="${alerte ? "alerte" : ""}"><span>${titre}</span><b>${fort}</b><small title="${detail}">${detail}</small></a>`;
  zone.innerHTML = carte("#s-produits", "Acheter", o ? (o.prix === null ? "Prix à saisir" : prixVendu(o.prix * o.contenance, o.contenance)) : "Aucun fournisseur",
      o ? `${esc(o.conditionnement || u)} · ${esc(o.fournisseur)}${x.offres.length > 1 ? ` et ${x.offres.length - 1} autre${x.offres.length > 2 ? "s" : ""}` : ""}` : "à ajouter ci-dessous", !o)
    + carte(`#commande_ligne?article_id=${a.id}`, "En commande", Number(x.en_commande) ? q(x.en_commande) : "Rien d'attendu", Number(x.besoin) > 0 ? `à commander : ${q(x.besoin)}` : "pas de besoin d'après les seuils", Number(x.besoin) > 0)
    + carte("#s-sites", `En stock · ${esc(lieu.nom)}`, `${q(present.total.ici)} ${minigraphe({ article_id: a.id, lieu_id: lieu.id }, `${a.designation} · ${lieu.nom}`, u)}`, [present.total.groupe !== present.total.ici ? `groupe ${nf.format(present.total.groupe)}` : "", present.perimesIci ? `dont périmés ${nf.format(present.perimesIci)}` : "", x.mini !== null ? `mini ${nf.format(Number(x.mini))}` : "", x.point !== null ? `commander à ${nf.format(Number(x.point))}` : "", x.maxi !== null ? `maxi ${nf.format(Number(x.maxi))}` : ""].filter(Boolean).join(" · ") || "aucun seuil",
      x.mini !== null && stock <= Number(x.mini))
    + carte(`#mouvement?article_id=${a.id}&circuit=distribution`, "Distribué en 30 jours", q(sorties), jours === null ? "aucune sortie" : `reste ${pluriel(jours, "jour")} de stock`);
  zone.title = lieu.nom;
  zone.hidden = false;
  for (const el of $$('a[href^="#s-"]', zone)) el.addEventListener("click", (ev) => { ev.preventDefault(); allerSection(el.getAttribute("href").slice(1)); });
}

// ------------------------------------------------------------------ Carte « Article » (lecture)

/** Valeur lisible d'un champ de l'article d'après le schéma (liste de choix, lien, oui/non). */
function valeurArticle(a, col) {
  const c = etat.entites.article.champs.find((x) => x.col === col);
  const v = a[col];
  if (!c || v === null || v === undefined || v === "") return "";
  if (c.genre === "choix") { const o = c.extra.find(([k]) => k === String(v)); return esc(o ? o[1] : v); }
  if (c.genre === "ref") return avecCodes(a[`_l_${col}`] || "");
  if (c.genre === "booleen") return v ? "Oui" : "Non";
  return esc(v);
}

/** Traçabilité en une phrase : « Lot et péremption obligatoires à la réception, facultatifs à la sortie · pas de n° de série ». */
function phraseTracabilite(a) {
  const quoi = { lot: "lot", peremption: "péremption", serie: "n° de série" };
  const groupe = {};
  for (const k of Object.keys(quoi)) {
    const cle = `${a[`${k}_entree`]}|${a[`${k}_sortie`]}`;
    (groupe[cle] ??= []).push(quoi[k]);
  }
  const accord = (v, n) => ({ obligatoire: "obligatoire", facultatif: "facultatif" }[v] + (n > 1 ? "s" : ""));
  const morceaux = [];
  for (const [cle, mots] of Object.entries(groupe)) {
    const [e, s] = cle.split("|"), n = mots.length, sujet = mots.join(" et ");
    const Sujet = sujet.charAt(0).toUpperCase() + sujet.slice(1);
    if (e === "sans_objet" && s === "sans_objet") morceaux.push(`pas de ${sujet}`);
    else if (e === s) morceaux.push(`${Sujet} ${accord(e, n)} à la réception et à la sortie`);
    else morceaux.push([e !== "sans_objet" ? `${Sujet} ${accord(e, n)} à la réception` : `${Sujet} non suivi${n > 1 ? "s" : ""} à la réception`,
      s !== "sans_objet" ? `${accord(s, n)} à la sortie` : "pas à la sortie"].join(", "));
  }
  // Ce qui est suivi d'abord, ce qui ne l'est pas ensuite.
  return morceaux.sort((x, y) => x.startsWith("pas de") - y.startsWith("pas de")).join(" · ");
}

/** Pictogrammes de danger du règlement CLP. */
const PICTOGRAMMES_SGH = { SGH01: "explosif", SGH02: "inflammable", SGH03: "comburant", SGH04: "gaz sous pression", SGH05: "corrosif",
  SGH06: "toxique", SGH07: "nocif ou irritant", SGH08: "danger pour la santé", SGH09: "dangereux pour l'environnement" };

/** Carte compacte de l'article en lecture ; le formulaire complet reste pour la saisie. */
function carteArticleHtml(a) {
  const med = natureCorrespond(["@medicament"], a.nature), dm = natureCorrespond(["@dm"], a.nature), sante = natureCorrespond(["@pharmacie"], a.nature);
  const u = a.unite_stock || "unité";
  const v = (col) => valeurArticle(a, col);
  const cases = [];
  const ajouter = (lib, val, classe = "") => { if (val) cases.push(`<div class="${classe}"><label>${esc(lib)}</label><span>${val}</span></div>`); };
  ajouter("Unité de stock", esc(u));
  ajouter("Délivrance", a.niveau_delivrance ? `au niveau ${a.niveau_delivrance}` + (a._l_conditionnement_delivrance_id ? ` (${esc(a._l_conditionnement_delivrance_id.replace(/^N\d · /, ""))})` : "")
    : `à l'unité (${esc(u)})`);
  if (sante) ajouter("Conservation", v("conservation") + (a.photosensible ? " · craint la lumière" : ""));
  if (med) ajouter("Prescription", a.prescription_restreinte === "aucune" ? "Aucune restriction" : v("prescription_restreinte"));
  if (med) {
    ajouter("DCI", v("dci"));
    ajouter("Dosage · forme", [v("dosage"), v("forme")].filter(Boolean).join(" · "));
    ajouter("Voie", v("voie_administration"));
    ajouter("ATC", a.code_atc ? `<span class="code-officiel" id="ca-atc">${esc(a.code_atc)}</span>` : "");
  }
  if (dm) {
    ajouter("Classe du DM", v("classe_dm"));
    ajouter("Usage", [a.sterile ? "stérile" : "", a.usage_unique ? "usage unique" : ""].filter(Boolean).join(" · "));
  }
  const particularites = med ? [a.a_risque && "à risque (liste de la PUI)", a.derive_sang && "dérivé du sang", a.cytotoxique && "cytotoxique"].filter(Boolean).join(" · ") : "";
  ajouter("Particularités", esc(particularites));
  if (natureCorrespond(["@economat"], a.nature) && a.produit_dangereux) {
    const pictos = (a.pictogrammes || "").split(", ").filter(Boolean).map((p) => `${esc(p)} ${esc(PICTOGRAMMES_SGH[p] || "")}`).join(" · ");
    const fds = a.fds ? (/^https?:\/\//i.test(a.fds) ? `<a href="${esc(a.fds)}" target="_blank" rel="noopener">fiche de données de sécurité</a>` : `FDS : ${esc(a.fds)}`)
      : `<span class="discret">pas de FDS</span>`;
    ajouter("Produit dangereux", [pictos || `<span class="discret">pictogrammes non renseignés</span>`, fds].join(" · "), "large");
  }
  ajouter("Traçabilité", esc(phraseTracabilite(a)), "large");
  ajouter("Comptabilité", a.compte_comptable ? esc(a.compte_comptable) : `<span class="discret">compte de la famille</span>`);
  const multi = a.references_multiples === null ? `${((etat.natures || []).find((n) => n.code === a.nature) || {}).references_multiples === false ? "Un seul" : "Plusieurs"} <span class="discret">(réglage du type)</span>`
    : a.references_multiples ? "Plusieurs" : "Un seul";
  ajouter("Produits", multi);
  ajouter("Observations", esc(a.observations || ""), "entier");
  return `<section class="fa-bloc" id="carte-article" data-sommaire="Article">
      <header class="lie-tete"><h2>Article</h2><span class="compte">ce que l'on gère</span><span class="espace"></span>
        <button type="button" class="petit" id="ca-modifier" title="Modifier l'article (F2)">Modifier</button></header>
      <div class="fa-carte">${cases.join("")}</div></section>`;
}

/** Libellé ATC du code de l'article (classification importée), et ce que dit la BDPM de ses produits : ruptures et
 *  tensions en cours, classement qui contredit celui de l'article, intérêt thérapeutique majeur. Sans bloquer la page. */
async function completerAtc(a) {
  const d = await api(`/api/officiel/article/${a.id}`).catch(() => null);
  if (!d || etat.fiche !== a) return;
  const zone = $("#ca-atc");
  const n = d.atc && d.atc[d.atc.length - 1];
  if (n && zone && zone.isConnected) zone.insertAdjacentHTML("afterend", ` ${esc(libelleCourt(n.libelle))}`);
  const carte = $("#carte-article .fa-carte");
  if (!carte) return;
  const plusieurs = new Set((d.disponibilites || []).map((x) => x.reference_id)).size > 1;
  const morceaux = [
    ...(d.disponibilites || []).map((x) => `${plusieurs || x.cip13 ? `${codeHtml(x.code)} ` : ""}${badgeDisponibilite(x)}`),
    ...(d.listes || []).filter((l) => ecartListe(a.liste, l)).map((l) =>
      `<span class="badge petit alerte" title="Classement déduit des conditions de délivrance de la BDPM">BDPM : ${esc(LISTES_BDPM[l] || l)}, à vérifier</span>`),
    d.mitm ? `<span class="badge petit" title="Médicament d'intérêt thérapeutique majeur (ANSM)">MITM</span>` : "",
  ].filter(Boolean);
  if (morceaux.length) carte.insertAdjacentHTML("afterbegin", `<div id="ca-bdpm"><label>BDPM</label><span>${morceaux.join(" ")}</span></div>`);
}

/** Lecture : la carte ; saisie : le formulaire complet. */
function basculerCarteArticle(lecture) {
  const carte = $("#carte-article"), form = $("#formulaire");
  if (!carte || !form) return;
  carte.hidden = !lecture;
  form.hidden = lecture;
}

// ------------------------------------------------------------------ Produits et prix, établissements et magasins

/** Vue consolidée de tout le groupe (toutes les PUI) : permise à tous pour l'instant ; c'est ici que les droits la
 *  restreindront. */
const voitLeGroupe = () => true;

/** Produit sans rien qui le distingue : créé avec l'article, remplacé par le premier produit précis. */
const produitVierge = (r) => !r.designation && !r.laboratoire && !r.reference_fabricant && !r.cip13 && !r.cip7 && !r.ucd13 && !r.ucd7 && !r.lpp;

/** Sections regroupées de la fiche article. */
async function sectionsArticle(a) {
  const lire = (nom, plus = "") => api(`/api/e/${nom}?article_id=${a.id}&limit=500${plus}`);
  const [refs, prix, conds, codes, sites, seuils, stock, pump, lots, depots] = await Promise.all([lire("reference"), lire("article_fournisseur"), lire("conditionnement"),
    lire("code_barre"), lire("article_site"), lire("article_magasin"), lire("stock"), lire("valorisation"), lire("lot"), lire("suivi_depot")]);
  // Le lieu de la case « En stock » : pharmacie ou économat selon le circuit du type de produit.
  const circuit = ((etat.natures || []).find((n) => n.code === a.nature) || {}).circuit === "economat" ? "economat" : "pui";
  const lieu = lieuxVoisins().find((l) => l.type === circuit), reparti = repartirStock(stock, lots, refs, lieu ? await magasinsDuLieu(lieu) : []);
  const u = a.unite_stock || "unité", jour = aujourdhuiIso();
  const nombre = (v) => (v === null || v === undefined ? "" : nf.format(Number(v)));
  const badge = (t, cls = "") => ` <span class="badge petit ${cls}">${t}</span>`;
  const bloc = (id, titre, n, teinteDe, aide, actions, corps) => `<section class="lie fa-bloc" id="${id}" data-sommaire="${titre}" data-court="${titre.split(" et ")[0]}" data-nombre="${n || ""}" data-teinte="${teinte(etat.entites[teinteDe])}" style="--teinte: ${teinte(etat.entites[teinteDe])}">
      <header class="lie-tete"><h2>${titre}</h2><span class="compte">${aide}</span><span class="espace"></span>${actions}</header>
      <div class="lie-corps">${corps}</div></section>`;
  const ajout = (nom, lib, plus = "") => `<button type="button" class="petit" data-ajouter="${nom}"${plus}>＋ ${lib}</button>`;

  // ---- Produits → boîtes → prix
  const refsTriees = [...refs].sort((x, y) => y.actif - x.actif || x.rang - y.rang || x.id - y.id);
  const actives = refsTriees.filter((r) => r.actif);
  const masquerProduit = actives.length === 1 && refsTriees.length === 1 && produitVierge(actives[0]);
  // Même périmètre que la case « En stock » d'abord (le lieu), puis tout le groupe s'il y en a ailleurs.
  const texteStock = (t) => {
    if (!t || !t.groupe) return "";
    const n = (v) => `${nombre(v)} ${esc(v > 1 ? pluriel_(u) : u)}`;
    if (!lieu || t.ici === t.groupe) return `<b>${n(t.groupe)}</b> en stock${lieu ? "" : " dans le groupe"}`;
    return `<span title="${esc(lieu.nom)} : ${nombre(t.ici)} · tout le groupe : ${nombre(t.groupe)}"><b>${n(t.ici)}</b> en stock · groupe ${nombre(t.groupe)}</span>`;
  };
  const codeOff = (lib, v) => (v ? `<span class="discret">${lib}</span> <span class="code-officiel">${esc(v)}</span>` : "");
  // Code-barres d'un niveau : le CIP du produit s'écrit « = CIP » (il est déjà affiché sur la ligne du produit).
  const scansDe = (refId, condId) => codes.filter((c) => c.reference_id === refId && (c.conditionnement_id || null) === condId);
  const scans = (r, condId) => scansDe(r.id, condId).map((c) => {
    const cip = r.cip13 && (c.valeur === r.cip13 || c.valeur === `0${r.cip13}`);
    return `<a class="code-officiel${c.actif ? "" : " inactif"}" href="#code_barre/${c.id}" title="${esc(c.valeur)}${c.origine === "bdpm" ? " · posé d'après la présentation BDPM du CIP" : ""}">${cip ? "= CIP" : esc(c.valeur)}</a>`;
  }).join(" · ");
  // Meilleur prix à l'unité de stock, parmi les prix en vigueur des produits actifs : les autres disent leur écart.
  const enVigueur = (p) => p.actif && p.prix_unitaire_ht !== null && !(p.date_fin && p.date_fin < jour) && !(p.date_debut && p.date_debut > jour);
  const refsActives = new Set(refs.filter((r) => r.actif).map((r) => r.id));
  const comparables = prix.filter((p) => enVigueur(p) && refsActives.has(p.reference_id)).map((p) => Number(p.prix_unitaire_ht));
  const meilleur = comparables.length > 1 && Math.max(...comparables) > Math.min(...comparables) ? Math.min(...comparables) : null;
  const ecartMeilleur = (p) => {
    if (meilleur === null || !enVigueur(p) || !refsActives.has(p.reference_id)) return "";
    const v = Number(p.prix_unitaire_ht);
    if (v <= meilleur) return badge("meilleur prix", "ok");
    const pct = ((v - meilleur) / meilleur) * 100;
    return ` <span class="fa-ecart">+${pct < 10 ? pct.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) : Math.round(pct)} %</span>`;
  };
  // Prix à l'unité : même nombre de décimales sur toute la colonne (2 à 4), pour les lire les uns sous les autres.
  const decimales = Math.max(2, ...prix.filter((p) => p.prix_unitaire_ht !== null)
    .map((p) => Math.min(4, (String(Number(p.prix_unitaire_ht)).split(".")[1] || "").length)));
  const prixU = (v) => `${Number(v).toLocaleString("fr-FR", { minimumFractionDigits: decimales, maximumFractionDigits: decimales })} €`;
  const lignePrix = (p, k, niveau) => {
    const coef = k ? Number(k.quantite) : 1;
    const expire = p.date_fin && p.date_fin < jour, futur = p.date_debut && p.date_debut > jour;
    const unite = k ? (k.libelle.split(" ")[0] || "boîte").toLowerCase() : u;
    const connu = p.prix_unitaire_ht !== null;
    // Portée : rien pour tout le groupe (le cas courant), l'établissement sinon.
    return `<tr data-lien="article_fournisseur/${p.id}" class="fa-prix${p.actif ? "" : " inactif"}"><td class="${niveau}">${avecCodes(p._l_fournisseur_id)}${p.rang === 1 && p.actif ? badge("Principal") : ""}${p.actif ? "" : badge("Inactif", "gris")}</td>
      <td class="discret" colspan="2">${[p.reference_fournisseur ? `réf. ${esc(p.reference_fournisseur)}` : "", p.etablissement_id ? `pour ${avecCodes(p._l_etablissement_id)}` : ""].filter(Boolean).join(" · ")}${expire ? badge("expiré", "alerte") : futur ? badge(`dès le ${dateFr(p.date_debut)}`, "gris") : ""}</td>
      <td class="num fa-pu">${connu ? `<b>${prixU(p.prix_unitaire_ht)}</b> <span class="discret">/ ${esc(u)}</span>${ecartMeilleur(p)}` : `<b>à saisir</b>`}</td>
      <td class="num discret">${connu && k ? `${prixVendu(p.prix_unitaire_ht * coef, coef)} / ${esc(unite)}` : ""}</td>
      <td class="num"><a class="bouton petit" href="#tarifs?fournisseur_id=${p.fournisseur_id}&amp;q=${encodeURIComponent(a.code)}" title="Changer le prix dans les tarifs du fournisseur">Changer</a></td></tr>`;
  };
  const boutons = (refId, condId, scanManque) => (scanManque ? `<button type="button" class="petit discret" data-ajouter="code_barre" data-ref="${refId}"${condId ? ` data-cond="${condId}"` : ""} title="Code-barres lu au scan sur ce conditionnement">＋ Code-barres</button>` : "")
    + `<button type="button" class="petit discret" data-ajouter="article_fournisseur" data-ref="${refId}"${condId ? ` data-cond="${condId}"` : ""} title="Prix d'un fournisseur pour ce conditionnement">＋ Prix</button>`;
  const triPrix = (x, y) => y.actif - x.actif || x.rang - y.rang || x.prix_unitaire_ht - y.prix_unitaire_ht;
  const n1 = masquerProduit ? "" : "fa-n1", n2 = masquerProduit ? "fa-n1" : "fa-n2";
  let uniteCachee = false;
  const lignesProduits = refsTriees.map((r) => {
    const sesPrix = prix.filter((p) => p.reference_id === r.id);
    // Actifs du plus grand au plus petit, puis les anciens (inactifs), grisés.
    const sesBoites = conds.filter((k) => k.reference_id === r.id).sort((x, y) => y.actif - x.actif || y.niveau - x.niveau);
    const sesActives = sesBoites.filter((k) => k.actif);
    // À l'unité : ses codes-barres d'unité et ses prix sans boîte ; ligne repliée tant qu'elle est vide et qu'il y a une boîte.
    const scanUnite = scans(r, null), prixUnite = sesPrix.filter((p) => !p.conditionnement_id).sort(triPrix);
    const uniteRepliee = !scanUnite && !prixUnite.length && sesBoites.length > 0;
    if (uniteRepliee) uniteCachee = true;
    const enStock = texteStock(reparti.parProduit[r.id]);
    let html = masquerProduit ? "" : `<tr class="fa-produit${r.actif ? "" : " inactif"}" data-lien="reference/${r.id}">
        <td>${codeHtml(r.code)} <b>${esc(r.designation || a.designation)}</b>${r.rang === 1 && r.actif && actives.length > 1 ? badge("Retenu") : ""}${r.actif ? "" : badge("Inactif", "gris")}${produitVierge(r) ? badge("produit non précisé", "gris") : ""}</td>
        <td>${esc(r.laboratoire || "")}${r.reference_fabricant ? ` <span class="discret">réf. ${esc(r.reference_fabricant)}</span>` : ""}</td>
        <td>${[codeOff("CIP", r.cip13), codeOff("UCD", r.ucd7), codeOff("LPP", r.lpp)].filter(Boolean).join(" · ")}</td>
        <td class="num discret" colspan="2">${enStock}</td>
        <td class="num">${r.actif && sesActives.length < 3 ? `<button type="button" class="petit discret" data-niveau="${r.id}" data-prochain="${niveauSuivant(sesActives)}" title="Boîte, carton, sachet ou palette de ce produit, au niveau de votre choix">＋ Conditionnement</button>` : ""}${r.actif && uniteRepliee
          ? `<button type="button" class="petit discret" data-deplier-unite="${r.id}" title="Code-barres ou prix à l'unité (${esc(u)})">＋ À l'unité</button>` : ""}</td></tr>`;
    if (scanUnite || prixUnite.length || sesBoites.length === 0) {
      html += `<tr class="fa-boite"${uniteRepliee ? ` hidden data-unite-de="${r.id}"` : ""}><td class="${n1}">À l'unité <span class="discret">(${esc(u)})</span></td><td class="discret">1 ${esc(u)}</td>
          <td>${scanUnite ? `<span class="discret">scan</span> ${scanUnite}` : ""}</td><td colspan="2"></td><td class="num">${r.actif ? boutons(r.id, null, !scanUnite) : ""}</td></tr>`
        + prixUnite.map((p) => lignePrix(p, null, n2)).join("");
    } else if (uniteRepliee) {
      html += `<tr class="fa-boite" hidden data-unite-de="${r.id}"><td class="${n1}">À l'unité <span class="discret">(${esc(u)})</span></td><td class="discret">1 ${esc(u)}</td>
          <td></td><td colspan="2"></td><td class="num">${boutons(r.id, null, true)}</td></tr>`;
    }
    for (const k of sesBoites) {
      const ses = sesPrix.filter((p) => p.conditionnement_id === k.id).sort(triPrix), scan = scans(r, k.id);
      const bdpm = scansDe(r.id, k.id).some((c) => c.origine === "bdpm");
      html += `<tr class="fa-boite${k.actif ? "" : " inactif"}" data-lien="conditionnement/${k.id}"><td class="${n1}"><span class="fa-niv" title="Niveau ${k.niveau} de ce produit${k.contenu_id ? "" : " : contient des unités de stock"}">N${k.niveau}</span>${esc(k.libelle)}${k.actif && k.niveau === a.niveau_delivrance ? badge("Délivrance") : ""}${k.actif ? "" : badge("Inactif", "gris")}</td>
          <td class="discret">${nombre(k.quantite)} ${esc(Number(k.quantite) > 1 ? pluriel_(u) : u)}${bdpm ? ` <span class="fa-source" title="Contenu lu dans la présentation BDPM du CIP">BDPM</span>` : ""}</td>
          <td>${scan ? `<span class="discret">scan</span> ${scan}` : ""}</td><td colspan="2"></td>
          <td class="num">${r.actif && k.actif ? boutons(r.id, k.id, !scansDe(r.id, k.id).some((c) => c.actif)) : ""}${etat.lectureSeule ? "" : `<button type="button" class="petit discret fa-suppr" data-supprimer-cond="${k.id}" title="Supprimer ce conditionnement (s'il n'a jamais été commandé ni mouvementé)">✕</button>`}</td></tr>`
        + ses.map((p) => lignePrix(p, k, n2)).join("");
    }
    if (r.actif && !sesPrix.some((p) => p.actif)) {
      html += `<tr class="fa-rien"><td class="${n1} discret" colspan="6">aucun prix : ${masquerProduit ? "l'article" : "ce produit"} ne peut pas être commandé${sesBoites.length ? "" : " (ajoutez sa boîte, ou un prix à l'unité)"}</td></tr>`;
    }
    return html;
  }).join("") + (reparti.sansProduit.groupe ? `<tr class="fa-produit"><td colspan="3"><b>Produit non identifié</b> <span class="discret">stock sans lot, ou n° de lot commun à plusieurs produits</span></td>
        <td class="num discret" colspan="2">${texteStock(reparti.sansProduit)}</td><td></td></tr>` : "");
  const enTete = `<thead><tr><th>${masquerProduit ? "" : "Produit › "}conditionnement › fournisseur</th><th>${masquerProduit ? "Contenu" : "Fabricant · contenu"}</th><th>${masquerProduit ? "Code-barres" : "Codes officiels · code-barres"}</th>
      <th class="num">Prix / ${esc(u)}</th><th class="num">Prix du conditionnement</th><th></th></tr></thead>`;
  const med = natureCorrespond(["@medicament"], a.nature);
  const multi = a.references_multiples === null ? ((etat.natures || []).find((n) => n.code === a.nature) || {}).references_multiples !== false : a.references_multiples;
  // Code-barres et prix s'ajoutent sur la ligne de leur conditionnement ; en tête, seulement ce qui n'a pas de ligne.
  const seul = masquerProduit ? actives[0] : null;
  const actionsProduits = (multi || !actives.length || masquerProduit ? ajout("reference", masquerProduit ? "Préciser le produit" : "Produit") : "")
    + (seul && conds.filter((k) => k.reference_id === seul.id && k.actif).length < 3 ? `<button type="button" class="petit" data-niveau="${seul.id}" data-prochain="${niveauSuivant(conds.filter((k) => k.reference_id === seul.id && k.actif))}">＋ Conditionnement</button>` : "")
    + (seul && uniteCachee ? `<button type="button" class="petit" data-deplier-unite="${seul.id}" title="Code-barres ou prix à l'unité (${esc(u)})">＋ À l'unité</button>` : "");
  const piedProduits = `<div class="fa-pied">${med ? `<button type="button" class="petit discret" id="voir-equivalents">Équivalents dans la BDPM ▸</button>` : ""}
      <span class="discret">${masquerProduit ? "Un seul produit, sans fabricant précisé : le niveau « produit » apparaît dès qu'on le précise ou qu'on en ajoute un autre."
        : "Les produits (laboratoires, fabricants) partagent le stock, les seuils et le PUMP de l'article."}</span></div><div id="equivalents-bdpm" hidden></div>`;

  // ---- Établissements, puis leurs magasins où l'article est en stock ou a un seuil
  const etabs = new Map();
  const etab = (id, lib) => { if (!etabs.has(id)) etabs.set(id, { id, lib, magasins: new Map() }); return etabs.get(id); };
  const magasin = (l) => {
    const m = etab(l.etablissement_id, l._l_etablissement_id).magasins;
    if (!m.has(l.magasin_id)) m.set(l.magasin_id, { id: l.magasin_id, lib: l._l_magasin_id, q: 0, lots: [] });
    return m.get(l.magasin_id);
  };
  for (const s of sites) etab(s.etablissement_id, s._l_etablissement_id).site = s;
  for (const s of seuils) magasin(s).seuil = s;
  for (const s of stock) { const m = magasin(s); m.q += Number(s.quantite); m.lots.push(s); }
  const ici = (etat.lieu || {}).etablissement_id;
  const marque = (s) => (!s ? "" : [s.au_livret === false ? badge("Hors livret", "alerte") : "", s.code_local ? ` <span class="discret">code ${esc(s.code_local)}</span>` : "",
    s.designation_locale ? ` <span class="discret">« ${esc(s.designation_locale)} »</span>` : "", s.actif ? "" : badge("Inactif", "gris")].join(""));
  const actifs = [...etabs.values()].filter((e) => e.magasins.size).sort((x, y) => (y.id === ici) - (x.id === ici) || x.lib.localeCompare(y.lib));
  const autres = [...etabs.values()].filter((e) => !e.magasins.size).sort((x, y) => x.lib.localeCompare(y.lib));
  const lignesSites = actifs.map((e) => {
    const s = e.site, v = pump.find((p) => p.etablissement_id === e.id), total = [...e.magasins.values()].reduce((t, m) => t + m.q, 0);
    return `<tr class="sa-etab" ${s ? `data-lien="article_site/${s.id}"` : ""}><td><b>${avecCodes(e.lib)}</b>${marque(s)}</td>
        <td class="num"><b>${total ? nombre(total) : ""}</b></td><td>${minigraphe({ article_id: a.id, etablissement_id: e.id }, `${a.designation} · ${decouper(e.lib)[1]}`, u)}</td><td colspan="3"></td><td class="num discret">${v ? `PUMP ${prixFin(v.pump)} ${minigraphe({ pump: { article_id: a.id, etablissement_id: e.id } }, `PUMP · ${a.designation} · ${decouper(e.lib)[1]}`, `€/${u}`)}` : ""}</td></tr>`
      + [...e.magasins.values()].sort((x, y) => x.lib.localeCompare(y.lib)).map((m) => {
        const t = m.seuil || {}, prochain = m.lots.filter((l) => l.peremption).sort((x, y) => x.peremption.localeCompare(y.peremption))[0], bas = t.actif && (t.point_commande ?? t.stock_mini) !== null && m.q <= Number(t.point_commande ?? t.stock_mini);
        const emp = t.emplacement_principal_id ? decouper(t._l_emplacement_principal_id) : null;
        return `<tr data-lien="${m.seuil ? `article_magasin/${t.id}` : `article_magasin/nouveau?article_id=${a.id}&magasin_id=${m.id}`}"><td class="sa-magasin">${avecCodes(m.lib)}${emp ? ` <span class="discret">${avecCodes(emp[0] ? `${emp[0]} – ${emp[1]}` : emp[1])}</span>` : ""}</td>
          <td class="num${bas ? " ac-bas" : ""}">${nombre(m.q)}</td><td>${minigraphe({ article_id: a.id, magasin_id: m.id }, `${a.designation} · ${decouper(m.lib)[1]}`, u)}</td><td class="num">${nombre(t.stock_mini)}</td><td class="num">${nombre(t.point_commande)}</td><td class="num">${nombre(t.stock_maxi)}</td>
          <td class="num">${prochain ? `<span class="${classePeremption(prochain.peremption)}">${dateFr(prochain.peremption)}</span> <span class="discret">lot ${esc(prochain.lot || "?")}</span>` : ""}</td></tr>`;
      }).join("");
  }).join("");
  const resteSites = autres.length ? `<p class="fa-autres">${actifs.length ? "Utilisé aussi par" : "Utilisé par"} ${autres.map((e) => `<a href="${e.site ? `#article_site/${e.site.id}` : "#"}">${avecCodes(e.lib)}</a>${marque(e.site)}`).join(", ")}
      <span class="discret">— ni stock ni seuil</span></p>` : "";
  // Stock consolidé de tout le groupe (toutes les PUI), dès que l'article est en stock dans deux établissements ;
  // valeur au PUMP de chaque propriétaire.
  let ligneGroupe = "";
  if (voitLeGroupe() && actifs.length > 1) {
    const total = stock.reduce((t, l) => t + Number(l.quantite), 0);
    const valeur = stock.reduce((t, l) => t + (l.regime === "propre" ? Number(l.quantite) : 0) * Number((pump.find((p) => p.etablissement_id === l.proprietaire_id) || {}).pump || 0), 0);
    ligneGroupe = `<tr class="sa-etab sa-groupe"><td><b>Tout le groupe</b> <span class="discret">${actifs.length} établissements, toutes PUI</span></td>
      <td class="num"><b>${nombre(total)}</b></td><td>${minigraphe({ article_id: a.id }, `${a.designation} · tout le groupe`, u)}</td><td colspan="3"></td>
      <td class="num discret">${valeur ? `valeur ${euros(valeur)}` : ""}</td></tr>`;
  }
  const corpsSites = (lignesSites ? `<div class="tableau"><table class="sa-table"><thead><tr><th>Établissement · magasin</th><th class="num">Stock (${esc(u)})</th><th>Évolution</th><th class="num">Mini</th><th class="num">Commander à</th><th class="num">Maxi</th><th class="num">Prochain à périmer</th></tr></thead><tbody>${ligneGroupe}${lignesSites}</tbody></table></div>` : "")
    + resteSites + (etabs.size ? "" : `<p class="vide">Aucun établissement ne l'utilise encore.</p>`);

  // ---- Achat et dépôt : par produit et par magasin, ce qui est à nous, ce qui est au fournisseur, ce qui est convenu
  const aDepot = depots.some((d) => d.convention_id || Number(d.depot));
  const ecart = (d) => (d.etat === "en_armoire" ? `<span class="discret" title="Compté dans la convention du magasin qui la remplit">en armoire</span>` : !d.convention_id ? `<span class="discret">hors convention</span>` : !Number(d.ecart) ? badge("Conforme", "ok")
    : Number(d.ecart) < 0 ? badge(`${nombre(-d.ecart)} à compléter`, "alerte") : badge(`${nombre(d.ecart)} en excès`, "attention"));
  const blocDepot = !aDepot ? "" : bloc("s-depot", "Dépôt et achat", depots.length, "convention_depot", "ce qui est acheté, ce qui est encore au fournisseur, ce qui est convenu",
    `<a class="bouton petit" href="#receptionner?regime=depot">Recevoir un dépôt</a>`,
    `<div class="tableau"><table class="sa-table sa-depot"><thead><tr><th>Produit</th><th>Magasin</th><th class="num cd-achat">Acheté</th><th class="num cd-depot">En dépôt</th><th class="num cd-depot">Convenu</th><th class="cd-depot">Écart</th><th class="cd-depot">Déposant</th><th>Sort d'abord</th></tr></thead><tbody>${
      depots.map((d) => `<tr data-lien="${d.convention_id ? `convention_depot/${d.convention_id}` : `stock?article_id=${a.id}&magasin_id=${d.magasin_id}`}"><td>${avecCodes(d._l_reference_id || "")}</td><td>${avecCodes(d._l_magasin_id)}</td>
        <td class="num cd-achat"><b>${nombre(d.achat)}</b></td><td class="num cd-depot"><b>${nombre(d.depot)}</b>${Number(d.depot_armoires) ? ` <span class="discret" title="Dans les armoires que ce magasin remplit">+ ${nombre(d.depot_armoires)} en armoire</span>` : ""}</td>
        <td class="num cd-depot">${d.convention_id ? nombre(d.convenu) : ""}</td><td class="cd-depot">${Number(d.depot) || d.convention_id ? ecart(d) : ""}</td><td class="cd-depot">${avecCodes(d._l_fournisseur_id || "")}</td>
        <td>${Number(d.achat) && Number(d.depot) || d.convention_id ? (d.ordre_sortie === "depot" ? "Le dépôt" : "L'achat") : ""}</td></tr>`).join("")}</tbody></table></div>`);

  return bloc("s-produits", masquerProduit ? "Produit et prix" : "Produits et prix", actives.length, "reference", "quel produit, en quelles boîtes, chez qui et à quel prix", actionsProduits,
      `<div class="tableau"><table class="sa-table fa-arbre">${enTete}<tbody>${lignesProduits}</tbody></table></div>${piedProduits}`)
    + bloc("s-sites", "Établissements et magasins", actifs.length + autres.length, "article_site", "qui l'utilise, où il est rangé, quand le commander",
      choixDuree() + ajout("article_site", "Établissement") + ajout("article_magasin", "Seuil"), corpsSites) + blocDepot;
}

/** Niveau proposé pour un nouveau conditionnement d'un produit : celui au-dessus du plus haut, sinon le premier libre. */
function niveauSuivant(sesBoites) {
  const pris = new Set(sesBoites.map((k) => k.niveau)), haut = Math.max(0, ...pris);
  return haut < 3 ? haut + 1 : [1, 2, 3].find((n) => !pris.has(n)) || 1;
}

function lierSectionsArticle(zone, a) {
  for (const tr of $$("tr[data-lien]", zone)) tr.addEventListener("click", (ev) => { if (!ev.target.closest("a, button")) location.hash = `#${tr.dataset.lien}`; });
  const recharger = async () => { if (etat.fiche === a) { await chargerLies(a); dessinerParcoursArticle(a); } };
  // Ajouter un morceau sans quitter l'article (un produit s'ouvre en page, pour chercher ses codes officiels).
  for (const b of $$("[data-ajouter]", zone)) {
    b.addEventListener("click", async () => {
      const nom = b.dataset.ajouter, initiales = { article_id: a.id };
      if (nom === "reference") {
        const vierge = (await api(`/api/e/reference?article_id=${a.id}&actif=true`)).filter(produitVierge);
        location.hash = vierge.length === 1 && b.textContent.includes("Préciser") ? `#reference/${vierge[0].id}` : `#reference/nouveau?article_id=${a.id}`;
        return;
      }
      // Sur la ligne d'un conditionnement (ou de l'unité) : le produit et le niveau sont déjà choisis.
      if (b.dataset.ref) initiales.reference_id = Number(b.dataset.ref);
      if (b.dataset.cond) initiales.conditionnement_id = Number(b.dataset.cond);
      if (nom === "article_fournisseur") initiales.rang = (await api(`/api/e/article_fournisseur?article_id=${a.id}&rang=1&actif=true`)).length ? 2 : 1;
      if (await creerALaVolee(nom, initiales)) await recharger();
    });
  }
  for (const b of $$("[data-supprimer-cond]", zone)) {
    b.addEventListener("click", async () => supprimerConditionnement(await api(`/api/e/conditionnement/${b.dataset.supprimerCond}`), recharger));
  }
  for (const b of $$("[data-niveau]", zone)) {
    b.addEventListener("click", async () => {
      if (await creerALaVolee("conditionnement", { article_id: a.id, reference_id: Number(b.dataset.niveau), niveau: Number(b.dataset.prochain) })) await recharger();
    });
  }
  // « ＋ À l'unité » déplie la ligne de l'unité, où s'ajoutent son code-barres et ses prix.
  for (const b of $$("[data-deplier-unite]", zone)) {
    b.addEventListener("click", () => {
      for (const tr of $$(`tr[data-unite-de="${b.dataset.deplierUnite}"]`, zone)) tr.hidden = false;
      b.remove();
    });
  }
  $("#voir-equivalents", zone)?.addEventListener("click", (ev) => {
    const z = $("#equivalents-bdpm", zone);
    z.hidden = !z.hidden;
    ev.target.textContent = z.hidden ? "Équivalents dans la BDPM ▸" : "Équivalents dans la BDPM ▾";
    if (!z.hidden && !z.dataset.charge) { z.dataset.charge = "1"; z.innerHTML = `<p class="discret">…</p>`; dessinerEquivalents(a); }
  });
}

/** Le reste, sur une ligne : mouvements, lignes de commande, risques par service, codes des centrales… et l'historique. */
function resteArticleHtml(blocs, ligne) {
  const liens = blocs.map((b) => b.total > 0
    ? `<a class="voir-tout" href="#${b.autre.nom}" data-cle="${b.cle}" style="--teinte: ${teinte(b.autre)}">${esc(b.titre)} <span class="lie-nombre">${nf.format(b.total)}</span></a>`
    : b.autre.mode === "lecture" || ["commande_ligne", "mouvement"].includes(b.autre.nom) ? ""
      : `<a class="fa-ajout" href="#${b.autre.nom}/nouveau?${b.col}=${ligne.id}" style="--teinte: ${teinte(b.autre)}" title="Ajouter : ${esc(b.autre.libelle)}">＋ ${esc(b.titre)}</a>`).filter(Boolean);
  return `<div class="fa-reste"><span class="discret">Aussi :</span>${liens.join("")}
      <button type="button" class="petit discret" id="voir-historique">Historique des modifications ▸</button></div>
    <section class="lie" id="s-historique" hidden><header class="lie-tete"><h2>Modifications</h2>
      <span class="compte">qui a créé ou modifié la fiche, et quoi</span></header><div class="lie-corps" id="lie-historique"><p class="vide">…</p></div></section>`;
}

/** Produits que la BDPM dit équivalents aux produits de l'article (même spécialité, même groupe générique, ou
 *  mêmes substances, dosages et forme), une ligne par spécialité, ses boîtes à ajouter d'un clic. */
async function dessinerEquivalents(a) {
  const zone = $("#equivalents-bdpm");
  if (!zone || !natureCorrespond(["@medicament"], a.nature)) return;
  const l = await api(`/api/officiel/equivalents?article_id=${a.id}&limite=200`).catch(() => []);
  if (!zone.isConnected || etat.fiche !== a) return;
  const ici = l.filter((x) => x.reference && x.reference.ici);
  const autres = l.filter((x) => !(x.reference && x.reference.ici));
  if (!autres.length) { zone.innerHTML = `<p class="discret eq-vide">${ici.length ? "La BDPM ne connaît pas d'autre présentation équivalente." : "Aucun équivalent : ajoutez d'abord un produit avec son CIP."}</p>`; return; }
  const parSpe = new Map();
  for (const x of autres) { if (!parSpe.has(x.cis)) parSpe.set(x.cis, []); parSpe.get(x.cis).push(x); }
  const niveaux = { specialite: "même spécialité", groupe: "même groupe générique", composition: "même composition et forme" };
  const ligne = (boites) => {
    const x = boites[0], commerce = boites.some((b) => b.commercialise);
    return `<tr class="${commerce ? "" : "inactif"}"><td><b>${esc(x.specialite || "")}</b>${x.princeps ? ` <span class="badge petit">princeps</span>` : ""}
        <br><span class="discret">${esc(x.titulaire || "")}${commerce ? "" : " · arrêt de commercialisation"}</span></td>
      <td><span class="badge petit${x.niveau === "composition" ? " gris" : ""}">${niveaux[x.niveau] || ""}</span></td>
      <td>${boites.map((b) => {
        const lib = b.unite ? `${nf.format(Number(b.quantite))} ${b.quantite > 1 ? pluriel_(b.unite) : b.unite}` : "présentation";
        if (b.reference) return `<span class="eq-boite deja" title="Déjà le produit ${esc(b.reference.code)}">${esc(lib)} · déjà sous ${codeHtml(b.reference.article)}</span>`;
        return `<button type="button" class="petit eq-boite${b.meme_unite ? "" : " attention"}" data-cip="${esc(b.cip13)}"
          title="CIP ${esc(b.cip13)} · ${esc(b.presentation || "")}${b.meme_unite ? "" : ` · se compte en ${esc(b.unite)}, pas en ${esc(a.unite_stock)}`}">＋ ${esc(lib)}</button>`;
      }).join(" ")}</td></tr>`;
  };
  const toutes = [...parSpe.values()], visibles = toutes.filter((b) => b.some((x) => x.commercialise));
  const dessiner = (liste) => liste.map(ligne).join("");
  zone.innerHTML = `<div class="eq-tete"><span class="discret">${pluriel(toutes.length, "spécialité")} · un clic ajoute la boîte comme produit de cet article</span>
      ${toutes.length > visibles.length ? `<button type="button" class="discret petit" id="eq-tout">Montrer aussi les ${toutes.length - visibles.length} arrêtées</button>` : ""}</div>
    <div class="tableau"><table class="sa-table eq-table"><tbody>${dessiner(visibles.length ? visibles : toutes)}</tbody></table></div>`;
  const lier = () => {
    for (const b of $$("button[data-cip]", zone)) b.addEventListener("click", async () => {
      try {
        const r = await apiConfirme("/api/e/reference", "POST", { article_id: a.id, cip13: b.dataset.cip });
        if (!r) return;
        message(`Produit ${r.code} ajouté.`, "ok");
        if (etat.fiche === a) await chargerLies(a);
      } catch (err) { message(err.message, "erreur"); }
    });
  };
  lier();
  $("#eq-tout", zone)?.addEventListener("click", (ev) => { $("tbody", zone).innerHTML = dessiner(toutes); ev.target.remove(); lier(); });
}

/** Pluriel d'une unité officielle (« comprimé » → « comprimés »). */
const pluriel_ = (u) => (/[sxz]$/.test(u) ? u : `${u}s`);

/** Fiche conditionnement, en une section : sa place dans l'emboîtement de son produit (les autres niveaux cliquables),
 *  ses codes-barres et ses prix (ajoutés par-dessus), et ce qui l'utilise (commandes, mouvements, article). */
async function sectionsConditionnement(k, blocs) {
  const [freres, codes, prix] = await Promise.all([api(`/api/e/conditionnement?reference_id=${k.reference_id}`),
    api(`/api/e/code_barre?conditionnement_id=${k.id}`), api(`/api/e/article_fournisseur?conditionnement_id=${k.id}`)]);
  const u = k.unite_stock || "unité", nf2 = (v) => nf.format(Number(v));
  const badge = (t, cls = "") => ` <span class="badge petit ${cls}">${t}</span>`;
  const niv = (x) => `<span class="fa-niv" title="Niveau ${x.niveau} de ce produit">N${x.niveau}</span>`;
  freres.sort((x, y) => x.niveau - y.niveau);
  const actifs = freres.filter((f) => f.actif), anciens = freres.filter((f) => !f.actif);
  const suppr = (f) => (etat.lectureSeule ? "" : `<button type="button" class="cd-suppr" data-cd-supprimer="${f.id}" title="Supprimer « ${esc(f.libelle)} » (s'il n'a jamais été commandé ni mouvementé)">✕</button>`);
  const etape = (f) => (f.id === k.id
    ? `<span class="cd-etape cd-ici${f.actif ? "" : " inactif"}">${niv(f)}${esc(f.libelle)}${suppr(f)}</span>`
    : `<span class="cd-etape${f.actif ? "" : " inactif"}"><a href="#conditionnement/${f.id}">${niv(f)}${esc(f.libelle)}</a>${suppr(f)}</span>`);
  const etapes = [`<span class="cd-etape cd-unite" title="Unité de stock">${esc(u)}</span>`, ...actifs.map(etape)];
  const actions = !etat.lectureSeule && actifs.length < 3
    ? `<button type="button" class="petit" data-cd-niveau="${niveauSuivant(actifs)}" title="Autre niveau de ce produit (sachet, boîte, carton…)">＋ Niveau</button>` : "";
  const ligneCode = (c) => `<tr data-lien="code_barre/${c.id}" class="${c.actif ? "" : "inactif"}"><td><span class="code-officiel">${esc(c.valeur)}</span>${c.actif ? "" : badge("Inactif", "gris")}</td>
      <td class="discret">${esc({ gtin: "GTIN / EAN", iud_id: "IUD-ID", autre: "Autre code" }[c.type] || c.type)}${c.origine === "bdpm" ? " · d'après la BDPM" : ""}</td></tr>`;
  const lignePrix = (p) => {
    const pu = p.prix_unitaire_ht === null ? null : Number(p.prix_unitaire_ht);
    return `<tr data-lien="article_fournisseur/${p.id}" class="${p.actif ? "" : "inactif"}"><td>${avecCodes(p._l_fournisseur_id)}${p.rang === 1 && p.actif ? badge("Principal") : ""}${p.actif ? "" : badge("Inactif", "gris")}
        ${[p.reference_fournisseur ? `réf. ${esc(p.reference_fournisseur)}` : "", p.etablissement_id ? `pour ${avecCodes(p._l_etablissement_id)}` : ""].filter(Boolean).map((t) => `<span class="discret">${t}</span>`).join(" · ")}</td>
      <td class="num">${pu === null ? "<b>à saisir</b>" : `<b>${(pu * Number(k.quantite)).toLocaleString("fr-FR", { style: "currency", currency: "EUR" })}</b> <span class="discret">/ ${esc(k.libelle.split(" de ")[0].toLowerCase())} · ${pu.toLocaleString("fr-FR", { maximumFractionDigits: 4 })} € / ${esc(u)}</span>`}</td></tr>`;
  };
  // Ce qui l'utilise : nombres cliquables (la liste filtrée), et son rôle pour l'article.
  const bloc = (cle) => blocs.find((b) => b.cle === cle) || { total: 0 };
  const usages = [["commande_ligne.conditionnement_id", "ligne de commande", "lignes de commande"], ["mouvement.conditionnement_id", "mouvement", "mouvements"]]
    .filter(([cle]) => bloc(cle).total).map(([cle, s, p]) => `<a class="voir-tout" href="#${cle.split(".")[0]}" data-cle="${cle}">${nf2(bloc(cle).total)} ${bloc(cle).total > 1 ? p : s}</a>`);
  if (bloc("article.conditionnement_achat_id").total) usages.push("boîte d'achat de l'article (prix principal)");
  if (bloc("article.conditionnement_delivrance_id").total) usages.push("délivré aux services");
  const unCode = codes.some((c) => c.actif);
  return `<section class="lie fa-bloc cd-bloc" id="s-emboitement" data-sommaire="Emboîtement, codes et prix" style="--teinte: ${teinte(etat.entites.conditionnement)}">
      <header class="lie-tete"><h2>Emboîtement du produit</h2><span class="compte">chaque niveau contient celui de gauche</span><span class="espace"></span>${actions}</header>
      <div class="lie-corps"><p class="cd-chaine">${etapes.join(' <span class="cd-dans">›</span> ')}</p>
      ${anciens.length ? `<p class="cd-chaine cd-anciens"><span class="discret" title="Inactifs : gardés pour l'historique, plus proposés">Anciens :</span>${anciens.map(etape).join("")}</p>` : ""}
      ${k.actif ? "" : `<p class="message attention">Ancien conditionnement (inactif) : il n'est plus proposé et ne compte plus dans l'emboîtement. Modifier → cocher « Actif » le remet à son niveau, s'il est libre.</p>`}
      <div class="cd-deux">
        <div><h3>Code-barres <span class="discret">scanné sur ${esc(k.libelle.split(" de ")[0].toLowerCase())}</span>${etat.lectureSeule || unCode || !k.actif ? "" : ` <button type="button" class="petit discret" data-cd-ajouter="code_barre">＋ Code-barres</button>`}</h3>
          ${codes.length ? `<table class="sa-table cd-table"><tbody>${codes.map(ligneCode).join("")}</tbody></table>` : `<p class="vide">Aucun : un scan de ce conditionnement ne le reconnaîtra pas.</p>`}</div>
        <div><h3>Prix des fournisseurs${etat.lectureSeule || !k.actif ? "" : ` <button type="button" class="petit discret" data-cd-ajouter="article_fournisseur">＋ Prix</button>`}</h3>
          ${prix.length ? `<table class="sa-table cd-table"><tbody>${prix.sort((x, y) => y.actif - x.actif || x.rang - y.rang).map(lignePrix).join("")}</tbody></table>` : `<p class="vide">Aucun fournisseur ne le vend.</p>`}</div>
      </div>
      <p class="cd-usages"><span class="discret">${usages.length ? "Utilisé : " : "Pas encore utilisé (ni commande ni mouvement)."}</span>${usages.join(" · ")}
        <span class="espace"></span><button type="button" class="petit discret" id="voir-historique">Historique des modifications ▸</button></p></div></section>`;
}

function lierSectionsConditionnement(zone, k) {
  for (const tr of $$("tr[data-lien]", zone)) tr.addEventListener("click", (ev) => { if (!ev.target.closest("a, button")) location.hash = `#${tr.dataset.lien}`; });
  // Une création peut déplacer les niveaux (un sachet glissé sous la boîte) : la fiche se redessine entière.
  const apres = (cree) => { if (cree && etat.fiche === k) pageFiche(k.id); };
  const base = { article_id: k.article_id, reference_id: k.reference_id };
  for (const b of $$("[data-cd-supprimer]", zone)) {
    b.addEventListener("click", async () => {
      const f = await api(`/api/e/conditionnement/${b.dataset.cdSupprimer}`);
      supprimerConditionnement(f, () => {
        if (f.id === k.id) { etat.modifie = false; location.hash = `#article/${k.article_id}`; } else if (etat.fiche === k) pageFiche(k.id);
      });
    });
  }
  for (const b of $$("[data-cd-niveau]", zone)) {
    b.addEventListener("click", async () => apres(await creerALaVolee("conditionnement", { ...base, niveau: Number(b.dataset.cdNiveau) })));
  }
  for (const b of $$("[data-cd-ajouter]", zone)) {
    b.addEventListener("click", async () => {
      const nom = b.dataset.cdAjouter, initiales = { ...base, conditionnement_id: k.id };
      if (nom === "article_fournisseur") initiales.rang = (await api(`/api/e/article_fournisseur?article_id=${k.article_id}&rang=1&actif=true`)).length ? 2 : 1;
      apres(await creerALaVolee(nom, initiales));
    });
  }
}

/** Supprime un conditionnement après avoir dit ce qui suivra (ses prix passent au niveau du dessous, ses codes-barres
 *  disparaissent, le niveau du dessus garde son contenu). La base refuse s'il a déjà été commandé ou mouvementé : le
 *  message propose alors de le désactiver. */
async function supprimerConditionnement(k, apres) {
  const [prix, codes, actifs] = await Promise.all([api(`/api/e/article_fournisseur?conditionnement_id=${k.id}`),
    api(`/api/e/code_barre?conditionnement_id=${k.id}`), api(`/api/e/conditionnement?reference_id=${k.reference_id}&actif=true`)]);
  const u = k.unite_stock || "unité de stock", pl = (n, s, p) => `${n} ${n > 1 ? p : s}`;
  const dessous = k.actif ? actifs.filter((f) => f.niveau < k.niveau).sort((x, y) => y.niveau - x.niveau)[0] : actifs.find((f) => f.id === k.contenu_id);
  const dessus = k.actif ? actifs.filter((f) => f.niveau > k.niveau).sort((x, y) => x.niveau - y.niveau)[0] : null;
  const suites = [];
  if (prix.length) {
    suites.push(`• ${pl(prix.length, "prix passe", "prix passent")} ${dessous ? `à « ${dessous.libelle} »` : `à l'unité (${u})`} (le prix par ${u} ne change pas).`);
  }
  if (codes.length) suites.push(`• ${pl(codes.length, "code-barres disparaît", "codes-barres disparaissent")} avec lui : ${codes.map((c) => c.valeur).join(", ")}.`);
  if (dessus) suites.push(`• « ${dessus.libelle} » garde ses ${nf.format(Number(dessus.quantite))} ${Number(dessus.quantite) > 1 ? pluriel_(u) : u} : il contiendra ${dessous ? `des « ${dessous.libelle.split(" de ")[0].toLowerCase()} »` : "des unités de stock"}.`);
  if (!(await demander(`Supprimer « ${k.libelle} » (niveau ${k.niveau}) ?\n${suites.length ? suites.join("\n") + "\n" : ""}`
    + "Déjà commandé ou mouvementé, il ne se supprime pas : décochez plutôt « Actif ».", "Supprimer"))) return;
  try {
    await api(`/api/e/conditionnement/${k.id}`, { method: "DELETE" });
    delete etat.refs.conditionnement;
    oublierEtiquettes("conditionnement");
    apres();
  } catch (err) {
    message(err.message, "erreur");
  }
}
