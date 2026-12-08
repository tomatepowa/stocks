// Achats : préparer des commandes (#achats), fiche d'une commande (lignes et actions), achat groupé (#achat/ACH…)
// et bons imprimables (#bon_commande/CDE… ou ACH…). On remplit un seul panier ; il donne une commande par fournisseur,
// et plusieurs commandes passées d'un coup forment un achat groupé.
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

/** Réglage : une commande validée attend d'être envoyée au fournisseur (sinon validée vaut envoyée). */
const suivreEnvoi = () => parametre("commande_suivre_envoi", "oui") === "oui";

// ------------------------------------------------------------------ Préparer des commandes

/** Panier : article → { nombre, offre (fournisseur retenu), article, auto (quantité proposée, pas encore touchée) }.
 *  Prix saisis à la main : « article/fournisseur » → prix du conditionnement. */
async function pageAchats() {
  etat.modifie = false;
  const requete = new URLSearchParams(etat.hash.split("?")[1] || "");
  const a = (etat.achats ??= { magasin: "", etab: "", panier: new Map(), prix: new Map() });
  Object.assign(a, { fournisseur: requete.get("fournisseur_id") || "", vue: "besoins", q: requete.get("q") || "", commande: null, copie: null });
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
    const possibles = await api("/api/e/magasin?_livrable=oui&actif=true");
    const voulu = (a.copie && a.copie.magasin_id) || requete.get("magasin_id") || (etat.lieu || {}).id;
    a.etab = a.copie && String(a.copie.magasin_id) === String(voulu) ? a.copie.etablissement_id : "";
    a.magasin = (possibles.find((m) => String(m.id) === String(voulu)) || possibles[0] || { id: "" }).id;
  }
  const fixe = a.commande;
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>${fixe ? `Compléter la commande ${codeHtml(fixe.code)}` : "Préparer des commandes"}</h1>
      <span class="compte">${fixe ? `${esc(fixe.fournisseur.raison_sociale)} · ${avecCodes(fixe.magasin)}`
        : a.copie ? `Mêmes articles que ${codeHtml(a.copie.code)}, au tarif du jour : relisez les quantités` : "Un panier, une commande par fournisseur"}</span>
      <span class="espace"></span>${fixe ? `<a class="bouton" href="#commande/${fixe.id}">Retour à la commande</a>` : `<a class="bouton" href="#commande">Commandes en cours</a>`}</div>
    <div class="ligne-champs ac-tete">
      ${fixe ? "" : `<div class="filtre"><span>Livrer à</span>${await comboHtml("ac-magasin", "magasin", a.magasin, { placeholder: "Pharmacie, économat…" })}</div>
      <label class="filtre" id="ac-etab-zone" hidden><span title="À qui appartiendra la marchandise">Pour l'établissement</span><select id="ac-etab"></select></label>
      <div class="filtre"><span>Fournisseur</span>${await comboHtml("ac-fournisseur", "fournisseur", a.fournisseur, { placeholder: "Tous les fournisseurs" })}</div>`}
      <div class="filtre ac-vue"><span>Articles</span><div class="segments"><button type="button" data-vue="besoins">À commander</button><button type="button" data-vue="catalogue">Tout le catalogue</button></div></div>
      <button type="button" id="ac-charger" title="Tous ses articles, avec la quantité à commander d'après les seuils de stock" hidden>Charger tous ses articles</button>
      <label class="filtre"><span>Rechercher</span><input type="search" id="ac-q" value="${esc(a.q)}" placeholder="Nom, code, CIP, référence…" autocomplete="off"></label>
    </div>
    <div id="message"></div>
    <div id="ac-liste"></div>
    <div class="ac-panier" id="ac-panier" hidden></div>`;
  const recharger = () => chargerAchats();
  let ouvrir = false;  // magasin de livraison à choisir parmi ceux du fournisseur
  if (!fixe) {
    // En tête : les magasins où le fournisseur choisi a des articles, sinon ceux du lieu de travail.
    activerCombo($(".combo[data-col=ac-magasin]"), () => ({ actif: "true", _livrable: "oui",
      ...(a.fournisseur ? { _d_abord_fournisseur: a.fournisseur } : etat.lieu ? { _d_abord: [...etat.lieu.magasins].join(",") } : {}) }), async (id) => {
      if (!id) return;
      a.magasin = id; a.etab = ""; viderPanier(); message("");
      await choisirEtablissementAchats();
      recharger();
    }, { enTete: () => (a.fournisseur ? "Magasins où ce fournisseur a des articles" : etat.lieu ? `Magasins de ${etat.lieu.nom}` : "") });
    // Fournisseurs ayant un prix pour les articles affichés : en tête de la liste.
    activerCombo($(".combo[data-col=ac-fournisseur]"), () => ({ actif: "true",
      _d_abord: [...new Set((a.lignes || []).flatMap((l) => l.offres.map((o) => o.fournisseur_id)))].join(",") }),
      async (id) => { a.fournisseur = id; const ouvrir = await magasinDuFournisseur(); await recharger(); if (ouvrir) ouvrirMagasins(); }, { enTete: "Fournisseurs des articles affichés" });
    $("#ac-etab").addEventListener("change", (ev) => { a.etab = ev.target.value; viderPanier(); recharger(); });
    ouvrir = !a.copie && !requete.get("magasin_id") && await magasinDuFournisseur();
    await choisirEtablissementAchats();
  }
  for (const b of $$("[data-vue]")) b.addEventListener("click", () => { a.vue = b.dataset.vue; recharger(); });
  $("#ac-charger").addEventListener("click", () => { a.vue = "catalogue"; a.q = $("#ac-q").value = ""; chargerAchats(true); });
  let minuterie;
  $("#ac-q").addEventListener("input", (ev) => { clearTimeout(minuterie); minuterie = setTimeout(() => { a.q = ev.target.value.trim(); recharger(); }, 250); });
  await recharger();
  if (ouvrir) ouvrirMagasins();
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
  const concernes = (await api(`/api/e/magasin?_livrable=oui&actif=true&_d_abord_fournisseur=${a.fournisseur}&limit=30`)).filter((m) => m._d_abord);
  if (!concernes.length || concernes.some((m) => String(m.id) === String(a.magasin))) return;
  // Par ordre de préférence : un magasin du lieu de travail, de son établissement, ou le seul concerné.
  const l = etat.lieu, lieu = l ? concernes.filter((m) => l.magasins.has(Number(m.id))) : [];
  const site = l ? concernes.filter((m) => String(m.etablissement_id) === String(l.etablissement_id)) : [];
  const meilleurs = [lieu, site, concernes].find((x) => x.length), m = meilleurs.length === 1 ? meilleurs[0] : null;
  const combo = $(".combo[data-col=ac-magasin]");
  if (!m) {
    message(`${concernes.length} magasins reçoivent des articles de ce fournisseur : choisissez où livrer.`, "attention");
    return true;
  }
  a.magasin = m.id; a.etab = ""; viderPanier();
  $("input[type=hidden]", combo).value = m.id;
  const texte = $(".combo-texte", combo);
  texte.value = m._etiquette;
  texte.dispatchEvent(new Event("rempli"));
  await choisirEtablissementAchats();
  message(`Livraison à ${m._etiquette}, le magasin où ce fournisseur a des articles`
    + (l && !lieu.length ? ` (hors de ${l.nom}).` : "."), "ok");
}

/** Ouvre la liste « Livrer à » (le focus la déroule). */
const ouvrirMagasins = () => $(".combo[data-col=ac-magasin] .combo-texte").focus();

function viderPanier() {
  etat.achats.panier.clear();
  etat.achats.prix.clear();
}

/** `proposer` : quantités d'après les seuils, même dans le catalogue (« Charger tous ses articles »). */
async function chargerAchats(proposer = false) {
  const a = etat.achats, zone = $("#ac-liste");
  noterReglages("achats", { ...(a.commande ? { commande: a.commande.id } : { magasin_id: a.magasin, fournisseur_id: a.fournisseur }), vue: a.vue, q: a.q },
    { commande: "", magasin_id: (etat.lieu || {}).id || "", fournisseur_id: "", vue: a.commande || a.fournisseur ? "catalogue" : "besoins", q: "" });
  $("#ac-charger").hidden = !a.fournisseur;
  for (const b of $$("[data-vue]")) b.classList.toggle("actif", b.dataset.vue === a.vue);
  if (!a.magasin) { zone.innerHTML = `<p class="vide">Aucun magasin ne reçoit de fournisseurs.</p>`; return; }
  const p = new URLSearchParams({ magasin_id: a.magasin, etablissement_id: a.etab });
  if (a.fournisseur) p.set("fournisseur_id", a.fournisseur);
  if (a.q) p.set("q", a.q);
  // Ce qui est déjà au panier reste affiché, même hors besoin ou chez un autre fournisseur.
  if (a.panier.size) p.set("panier", [...a.panier.keys()].join(","));
  // Une recherche porte sur tout le catalogue : on cherche un article précis.
  if (a.vue === "catalogue" || a.q) p.set("catalogue", "oui");
  const demande = (a.demande = p.toString());
  let r;
  try { r = await api(`/api/achats?${p}`); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (a.demande !== demande || !zone.isConnected) return;  // une recherche plus récente est partie
  // Proposition restée telle quelle chez un autre fournisseur que celui qu'on vient de choisir : retirée.
  if (a.fournisseur) for (const [id, x] of a.panier) if (x.auto && String(x.offre.fournisseur_id) !== String(a.fournisseur)) a.panier.delete(id);
  for (const l of r.lignes) {
    l.offre = l.offres.find((o) => String(o.fournisseur_id) === String(a.fournisseur)) || l.offres[0] || null;
    const x = a.panier.get(l.id);
    if (x && x.copie) {
      // Ligne reprise d'une commande : même fournisseur et même conditionnement si possible, sinon la même quantité en unités de stock.
      const c = x.copie, f = String(a.copie.fournisseur_id);
      const offre = l.offres.find((o) => String(o.fournisseur_id) === f && o.conditionnement_id === c.conditionnement_id) || l.offres.find((o) => String(o.fournisseur_id) === f) || l.offre;
      if (!offre) { a.panier.delete(l.id); continue; }
      l.offre = offre;
      a.panier.set(l.id, { article: l, offre, auto: false,
        nombre: offre.conditionnement_id === c.conditionnement_id ? Number(c.nombre) : Math.ceil(Number(c.quantite) / Number(offre.contenance) - 1e-9) });
      continue;
    }
    if (x) { l.offre = l.offres.find((o) => o.fournisseur_id === x.offre.fournisseur_id) || l.offre; continue; }
    if ((proposer || (a.vue === "besoins" && !a.q)) && l.offre && Number(l.besoin) > 0 && vaAvecCommande(l)) a.panier.set(l.id, { article: l, offre: l.offre, nombre: nombrePropose(l), auto: true });
  }
  a.lignes = r.lignes;
  // Articles de la commande copiée qu'on ne peut plus commander ici (inactifs, plus de fournisseur…) : signalés, pas repris.
  const perdus = [...a.panier].filter(([, x]) => x.copie).map(([, x]) => x.copie);
  for (const l of perdus) a.panier.delete(l.article_id);
  if (!r.lignes.length) {
    zone.innerHTML = `<p class="vide">${a.q ? "Aucun article pour cette recherche." : a.vue === "besoins"
      ? "Rien à commander : aucun article sous son point de commande. « Tout le catalogue » montre les autres."
      : `Aucun article chez ce fournisseur pour cet établissement. <a href="#tarifs?fournisseur_id=${a.fournisseur}">Saisir ses tarifs</a>`}</p>`;
    dessinerPanier();
    return;
  }
  const aCommander = r.lignes.filter((l) => a.panier.has(l.id)).length;
  zone.innerHTML = `${perdus.length ? `<p class="message erreur">Non repris de ${codeHtml(a.copie.code)} (plus commandable ici) : ${perdus.map((l) => `${codeHtml(l.code)} ${esc(l.designation)}`).join(", ")}</p>` : ""}${proposer ? `<p class="discret ac-bilan">${pluriel(r.total, "article")} chez ce fournisseur, ${aCommander
      ? `${nf.format(aCommander)} avec une quantité proposée d'après les seuils` : "aucun sous son seuil de commande"}.</p>` : ""}<div class="tableau principal"><table class="ac-lignes"><thead><tr><th>Article</th><th>Stock</th><th>${choixDuree()}</th><th>Fournisseur et conditionnement</th>
      <th class="num">Commander</th><th class="num">Prix HT</th><th class="num">Montant HT</th></tr></thead><tbody>${r.lignes.map(ligneAchat).join("")}</tbody></table></div>
    ${r.total > r.lignes.length ? `<p class="discret">${nf.format(r.lignes.length)} articles affichés sur ${nf.format(r.total)} : précisez la recherche.</p>` : ""}`;
  for (const tr of $$("tbody tr", zone)) {
    const l = r.lignes.find((x) => String(x.id) === tr.dataset.id);
    const entree = $(".ac-qte", tr), prix = $(".ac-prix", tr), choix = $("select", tr);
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
    if (choix) choix.addEventListener("change", () => {
      const x = a.panier.get(l.id);
      l.offre = l.offres.find((o) => String(o.fournisseur_id) === choix.value);
      if (x && x.auto) entree.value = nombrePropose(l);
      $(".ac-cond", tr).innerHTML = conditionnementAchat(l);
      prix.value = prixSaisie(prixAchat(l.id, l.offre), l.offre.contenance);
      retenir(!!(x && x.auto));
    });
  }
  dessinerPanier();
}

/** Besoin arrondi au conditionnement supérieur. */
const nombrePropose = (l) => Math.ceil(Number(l.besoin) / Number(l.offre.contenance) - 1e-9);

/** Une commande en préparation garde son genre : stupéfiants à part du reste, si c'est le réglage. */
function vaAvecCommande(l) {
  const c = etat.achats.commande;
  return !c || parametre("commande_stupefiants_a_part", "oui") !== "oui" || l.stupefiant === !!(c.lignes[0] && c.lignes[0].stupefiant);
}

// Prix d'un conditionnement : tarif du fournisseur, ou celui saisi à la main.
const clePrix = (article, o) => `${article}/${o.fournisseur_id}`;
const tarifAchat = (o) => (o.prix === null ? null : +(Number(o.prix) * Number(o.contenance)).toFixed(4));
const prixAchat = (article, o) => etat.achats.prix.get(clePrix(article, o)) ?? tarifAchat(o);
const montantAchat = (x) => x.nombre * (prixAchat(x.article.id, x.offre) || 0);

function conditionnementAchat(l) {
  const o = l.offre;
  return `${esc(o.conditionnement || l.unite)}${o.reference ? ` · réf. ${esc(o.reference)}` : ""}`;
}

/** Options du choix du fournisseur : chacun avec son prix, ramené à l'unité de stock pour les comparer. */
function choixFournisseurAchat(l, offres) {
  const connus = offres.filter((o) => o.prix !== null).map((o) => Number(o.prix)), mini = Math.min(...connus), differents = new Set(connus).size > 1;
  return offres.map((o) => `<option value="${o.fournisseur_id}" ${o === l.offre ? "selected" : ""}>${o.prix === null
    ? "prix inconnu" : `${prixFin(o.prix)} / ${esc(l.unite)}${differents && Number(o.prix) === mini ? " ✓" : ""}`} · ${esc(o.fournisseur)}</option>`).join("");
}

function ligneAchat(l) {
  const a = etat.achats, x = a.panier.get(l.id);
  const seuils = [l.point !== null ? `commander à ${nf.format(Number(l.point))}` : l.mini !== null ? `mini ${nf.format(Number(l.mini))}` : "",
    l.maxi !== null ? `maxi ${nf.format(Number(l.maxi))}` : "", Number(l.sorties) ? `${nf.format(Number(l.sorties))} sortis en 30 j` : ""].filter(Boolean).join(" · ");
  const deja = a.commande && a.commande.lignes.find((c) => c.article_id === l.id);
  const offres = a.commande ? l.offres.filter((o) => o.fournisseur_id === a.commande.fournisseur_id) : l.offres;
  return `<tr data-id="${l.id}">
    <td><a href="#article/${l.id}" target="_blank" title="Ouvrir la fiche dans un autre onglet">${esc(l.designation)}</a>
      ${l.stupefiant ? `<span class="badge petit alerte">stup.</span>` : ""}<br><span class="discret">${codeHtml(l.code)}${deja ? ` · déjà ${nf.format(Number(deja.nombre))} dans la commande` : ""}</span></td>
    <td><b class="${Number(l.besoin) > 0 ? "ac-bas" : ""}">${nf.format(Number(l.stock))}</b> ${esc(l.unite)}${Number(l.en_commande) ? ` <span class="badge petit">+ ${nf.format(Number(l.en_commande))} en commande</span>` : ""}
      ${seuils ? `<br><span class="discret">${seuils}</span>` : ""}</td>
    <td>${minigraphe({ article_id: l.id, lieu_id: a.magasin }, l.designation, l.unite)}</td>
    ${l.offre ? `<td>${offres.length > 1 ? `<select title="Fournisseurs et leurs prix">${choixFournisseurAchat(l, offres)}</select>` : esc(l.offre.fournisseur)}
      <div class="discret ac-cond">${conditionnementAchat(l)}</div></td>
    <td class="num"><input type="text" class="ac-qte" inputmode="decimal" value="${x ? String(x.nombre).replace(".", ",") : ""}" aria-label="Quantité à commander de ${esc(l.designation)}"><div class="soit">${unitesAchat(x)}</div></td>
    <td class="num"><input type="text" class="ac-prix" inputmode="decimal" value="${prixSaisie(prixAchat(l.id, l.offre), l.offre.contenance)}" placeholder="inconnu" aria-label="Prix HT de ${esc(l.designation)}">
      <div class="ac-ecart">${ecartAchat(l)}</div></td>
    <td class="num ac-montant">${x ? euros(montantAchat(x)) : ""}</td>`
    : `<td colspan="4"><span class="discret">Aucun fournisseur.</span> <a href="#article/${l.id}?section=fournisseurs-et-prix">Ajouter un prix</a></td>`}</tr>`;
}

function ecartAchat(l) {
  const o = l.offre, ecart = ecartPrix(prixAchat(l.id, o), tarifAchat(o), o.contenance, `Tarif ${esc(o.fournisseur)}`);
  return ecart && `${ecart}<div class="discret">cette commande seulement</div>`;
}

/** Quantité du panier en unités de stock. */
const unitesAchat = (x) => (x ? `= ${esc(enUnites(x.nombre * x.offre.contenance, x.article.unite))}` : "");

function majMontantAchat(tr, l) {
  const x = etat.achats.panier.get(l.id);
  $(".soit", tr).innerHTML = unitesAchat(x);
  $(".ac-montant", tr).textContent = x ? euros(montantAchat(x)) : "";
  $(".ac-ecart", tr).innerHTML = ecartAchat(l);
}

/** Panier regroupé par fournisseur : fournisseur → { o (offre), lignes, total, articles (désignations) }. */
function panierParFournisseur() {
  const parFour = new Map();
  for (const x of etat.achats.panier.values()) {
    const f = parFour.get(x.offre.fournisseur_id) || { o: x.offre, lignes: 0, total: 0, articles: [], stup: 0 };
    f.lignes++; f.total += montantAchat(x); f.articles.push(x.article.designation); f.stup += x.article.stupefiant ? 1 : 0;
    parFour.set(x.offre.fournisseur_id, f);
  }
  return parFour;
}

/** Minimum de commande ou franco de port pas atteint. */
const alerteFranco = (f) => (Number(f.o.minimum) > f.total ? `minimum ${euros(f.o.minimum)}` : Number(f.o.franco) > f.total ? `franco à ${euros(f.o.franco)}` : "");

/** Relecture avant de commander chez plusieurs fournisseurs d'un coup : vrai si on confirme. */
function relireCommandes(parFour) {
  const fours = [...parFour.values()].sort((x, y) => x.o.fournisseur.localeCompare(y.o.fournisseur));
  const total = fours.reduce((n, f) => n + f.total, 0);
  // Stupéfiants commandés à part (réglage) : deux commandes chez un même fournisseur.
  const aPart = parametre("commande_stupefiants_a_part", "oui") === "oui";
  const n = fours.reduce((k, f) => k + (aPart && f.stup && f.stup < f.lignes ? 2 : 1), 0);
  const articles = (f) => `${f.articles.slice(0, 3).map(esc).join(", ")}${f.articles.length > 3 ? ` <span class="discret">et ${f.articles.length - 3} de plus</span>` : ""}`;
  return recapituler({
    titre: `Commander chez ${fours.length} fournisseurs ?`,
    colonnes: ["Fournisseur", "Articles", "Conditions", "Lignes"], compte: "fournisseur",
    entete: [["Livrer à", avecCodes(texteCombo("ac-magasin"))]],
    lignes: fours.map((f) => ({ article: `<b>${esc(f.o.fournisseur)}</b>`, lot: articles(f),
      lieu: f.o.franco ? `franco ${euros(f.o.franco)}` : f.o.minimum ? `minimum ${euros(f.o.minimum)}` : "",
      quantite: nf.format(f.lignes), montant: euros(f.total),
      alerte: alerteFranco(f) && `${alerteFranco(f)} non atteint : frais de port ou refus possibles` })),
    total: `${euros(total)} HT`,
    notes: [`${n} commandes validées${n > fours.length ? " (stupéfiants à part)" : ""} : prix et quantités figés.`, suivreEnvoi() ? "Leurs bons seront ensuite à envoyer, rassemblés dans un achat groupé." : "Rassemblées dans un achat groupé."],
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
  zone.innerHTML = `<div class="ac-fours">${[...parFour.values()].sort((x, y) => x.o.fournisseur.localeCompare(y.o.fournisseur)).map((f) => `<span class="ac-four">
      <b>${esc(f.o.fournisseur)}</b> ${pluriel(f.lignes, "ligne")}, ${euros(f.total)}${alerteFranco(f) ? ` <span class="badge petit attention">${alerteFranco(f)}</span>` : ""}</span>`).join("")}</div>
    <div class="ac-valider"><strong>${euros(total)} HT</strong>
      ${a.commande ? `<button type="button" class="principal" data-creer="non">Ajouter à la commande</button>`
        : `<button type="button" data-creer="non" title="À relire ou à compléter plus tard">Garder en préparation</button>
           <button type="button" class="principal" data-creer="oui">${parFour.size > 1 ? `Commander chez ${parFour.size} fournisseurs` : "Commander"}</button>`}</div>
    <div id="ac-message"></div>`;
  for (const b of $$("[data-creer]", zone)) b.addEventListener("click", () => creerCommandes(b.dataset.creer === "oui"));
}

async function creerCommandes(valider) {
  const a = etat.achats;
  if (valider && !(await confirmerPrix([...a.panier.values()].map((x) => ({ nom: x.article.designation, prix: prixAchat(x.article.id, x.offre), connu: tarifAchat(x.offre) })), "Commander à ces prix ?", "Commander"))) return;
  if (valider && !a.commande) {
    const parFour = panierParFournisseur();
    if (parFour.size > 1 && !(await relireCommandes(parFour))) return;
  }
  for (const b of $$("#ac-panier button")) b.disabled = true;
  const corps = {
    magasin_id: Number(a.magasin), etablissement_id: Number(a.etab), commande_id: a.commande ? a.commande.id : null, valider,
    lignes: [...a.panier].map(([id, x]) => {
      const p = a.prix.get(clePrix(id, x.offre));
      return { article_id: id, fournisseur_id: x.offre.fournisseur_id, conditionnement_id: x.offre.conditionnement_id, nombre: x.nombre,
        prix_unitaire: p === undefined ? null : +(p / Number(x.offre.contenance)).toFixed(4) };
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
  // Plusieurs commandes : leur achat groupé les rassemble (bons à envoyer, avancement), même après être passé ailleurs.
  location.hash = faites[0].achat ? `#achat/${faites[0].achat}` : `#commande/${faites[0].id}`;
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

/** Lignes et actions de la commande, en tête de sa fiche. */
async function dessinerCommande(id) {
  const zone = $("#bloc-commande");
  const [c, fil] = await Promise.all([api(`/api/commandes/${id}`), filDocuments("commande", Number(id))]);
  if (!zone || !zone.isConnected) return;
  const prepa = c.statut === "brouillon", attendue = commandeAttendue(c);
  const bouton = (a, classe = "") => `<button type="button" class="${classe}" data-action="${a}">${ACTIONS_COMMANDE[a][0]}</button>`;
  const recu = c.receptions.length > 0;
  const total = c.lignes.reduce((n, l) => n + l.quantite * l.prix_unitaire, 0);
  const unites = (l, q) => nf.format(+(Number(q) / Number(l.contenance)).toFixed(2));
  const soit = (l, q) => `<div class="soit">= ${esc(enUnites(q, l.unite))}</div>`;
  const prixCond = (l, p) => (p === null ? null : +(Number(p) * Number(l.contenance)).toFixed(4));
  const ecart = (l, p, connu, quoi) => ecartPrix(prixCond(l, p), prixCond(l, connu), l.contenance, quoi);
  const ecartRecu = (l) => ecart(l, l.valeur_recue, l.prix_unitaire, "Commandé à");
  marquerClos(zone, ["terminee", "annulee"].includes(c.statut));
  zone.innerHTML = `${friseCommande(c)}${fil}<div class="prix-connus-tete cd-tete">
      <strong>${pluriel(c.lignes.length, "article")} · ${euros(total)} HT</strong><span class="espace"></span>
      ${prepa ? `<a class="bouton${c.lignes.length ? "" : " principal"}" href="#achats?commande=${c.id}">＋ Ajouter des articles</a>${c.lignes.length ? bouton("valider", "principal") : ""}` : ""}
      ${attendue && !recu ? bouton("annuler", "discret") + bouton("reprendre", "discret") : ""}
      ${c.statut === "validee" && c.envoyee_le && suivreEnvoi() && !recu ? bouton("pas_envoyee", "discret") : ""}
      ${attendue && recu ? `<button type="button" id="cd-solder">Ne plus attendre le reste</button>` : ""}
      ${recu ? `<a class="bouton" href="#preparer?type=retour_fournisseur&amp;commande=${c.code}" title="Reprend tout ce qui a été reçu et se trouve encore en stock">Renvoyer au fournisseur</a>` : ""}
      ${prepa || c.statut === "annulee" ? "" : `<a class="bouton" href="#bon_commande/${c.code}">Bon de commande</a>`}
      ${commandeAEnvoyer(c) ? bouton("envoyer", "principal") : ""}
      ${c.lignes.length ? `<a class="bouton" href="#achats?copie=${c.code}" title="Nouvelle commande avec les mêmes articles et quantités, à modifier avant de commander">Commander la même chose</a>` : ""}
      ${attendue ? `<a class="bouton${commandeAEnvoyer(c) ? "" : " principal"}" href="#receptionner/${c.code}">${recu ? "Réceptionner le reste" : "Réceptionner"}</a>` : ""}</div>
    ${c.lignes.length ? `<table class="cd-lignes"><thead><tr><th>Article</th><th>Conditionnement</th><th class="num">Commandé</th>${prepa ? "" : `<th class="num">Reçu</th><th class="num">Reste</th>`}
      <th class="num">Prix HT</th><th class="num">Montant HT</th>${prepa ? "<th></th>" : ""}</tr></thead><tbody>${c.lignes.map((l) => `<tr data-ligne="${l.id}">
      <td><a href="#article/${l.article_id}">${codeHtml(l.code)} ${esc(l.designation)}</a>${l.reference ? ` <span class="discret">réf. ${esc(l.reference)}</span>` : ""}</td>
      <td>${esc(l.conditionnement || l.unite)}</td>
      <td class="num">${prepa ? `<input type="text" inputmode="decimal" class="cd-qte" value="${unites(l, l.quantite)}" aria-label="Quantité">` : unites(l, l.quantite)}${soit(l, l.quantite)}</td>
      ${prepa ? "" : `<td class="num">${Number(l.recu) ? `${unites(l, l.recu)}${soit(l, l.recu)}` : ""}${Number(l.renvoye_sans)
          ? `<div class="ac-bas" title="Renvoyé au fournisseur sans attendre de remplacement (avoir) : la commande le compte comme reçu, mais il n'est plus en stock">dont avoir : ${esc(enUnites(l.renvoye_sans, l.unite))}</div>` : ""}</td>
        <td class="num">${l.soldee && Number(l.recu) < Number(l.quantite) ? `<span class="badge petit gris">n'arrivera pas</span><br><button type="button" class="petit" data-solder="non">Attendre de nouveau</button>`
          : Number(l.reste) ? `<b class="ac-bas">${unites(l, l.reste)}</b>${soit(l, l.reste)}${attendue ? `<button type="button" class="petit" data-solder="oui" title="Cet article n'arrivera pas">Ne plus attendre</button>` : ""}` : "✓"}</td>`}
      <td class="num">${prepa ? `<input type="text" inputmode="decimal" class="cd-prix" value="${prixSaisie(prixCond(l, l.prix_unitaire), l.contenance)}" aria-label="Prix HT"><div>${ecart(l, l.prix_unitaire, l.tarif)}</div>`
        : `${l.prix_unitaire === null ? "" : euros(l.prix_unitaire * l.contenance)}${ecartRecu(l) ? `<br><span class="discret" title="Prix constaté à la réception">reçu à ${euros(l.valeur_recue * l.contenance)}</span> ${ecartRecu(l)}` : ""}`}</td>
      <td class="num">${euros(l.quantite * l.prix_unitaire)}</td>
      ${prepa ? `<td><button type="button" class="discret icone" title="Retirer de la commande">✕</button></td>` : ""}</tr>`).join("")}</tbody></table>`
    : `<p class="vide">Commande vide.</p>`}<div id="cd-message"></div>`;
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
        $(".soit", tr).textContent = n ? `= ${enUnites(n * l.contenance, l.unite)}` : "";
      });
      entree.addEventListener("change", () => faire(async () => {
        await api(url, { method: "PUT", body: JSON.stringify({ nombre: entree.value.replace(/\s/g, "").replace(",", ".") }) });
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
      $("button.icone", tr).addEventListener("click", () => faire(async () => { await api(url, { method: "DELETE" }); await dessinerCommande(id); }));
    }
  }
}

