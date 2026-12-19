// Achats : réapprovisionnement (#achats), fiche d'une commande (lignes et actions) et bons imprimables
// (#bon_commande/CDE…, ou plusieurs : CDE…,CDE…). Le plan propose, article par article, de quoi couvrir un nombre de
// jours de consommation (ou d'atteindre le maxi des seuils) ; on remplit un seul panier, qui donne une commande par
// fournisseur.
"use strict";

/** Une ligne de commande (#commande_ligne/ID ou adresse lisible) s'ouvre dans sa commande, mise en évidence. */
async function ouvrirLigneCommande(cle) {
  const adresse = etat.hash;
  if (cle === "nouveau") { router("#achats"); return; }
  let l;
  try { l = await api(`/api/e/commande_ligne/${encodeURIComponent(cle)}`); }
  catch (err) { $("#page").innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (etat.hash !== adresse) return;
  etat.ligneCommandeVisee = l.id;
  router(`#commande/${l.commande_id}`);
}

const euros = (n) => `${Number(n || 0).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const dateFr = (v) => (v ? afficher({ genre: "date" }, v.slice(0, 10)) : "");
/** Nombre saisi à la française (« 1 234,5 ») ; null si vide, NaN si illisible. */
const nombreSaisi = (v) => (v.trim() ? Number(v.replace(/\s/g, "").replace(",", ".")) : null);
/** Prix dans une case de saisie : au centime pour un conditionnement, jusqu'à quatre décimales à l'unité. */
const prixSaisie = (n, contenance = 1) => (n === null ? "" : Number(n).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: Number(contenance) > 1 ? 2 : 4, useGrouping: false }));
/** Prix affiché d'un conditionnement (au centime) ou d'une unité de stock (jusqu'à quatre décimales). */
const prixVendu = (n, contenance) => (Number(contenance) > 1 ? euros(n) : prixFin(n));
const prixFin = (n) => `${Number(n).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 4 })} €`;

/** Écart entre un prix saisi et le prix connu, tous deux pour `contenance` unités de stock : « +0,50 € (+4 %) ».
 *  Les prix sont gardés à l'unité avec quatre décimales : un écart dû à cet arrondi n'en est pas un. */
function ecartPrix(prix, connu, contenance = 1, quoi = "Tarif") {
  if (prix === null || connu === null || Number.isNaN(prix)) return "";
  const d = prix - connu;
  if (Math.abs(d) <= 0.00005 * Number(contenance) + 1e-9) return "";
  const signe = d > 0 ? "+" : "−", pct = connu ? Math.abs(d / connu) * 100 : 0;
  return `<span class="ecart-prix ${d > 0 ? "hausse" : "baisse"}" title="${quoi} : ${prixFin(connu)}">${signe}${Math.abs(d) >= 0.1 ? euros(Math.abs(d)) : prixFin(Math.abs(d))}${connu
    ? ` (${signe}${pct.toLocaleString("fr-FR", { maximumFractionDigits: pct < 10 ? 1 : 0 })} %)` : ""}</span>`;
}

const pluriel = (n, mot) => `${nf.format(n)} ${mot}${n > 1 ? "s" : ""}`;

/** Réglage : stupéfiants sur une commande à eux (sinon avec le reste, à part sur le bon de commande). */
const stupsAPart = () => parametre("commande_stupefiants_a_part", "non") === "oui";

/** Réglage : une commande validée attend d'être envoyée au fournisseur (sinon validée vaut envoyée). */
const suivreEnvoi = () => parametre("commande_suivre_envoi", "oui") === "oui";

// ------------------------------------------------------------------ Préparer des commandes

/** Nom court de l'établissement qui commande : celui dont le tarif change avec « aussi dans le tarif de… ». */
const nomEtablissement = (e) => (e ? e.nom_usuel || e.raison_sociale : "");

/** Magasin qui commande et n'est pas celui où le colis arrive : le bloc livré à la pharmacie. */
const pourAutreMagasin = (c) => c.livraison_id !== c.magasin_id;

/** Prix d'une commande qu'on peut reporter dans le tarif de l'établissement. */
const tarifCommandable = () => peut("TarifsCommander");

/** Panier : article → { nombre, offre (fournisseur retenu), article, auto (quantité proposée, pas encore touchée) }.
 *  Prix saisis à la main : « article/fournisseur/conditionnement » → prix du conditionnement ; `auTarif` : ceux à reporter dans le
 *  tarif de l'établissement. `livraison` : où le colis arrive (un arsenal : chez lui ou à la pharmacie). */
async function pageAchats() {
  etat.modifie = false;
  const requete = new URLSearchParams(etat.hash.split("?")[1] || "");
  const a = (etat.achats ??= { magasin: "", etab: "", livraison: "", panier: new Map(), prix: new Map(), auTarif: new Set() });
  Object.assign(a, { fournisseur: requete.get("fournisseur_id") || "", vue: "besoins", q: requete.get("q") || "", commande: null, copie: null,
    brouillons: [], sans: new Set(), jours: requete.get("jours") || a.jours || "", periode: requete.get("periode") || a.periode || "" });
  viderPanier();
  // Commander la même chose (#achats?copie=CDE000022) : mêmes magasin, fournisseur, articles et quantités, au tarif du jour.
  if (requete.get("copie")) {
    const source = await api(`/api/e/commande/${encodeURIComponent(requete.get("copie"))}`).catch(() => null);
    if (source) {
      a.copie = await api(`/api/commandes/${source.id}`);
      Object.assign(a, { fournisseur: String(a.copie.fournisseur_id), vue: "catalogue" });
      for (const l of a.copie.lignes) a.panier.set(l.article_id, { copie: l });
    }
  }
  if (requete.get("commande")) {
    a.commande = await api(`/api/commandes/${requete.get("commande")}`);
    Object.assign(a, { magasin: a.commande.magasin_id, etab: a.commande.etablissement_id, fournisseur: a.commande.fournisseur_id, vue: "catalogue" });
  } else if (a.fournisseur) a.vue = "catalogue";
  if (["besoins", "catalogue"].includes(requete.get("vue"))) a.vue = requete.get("vue");
  // Magasin demandé, sinon celui du lieu de travail.
  if (!a.commande) {
    const possibles = await api("/api/e/magasin?_commande=oui&actif=true");
    const voulu = (a.copie && a.copie.magasin_id) || requete.get("magasin_id") || (etat.lieu || {}).id;
    a.etab = a.copie && String(a.copie.magasin_id) === String(voulu) ? a.copie.etablissement_id : "";
    a.magasin = (possibles.find((m) => String(m.id) === String(voulu)) || possibles.find((m) => m.type !== "service") || possibles[0] || { id: "" }).id;
    a.livraison = a.copie && String(a.copie.magasin_id) === String(a.magasin) ? a.copie.livraison_id : "";
  }
  const fixe = a.commande;
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>${fixe ? `Compléter la commande ${codeHtml(fixe.code)}` : "Réapprovisionnement"}</h1>
      <span class="compte">${fixe ? `${esc(fixe.fournisseur.raison_sociale)} · ${avecCodes(fixe.magasin)}`
        : a.copie ? `Mêmes articles que ${codeHtml(a.copie.code)}, au tarif du jour : relisez les quantités` : "D'après la consommation ou les seuils · une commande par fournisseur"}</span>
      <span class="espace"></span>${fixe ? `<a class="bouton" href="#commande/${fixe.id}">Retour à la commande</a>`
        : `<a class="bouton" href="#ruptures" title="Ruptures, tensions et arrêts publiés par l'ANSM, pour les articles de ce magasin">Articles en rupture</a><a class="bouton" href="#commande">Commandes en cours</a>`}</div>
    <div class="ligne-champs ac-tete">
      ${fixe ? "" : `<div class="filtre"><span title="Magasin dont on couvre le besoin">Commander pour</span>${await comboHtml("ac-magasin", "magasin", a.magasin, { placeholder: "Pharmacie, bloc, économat…" })}</div>
      <label class="filtre" id="ac-livraison-zone" hidden><span title="Où le colis arrive. Livré à la pharmacie, il y est reçu puis transféré">Livrer</span><select id="ac-livraison"></select></label>
      <label class="filtre" id="ac-etab-zone" hidden><span title="À qui appartiendra la marchandise">Pour l'établissement</span><select id="ac-etab"></select></label>
      <div class="filtre"><span>Fournisseur</span>${await comboHtml("ac-fournisseur", "fournisseur", a.fournisseur, { placeholder: "Tous les fournisseurs" })}</div>`}
      <div class="filtre ac-vue"><span>Articles</span><div class="segments"><button type="button" data-vue="besoins">À commander</button><button type="button" data-vue="catalogue">Tout le catalogue</button></div></div>
      <button type="button" id="ac-charger" title="Tous ses articles, avec la quantité à commander d'après la consommation ou les seuils" hidden>Charger tous ses articles</button>
      <label class="filtre ac-court" title="Jours de consommation que couvre la commande, en plus du délai de livraison et de la sécurité, même pour un article qui a des seuils. Vide : les seuils de l'article s'il en a, sinon les jours réglés pour l'article dans le magasin, le fournisseur ou en général"><span>Couvrir</span><span class="ac-saisie"><input type="text" inputmode="numeric" id="ac-jours" value="${esc(a.jours)}" placeholder="auto" autocomplete="off"><span class="ac-forme">jours</span></span></label>
      <label class="filtre ac-court" title="Période sur laquelle se calcule la consommation moyenne par jour"><span>Consommation sur</span><select id="ac-periode">${["", "30", "60", "90", "180", "365"].map((j) => `<option value="${j}" ${String(a.periode) === j ? "selected" : ""}>${j ? `${j} jours` : "réglage général"}</option>`).join("")}</select></label>
      <label class="filtre"><span>Rechercher</span><input type="search" id="ac-q" value="${esc(a.q)}" placeholder="Nom, code, CIP, référence…" autocomplete="off"></label>
    </div>
    ${fixe ? "" : `<p class="discret ac-aide">Quantité proposée = consommation par jour × (jours à couvrir + sécurité + livraison) − stock − déjà commandé, arrondie à la boîte, dès que le stock ne tient plus sécurité + livraison. Article qui a des seuils : jusqu'au maxi, dès le point de commande. Jours tapés ici : ils s'appliquent à tous les articles consommés, seuils compris.</p>`}
    <div id="message"></div>
    <div id="ac-liste"></div>
    <div class="ac-panier" id="ac-panier" hidden></div>`;
  const recharger = () => chargerAchats();
  let ouvrir = false;  // magasin de livraison à choisir parmi ceux du fournisseur
  if (!fixe) {
    // En tête : les magasins où le fournisseur choisi a des articles, sinon ceux du lieu de travail.
    activerCombo($(".combo[data-col=ac-magasin]"), () => ({ actif: "true", _commande: "oui",
      ...(a.fournisseur ? { _d_abord_fournisseur: a.fournisseur } : etat.lieu ? { _d_abord: [...etat.lieu.magasins].join(",") } : {}) }), async (id) => {
      if (!id) return;
      a.magasin = id; a.etab = ""; a.livraison = ""; viderPanier(); message("");
      await choisirEtablissementAchats();
      recharger();
    }, { enTete: () => (a.fournisseur ? "Magasins où ce fournisseur a des articles" : etat.lieu ? `Magasins de ${etat.lieu.nom}` : "") });
    // Fournisseurs ayant un prix pour les articles affichés : en tête de la liste.
    activerCombo($(".combo[data-col=ac-fournisseur]"), () => ({ actif: "true",
      _d_abord: [...new Set((a.lignes || []).flatMap((l) => l.offres.map((o) => o.fournisseur_id)))].join(",") }),
      async (id) => { a.fournisseur = id; const ouvrir = await magasinDuFournisseur(); await recharger(); if (ouvrir) ouvrirMagasins(); }, { enTete: "Fournisseurs des articles affichés" });
    $("#ac-etab").addEventListener("change", (ev) => { a.etab = ev.target.value; a.livraison = ""; viderPanier(); recharger(); });
    $("#ac-livraison").addEventListener("change", (ev) => { a.livraison = Number(ev.target.value); dessinerPanier(); });
    ouvrir = !a.copie && !requete.get("magasin_id") && await magasinDuFournisseur();
    await choisirEtablissementAchats();
  }
  for (const b of $$("[data-vue]")) b.addEventListener("click", () => { a.vue = b.dataset.vue; recharger(); });
  $("#ac-charger").addEventListener("click", () => { a.vue = "catalogue"; a.q = $("#ac-q").value = ""; chargerAchats(true); });
  // Jours à couvrir ou période changés : les quantités proposées (pas celles saisies) sont recalculées.
  const reproposer = () => { for (const [id, x] of a.panier) if (x.auto) a.panier.delete(id); recharger(); };
  let attente;
  $("#ac-jours").addEventListener("input", (ev) => {
    clearTimeout(attente);
    attente = setTimeout(() => {
      const t = ev.target.value.trim(), j = Number(t.replace(",", "."));
      const bon = !t || (j >= 1 && j <= 1826);
      ev.target.classList.toggle("invalide", !bon);
      ev.target.title = bon ? "" : "Entre 1 et 1826 jours (5 ans)";
      a.jours = t && bon ? String(Math.round(j)) : "";
      reproposer();
    }, 400);
  });
  $("#ac-periode").addEventListener("change", (ev) => { a.periode = ev.target.value; reproposer(); });
  let minuterie;
  $("#ac-q").addEventListener("input", (ev) => { clearTimeout(minuterie); minuterie = setTimeout(() => { a.q = ev.target.value.trim(); recharger(); }, 250); });
  await recharger();
  if (ouvrir) ouvrirMagasins();
  if (fixe && requete.get("completer")) completerFournisseur(fixe.fournisseur_id);
  // Un seul article cherché (bouton « Commander » de sa fiche) : il reste à saisir la quantité.
  const quantites = $$("#ac-liste .ac-qte");
  if (requete.get("q") && quantites.length === 1) quantites[0].focus();
}