// ------------------------------------------------------------------ Achat groupé

/** Fiche d'un achat groupé : ses commandes, une par fournisseur, leur avancement, leurs bons à envoyer. */
async function dessinerAchat(id) {
  const zone = $("#bloc-achat");
  const a = await api(`/api/achat/${id}`);
  if (!zone || !zone.isConnected) return;
  const actives = a.commandes.filter((c) => c.statut !== "annulee");
  const prepa = actives.filter((c) => c.statut === "brouillon"), aEnvoyer = actives.filter(commandeAEnvoyer);
  const imprimables = actives.filter((c) => c.statut !== "brouillon");
  const total = actives.reduce((n, c) => n + Number(c.montant), 0);
  const compte = (n, mot, classe = "") => (n ? `<span class="badge petit ${classe}">${pluriel(n, mot)}</span>` : "");
  const enLivraison = actives.filter((c) => commandeAttendue(c) && !commandeAEnvoyer(c)).length;
  const franco = (c) => alerteFranco({ o: c, total: Number(c.montant) });
  marquerClos(zone, actives.every((c) => c.statut === "terminee"));
  zone.innerHTML = `<div class="prix-connus-tete cd-tete">
      <strong>${pluriel(actives.length, "commande")} · ${euros(total)} HT</strong>
      ${compte(prepa.length, "en préparation")} ${compte(aEnvoyer.length, "à envoyer", "attention")} ${compte(enLivraison, "en livraison")}
      ${compte(actives.filter((c) => c.statut === "terminee").length, "terminée", "gris")}<span class="espace"></span>
      ${prepa.length ? `<button type="button" id="ach-valider"${aEnvoyer.length ? "" : ` class="principal"`}>Valider ${prepa.length > 1 ? `les ${prepa.length} commandes en préparation` : "la commande en préparation"}</button>` : ""}
      ${imprimables.length ? `<a class="bouton" href="#bon_commande/${a.code}" title="Tous les bons de commande validés, un par page">Imprimer les bons</a>` : ""}
      ${aEnvoyer.length ? `<button type="button" class="principal" id="ach-envoyer">${aEnvoyer.length > 1 ? `Marquer les ${aEnvoyer.length} envoyées` : "Marquer envoyée"}</button>` : ""}</div>
    <table class="cd-lignes"><thead><tr><th>Commande</th><th>Fournisseur</th><th class="num">Lignes</th><th class="num">Montant HT</th><th>Avancement</th><th>Envoi</th></tr></thead><tbody>
    ${a.commandes.map((c) => `<tr${c.statut === "annulee" ? ` class="discret"` : ""}>
      <td><a href="#commande/${c.id}">${codeHtml(c.code)}</a>${c.stupefiants ? ` <span class="badge petit">stupéfiants</span>` : ""}</td>
      <td><a href="#fournisseur/${c.fournisseur_id}">${avecCodes(c.fournisseur)}</a>${c.email || c.telephone ? `<div class="discret">${[c.email, c.telephone].filter(Boolean).map(esc).join(" · ")}</div>` : ""}</td>
      <td class="num">${nf.format(c.lignes)}</td>
      <td class="num">${euros(c.montant)}${c.statut === "brouillon" && franco(c) ? `<div><span class="badge petit attention">${franco(c)}</span></div>` : ""}</td>
      <td class="nowrap"${commandeAttendue(c) && c.livraison_prevue ? ` title="Livraison prévue le ${dateFr(c.livraison_prevue)}"` : ""}>${avancementCommande(c)}</td>
      <td>${["brouillon", "annulee"].includes(c.statut) ? "" : `<a href="#bon_commande/${c.code}">Bon</a> `}${c.envoyee_le ? `<span class="hc-ok">✓</span> ${dateFr(c.envoyee_le)}`
        : commandeAEnvoyer(c) ? `<button type="button" class="petit" data-envoyer="${c.id}">Marquer envoyée</button>` : ""}</td></tr>`).join("")}</tbody></table>
    <div id="ach-message"></div>`;
  const faire = async (f) => {
    try { await f(); } catch (err) { $("#ach-message").innerHTML = `<span class="message erreur">${esc(err.message)}</span>`; return; }
    etat.nav.cle = null;
    await dessinerAchat(id);
  };
  const envoyer = (liste) => faire(async () => { for (const c of liste) await api(`/api/commandes/${c.id}/envoyer`, { method: "POST", body: "{}" }); });
  for (const b of $$("[data-envoyer]", zone)) b.addEventListener("click", () => envoyer(aEnvoyer.filter((c) => String(c.id) === b.dataset.envoyer)));
  $("#ach-envoyer", zone)?.addEventListener("click", () => envoyer(aEnvoyer));
  $("#ach-valider", zone)?.addEventListener("click", async () => {
    const details = await Promise.all(prepa.map((c) => api(`/api/commandes/${c.id}`)));
    const prixCond = (l, p) => (p === null ? null : +(Number(p) * Number(l.contenance)).toFixed(4));
    if (!(await confirmerPrix(details.flatMap((c) => c.lignes.map((l) => ({ nom: `${c.code} · ${l.designation}`, prix: prixCond(l, l.prix_unitaire), connu: prixCond(l, l.tarif) }))),
      "Valider à ces prix ?", "Valider"))) return;
    if (!(await demander(`Valider ${prepa.length > 1 ? `les ${prepa.length} commandes` : "la commande"} en préparation ?\n${prepa.map((c) => `${c.code} · ${decouper(c.fournisseur)[1]} : ${euros(c.montant)}`).join("\n")}\nPrix et quantités seront figés.`, "Valider"))) return;
    await faire(async () => { for (const c of prepa) await api(`/api/commandes/${c.id}/valider`, { method: "POST", body: "{}" }); });
  });
}