/** Établissement qui commande : celui du magasin ; au choix seulement si le magasin en sert plusieurs. */
async function choisirEtablissementAchats() {
  const a = etat.achats;
  if (!a.magasin) return;
  const [m, admis] = await Promise.all([api(`/api/e/magasin/${a.magasin}`), api(`/api/e/etablissement?actif=true&_admis_magasin=${a.magasin}`)]);
  a.etab = a.etab || m.etablissement_id;
  $("#ac-etab").innerHTML = admis.map((e) => `<option value="${e.id}" ${String(e.id) === String(a.etab) ? "selected" : ""}>${esc(e._etiquette)}</option>`).join("");
  $("#ac-etab-zone").hidden = admis.length < 2;
}

/** Fournisseur choisi : si le magasin de livraison n'a aucun de ses articles (ni seuil ni stock), en prendre un qui en a.
 *  Jamais au détriment d'une saisie (quantité tapée dans le panier). D'office seulement si le choix est clair : le magasin
 *  du lieu de travail, ou le seul concerné ; sinon vrai : la liste est à ouvrir (`ouvrirMagasins`), ces magasins en tête. */
async function magasinDuFournisseur() {
  const a = etat.achats;
  if (!a.fournisseur || a.commande || [...a.panier.values()].some((x) => !x.auto)) return;
  // Un arsenal ne compte que si l'on y travaille, ou s'il est déjà choisi.
  const concernes = (await api(`/api/e/magasin?_commande=oui&actif=true&_d_abord_fournisseur=${a.fournisseur}&limit=30`))
    .filter((m) => m._d_abord && (m.type !== "service" || String(m.id) === String(a.magasin) || (etat.lieu && etat.lieu.magasins.has(Number(m.id)))));
  if (!concernes.length || concernes.some((m) => String(m.id) === String(a.magasin))) return;
  // Par ordre de préférence : un magasin du lieu de travail, de son établissement, ou le seul concerné.
  const l = etat.lieu, lieu = l ? concernes.filter((m) => l.magasins.has(Number(m.id))) : [];
  const site = l ? concernes.filter((m) => String(m.etablissement_id) === String(l.etablissement_id)) : [];
  const meilleurs = [lieu, site, concernes].find((x) => x.length), m = meilleurs.length === 1 ? meilleurs[0] : null;
  const combo = $(".combo[data-col=ac-magasin]");
  if (!m) {
    message(`${concernes.length} magasins reçoivent des articles de ce fournisseur : choisissez pour lequel commander.`, "attention");
    return true;
  }
  a.magasin = m.id; a.etab = ""; a.livraison = ""; viderPanier();
  $("input[type=hidden]", combo).value = m.id;
  const texte = $(".combo-texte", combo);
  texte.value = m._etiquette;
  texte.dispatchEvent(new Event("rempli"));
  await choisirEtablissementAchats();
  message(`Commande pour ${m._etiquette}, le magasin où ce fournisseur a des articles`
    + (l && !lieu.length ? ` (hors de ${l.nom}).` : "."), "ok");
}

/** Ouvre la liste « Commander pour » (le focus la déroule). */
const ouvrirMagasins = () => $(".combo[data-col=ac-magasin] .combo-texte").focus();

function viderPanier() {
  etat.achats.panier.clear();
  etat.achats.prix.clear();
  etat.achats.auTarif.clear();
}

/** Où le colis arrive : au choix seulement quand il y en a un (arsenal : sur place, ou à la pharmacie qui le remplit). */
function dessinerLivraison(livraisons) {
  const a = etat.achats, zone = $("#ac-livraison-zone");
  if (!zone) return;
  if (!livraisons.some((x) => x.magasin_id === Number(a.livraison))) a.livraison = (livraisons.find((x) => x.prefere) || {}).magasin_id || "";
  zone.hidden = livraisons.length < 2;
  $("#ac-livraison").innerHTML = optionsLivraison(livraisons, a.magasin, a.livraison);
}

const optionsLivraison = (livraisons, magasin, choisie) => livraisons.map((x) =>
  `<option value="${x.magasin_id}" ${x.magasin_id === Number(choisie) ? "selected" : ""}>${x.magasin_id === Number(magasin) ? "Sur place" : "À la pharmacie"} : ${esc(decouper(x.magasin)[1])}</option>`).join("");

/** `proposer` : quantités d'après les seuils, même dans le catalogue (« Charger tous ses articles »). */
async function chargerAchats(proposer = false) {
  const a = etat.achats, zone = $("#ac-liste");
  noterReglages("achats", { ...(a.commande ? { commande: a.commande.id } : { magasin_id: a.magasin, fournisseur_id: a.fournisseur }), vue: a.vue, q: a.q, jours: a.jours, periode: a.periode },
    { commande: "", magasin_id: (etat.lieu || {}).id || "", fournisseur_id: "", vue: a.commande || a.fournisseur ? "catalogue" : "besoins", q: "", jours: "", periode: "" });
  $("#ac-charger").hidden = !a.fournisseur;
  for (const b of $$("[data-vue]")) b.classList.toggle("actif", b.dataset.vue === a.vue);
  if (!a.magasin) { zone.innerHTML = `<p class="vide">Aucun magasin ne reçoit de fournisseurs.</p>`; return; }
  const p = new URLSearchParams({ magasin_id: a.magasin, etablissement_id: a.etab });
  if (a.fournisseur) p.set("fournisseur_id", a.fournisseur);
  if (a.q) p.set("q", a.q);
  if (a.jours) p.set("jours", a.jours);
  if (a.periode) p.set("periode", a.periode);
  // Ce qui est déjà au panier reste affiché, même hors besoin ou chez un autre fournisseur.
  if (a.panier.size) p.set("panier", [...a.panier.keys()].join(","));
  // Une recherche porte sur tout le catalogue : on cherche un article précis.
  if (a.vue === "catalogue" || a.q) p.set("catalogue", "oui");
  const demande = (a.demande = p.toString());
  let r;
  try { r = await api(`/api/achats?${p}`); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (a.demande !== demande || !zone.isConnected) return;  // une recherche plus récente est partie
  a.brouillons = a.commande ? [] : r.brouillons || [];
  a.regle = r.regle;
  dessinerLivraison(r.livraisons || []);
  const jours = $("#ac-jours");
  if (jours) jours.placeholder = `auto (${r.regle.couverture_generale})`;
  // Proposition restée telle quelle chez un autre fournisseur que celui qu'on vient de choisir : retirée.
  if (a.fournisseur) for (const [id, x] of a.panier) if (x.auto && String(x.offre.fournisseur_id) !== String(a.fournisseur)) a.panier.delete(id);
  for (const l of r.lignes) {
    l.offre = l.offres.find((o) => String(o.fournisseur_id) === String(a.fournisseur)) || l.offres[0] || null;
    const x = a.panier.get(l.id);
    if (x && x.copie) {
      // Ligne reprise d'une commande : même fournisseur et même conditionnement si possible, sinon la même quantité en unités de stock.
      const c = x.copie, f = String(a.copie.fournisseur_id);
      const offre = offreAuNiveau(l.offres.find((o) => String(o.fournisseur_id) === f) || l.offre, c.conditionnement_id);
      if (!offre) { a.panier.delete(l.id); continue; }
      l.offre = offre;
      a.panier.set(l.id, { article: l, offre, auto: false,
        nombre: offre.conditionnement_id === c.conditionnement_id ? Number(c.nombre) : Math.ceil(Number(c.quantite) / Number(offre.contenance) - 1e-9) });
      continue;
    }
    if (x) { l.offre = offreAuNiveau(l.offres.find((o) => o.fournisseur_id === x.offre.fournisseur_id) || l.offre, x.offre.conditionnement_id); continue; }
    if ((proposer || a.jours || (a.vue === "besoins" && !a.q)) && l.offre && besoinPour(l, l.offre) > 0 && vaAvecCommande(l)) a.panier.set(l.id, { article: l, offre: l.offre, nombre: nombrePropose(l), auto: true });
  }
  a.lignes = r.lignes;
  // Articles de la commande copiée qu'on ne peut plus commander ici (inactifs, plus de fournisseur…) : signalés, pas repris.
  const perdus = [...a.panier].filter(([, x]) => x.copie).map(([, x]) => x.copie);
  for (const l of perdus) a.panier.delete(l.article_id);
  if (!r.lignes.length) {
    zone.innerHTML = `<p class="vide">${a.q ? "Aucun article pour cette recherche." : a.vue === "besoins"
      ? "Rien à commander : le stock de chaque article couvre son délai de livraison et sa sécurité, ou reste au-dessus de son point de commande. « Tout le catalogue » montre les autres."
      : `Aucun article chez ce fournisseur pour cet établissement. <a href="#tarifs?fournisseur_id=${a.fournisseur}">Saisir ses tarifs</a>`}</p>`;
    dessinerPanier();
    return;
  }
  const aCommander = r.lignes.filter((l) => a.panier.has(l.id)).length;
  zone.innerHTML = `${perdus.length ? `<p class="message erreur">Non repris de ${codeHtml(a.copie.code)} (plus commandable ici) : ${perdus.map((l) => `${codeHtml(l.code)} ${esc(l.designation)}`).join(", ")}</p>` : ""}${proposer ? `<p class="discret ac-bilan">${pluriel(r.total, "article")} chez ce fournisseur, ${aCommander
      ? `${nf.format(aCommander)} avec une quantité proposée` : "aucun à commander"}.</p>` : ""}<div class="tableau principal"><table class="ac-lignes"><thead><tr><th>Article</th><th title="Stock utilisable et jours qu'il couvre, avec ce qui est déjà commandé">Stock et couverture</th><th>${choixDuree()}</th><th>Fournisseur et conditionnement</th>
      <th class="num">Commander</th><th class="num">Prix HT</th><th class="num">Montant HT</th></tr></thead><tbody>${r.lignes.map(ligneAchat).join("")}</tbody></table></div>
    ${r.total > r.lignes.length ? `<p class="discret">${nf.format(r.lignes.length)} articles affichés sur ${nf.format(r.total)} : précisez la recherche.</p>` : ""}`;
  for (const tr of $$("tbody tr", zone)) {
    const l = r.lignes.find((x) => String(x.id) === tr.dataset.id);
    const entree = $(".ac-qte", tr), prix = $(".ac-prix", tr), choix = $(".ac-choix-four", tr);
    if (!entree) continue;
    const retenir = (auto = false) => {
      const n = nombreSaisi(entree.value);
      if (n > 0) a.panier.set(l.id, { article: l, offre: l.offre, nombre: n, auto }); else a.panier.delete(l.id);
      majMontantAchat(tr, l);
      dessinerPanier();
    };
    entree.addEventListener("input", () => retenir());
    prix.addEventListener("input", () => {
      const p = nombreSaisi(prix.value), cle = clePrix(l.id, l.offre);
      if (p === null || !(p >= 0) || prix.value === prixSaisie(tarifAchat(l.offre), l.offre.contenance)) a.prix.delete(cle); else a.prix.set(cle, p);
      retenir();
    });
    // Case vidée ou illisible : le tarif revient.
    prix.addEventListener("change", () => { prix.value = prixSaisie(prixAchat(l.id, l.offre), l.offre.contenance); });
    for (const el of [entree, prix]) {
      el.addEventListener("focus", () => el.select());
      // Entrée ou flèches : ligne suivante ou précédente, pour saisir à la volée.
      el.addEventListener("keydown", (ev) => {
        const sens = { Enter: 1, ArrowDown: 1, ArrowUp: -1 }[ev.key];
        if (!sens) return;
        ev.preventDefault();
        const tous = $$(`.${el.className}`, zone), suivant = tous[tous.indexOf(el) + sens];
        if (suivant) suivant.focus();
      });
    }
    // Autre niveau (boîte, carton) : la quantité saisie est gardée en unités de stock, arrondie au-dessus ; un prix saisi à la main suit.
    tr.addEventListener("change", (ev) => {
      if (ev.target.matches(".ac-au-tarif")) { a.auTarif[ev.target.checked ? "add" : "delete"](clePrix(l.id, l.offre)); return; }
      if (!ev.target.matches(".ac-niveau")) return;
      const x = a.panier.get(l.id), avant = l.offre, prixMain = a.prix.get(clePrix(l.id, avant));
      l.offre = offreAuNiveau(avant, Number(ev.target.value));
      if (prixMain !== undefined) {
        if (a.auTarif.delete(clePrix(l.id, avant))) a.auTarif.add(clePrix(l.id, l.offre));
        a.prix.delete(clePrix(l.id, avant));
        a.prix.set(clePrix(l.id, l.offre), +(prixMain / Number(avant.contenance) * Number(l.offre.contenance)).toFixed(4));
      }
      // D'un niveau à l'autre, on repart de ce qui a été saisi : les arrondis ne s'ajoutent pas.
      const voulu = x && !x.auto ? x.voulu ?? x.nombre * Number(avant.contenance) : null;
      if (x) entree.value = String(x.auto ? nombrePropose(l) : auNiveau(voulu, l.offre));
      prix.value = prixSaisie(prixAchat(l.id, l.offre), l.offre.contenance);
      $(".ac-cond", tr).innerHTML = conditionnementAchat(l);
      $(".ac-niveau", tr).focus();
      retenir(!!(x && x.auto));
      if (voulu) a.panier.get(l.id).voulu = voulu;
    });
    if (choix) choix.addEventListener("change", () => {
      const x = a.panier.get(l.id), avant = l.offre;
      // Même niveau s'il vend le même produit ; sinon le sien, et la quantité saisie suit en unités de stock.
      l.offre = offreAuNiveau(l.offres.find((o) => String(o.fournisseur_id) === choix.value), avant.conditionnement_id);
      if (x && x.auto) entree.value = nombrePropose(l);
      else if (x && Number(avant.contenance) !== Number(l.offre.contenance)) entree.value = auNiveau(x.nombre * Number(avant.contenance), l.offre);
      $(".ac-cond", tr).innerHTML = conditionnementAchat(l);
      const couv = $(".badge.couv", tr);
      if (couv) couv.outerHTML = pastilleCouverture(l);
      prix.value = prixSaisie(prixAchat(l.id, l.offre), l.offre.contenance);
      retenir(!!(x && x.auto));
    });
  }
  dessinerPanier();
}

/** Objectif d'une commande d'après la consommation, avec ce fournisseur : délai de livraison, jours à couvrir (et d'où
 *  ils viennent), sécurité. */
function objectifAchat(l, o) {
  const a = etat.achats; o = o || {};
  const delai = Number(o.delai) || 0, secu = Number(l.securite) || 0;
  const couv = Number(a.jours) || Number(l.couverture_article) || Number(o.couverture) || Number((a.regle || {}).couverture_generale) || 30;
  const source = a.jours ? "tapés en haut de l'écran" : l.couverture_article ? "réglés pour cet article dans ce magasin" : o.couverture ? "réglés pour ce fournisseur" : "réglage général";
  return { delai, couv, secu, source, total: delai + couv + secu, sansDelai: !o.delai };
}

/** Détail de l'objectif, en clair (pour le survol). */
const objectifTexte = (l, o) => {
  const b = objectifAchat(l, o);
  return `De quoi tenir ${b.total} jours : ${b.couv} jours de consommation (${b.source}) + ${b.secu} jours de sécurité + ${b.delai} jour${b.delai > 1 ? "s" : ""} de livraison${b.sansDelai ? " (aucun délai de livraison connu)" : ""}.`;
};

/** Besoin d'un article (unités de stock) avec ce fournisseur : les seuils ne dépendent pas de lui ; d'après la
 *  consommation, son délai et ses jours à couvrir comptent (même calcul que le serveur, `GET /api/achats`). */
function besoinPour(l, o) {
  if (l.methode === "seuils" || !o) return Number(l.besoin);
  const cj = Number(l.conso_jour), dispo = Number(l.stock) + Number(l.en_commande);
  if (!(cj > 0)) return 0;
  const b = objectifAchat(l, o);
  // Jours imposés en haut de l'écran : on commande tout ce qui ne les tient pas.
  const seuil = etat.achats.jours ? cj * b.total : cj * (b.delai + b.secu);
  return dispo <= seuil ? Math.max(cj * b.total - dispo, 0) : 0;
}

/** Sous la quantité saisie : combien de jours le stock tiendra avec elle (et ce qui est déjà commandé). */
function tenirAchat(l, x) {
  const cj = Number(l.conso_jour);
  if (!x || !(cj > 0)) return "";
  const jours = Math.floor((Number(l.stock) + Number(l.en_commande) + x.nombre * Number(x.offre.contenance)) / cj + 1e-9);
  // Au-delà du maxi de l'article (l'arrondi au conditionnement ne compte pas) : signalé, pas empêché.
  const avant = Number(l.stock) + Number(l.en_commande) + (x.nombre - 1) * Number(x.offre.contenance);
  const trop = l.a_seuils && l.maxi !== null && x.nombre > 0 && avant >= Number(l.maxi)
    ? `<div class="ac-trop" title="Avec le stock et ce qui est déjà commandé, cette quantité dépasse le stock maxi réglé pour cet article dans ce magasin">dépasse le maxi (${nf.format(Number(l.maxi))})</div>` : "";
  return `<div class="ac-tenir" title="${esc(l.methode === "seuils" ? "Article commandé d'après ses seuils (point de commande, maxi)." : objectifTexte(l, x.offre))}">pour tenir ${jours >= 365 ? "plus d'un an" : pluriel(jours, "jour")}</div>${trop}`;
}

/** Unités de stock comptées dans un conditionnement (`o` : { contenance }), arrondies au-dessus. */
const auNiveau = (unites, o) => Math.ceil(Number(unites) / Number(o.contenance) - 1e-9);

/** Besoin arrondi au conditionnement supérieur. */
const nombrePropose = (l) => auNiveau(besoinPour(l, l.offre), l.offre);

/** Offre d'un fournisseur dans un autre niveau de son produit (boîte, carton), à son tarif ; inchangée si ce niveau n'existe pas. */
function offreAuNiveau(o, conditionnement) {
  const k = o && (o.niveaux || []).find((n) => n.conditionnement_id === conditionnement);
  return k ? { ...o, ...k } : o;
}

const ROUGE_ANSM = (d) => !!d && [1, 3].includes(Number(d.statut));

/** Combien de jours tient le stock (avec ce qui est commandé), en pastille : rouge s'il ne tient pas le délai de
 *  livraison, orange s'il est à commander (il ne tient plus délai + sécurité, ou il est sous son point de commande),
 *  vert sinon. */
function pastilleCouverture(l) {
  if (l.couverture === null || l.couverture === undefined) return Number(l.stock) > 0 ? `<span class="badge petit gris" title="Aucune sortie sur la période : on ne sait pas combien de temps il tient">pas de conso.</span>` : "";
  const j = Number(l.couverture), b = objectifAchat(l, l.offre), cj = Number(l.conso_jour);
  const aCommander = l.methode === "seuils" ? Number(l.besoin) > 0 : j <= (etat.achats.jours ? b.total : b.delai + b.secu);
  const classe = j < b.delai || j < 1 ? "alerte" : aCommander ? "attention" : "ok";
  const texte = j >= 365 ? "tient plus d'un an" : `tient ${pluriel(Math.floor(j), "jour")}`;
  const titre = `Au rythme de ${nf.format(cj)} ${esc(nomForme({}, cj, l.unite))} par jour, le stock${Number(l.en_commande) ? " et ce qui est déjà commandé" : ""} tient ${nf.format(Math.floor(j))} jours.`
    + (l.methode === "seuils" ? " Article commandé d'après ses seuils." : etat.achats.jours ? ` À commander s'il ne tient pas ${b.total} jours (${b.couv} tapés en haut de l'écran + ${b.secu} de sécurité + ${b.delai} de livraison).`
      : ` À commander dès qu'il ne tient plus ${b.delai} jour${b.delai > 1 ? "s" : ""} de livraison + ${b.secu} jours de sécurité.`);
  return `<span class="badge petit couv ${classe}" title="${esc(titre)}">${texte}</span>`;
}

/** Une commande en préparation garde son genre : stupéfiants à part du reste, si c'est le réglage. */
function vaAvecCommande(l) {
  const c = etat.achats.commande;
  return !c || !stupsAPart() || l.stupefiant === !!(c.lignes[0] && c.lignes[0].stupefiant);
}

// Prix d'un conditionnement : tarif du fournisseur, ou celui saisi à la main.
const clePrix = (article, o) => `${article}/${o.fournisseur_id}/${o.conditionnement_id || ""}`;
const tarifAchat = (o) => (o.prix === null ? null : +(Number(o.prix) * Number(o.contenance)).toFixed(4));
const prixAchat = (article, o) => etat.achats.prix.get(clePrix(article, o)) ?? tarifAchat(o);
const montantAchat = (x) => x.nombre * (prixAchat(x.article.id, x.offre) || 0);

function conditionnementAchat(l) {
  const o = l.offre;
  const cond = (o.niveaux || []).some((n) => n.conditionnement_id !== o.conditionnement_id)
    ? choixNiveau(o, "ac-niveau", l.unite, l.designation)
    : o.conditionnement_id
    ? `<span class="ac-boite" title="Conditionnement commandé : la quantité et le prix sont comptés en ${esc(o.formes || "conditionnements")}"><span class="fa-niv">N${o.niveau}</span>${esc(o.conditionnement)}</span>`
    : `<span class="ac-boite ac-unite" title="Vendu à l'unité de stock">à l'unité (${esc(l.unite)})</span>`;
  return `${cond}${o.reference ? ` <span class="discret">réf. ${esc(o.reference)}</span>` : ""}${o.disponibilite ? `<div>${badgeDisponibilite(o.disponibilite)}</div>` : ""}`;
}

/** Disponibilité ANSM d'un article : la pastille de la fiche, et combien de ses produits sont touchés. */
function dispoArticle(d) {
  return `${badgeDisponibilite(d)}${d.produits > 1 ? ` <span class="discret" title="Produits de l'article touchés, sur ceux que la BDPM connaît">${d.touches} produit${d.touches > 1 ? "s" : ""} sur ${d.produits}</span>` : ""}`;
}

/** Nom de ce qu'on compte (« boîte », « boîtes ») pour `x` qui porte conditionnement_id, forme, formes ; sinon l'unité de stock. */
function nomForme(x, n, unite) {
  const plusieurs = n > 1;
  if (!x.conditionnement_id) return plusieurs && !/[sxz]$/i.test(unite) ? `${unite}s` : unite;
  if (!x.forme) return "cond.";
  // Pluriel de la forme s'il est renseigné, sinon un « s » (« boîtes », « cartons ») ; en minuscule à côté d'un nombre.
  const mot = !plusieurs ? x.forme : x.formes && x.formes !== x.forme ? x.formes : /[sxz]$/i.test(x.forme) ? x.forme : `${x.forme}s`;
  return mot.charAt(0).toLocaleLowerCase("fr") + mot.slice(1);
}

/** Nom de ce qu'on commande (« boîte », « boîtes »), sinon l'unité de stock. */
const formeAchat = (l, n) => nomForme(l.offre, n, l.unite);

/** Prix d'un conditionnement « 28,08 € / boîte », le prix à l'unité de stock dessous ; à l'unité sinon.
 *  `pu` : prix par unité de stock ; `x` : conditionnement_id, forme, formes. */
function prixParForme(pu, contenance, x, unite) {
  if (pu === null || pu === undefined) return "";
  const c = Number(contenance) || 1;
  if (c === 1) return `${prixFin(pu)} <span class="par-forme">/ ${esc(unite)}</span>`;
  return `${euros(pu * c)} <span class="par-forme">/ ${esc(nomForme(x, 1, unite))}</span><div class="soit">${prixFin(pu)} / ${esc(unite)}</div>`;
}

/** Conditionnement d'une ligne, en pastille (N1 « Boîte de 30 comprimés »), sinon « à l'unité ». */
const pastilleConditionnement = (x, unite) => (x.conditionnement_id
  ? `<span class="ac-boite"><span class="fa-niv">N${x.niveau || "?"}</span>${esc(x.conditionnement)}</span>`
  : `<span class="ac-boite ac-unite">à l'unité (${esc(unite)})</span>`);

/** Choix du niveau commandé (N1 boîte, N2 carton…) parmi ceux du produit de `x` ({ conditionnement_id, niveaux }) ; à l'unité
 *  seulement si c'est le cas aujourd'hui. */
const choixNiveau = (x, classe, unite, nom) => `<select class="${classe}" title="Conditionnement commandé : la quantité et le prix sont comptés dans ce niveau" aria-label="Conditionnement de ${esc(nom)}">${
  x.conditionnement_id ? "" : `<option value="" selected>à l'unité (${esc(unite)})</option>`}${x.niveaux.map((n) =>
  `<option value="${n.conditionnement_id}" ${n.conditionnement_id === x.conditionnement_id ? "selected" : ""}>N${n.niveau} · ${esc(n.conditionnement)}</option>`).join("")}</select>`;

/** Options du choix du fournisseur : chacun avec son prix, ramené à l'unité de stock pour les comparer. */
function choixFournisseurAchat(l, offres) {
  const connus = offres.filter((o) => o.prix !== null).map((o) => Number(o.prix)), mini = Math.min(...connus), differents = new Set(connus).size > 1;
  return offres.map((o) => `<option value="${o.fournisseur_id}" ${o.fournisseur_id === l.offre.fournisseur_id ? "selected" : ""}>${o.prix === null
    ? "prix inconnu" : `${prixFin(o.prix)} / ${esc(l.unite)}${differents && Number(o.prix) === mini ? " ✓" : ""}`} · ${esc(o.fournisseur)}${
    o.disponibilite ? ` · ${ROUGE_ANSM(o.disponibilite) ? "⚠ " : ""}${esc(o.disponibilite.libelle.toLocaleLowerCase("fr"))}` : ""}</option>`).join("");
}

/** Article que son fournisseur laisse en dépôt : à savoir avant de l'acheter, sans l'empêcher. */
const avisDepot = (l) => (l.depots || []).map((d) => `<div class="avis-depot">${regimeHtml("depot")} en dépôt chez ${esc(d.fournisseur)} : ${nf.format(Number(d.depot))} en dépôt sur ${nf.format(Number(d.convenu))} convenu${Number(d.convenu) > 1 ? "s" : ""}
  <a href="#convention_depot/${esc(d.convention)}" data-tunnel="1">${codeHtml(d.convention)}</a></div>`).join("");

function ligneAchat(l) {
  const a = etat.achats, x = a.panier.get(l.id);
  const seuils = l.a_seuils
    ? [l.point !== null ? `commander à ${nf.format(Number(l.point))}` : l.mini !== null ? `mini ${nf.format(Number(l.mini))}` : "",
      l.maxi !== null ? `maxi ${nf.format(Number(l.maxi))}` : ""].filter(Boolean).join(" · ")
    : "";
  const deja = a.commande && a.commande.lignes.find((c) => c.article_id === l.id);
  const offres = a.commande ? l.offres.filter((o) => o.fournisseur_id === a.commande.fournisseur_id) : l.offres;
  return `<tr data-id="${l.id}">
    <td><a href="#article/${l.id}" data-tunnel="1" title="Ouvrir la fiche par-dessus (Ctrl+clic : dans un autre onglet)">${esc(l.designation)}</a>
      ${l.stupefiant ? `<span class="badge petit alerte">stup.</span>` : ""}${l.disponibilite ? ` ${dispoArticle(l.disponibilite)}` : ""}<br><span class="discret">${codeHtml(l.code)}${deja ? ` · déjà ${nf.format(Number(deja.nombre))} dans la commande` : ""}</span></td>
    <td><b class="${Number(l.besoin) > 0 ? "ac-bas" : ""}">${nf.format(Number(l.stock))}</b> ${esc(l.unite)} ${pastilleCouverture(l)}${Number(l.en_commande) ? ` <span class="badge petit"${Number(l.en_route) ? ` title="Dont ${nf.format(Number(l.en_route))} arrivés à la pharmacie, à transférer ici"` : ""}>+ ${nf.format(Number(l.en_commande))} en commande</span>` : ""}
      ${seuils ? `<br><span class="discret">${seuils}</span>` : ""}${avisDepot(l)}</td>
    <td>${minigraphe({ article_id: l.id, lieu_id: a.magasin }, l.designation, l.unite)}${Number(l.conso_jour) > 0
      ? `<div class="discret" title="${nf.format(Number(l.sorties))} ${esc(l.unite)} consommés en ${l.jours_conso} jours (sorties et transferts, moins les retours de service)">${nf.format(Number(l.conso_jour))} / jour</div>` : ""}</td>
    ${l.offre ? `<td>${offres.length > 1 ? `<select class="ac-choix-four" title="Fournisseurs et leurs prix">${choixFournisseurAchat(l, offres)}</select>` : esc(l.offre.fournisseur)}
      <div class="ac-cond">${conditionnementAchat(l)}</div></td>
    <td class="num"><span class="ac-saisie"><input type="text" class="ac-qte" inputmode="decimal" value="${x ? String(x.nombre).replace(".", ",") : ""}" aria-label="Quantité à commander de ${esc(l.designation)}"><span class="ac-forme">${esc(formeAchat(l, x ? x.nombre : 2))}</span></span><div class="soit">${unitesAchat(x)}</div><div class="ac-tenir-zone">${tenirAchat(l, x)}</div></td>
    <td class="num"><span class="ac-saisie"><input type="text" class="ac-prix" inputmode="decimal" value="${prixSaisie(prixAchat(l.id, l.offre), l.offre.contenance)}" placeholder="inconnu" aria-label="Prix HT de ${esc(l.designation)}"><span class="ac-forme">/ ${esc(formeAchat(l, 1))}</span></span>
      <div class="ac-ecart">${ecartAchat(l)}</div></td>
    <td class="num ac-montant">${x ? euros(montantAchat(x)) : ""}</td>`
    : `<td colspan="4"><span class="discret">Aucun fournisseur.</span> <a href="#article/${l.id}?section=fournisseurs-et-prix">Ajouter un prix</a>${sansFournisseur(l)}</td>`}</tr>`;
}

/** Article sans fournisseur : ce qu'il faudrait commander quand même. */
function sansFournisseur(l) {
  const n = Math.ceil(besoinPour(l, {}) - 1e-9);
  if (!(n > 0)) return "";
  const pour = l.methode === "seuils" ? "pour revenir à son maxi" : `pour tenir ${pluriel(objectifAchat(l, {}).total, "jour")}`;
  return ` <span class="ac-manque" title="${esc(l.methode === "seuils" ? "D'après ses seuils (point de commande, maxi)." : objectifTexte(l, {}))}">· il en faudrait ${esc(enUnites(n, l.unite))} ${pour}</span>`;
}