// ------------------------------------------------------------------ Bon de commande (imprimer ou PDF)

/** Un bon de commande, prêt à imprimer. */
function bonCommandeHtml(c) {
  const adresse = (x) => [x.adresse, [x.code_postal, x.commune].filter(Boolean).join(" ")].filter(Boolean).map(esc).join("<br>");
  const f = c.fournisseur, e = c.etablissement;
  const total = c.lignes.reduce((n, l) => n + l.quantite * l.prix_unitaire, 0);
  return `<article class="bon">
      <header><div><strong>${esc(e.raison_sociale)}</strong><br>${adresse(e)}${e.siret ? `<br>SIRET ${esc(e.siret)}` : ""}</div>
        <div class="bon-titre"><h2>Bon de commande</h2>${codeHtml(c.code)}${c.statut === "brouillon" ? " (en préparation)" : c.statut === "annulee" ? " (annulée)" : ""}<br>${dateFr(c.validee_le)}</div></header>
      <div class="bon-parties"><div><span>Fournisseur</span><strong>${esc(f.raison_sociale)}</strong><br>${adresse(f)}${f.telephone ? `<br>Tél. ${esc(f.telephone)}` : ""}${f.email ? `<br>${esc(f.email)}` : ""}</div>
        <div><span>À livrer à</span><strong>${esc(decouper(c.magasin)[1])}</strong><br>${esc(e.nom_usuel || e.raison_sociale)}<br>${adresse(e)}
          ${c.livraison_prevue ? `<br>Livraison souhaitée le ${dateFr(c.livraison_prevue)}` : ""}</div></div>
      <table><thead><tr><th>Réf. fournisseur</th><th>Désignation</th><th>Conditionnement</th><th class="num">Quantité</th><th class="num">Prix HT</th><th class="num">Montant HT</th></tr></thead>
        <tbody>${c.lignes.map((l) => `<tr><td>${esc(l.reference || l.cip13 || l.code)}</td><td>${esc(l.designation)}</td><td>${esc(l.conditionnement || l.unite)}</td>
          <td class="num"><b>${nf.format(Number(l.nombre))}</b>${Number(l.contenance) === 1 ? "" : `<div class="soit">= ${esc(enUnites(l.quantite, l.unite))}</div>`}</td><td class="num">${l.prix_unitaire === null ? "" : euros(l.prix_unitaire * l.contenance)}</td>
          <td class="num">${euros(l.quantite * l.prix_unitaire)}</td></tr>`).join("")}</tbody>
        <tfoot><tr><td colspan="5">Total HT</td><td class="num">${euros(total)}</td></tr></tfoot></table>
      ${c.observations ? `<p>${esc(c.observations).replace(/\n/g, "<br>")}</p>` : ""}
    </article>`;
}

/** #bon_commande/CDE… : le bon d'une commande ; #bon_commande/ACH… : ceux d'un achat groupé (validés), un par page. */
async function pageBonCommande() {
  const cle = codeAdresse();
  let commandes, retour, titre;
  const k = await api(`/api/e/commande/${encodeURIComponent(cle)}`).catch(() => null);
  if (k) {
    poserAdresse(`#bon_commande/${encodeURIComponent(k.code)}`);
    commandes = [await api(`/api/commandes/${k.id}`)];
    [retour, titre] = [`<a class="bouton" href="#commande/${k.id}">Retour à la commande</a>`, `Bon de commande ${codeHtml(k.code)}`];
  } else {
    const a = await api(`/api/e/achat/${encodeURIComponent(cle)}`);
    poserAdresse(`#bon_commande/${encodeURIComponent(a.code)}`);
    const groupe = await api(`/api/achat/${a.id}`);
    commandes = await Promise.all(groupe.commandes.filter((c) => !["brouillon", "annulee"].includes(c.statut)).map((c) => api(`/api/commandes/${c.id}`)));
    [retour, titre] = [`<a class="bouton" href="#achat/${a.id}">Retour à l'achat groupé</a>`, `Bons de commande de ${codeHtml(a.code)} <span class="compte">${pluriel(commandes.length, "bon")}, un par page</span>`];
  }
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