function ecartAchat(l) {
  const o = l.offre, ecart = ecartPrix(prixAchat(l.id, o), tarifAchat(o), o.contenance, `Tarif ${esc(o.fournisseur)}`);
  const nouveau = !ecart && o.prix === null && etat.achats.prix.has(clePrix(l.id, o));
  if (!ecart && !nouveau) return "";
  return `${ecart}${tarifCommandable() ? `<label class="ac-tarif" title="Sinon, ce prix ne vaut que pour cette commande"><input type="checkbox" class="ac-au-tarif" ${
    etat.achats.auTarif.has(clePrix(l.id, o)) ? "checked" : ""}> aussi dans le tarif de ${esc(etabAchats())}</label>` : `<div class="discret">cette commande seulement</div>`}`;
}

/** Établissement qui commande, en clair. */
function etabAchats() {
  const a = etat.achats, choix = $("#ac-etab");
  return a.commande ? nomEtablissement(a.commande.etablissement) : choix && choix.selectedOptions[0] ? decouper(choix.selectedOptions[0].textContent)[1] : "l'établissement";
}

/** Quantité du panier en unités de stock. */
const unitesAchat = (x) => (x ? `= ${esc(enUnites(x.nombre * x.offre.contenance, x.article.unite))}` : "");

function majMontantAchat(tr, l) {
  const x = etat.achats.panier.get(l.id);
  $(".soit", tr).innerHTML = unitesAchat(x);
  const tenir = $(".ac-tenir-zone", tr);
  if (tenir) tenir.innerHTML = tenirAchat(l, x);
  const [fq, fp] = $$(".ac-forme", tr);
  if (fq) { fq.textContent = formeAchat(l, x ? x.nombre : 2); fp.textContent = `/ ${formeAchat(l, 1)}`; }
  $(".ac-montant", tr).textContent = x ? euros(montantAchat(x)) : "";
  $(".ac-ecart", tr).innerHTML = ecartAchat(l);
}

/** Commande en préparation du fournisseur que le panier complète (la plus récente), sauf si on l'a décoché. */
function brouillonDe(fournisseur) {
  const a = etat.achats;
  return a.sans.has(fournisseur) ? null : (a.brouillons || []).find((b) => b.fournisseur_id === fournisseur && (!a.livraison || b.livraison_id === Number(a.livraison))) || null;
}

/** Panier regroupé par fournisseur : fournisseur → { o (offre), lignes, total, articles (désignations), stup,
 *  brouillon (commande en préparation complétée), base (montant déjà commandé : ce brouillon ou la commande complétée) }. */
function panierParFournisseur() {
  const a = etat.achats, parFour = new Map();
  for (const x of a.panier.values()) {
    const fid = x.offre.fournisseur_id;
    let f = parFour.get(fid);
    if (!f) {
      const brouillon = a.commande ? null : brouillonDe(fid);
      f = { o: x.offre, lignes: 0, total: 0, articles: [], stup: 0, brouillon,
        base: a.commande ? a.commande.lignes.reduce((n, l) => n + l.quantite * l.prix_unitaire, 0) : brouillon ? Number(brouillon.montant) : 0 };
      parFour.set(fid, f);
    }
    f.lignes++; f.total += montantAchat(x); f.articles.push(x.article.designation); f.stup += x.article.stupefiant ? 1 : 0;
  }
  return parFour;
}

/** Où en est un montant face au minimum de commande et au franco de port du fournisseur (`o` : { minimum, franco }) :
 *  { quoi (« minimum », « franco », ou vide sans condition), seuil, manque (0 : atteint), texte, classe }. Le minimum passe
 *  d'abord : en dessous, le fournisseur peut refuser la commande ; sous le franco, il facture le port. */
function etatFranco(o, montant) {
  const mini = Number(o.minimum) || 0, franco = Number(o.franco) || 0;
  if (mini > montant + 0.005) return { quoi: "minimum", seuil: mini, manque: mini - montant, classe: "alerte", texte: `minimum ${euros(mini)} : manque ${euros(mini - montant)}` };
  if (franco > montant + 0.005) return { quoi: "franco", seuil: franco, manque: franco - montant, classe: "attention", texte: `franco ${euros(franco)} : manque ${euros(franco - montant)}` };
  if (franco || mini) return { quoi: franco ? "franco" : "minimum", seuil: franco || mini, manque: 0, classe: "ok", texte: `${franco ? "franco" : "minimum"} ${euros(franco || mini)} ✓` };
  return { quoi: "", seuil: 0, manque: 0, classe: "", texte: "" };
}
const francoFour = (f) => etatFranco(f.o, f.total + f.base);

/** Minimum de commande ou franco de port pas atteint (texte court), sinon vide. */
const alerteFranco = (f) => { const e = etatFranco(f.o, f.total + (f.base || 0)); return e.manque ? e.texte : ""; };

/** Jauge du montant vers le franco (ou le minimum) : remplie à 100 % quand il est atteint. */
function jaugeFranco(e, montant) {
  if (!e.quoi) return "";
  const pct = Math.min(100, Math.round((montant / e.seuil) * 100));
  return `<span class="jauge-franco ${e.classe}" title="${esc(e.texte)}"><i style="width:${pct}%"></i></span>`;
}

/** Relecture avant de commander chez plusieurs fournisseurs d'un coup : vrai si on confirme. */
function relireCommandes(parFour) {
  const fours = [...parFour.values()].sort((x, y) => x.o.fournisseur.localeCompare(y.o.fournisseur));
  const total = fours.reduce((n, f) => n + f.total, 0);
  // Stupéfiants commandés à part (réglage) : deux commandes chez un même fournisseur.
  const aPart = stupsAPart();
  const n = fours.reduce((k, f) => k + (aPart && f.stup && f.stup < f.lignes ? 2 : 1), 0);
  const articles = (f) => `${f.articles.slice(0, 3).map(esc).join(", ")}${f.articles.length > 3 ? ` <span class="discret">et ${f.articles.length - 3} de plus</span>` : ""}`;
  return recapituler({
    titre: `Commander chez ${fours.length} fournisseurs ?`,
    colonnes: ["Fournisseur", "Articles", "Conditions", "Lignes"], compte: "fournisseur",
    entete: [["Pour", avecCodes(texteCombo("ac-magasin"))], ...($("#ac-livraison-zone").hidden ? [] : [["Livrer", esc($("#ac-livraison").selectedOptions[0].textContent)]])],
    lignes: fours.map((f) => {
      const e = francoFour(f);
      return { article: `<b>${esc(f.o.fournisseur)}</b>${f.brouillon ? `<div class="discret">avec ${codeHtml(f.brouillon.code)} en préparation : ${pluriel(Number(f.brouillon.lignes), "ligne")}, ${euros(f.brouillon.montant)}</div>` : ""}`,
        lot: `${articles(f)}${f.stup && !aPart ? ` <span class="badge petit alerte" title="Sur la même commande, à part sur le bon">dont ${nf.format(f.stup)} stup.</span>` : ""}`,
        lieu: e.texte, quantite: nf.format(f.lignes), montant: euros(f.total + f.base),
        alerte: e.manque ? (e.quoi === "minimum" ? "Minimum de commande non atteint : le fournisseur peut refuser la commande" : "Franco non atteint : frais de port facturés") : "" };
    }),
    total: `${euros(total + fours.reduce((x, f) => x + f.base, 0))} HT`,
    notes: [`${n} commandes validées${n > fours.length ? " (stupéfiants à part)" : ""} : prix et quantités figés.`,
      ...(fours.some((f) => f.brouillon) ? ["Les commandes déjà en préparation sont complétées puis validées avec le reste."] : []),
      ...(!aPart && fours.some((f) => f.stup) ? ["Stupéfiants sur la même commande que le reste, à part sur le bon."] : []),
      ...(suivreEnvoi() ? ["Leurs bons seront ensuite à envoyer : ils s'impriment ensemble, un par page."] : [])],
    oui: `Valider les ${n} commandes`,
  });
}

/** Bas de page : ce qui sera commandé, fournisseur par fournisseur. */
function dessinerPanier() {
  const a = etat.achats, zone = $("#ac-panier");
  if (!zone) return;
  etat.modifie = [...a.panier.values()].some((x) => !x.auto);
  zone.hidden = !a.panier.size;
  if (!a.panier.size) return;
  const parFour = panierParFournisseur();
  const total = [...parFour.values()].reduce((n, f) => n + f.total, 0);
  const sansBrouillon = a.commande ? [] : [...parFour.keys()].filter((fid) => a.sans.has(fid) && (a.brouillons || []).some((b) => b.fournisseur_id === fid));
  zone.innerHTML = `<div class="ac-fours">${[...parFour.entries()].sort(([, x], [, y]) => x.o.fournisseur.localeCompare(y.o.fournisseur)).map(([fid, f]) => {
      const e = francoFour(f), b = f.brouillon || (sansBrouillon.includes(fid) && a.brouillons.find((x) => x.fournisseur_id === fid));
      return `<span class="ac-four" data-four="${fid}">
      <b>${esc(f.o.fournisseur)}</b> ${pluriel(f.lignes, "ligne")}${f.stup ? ` <span class="badge petit alerte" title="${stupsAPart() ? "Commandés à part" : "Sur la même commande, à part sur le bon"}">dont ${nf.format(f.stup)} stup.</span>` : ""}, ${euros(f.total)}
      ${b ? `<label class="ac-joindre" title="Ajouter ces lignes à la commande déjà en préparation chez ce fournisseur"><input type="checkbox" data-joindre="${fid}" ${f.brouillon ? "checked" : ""}> + ${codeHtml(b.code)} ${euros(b.montant)}</label>` : ""}
      ${a.commande ? `<span class="discret">+ déjà ${euros(f.base)}</span>` : ""}
      ${jaugeFranco(e, f.total + f.base)}${e.texte ? `<span class="franco-${e.classe}">${e.texte}</span>` : ""}
      ${e.manque ? `<button type="button" class="petit" data-completer="${fid}" title="Articles de ce fournisseur à anticiper, ou à lui prendre plutôt qu'à un autre">Compléter</button>` : ""}</span>`;
    }).join("")}</div>
    <div class="ac-valider"><strong>${euros(total)} HT</strong>
      ${a.commande ? `<button type="button" class="principal" data-creer="non">Ajouter à la commande</button>`
        : `<button type="button" data-creer="non" title="À relire ou à compléter plus tard">Garder en préparation</button>
           <button type="button" class="principal" data-creer="oui">${parFour.size > 1 ? `Commander chez ${parFour.size} fournisseurs` : "Commander"}</button>`}</div>
    <div id="ac-message"></div>`;
  for (const b of $$("[data-creer]", zone)) b.addEventListener("click", () => creerCommandes(b.dataset.creer === "oui"));
  for (const b of $$("[data-completer]", zone)) b.addEventListener("click", () => completerFournisseur(Number(b.dataset.completer)));
  for (const c of $$("[data-joindre]", zone)) c.addEventListener("change", () => {
    const fid = Number(c.dataset.joindre);
    if (c.checked) a.sans.delete(fid); else a.sans.add(fid);
    dessinerPanier();
  });
}

/** Fenêtre « Compléter » : de quoi atteindre le franco (ou le minimum) d'un fournisseur. D'abord les articles du panier
 *  prévus chez un autre fournisseur qui les vend aussi (écart de prix affiché), puis ses articles à commander ou sous
 *  leur maxi, les plus près de leur point de commande en tête (quantité : jusqu'au maxi). */
async function completerFournisseur(fid) {
  const a = etat.achats;
  const p = new URLSearchParams({ magasin_id: a.magasin, etablissement_id: a.etab, fournisseur_id: fid, catalogue: "oui" });
  let r;
  try { r = await api(`/api/achats?${p}`); } catch (err) { message(err.message, "erreur"); return; }
  const offreChez = (l) => l.offres.find((o) => o.fournisseur_id === fid);
  const parFour = panierParFournisseur();
  const f = parFour.get(fid);
  const o = f ? f.o : (r.lignes.map(offreChez).find(Boolean) || (a.commande && { fournisseur: a.commande.fournisseur.raison_sociale,
    minimum: a.commande.fournisseur.minimum_commande, franco: a.commande.fournisseur.franco_port }));
  if (!o) { message("Aucun article chez ce fournisseur pour ce magasin.", "attention"); return; }
  const base = f ? f.total + f.base : a.commande ? a.commande.lignes.reduce((n, l) => n + l.quantite * l.prix_unitaire, 0) : 0;
  const prixUnite = (o2) => (o2.prix === null ? null : Number(o2.prix));
  // 1. Panier prévu ailleurs, que ce fournisseur vend aussi.
  const deplacer = [...a.panier.values()].filter((x) => x.offre.fournisseur_id !== fid && x.article.offres.some((y) => y.fournisseur_id === fid))
    .map((x) => {
      const cible = x.article.offres.find((y) => y.fournisseur_id === fid), unites = x.nombre * Number(x.offre.contenance);
      const nombre = Math.ceil(unites / Number(cible.contenance) - 1e-9), autre = parFour.get(x.offre.fournisseur_id);
      const reste = autre ? autre.total + autre.base - montantAchat(x) : 0;
      return { x, l: x.article, offre: cible, nombre, montant: nombre * (tarifAchat(cible) || 0), avant: montantAchat(x),
        apresAutre: autre && autre.lignes > 1 ? etatFranco(autre.o, reste) : null };
    });
  // 2. Ses articles à commander ou sous leur maxi, hors panier.
  const anticiper = r.lignes.filter((l) => !a.panier.has(l.id) && offreChez(l) && (Number(l.besoin) > 0 || Number(l.place) > 0) && (!a.commande || vaAvecCommande(l)))
    .map((l) => {
      const offre = offreChez(l), q = Number(l.besoin) > 0 ? Number(l.besoin) : Number(l.place);
      const nombre = Math.max(1, Math.ceil(q / Number(offre.contenance) - 1e-9));
      return { l, offre, nombre, montant: nombre * (tarifAchat(offre) || 0),
        couverture: l.couverture !== null && l.couverture !== undefined ? Number(l.couverture) / 1000
          : Number(l.cible) ? (Number(l.stock) + Number(l.en_commande)) / Number(l.cible) : 1 };
    })
    .sort((x, y) => (Number(y.l.besoin) > 0) - (Number(x.l.besoin) > 0) || x.couverture - y.couverture || x.l.designation.localeCompare(y.l.designation))
    .slice(0, 40);
  const e0 = etatFranco(o, base);
  const d = document.createElement("dialog");
  for (const x of $$("dialog.question")) x.close("");
  d.className = "question recap";
  const rangDeplacer = (c, i) => {
    const ecart = c.montant - c.avant;
    return `<tr><td><label><input type="checkbox" data-i="d${i}"> ${codeHtml(c.l.code)} ${esc(c.l.designation)}</label>${c.l.stupefiant ? ` <span class="badge petit alerte">stup.</span>` : ""}
      <div class="discret">prévu chez ${esc(c.x.offre.fournisseur)} : ${euros(c.avant)}${c.apresAutre && c.apresAutre.manque ? ` · <span class="recap-moins">le laisserait sous son ${c.apresAutre.quoi}</span>` : ""}</div></td>
      <td>${esc(c.offre.conditionnement || c.l.unite)}</td><td class="num">${nf.format(c.nombre)}</td>
      <td class="num">${euros(c.montant)}${Math.abs(ecart) >= 0.005 ? `<div class="${ecart > 0 ? "recap-moins" : "recap-plus"}">${ecart > 0 ? "+" : "−"}${euros(Math.abs(ecart))}</div>` : ""}</td></tr>`;
  };
  const rangAnticiper = (c, i) => `<tr><td><label><input type="checkbox" data-i="a${i}"> ${codeHtml(c.l.code)} ${esc(c.l.designation)}</label>${c.l.stupefiant ? ` <span class="badge petit alerte">stup.</span>` : ""}
      <div class="discret">stock ${nf.format(Number(c.l.stock))}${Number(c.l.en_commande) ? ` + ${nf.format(Number(c.l.en_commande))} en commande` : ""} ${esc(c.l.unite)}${c.l.point !== null ? ` · commander à ${nf.format(Number(c.l.point))}` : ""}${c.l.maxi !== null ? ` · maxi ${nf.format(Number(c.l.maxi))}` : ""}${Number(c.l.sorties) ? ` · ${nf.format(Number(c.l.sorties))} sortis en 30 j` : ""}${Number(c.l.besoin) > 0 ? ` · <b class="ac-bas">à commander</b>` : ""}</div></td>
      <td>${esc(c.offre.conditionnement || c.l.unite)}</td>
      <td class="num"><input type="text" inputmode="decimal" class="cf-qte" data-q="a${i}" value="${nf.format(c.nombre)}" aria-label="Quantité de ${esc(c.l.designation)}"></td>
      <td class="num" data-m="a${i}">${c.offre.prix === null ? `<span class="discret">prix inconnu</span>` : euros(c.montant)}</td></tr>`;
  d.innerHTML = `<form method="dialog"><h2>Compléter la commande chez ${esc(o.fournisseur)}</h2>
    <div class="recap-entete"><span><span class="discret">Déjà</span> <strong>${euros(base)} HT</strong></span><span class="franco-${e0.classe}">${esc(e0.texte)}</span></div>
    <div class="recap-table"><table><thead><tr><th>Article</th><th>Conditionnement</th><th class="num">Quantité</th><th class="num">Montant HT</th></tr></thead><tbody>
    ${deplacer.length ? `<tr><th colspan="4">Au panier chez un autre fournisseur : à prendre ici</th></tr>${deplacer.map(rangDeplacer).join("")}` : ""}
    ${anticiper.length ? `<tr><th colspan="4">À commander ou à anticiper (jusqu'au maxi), les plus proches du point de commande d'abord</th></tr>${anticiper.map(rangAnticiper).join("")}` : ""}
    ${deplacer.length || anticiper.length ? "" : `<tr><td colspan="4" class="discret">Aucun autre article de ce fournisseur sous son maxi pour ce magasin.</td></tr>`}
    </tbody></table></div>
    <div class="recap-pied"><span id="cf-bilan"></span></div>
    <div class="actions"><button type="button" id="cf-auto" title="Coche dans l'ordre de la liste jusqu'à atteindre le seuil">Cocher jusqu'au ${e0.quoi || "franco"}</button><span class="espace"></span>
      <button value="" autofocus>Retour</button><button value="oui" class="principal">Ajouter au panier</button></div></form>`;
  document.body.append(d);
  d.addEventListener("keydown", (ev) => ev.stopPropagation());
  const choix = (k) => (k[0] === "d" ? deplacer : anticiper)[Number(k.slice(1))];
  const coches = () => $$("input[type=checkbox][data-i]", d).filter((c) => c.checked).map((c) => choix(c.dataset.i));
  const bilan = () => {
    const ajout = coches().reduce((n, c) => n + c.montant, 0), e = etatFranco(o, base + ajout);
    $("#cf-bilan", d).innerHTML = `Avec la sélection : <strong>${euros(base + ajout)} HT</strong> ${jaugeFranco(e, base + ajout)} <span class="franco-${e.classe}">${esc(e.texte)}</span>`;
    return e;
  };
  for (const q of $$(".cf-qte", d)) q.addEventListener("input", () => {
    const c = choix(q.dataset.q), n = nombreSaisi(q.value);
    if (n > 0) { c.nombre = n; c.montant = n * (tarifAchat(c.offre) || 0); }
    $(`[data-m="${q.dataset.q}"]`, d).textContent = c.offre.prix === null ? "prix inconnu" : euros(c.montant);
    bilan();
  });
  for (const c of $$("input[type=checkbox]", d)) c.addEventListener("change", bilan);
  $("#cf-auto", d).addEventListener("click", () => {
    for (const c of $$("input[type=checkbox][data-i]", d)) {
      if (!bilan().manque) break;
      if (!c.checked && choix(c.dataset.i).montant > 0) c.checked = true;
    }
    bilan();
  });
  bilan();
  d.addEventListener("close", () => {
    d.remove();
    if (d.returnValue !== "oui") return;
    const retenus = coches();
    for (const c of retenus) a.panier.set(c.l.id, { article: c.l, offre: c.offre, nombre: c.nombre, auto: false });
    if (retenus.length) { chargerAchats(); message(`${pluriel(retenus.length, "article")} ajouté${retenus.length > 1 ? "s" : ""} chez ${o.fournisseur}.`, "ok"); }
  });
  d.showModal();
}

async function creerCommandes(valider) {
  const a = etat.achats;
  const auTarif = (x) => { const cle = clePrix(x.article.id, x.offre); return tarifCommandable() && a.auTarif.has(cle) && a.prix.has(cle); };
  // Un gros écart se confirme en commandant, et aussi dès qu'il part dans le tarif.
  if (!(await confirmerPrix([...a.panier.values()].filter((x) => valider || auTarif(x)).map((x) => ({ nom: x.article.designation, prix: prixAchat(x.article.id, x.offre), connu: tarifAchat(x.offre) })),
    valider ? "Commander à ces prix ?" : `Les garder, et les mettre dans le tarif de ${etabAchats()} ?`, valider ? "Commander" : "Garder ces prix"))) return;
  const parFour = panierParFournisseur();
  if (valider && !a.commande && parFour.size > 1) { if (!(await relireCommandes(parFour))) return; }
  else if (valider) {
    const [f] = parFour.values(), e = francoFour(f);
    if (e.manque && !(await demander(`${e.quoi === "minimum" ? "Minimum de commande" : "Franco de port"} non atteint chez ${f.o.fournisseur} : commander quand même ?\n${e.texte}.\n${
      e.quoi === "minimum" ? "Le fournisseur peut refuser la commande." : "Les frais de port seront facturés."} « Compléter » propose de quoi l'atteindre.`, "Commander quand même"))) return;
  }
  for (const b of $$("#ac-panier button")) b.disabled = true;
  const corps = {
    magasin_id: Number(a.magasin), etablissement_id: Number(a.etab), livraison_id: a.commande ? null : Number(a.livraison) || null, commande_id: a.commande ? a.commande.id : null, valider,
    ajouter: Object.fromEntries([...parFour].filter(([, f]) => f.brouillon).map(([fid, f]) => [fid, f.brouillon.id])),
    lignes: [...a.panier].map(([id, x]) => {
      const p = a.prix.get(clePrix(id, x.offre));
      return { article_id: id, fournisseur_id: x.offre.fournisseur_id, conditionnement_id: x.offre.conditionnement_id, nombre: x.nombre,
        prix_unitaire: p === undefined ? null : +(p / Number(x.offre.contenance)).toFixed(4), au_tarif: auTarif(x), confirme: auTarif(x) };
    }),
  };
  let faites;
  try { faites = await api("/api/commandes", { method: "POST", body: JSON.stringify(corps) }); }
  catch (err) {
    for (const b of $$("#ac-panier button")) b.disabled = false;
    $("#ac-message").innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
    return;
  }
  viderPanier();
  etat.modifie = false;
  etat.nav.cle = null;
  // Une commande : sa fiche. Plusieurs : validées, leurs bons à imprimer ensemble (et à marquer envoyés) ; en
  // préparation, la liste des commandes à valider.
  location.hash = faites.length === 1 ? `#commande/${faites[0].id}`
    : valider ? `#bon_commande/${faites.map((c) => c.code).join(",")}` : "#commande?etape=Commander&statut=brouillon";
}

// ------------------------------------------------------------------ Prix modifiés

/** Un prix modifié n'a pas de fiche à lui : il se lit dans sa commande, sinon sur les prix de l'article. */
async function ouvrirPrixModifie(cle) {
  const adresse = etat.hash;
  let x;
  try { x = await api(`/api/e/prix_modifie/${encodeURIComponent(cle)}`); }
  catch (err) { $("#page").innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (etat.hash !== adresse) return;
  const commande = x.commande_id && peut("CommandesLire") && await api(`/api/e/commande/${x.commande_id}`).catch(() => null);
  router(commande ? `#commande/${commande.id}` : `#article/${x.article_id}?section=fournisseurs-et-prix`);
}

// ------------------------------------------------------------------ Fiche d'une commande

const ACTIONS_COMMANDE = {
  valider: ["Valider la commande", ""],
  reprendre: ["Remettre en préparation", "Remettre la commande en préparation pour la modifier ?\nSi elle est déjà partie chez le fournisseur, prévenez-le."],
  annuler: ["Annuler la commande", "Annuler cette commande ? Elle ne pourra pas être rouverte."],
  envoyer: ["Marquer envoyée", ""],
  pas_envoyee: ["Pas encore envoyée", "Le bon de commande n'est pas encore parti ?\nLa commande redevient à envoyer."],
};

/** Étapes d'une commande (« Envoyée » si l'envoi est suivi) et rang de l'étape en cours (toutes faites : leur nombre).
 *  Une commande déjà reçue a forcément été envoyée. */
function etapesCommande(c) {
  const envoi = suivreEnvoi();
  const noms = ["prep", "commandee", ...(envoi ? ["envoi"] : []), "livraison", "fin"];
  const cours = c.statut === "brouillon" ? "prep" : c.statut === "terminee" ? null
    : c.statut === "validee" && envoi && !c.envoyee_le ? "envoi" : "livraison";
  return { noms, ici: cours ? noms.indexOf(cours) : noms.length };
}
const commandeAttendue = (c) => ["validee", "partielle"].includes(c.statut);
const commandeAEnvoyer = (c) => suivreEnvoi() && commandeAttendue(c) && !c.envoyee_le;
const commandeEnRetard = (c) => commandeAttendue(c) && !!c.livraison_prevue && c.livraison_prevue < aujourdhuiIso();
const resteALivrer = (c) => c.lignes.filter((l) => Number(l.reste) > 0).length;

/** Le reste n'arrivera jamais (rupture, arrêt…) : la commande cesse de l'attendre. Vrai si c'est fait. */
async function nePlusAttendre(c) {
  const l = c.lignes.filter((x) => Number(x.reste) > 0);
  if (!(await demander(`Ne plus attendre le reste de ${c.code} ?\n${l.slice(0, 4).map((x) => `${x.designation} : ${enUnites(x.reste, x.unite)}`).join("\n")}${
    l.length > 4 ? `\net ${l.length - 4} de plus` : ""}\nCes articles pourront être commandés ailleurs.`, "Ne plus attendre"))) return false;
  await api(`/api/commandes/${c.id}/solder`, { method: "POST", body: "{}" });
  etat.nav.cle = null;
  return true;
}

/** Frise d'une commande : où elle en est, et quand. `colis` : réception d'où on la regarde, située dans la livraison. */
function friseCommande(c, colis = null) {
  const { noms, ici } = etapesCommande(c), retard = commandeEnRetard(c), derniere = c.receptions[c.receptions.length - 1];
  const solde = c.lignes.some((l) => l.soldee && Number(l.recu) < Number(l.quantite));
  const rang = colis ? c.receptions.findIndex((r) => r.id === colis) : -1;
  const ceColis = rang < 0 ? "" : `<em>ce colis : ${c.receptions.length > 1 ? `livraison ${rang + 1} sur ${c.receptions.length}` : "seule livraison"}</em>`;
  const livraison = c.statut === "partielle" ? `reste ${pluriel(resteALivrer(c), "article")}${retard ? ", en retard" : ""}`
    : c.statut === "terminee" ? (derniere ? `reçue le ${dateFr(derniere.le)}` : "rien reçu")
    : c.livraison_prevue ? `${retard ? "en retard, " : ""}prévue le ${dateFr(c.livraison_prevue)}` : "";
  const detail = {
    prep: ["En préparation", dateFr(c.cree_le)],
    commandee: ["Commandée", dateFr(c.validee_le)],
    envoi: ["Envoyée", c.envoyee_le ? dateFr(c.envoyee_le) : noms[ici] === "envoi" ? "bon à envoyer" : ""],
    livraison: ["Livraison", livraison + ceColis],
    fin: ["Terminée", solde && c.statut === "terminee" ? "reste soldé" : ""],
  };
  const etapes = c.statut === "annulee"
    ? [["En préparation", dateFr(c.cree_le), "fait"], ...(c.validee_le ? [["Commandée", dateFr(c.validee_le), "fait"]] : []),
       ...(c.envoyee_le ? [["Envoyée", dateFr(c.envoyee_le), "fait"]] : []), ["Annulée", "", "alerte"]]
    : noms.map((n, i) => [...detail[n], i < ici ? "fait" : i > ici ? "" : retard && n === "livraison" ? "cours retard" : "cours"]);
  return `<ol class="frise">${etapes.map(([nom, d, classe]) => `<li class="${classe}"${classe.startsWith("cours") ? ` aria-current="step"` : ""}>
    <b>${nom}</b><span>${d}</span></li>`).join("")}</ol>`;
}

/** La même en tout petit, pour les listes. */
function avancementCommande(l) {
  const { noms, ici } = etapesCommande(l), retard = commandeEnRetard(l);
  const libelle = commandeAEnvoyer(l) ? "À envoyer" : choixLibelle("commande", "statut", l.statut);
  return `${l.statut === "annulee" ? "" : `<span class="frise-mini${retard ? " retard" : ""}" aria-hidden="true">${noms.map((n, i) =>
    `<i class="${i < ici ? "fait" : i === ici ? "cours" : ""}"></i>`).join("")}</span>`}${esc(libelle)}${retard ? ` <span class="badge petit alerte">en retard</span>` : ""}`;
}

/** Ce qui s'est passé depuis la validation, dans l'ordre : réceptions, renvois, articles qu'on n'attend plus,
 *  avec après chaque étape où en est l'article (reçu sur commandé, reste, remplacement attendu). */
function historiqueCommande(c) {
  if (!c.historique.length) return "";
  const lignes = new Map(c.lignes.map((l) => [l.id, l]));
  const suivi = new Map(c.lignes.map((l) => [l.id, { net: 0, aRemplacer: 0, soldee: false }]));
  const quand = (v) => new Date(v).toLocaleString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).split(" ");
  let jourPrecedent = "", docPrecedent = null;
  const rangs = c.historique.map((h) => {
    const l = lignes.get(h.ligne_id), s = suivi.get(h.ligne_id);
    if (!l || !s) return "";
    const q = Number(h.quantite);
    let operation, quantite = "", effet = "";
    if (h.quoi === "reception") {
      const remplacement = s.aRemplacer > 0;
      s.aRemplacer = Math.max(0, s.aRemplacer - q);
      s.net += q;
      operation = `<span class="hc-op recu">↓ Reçu</span>`;
      quantite = `+${esc(enUnites(q, l.unite))}`;
      effet = remplacement ? `<span class="badge petit">remplacement</span>` : "";
    } else if (h.quoi === "retour_fournisseur") {
      operation = `<span class="hc-op renvoi">↑ Renvoyé</span>`;
      quantite = `−${esc(enUnites(q, l.unite))}`;
      if (h.a_remplacer) {
        s.net -= q;
        s.aRemplacer += q;
        effet = `<span class="badge petit attention" title="Le fournisseur doit renvoyer la même quantité : elle redevient à recevoir">à remplacer</span>`;
      } else effet = `<span class="badge petit gris" title="Renvoyé sans attendre de remplacement : la commande le compte toujours comme reçu (avoir)">sans remplacement</span>`;
    } else {
      s.soldee = h.quoi === "solde";
      operation = `<span class="hc-op solde">${s.soldee ? "⊘ Ne plus attendre" : "↺ Attendre de nouveau"}</span>`;
    }
    const qte = Number(l.quantite), u = (x) => esc(enUnites(x, l.unite));
    const etatLigne = s.net >= qte ? `<span class="hc-ok">✓ complet</span> <span class="discret">${u(s.net)} / ${u(qte)}</span>`
      : s.soldee ? `<span class="discret">${u(s.net)} / ${u(qte)}, le reste n'arrivera pas</span>`
      : `${u(s.net)} / ${u(qte)} · <b class="ac-bas">reste ${u(qte - s.net)}</b>`;
    const [jour, heure] = quand(h.le);
    const doc = h.document ? `<a href="#${h.quoi === "reception" ? "reception" : "bon"}/${h.document}">${codeHtml(h.document)}</a>${h.bl ? ` <span class="discret">BL ${esc(h.bl)}</span>` : ""}` : "";
    const memeDoc = h.document && h.document === docPrecedent;
    const rang = `<tr class="${memeDoc ? "hc-suite" : ""}">
      <td class="hc-quand">${memeDoc ? "" : `${jour === jourPrecedent ? "" : `<b>${jour}</b> `}${heure}`}</td>
      <td>${memeDoc ? "" : `${operation} ${doc}`}</td>
      <td>${codeHtml(l.code)} ${esc(l.designation)}${h.lot ? ` <span class="discret">lot ${esc(h.lot)}</span>` : ""}</td>
      <td class="num">${quantite}</td><td>${effet}</td><td>${etatLigne}</td></tr>`;
    jourPrecedent = jour;
    docPrecedent = h.document;
    return rang;
  });
  return `<h3 class="hc-titre">Historique de la livraison</h3><table class="cd-lignes hc"><thead><tr><th>Quand</th><th>Opération</th><th>Article</th>
    <th class="num">Quantité</th><th></th><th>Où en est l'article ensuite</th></tr></thead><tbody>${rangs.join("")}</tbody></table>`;
}

/** Grise une fiche de document clos (zone du document, formulaire, objets liés) ; les boutons gardent leurs couleurs. */
function marquerClos(zone, clos) {
  for (const el of [zone, $("#formulaire"), $("#historique-commande"), $("#lies")]) if (el) el.classList.toggle("doc-clos", clos);
}

/** Ligne de commande dont on a changé le niveau → { voulu, arrondi } en unités de stock : avant et après l'arrondi. */
const quantitesVoulues = new Map();

/** Lignes et actions de la commande, en tête de sa fiche. */
async function dessinerCommande(id) {
  const zone = $("#bloc-commande");
  const [c, fil] = await Promise.all([api(`/api/commandes/${id}`), filDocuments("commande", Number(id))]);
  if (!zone || !zone.isConnected) return;
  const prepa = c.statut === "brouillon", attendue = commandeAttendue(c);
  const bouton = (a, classe = "") => `<button type="button" class="${classe}" data-action="${a}">${ACTIONS_COMMANDE[a][0]}</button>`;
  const recu = c.receptions.length > 0;
  const total = c.lignes.reduce((n, l) => n + l.quantite * l.prix_unitaire, 0);
  // Nombre de conditionnements (« 2 boîtes »), avec les unités de stock dessous quand ce n'est pas l'unité.
  const unites = (l, q) => { const n = +(Number(q) / Number(l.contenance)).toFixed(2); return `${nf.format(n)} <span class="par-forme">${esc(nomForme(l, n, l.unite))}</span>`; };
  const soit = (l, q) => `<span class="soit">${esc(enUnites(q, l.unite))}</span>`;
  const avecRef = c.lignes.some((l) => l.reference), actions = prepa || c.lignes.some((l) => (l.soldee && Number(l.recu) < Number(l.quantite)) || (attendue && Number(l.reste)));
  const prixCond = (l, p) => (p === null ? null : +(Number(p) * Number(l.contenance)).toFixed(4));
  const ecart = (l, p, connu, quoi) => ecartPrix(prixCond(l, p), prixCond(l, connu), l.contenance, quoi);
  const ecartRecu = (l) => ecart(l, l.valeur_recue, l.prix_unitaire, "Commandé à");
  const franco = etatFranco({ minimum: c.fournisseur.minimum_commande, franco: c.fournisseur.franco_port }, total);
  const stups = c.lignes.filter((l) => l.stupefiant).length;
  const lieuLivraison = prepa && (c.livraisons || []).length > 1
    ? `<label class="cd-livraison" title="Où le colis arrive. Livré à la pharmacie, il y est reçu puis transféré">Livrer <select id="cd-livraison">${optionsLivraison(c.livraisons, c.magasin_id, c.livraison_id)}</select></label>`
    : pourAutreMagasin(c) ? `<span class="badge petit attention" title="Le colis arrive à la pharmacie, qui le transfère ensuite">livrée à ${esc(decouper(c.livraison)[1])}, pour ${esc(decouper(c.magasin)[1])}</span>` : "";
  // Prix différent du tarif (ou sans tarif) : à reporter d'un clic dans celui de l'établissement.
  const reporter = (l) => (prepa && tarifCommandable() && l.prix_unitaire !== null && (l.tarif === null || ecart(l, l.prix_unitaire, l.tarif))
    ? `<button type="button" class="petit discret cd-tarif" title="Ce prix devient celui de ${esc(nomEtablissement(c.etablissement))} chez ce fournisseur ; sinon il ne vaut que pour cette commande">Mettre aussi au tarif</button>` : "");
  marquerClos(zone, ["terminee", "annulee"].includes(c.statut));
  zone.innerHTML = `${friseCommande(c)}${fil}<div class="prix-connus-tete cd-tete">
      <strong>${pluriel(c.lignes.length, "article")} · ${euros(total)} HT</strong>
      ${franco.texte && c.statut !== "annulee" ? `${jaugeFranco(franco, total)}<span class="franco-${franco.classe}">${franco.texte}</span>` : ""}
      ${prepa && franco.manque ? `<a class="bouton petit" href="#achats?commande=${c.id}&amp;completer=oui" title="Articles de ce fournisseur à anticiper">Compléter</a>` : ""}
      ${stups ? `<span class="badge petit alerte" title="${c.lignes.length > stups ? "À part sur le bon de commande" : "Commande de stupéfiants"}">${pluriel(stups, "stupéfiant")}</span>` : ""}${lieuLivraison}<span class="espace"></span>
      ${prepa ? `<a class="bouton${c.lignes.length ? "" : " principal"}" href="#achats?commande=${c.id}">＋ Ajouter des articles</a>${c.lignes.length ? bouton("valider", "principal") : ""}` : ""}
      ${attendue && !recu ? bouton("annuler", "discret") + bouton("reprendre", "discret") : ""}
      ${c.statut === "validee" && c.envoyee_le && suivreEnvoi() && !recu ? bouton("pas_envoyee", "discret") : ""}
      ${attendue && recu ? `<button type="button" id="cd-solder">Ne plus attendre le reste</button>` : ""}
      ${recu ? `<a class="bouton" href="#preparer?type=retour_fournisseur&amp;commande=${c.code}" title="Reprend tout ce qui a été reçu et se trouve encore en stock">Renvoyer au fournisseur</a>` : ""}
      ${prepa || c.statut === "annulee" ? "" : `<a class="bouton" href="#bon_commande/${c.code}">Bon de commande</a>`}
      ${commandeAEnvoyer(c) ? bouton("envoyer", "principal") : ""}
      ${c.lignes.length ? `<a class="bouton" href="#achats?copie=${c.code}" title="Nouvelle commande avec les mêmes articles et quantités, à modifier avant de commander">Commander la même chose</a>` : ""}
      ${attendue ? `<a class="bouton${commandeAEnvoyer(c) ? "" : " principal"}" href="#receptionner/${c.code}">${recu ? "Réceptionner le reste" : "Réceptionner"}</a>` : ""}</div>
    ${c.lignes.length ? `<table class="cd-lignes"><thead><tr><th>Article</th><th>Désignation</th>${avecRef ? "<th>Réf. fournisseur</th>" : ""}<th>Conditionnement</th><th class="num">Commandé</th><th class="num">En unités</th>${prepa ? "" : `<th class="num">Reçu</th><th class="num">Reste</th>`}
      <th class="num">Prix HT</th><th class="num">Montant HT</th>${actions ? "<th data-fixe></th>" : ""}</tr></thead><tbody>${c.lignes.map((l) => `<tr data-ligne="${l.id}">
      <td><a href="#article/${l.article_id}">${codeHtml(l.code)}</a></td><td><a href="#article/${l.article_id}">${esc(l.designation)}</a>${l.stupefiant ? ` <span class="badge petit alerte">stup.</span>` : ""}${avisDepot(l)}</td>
      ${avecRef ? `<td>${esc(l.reference || "")}</td>` : ""}
      <td>${prepa && (l.niveaux || []).some((n) => n.conditionnement_id !== l.conditionnement_id) ? choixNiveau(l, "cd-niveau", l.unite, l.designation) : pastilleConditionnement(l, l.unite)}</td>
      <td class="num">${prepa ? `<span class="ac-saisie"><input type="text" inputmode="decimal" class="cd-qte" value="${nf.format(+(Number(l.quantite) / Number(l.contenance)).toFixed(2))}" aria-label="Quantité"><span class="par-forme">${esc(nomForme(l, 2, l.unite))}</span></span>` : unites(l, l.quantite)}</td><td class="num">${soit(l, l.quantite)}</td>
      ${prepa ? "" : `<td class="num">${Number(l.recu) ? unites(l, l.recu) : ""}${Number(l.renvoye_sans)
          ? `<div class="ac-bas" title="Renvoyé au fournisseur sans attendre de remplacement (avoir) : la commande le compte comme reçu, mais il n'est plus en stock">dont avoir : ${esc(enUnites(l.renvoye_sans, l.unite))}</div>` : ""}</td>
        <td class="num">${l.soldee && Number(l.recu) < Number(l.quantite) ? `<span class="badge petit gris">n'arrivera pas</span>`
          : Number(l.reste) ? `<b class="ac-bas">${unites(l, l.reste)}</b>` : "✓"}</td>`}
      <td class="num">${prepa ? `<span class="ac-saisie"><input type="text" inputmode="decimal" class="cd-prix" value="${prixSaisie(prixCond(l, l.prix_unitaire), l.contenance)}" aria-label="Prix HT"><span class="par-forme">/ ${esc(nomForme(l, 1, l.unite))}</span></span><div>${ecart(l, l.prix_unitaire, l.tarif)}${reporter(l)}</div>`
        : `${prixParForme(l.prix_unitaire, l.contenance, l, l.unite)}${ecartRecu(l) ? `<br><span class="discret" title="Prix constaté à la réception">reçu à ${euros(l.valeur_recue * l.contenance)}</span> ${ecartRecu(l)}` : ""}`}</td>
      <td class="num">${euros(l.quantite * l.prix_unitaire)}</td>
      ${actions ? `<td class="cd-actions">${prepa ? `<button type="button" class="discret icone" title="Retirer de la commande">✕</button>`
        : l.soldee && Number(l.recu) < Number(l.quantite) ? `<button type="button" class="petit" data-solder="non">Attendre de nouveau</button>`
        : attendue && Number(l.reste) ? `<button type="button" class="petit" data-solder="oui" title="Cet article n'arrivera pas">Ne plus attendre</button>` : ""}</td>` : ""}</tr>`).join("")}</tbody></table>`
    : `<p class="vide">Commande vide.</p>`}<div id="cd-message"></div>`;
  activerTableau($(".cd-lignes", zone));
  // Historique sous les sections de la fiche (01, 02), pour qu'elles restent près des articles.
  const histo = $("#historique-commande"), h = historiqueCommande(c);
  if (histo) { histo.innerHTML = h; histo.hidden = !h; } else zone.insertAdjacentHTML("beforeend", h);
  // Ouverte depuis la liste des lignes de commande : la ligne visée en évidence.
  const visee = etat.ligneCommandeVisee && $(`tr[data-ligne="${etat.ligneCommandeVisee}"]`, zone);
  etat.ligneCommandeVisee = null;
  if (visee) { visee.classList.add("ligne-visee"); visee.scrollIntoView({ block: "center" }); }
  const faire = async (f) => {
    try { await f(); } catch (err) { $("#cd-message").innerHTML = `<span class="message erreur">${esc(err.message)}</span>`; }
  };
  for (const b of $$("[data-action]", zone)) {
    b.addEventListener("click", () => faire(async () => {
      const question = ACTIONS_COMMANDE[b.dataset.action][1];
      if (question && !(await demander(question, ACTIONS_COMMANDE[b.dataset.action][0]))) return;
      if (b.dataset.action === "valider" && !(await confirmerPrix(c.lignes.map((l) => ({ nom: l.designation, prix: prixCond(l, l.prix_unitaire), connu: prixCond(l, l.tarif) })), "Valider la commande à ces prix ?", "Valider"))) return;
      await api(`/api/commandes/${id}/${b.dataset.action}`, { method: "POST", body: "{}" });
      etat.nav.cle = null;
      await pageFiche(id);
    }));
  }
  if ($("#cd-livraison", zone)) $("#cd-livraison", zone).addEventListener("change", (ev) => faire(async () => {
    await api(`/api/e/commande/${id}`, { method: "PUT", body: JSON.stringify({ livraison_id: Number(ev.target.value) }) });
    etat.nav.cle = null;
    await pageFiche(id);
  }));
  if ($("#cd-solder", zone)) $("#cd-solder", zone).addEventListener("click", () => faire(async () => { if (await nePlusAttendre(c)) await pageFiche(id); }));
  for (const b of $$("[data-solder]", zone)) {
    b.addEventListener("click", () => faire(async () => {
      const l = c.lignes.find((x) => String(x.id) === b.closest("tr").dataset.ligne), solder = b.dataset.solder === "oui";
      if (solder && !(await demander(`Ne plus attendre cet article ?\n${l.designation} : ${enUnites(l.reste, l.unite)}`, "Ne plus attendre"))) return;
      await api(`/api/e/commande_ligne/${l.id}`, { method: "PUT", body: JSON.stringify({ soldee: solder }) });
      etat.nav.cle = null;
      await pageFiche(id);
    }));
  }
  for (const tr of $$("[data-ligne]", zone)) {
    const url = `/api/e/commande_ligne/${tr.dataset.ligne}`, entree = $(".cd-qte", tr);
    if (entree) {
      entree.addEventListener("input", () => {
        const l = c.lignes.find((x) => String(x.id) === tr.dataset.ligne), n = nombreSaisi(entree.value);
        $(".soit", tr).textContent = n ? enUnites(n * l.contenance, l.unite) : "";
        $(".par-forme", tr).textContent = nomForme(l, n || 2, l.unite);
      });
      entree.addEventListener("change", () => faire(async () => {
        await api(url, { method: "PUT", body: JSON.stringify({ nombre: entree.value.replace(/\s/g, "").replace(",", ".") }) });
        await dessinerCommande(id);
      }));
      // Autre niveau : même quantité en unités de stock, arrondie au-dessus.
      const niveau = $(".cd-niveau", tr);
      if (niveau) niveau.addEventListener("change", () => faire(async () => {
        const n = l.niveaux.find((k) => String(k.conditionnement_id) === niveau.value);
        if (!n) return;
        // Niveau déjà changé ici : on repart de la quantité d'origine, les arrondis ne s'ajoutent pas.
        const v = quantitesVoulues.get(l.id), voulu = v && v.arrondi === Number(l.quantite) ? v.voulu : Number(l.quantite);
        const nombre = auNiveau(voulu, n);
        await api(url, { method: "PUT", body: JSON.stringify({ conditionnement_id: n.conditionnement_id, nombre }) });
        quantitesVoulues.set(l.id, { voulu, arrondi: nombre * Number(n.contenance) });
        await dessinerCommande(id);
      }));
      const prix = $(".cd-prix", tr), l = c.lignes.find((x) => String(x.id) === tr.dataset.ligne);
      // Case vidée : le tarif du fournisseur revient.
      prix.addEventListener("change", () => faire(async () => {
        const p = nombreSaisi(prix.value);
        if (Number.isNaN(p)) throw new Error("Prix illisible");
        await api(url, { method: "PUT", body: JSON.stringify({ prix_unitaire: p === null ? l.tarif : +(p / Number(l.contenance)).toFixed(4) }) });
        await dessinerCommande(id);
      }));
      if ($(".cd-tarif", tr)) $(".cd-tarif", tr).addEventListener("click", () => faire(async () => {
        if (!(await confirmerPrix([{ nom: l.designation, prix: prixCond(l, l.prix_unitaire), connu: prixCond(l, l.tarif) }], `Mettre ce prix dans le tarif de ${nomEtablissement(c.etablissement)} ?`, "Mettre au tarif"))) return;
        await api(`/api/commandes/ligne/${l.id}/tarif`, { method: "POST", body: JSON.stringify({ confirme: true }) });
        await dessinerCommande(id);
      }));
      $("button.icone", tr).addEventListener("click", () => faire(async () => { await api(url, { method: "DELETE" }); await dessinerCommande(id); }));
    }
  }
}

// ------------------------------------------------------------------ Bon de commande (imprimer ou PDF)

/** Un bon de commande, prêt à imprimer. */
function bonCommandeHtml(c) {
  const adresse = (x) => [x.adresse, [x.code_postal, x.commune].filter(Boolean).join(" ")].filter(Boolean).map(esc).join("<br>");
  const f = c.fournisseur, e = c.etablissement, la = c.livraison_etablissement || e;
  const total = c.lignes.reduce((n, l) => n + l.quantite * l.prix_unitaire, 0);
  const montant = (ls) => ls.reduce((n, l) => n + l.quantite * l.prix_unitaire, 0);
  const rang = (l, lettres) => `<tr><td>${esc(l.reference || l.cip13 || l.code)}</td><td>${esc(l.designation)}</td><td>${l.conditionnement_id ? `<b>${esc(l.conditionnement)}</b>` : `à l'unité (${esc(l.unite)})`}</td>
          <td class="num"><b>${nf.format(Number(l.nombre))} ${esc(nomForme(l, Number(l.nombre), l.unite))}</b>${lettres && nombreEnLettres(Number(l.nombre)) ? `<div class="bon-lettres">${nombreEnLettres(Number(l.nombre))}</div>` : ""}${Number(l.contenance) === 1 ? "" : `<div class="soit">= ${esc(enUnites(l.quantite, l.unite))}</div>`}</td><td class="num">${prixParForme(l.prix_unitaire, l.contenance, l, l.unite)}</td>
          <td class="num">${euros(l.quantite * l.prix_unitaire)}</td></tr>`;
  // Stupéfiants et assimilés : à part, quantités aussi en toutes lettres.
  const stups = c.lignes.filter((l) => l.stupefiant), autres = c.lignes.filter((l) => !l.stupefiant);
  const tete = `<thead><tr><th>Réf. fournisseur</th><th>Désignation</th><th>Conditionnement</th><th class="num">Quantité</th><th class="num">Prix HT</th><th class="num">Montant HT</th></tr></thead>`;
  const tableaux = !stups.length ? `<table>${tete}<tbody>${autres.map((l) => rang(l, false)).join("")}</tbody>
        <tfoot><tr><td colspan="5">Total HT</td><td class="num">${euros(total)}</td></tr></tfoot></table>`
    : `${autres.length ? `<h3 class="bon-section">Produits</h3><table>${tete}<tbody>${autres.map((l) => rang(l, false)).join("")}</tbody>
        <tfoot><tr><td colspan="5">Sous-total HT</td><td class="num">${euros(montant(autres))}</td></tr></tfoot></table>` : ""}
      <h3 class="bon-section bon-stups">Stupéfiants et assimilés${autres.length ? " — à part" : ""}</h3>
      <table class="bon-stups">${tete}<tbody>${stups.map((l) => rang(l, true)).join("")}</tbody>
        <tfoot><tr><td colspan="5">${autres.length ? "Sous-total HT" : "Total HT"}</td><td class="num">${euros(montant(stups))}</td></tr>
        ${autres.length ? `<tr class="bon-total"><td colspan="5">Total HT de la commande</td><td class="num">${euros(total)}</td></tr>` : ""}</tfoot></table>
      <div class="bon-signature"><span>${pluriel(stups.length, "ligne")} de stupéfiants · Date, nom et signature du pharmacien :</span></div>`;
  return `<article class="bon">
      <header><div><strong>${esc(e.raison_sociale)}</strong><br>${adresse(e)}${e.siret ? `<br>SIRET ${esc(e.siret)}` : ""}</div>
        <div class="bon-titre"><h2>Bon de commande</h2>${codeHtml(c.code)}${c.statut === "brouillon" ? " (en préparation)" : c.statut === "annulee" ? " (annulée)" : ""}<br>${dateFr(c.validee_le)}</div></header>
      <div class="bon-parties"><div><span>Fournisseur</span><strong>${esc(f.raison_sociale)}</strong><br>${adresse(f)}${f.telephone ? `<br>Tél. ${esc(f.telephone)}` : ""}${f.email ? `<br>${esc(f.email)}` : ""}</div>
        <div><span>À livrer à</span><strong>${esc(decouper(c.livraison)[1])}</strong><br>${esc(nomEtablissement(la))}<br>${adresse(la)}
          ${pourAutreMagasin(c) ? `<p class="bon-destination">Destination : <strong>${esc(decouper(c.magasin)[1])}</strong>, ${esc(nomEtablissement(e))}</p>` : ""}
          ${c.livraison_prevue ? `<br>Livraison souhaitée le ${dateFr(c.livraison_prevue)}` : ""}</div></div>
      ${tableaux}
      ${c.observations ? `<p>${esc(c.observations).replace(/\n/g, "<br>")}</p>` : ""}
    </article>`;
}

/** Nombre entier en toutes lettres (« trois cent vingt »), pour les quantités de stupéfiants ; vide si non entier. */
function nombreEnLettres(n) {
  if (!Number.isInteger(n) || n < 0 || n >= 1e6) return "";
  const u = ["zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize"];
  const d = ["", "", "vingt", "trente", "quarante", "cinquante", "soixante", "soixante", "quatre-vingt", "quatre-vingt"];
  const moinsDeCent = (x) => {
    if (x <= 16) return u[x];
    if (x < 20) return `dix-${u[x - 10]}`;
    const dz = Math.floor(x / 10), un = x % 10, reste = dz === 7 || dz === 9 ? 10 + un : un;
    if (!reste) return dz === 8 ? "quatre-vingts" : d[dz];
    return `${d[dz]}${reste === 1 && dz !== 8 ? " et " : "-"}${moinsDeCent(reste)}`;
  };
  const moinsDeMille = (x) => {
    const c = Math.floor(x / 100), r = x % 100;
    const cents = c === 0 ? "" : c === 1 ? "cent" : `${u[c]} cent${r ? "" : "s"}`;
    return [cents, r || !c ? moinsDeCent(r) : ""].filter(Boolean).join(" ");
  };
  if (n < 1000) return moinsDeMille(n);
  const m = Math.floor(n / 1000), r = n % 1000;
  return [m === 1 ? "mille" : `${moinsDeMille(m).replace(/s$/, "")} mille`, r ? moinsDeMille(r) : ""].filter(Boolean).join(" ");
}

/** #bon_commande/CDE… : le bon d'une commande ; #bon_commande/CDE…,CDE… : ceux de plusieurs commandes (passées
 *  ensemble chez plusieurs fournisseurs), un par page. */
async function pageBonCommande() {
  const codes = codeAdresse().split(",").map((x) => x.trim()).filter(Boolean);
  const ks = (await Promise.all(codes.map((c) => api(`/api/e/commande/${encodeURIComponent(c)}`).catch(() => null)))).filter(Boolean);
  if (!ks.length) { $("#page").innerHTML = `<p class="message erreur">Commande introuvable : ${esc(codes.join(", "))}</p>`; return; }
  poserAdresse(`#bon_commande/${ks.map((k) => encodeURIComponent(k.code)).join(",")}`);
  const commandes = await Promise.all(ks.map((k) => api(`/api/commandes/${k.id}`)));
  const [retour, titre] = ks.length === 1
    ? [`<a class="bouton" href="#commande/${ks[0].id}">Retour à la commande</a>`, `Bon de commande ${codeHtml(ks[0].code)}`]
    : [`<a class="bouton" href="#commande?etape=Commander">Commandes</a>`, `Bons de commande ${ks.map((k) => codeHtml(k.code)).join(" ")} <span class="compte">${pluriel(ks.length, "bon")}, un par page</span>`];
  const aEnvoyer = commandes.filter(commandeAEnvoyer);
  $("#page").innerHTML = `
    <div class="tete-liste sans-impression"><h1>${titre}</h1><span class="espace"></span>${retour}
      ${aEnvoyer.length ? `<button type="button" id="bon-envoye" title="Le bon est parti chez le fournisseur (courriel, fax, portail…)">${aEnvoyer.length > 1 ? `Marquer les ${aEnvoyer.length} envoyées` : "Marquer envoyée"}</button>` : ""}
      <button type="button" class="principal" id="bon-imprimer">Imprimer ou PDF</button></div>
    <div id="message" class="sans-impression"></div>
    ${commandes.length ? commandes.map(bonCommandeHtml).join("") : `<p class="vide">Aucune commande validée.</p>`}`;
  $("#bon-imprimer").addEventListener("click", () => window.print());
  const bouton = $("#bon-envoye");
  if (bouton) bouton.addEventListener("click", async () => {
    try {
      for (const c of aEnvoyer) await api(`/api/commandes/${c.id}/envoyer`, { method: "POST", body: "{}" });
      etat.nav.cle = null;
      bouton.hidden = true;
      message(`${aEnvoyer.length > 1 ? `${aEnvoyer.length} commandes marquées envoyées` : `${aEnvoyer[0].code} marquée envoyée`} : attendue${aEnvoyer.length > 1 ? "s" : ""} en livraison.`, "ok");
    } catch (err) { message(err.message, "erreur"); }
  });
}
