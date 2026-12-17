// Assistants de création d'après les référentiels (#creer) : chercher un produit dans la BDPM, EUDAMED, la LPP ou les
// sources en ligne, relire ce qu'ils en disent (chaque champ avec sa source), créer en une fois l'article, ses produits
// et ses codes-barres. Fournisseurs : sociétés des référentiels et répertoire des entreprises.
// S'ouvre en page (#creer?type=…&q=…, #creer?code=… pour un code scanné) ou par-dessus une saisie (réception).
"use strict";

const ASSISTANTS = {
  medicament: ["Médicament", "Nom, DCI, CIP 7 ou 13, UCD…", "BDPM et UCD : spécialité, présentations, composition, ATC."],
  dispositif: ["DM, DMI", "Nom, fabricant, référence catalogue, IUD-ID, code LPP…", "EUDAMED et LPP : gamme, fabricant, classe, code LPP."],
  economat: ["Économat", "Code EAN scanné ou tapé, puis Entrée", "GUDID, Open Facts : nom, marque, code-barres."],
  fournisseur: ["Fournisseur", "Nom, SIREN ou SIRET", "Sociétés des référentiels et répertoire des entreprises (INSEE)."],
};

/** Champs proposés sur l'article, par assistant : [colonne, libellé]. */
const CHAMPS_MEDICAMENT = [["designation", "Désignation"], ["dci", "DCI"], ["dosage", "Dosage"], ["forme", "Forme"],
  ["voie_administration", "Voie d'administration"], ["code_atc", "Code ATC"]];

const sourceHtml = (s) => (s ? `<small class="as-source" title="Proposé d'après ${esc(s)}">${esc(s.replace(/ \(.*\)$/, ""))}</small>` : "");

/** Natures actives qui conviennent à un assistant (« @medicament », « @dm », « economat »). */
function naturesAssistant(type) {
  return (etat.natures || []).filter((n) => n.actif !== false
    && (type === "medicament" ? n.champs_medicament : type === "dispositif" ? n.champs_dm : n.circuit === "economat"));
}

/** Choix parmi les valeurs d'un champ d'article du schéma (classement, conservation, classe du DM). */
const choixArticle = (col) => (etat.entites.article.champs.find((c) => c.col === col) || {}).extra || [];
const optionsHtml = (liste, valeur, vide) => (vide !== undefined ? `<option value="">${esc(vide)}</option>` : "")
  + liste.map(([k, lib]) => `<option value="${esc(k)}" ${String(k) === String(valeur ?? "") ? "selected" : ""}>${esc(lib)}</option>`).join("");

/** Référentiels proposés pour une nature : ceux que l'établissement du lieu de travail utilise pour elle d'abord. */
async function referentielsPour(nature) {
  const s = etat.assistant;
  s.liens ??= await api("/api/e/etablissement_referentiel?limit=5000").catch(() => []);
  s.referentiels ??= (await api("/api/e/referentiel?actif=true&limit=500")).sort((a, b) => a.code.localeCompare(b.code));
  const pour = s.liens.filter((l) => l.nature === nature);
  const du_lieu = new Set(pour.filter((l) => etat.lieu && l.etablissement_id === etat.lieu.etablissement_id).map((l) => l.referentiel_id));
  const utilises = new Set(pour.map((l) => l.referentiel_id));
  // Les référentiels qui servent ce type de produit (sinon tous), ceux du lieu de travail en tête.
  const l = s.referentiels.filter((r) => !utilises.size || utilises.has(r.id))
    .map((r) => ({ ...r, lieu: du_lieu.has(r.id) })).sort((a, b) => b.lieu - a.lieu);
  return { liste: l, defaut: (l.find((r) => r.lieu) || {}).id || "" };
}

function referentielOptions(r, choisi) {
  return r.liste.map((x) => `<option value="${x.id}" ${String(x.id) === String(choisi) ? "selected" : ""}>${esc(x.code)} – ${esc(x.libelle)}${x.lieu ? ` (${esc(etat.lieu.site)})` : ""}</option>`).join("");
}

/** Liens vers des articles qui existent déjà (doublons possibles), ceux du référentiel choisi en tête et marqués. */
function articlesDejaHtml(l, referentiel, quoi) {
  const tri = [...(l || [])].sort((a, b) => (b.referentiel_id === Number(referentiel)) - (a.referentiel_id === Number(referentiel)));
  if (!tri.length) return "";
  return tri.map((a) => `<a href="#article/${a.id}" class="${a.referentiel_id === Number(referentiel) ? "as-doublon" : ""}" title="${esc(quoi || "")}">${codeHtml(a.code)} ${esc(a.designation)}</a>`).join(" · ");
}

// ------------------------------------------------------------------ Page et fenêtre

async function pageCreer() {
  etat.modifie = false;
  const p = new URLSearchParams(etat.hash.split("?")[1] || "");
  $("#page").innerHTML = `<div id="assistant" class="assistant"></div>`;
  await assistantCreation($("#assistant"), { type: p.get("type"), q: p.get("q"), code: p.get("code"), page: true });
}

/** Assistant par-dessus la page (ex. code inconnu en réception). `surCreation(articles)` : appelé après la création. */
function ouvrirAssistantCreation(options) {
  const voile = document.createElement("div");
  voile.className = "voile";
  voile.innerHTML = `<div class="fenetre assistant-fenetre" role="dialog" aria-modal="true">
    <div class="fenetre-tete"><h2>Créer d'après les référentiels</h2><span class="espace"></span><button type="button" class="discret icone fermer" title="Fermer (Échap)">✕</button></div>
    <div class="assistant"></div></div>`;
  document.body.appendChild(voile);
  const fermer = () => { voile.remove(); document.removeEventListener("keydown", echap); };
  const echap = (ev) => { if (ev.key === "Escape") fermer(); };
  document.addEventListener("keydown", echap);
  $(".fermer", voile).addEventListener("click", fermer);
  assistantCreation($(".assistant", voile), { ...options, fenetre: true,
    surCreation: (articles) => { fermer(); if (options.surCreation) options.surCreation(articles); } });
}

/** Dessine l'assistant dans `zone`. Un code scanné choisit l'assistant : BDPM → médicament, EUDAMED → dispositif,
 *  sinon économat. */
async function assistantCreation(zone, opts) {
  const s = (etat.assistant = { zone, opts, type: ASSISTANTS[opts.type] ? opts.type : "medicament", q: opts.q || "" });
  if (opts.code) {
    zone.innerHTML = `<p class="vide">Identification du code ${esc(opts.code)}…</p>`;
    try {
      const r = await api(`/api/identifier?code=${encodeURIComponent(opts.code)}`);
      s.identifie = r;
      if (r.cip) { s.type = "medicament"; s.q = r.cip.cip13; }
      else if (r.eudamed) { s.type = "dispositif"; s.q = r.eudamed.primary_di; }
      else { s.type = "economat"; s.q = r.lu.code; }
    } catch (err) { s.type = "economat"; s.q = opts.code; }
  }
  zone.innerHTML = `
    ${opts.page ? `<div class="tete-liste"><h1>Créer depuis les référentiels</h1>
      <span class="compte">Chercher, relire, créer : rien n'est inventé, chaque champ dit sa source</span><span class="espace"></span>
      <a class="bouton" id="as-vierge" href="#article/nouveau">Fiche vierge</a></div>` : ""}
    <nav class="onglets-circuit as-onglets" aria-label="Assistant">${Object.entries(ASSISTANTS).map(([k, [lib]]) =>
      `<button type="button" data-assistant="${k}">${esc(lib)}</button>`).join("")}<span class="discret" id="as-aide"></span></nav>
    <form class="ligne-champs as-recherche" id="as-form">
      <label class="filtre as-q"><span>Rechercher</span><input type="search" id="as-q" autocomplete="off"></label>
    </form>
    <div id="as-resultats"></div><div id="as-proposition"></div>`;
  for (const b of $$("[data-assistant]", zone)) b.addEventListener("click", () => { s.q = ""; changerAssistant(b.dataset.assistant); });
  let minuterie;
  $("#as-q", zone).addEventListener("input", (ev) => {
    s.q = ev.target.value;
    clearTimeout(minuterie);
    if (s.type !== "economat") minuterie = setTimeout(chercherAssistant, 300);
  });
  $("#as-form", zone).addEventListener("submit", (ev) => { ev.preventDefault(); clearTimeout(minuterie); chercherAssistant(true); });
  changerAssistant(s.type, true);
}

function changerAssistant(type, garder) {
  const s = etat.assistant, z = s.zone;
  s.type = type;
  for (const b of $$("[data-assistant]", z)) b.classList.toggle("actif", b.dataset.assistant === type);
  $("#as-aide", z).textContent = ASSISTANTS[type][2];
  const q = $("#as-q", z);
  q.placeholder = ASSISTANTS[type][1];
  q.value = s.q;
  if ($("#as-vierge", z)) $("#as-vierge", z).href = type === "fournisseur" ? "#fournisseur/nouveau" : "#article/nouveau";
  if (s.opts.page) noterRequete(new URLSearchParams({ type, ...(s.q ? { q: s.q } : {}) }).toString());
  $("#as-resultats", z).innerHTML = "";
  $("#as-proposition", z).innerHTML = "";
  q.focus();
  if (s.q && (garder || type !== "economat")) chercherAssistant(true);
}

/** Recherche de l'assistant courant ; un seul résultat (code exact) s'ouvre aussitôt. */
async function chercherAssistant(entree) {
  const s = etat.assistant, z = s.zone, q = s.q.trim(), mien = (s.jeton = (s.jeton || 0) + 1);
  const res = $("#as-resultats", z);
  if (s.opts.page) noterRequete(new URLSearchParams({ type: s.type, ...(q ? { q } : {}) }).toString());
  if (s.type === "economat") { if (entree && q) propositionEconomat(q); return; }
  if (q.length < 2) { res.innerHTML = ""; return; }
  try {
    if (s.type === "medicament") {
      const l = await api(`/api/assistant/medicaments?q=${encodeURIComponent(q)}`);
      if (mien !== s.jeton) return;
      res.innerHTML = l.length ? `<div class="tableau as-resultats"><table><thead><tr><th>Spécialité</th><th>Titulaire</th><th>Forme</th>
          <th class="num">Présentations</th><th>Déjà un article</th></tr></thead><tbody>
        ${l.map((x, i) => `<tr data-i="${i}" tabindex="0"><td><b>${esc(x.specialite || "")}</b>${x.cis ? ` <span class="discret">CIS ${esc(x.cis)}</span>` : ""}</td>
          <td>${esc(x.titulaire || "")}</td><td>${esc(x.forme || "")}</td>
          <td class="num">${x.commercialisees}${x.presentations > x.commercialisees ? ` <span class="discret">/ ${x.presentations}</span>` : ""}</td>
          <td>${articlesDejaHtml(x.articles)}</td></tr>`).join("")}</tbody></table></div>`
        : `<p class="vide">Aucune spécialité de la BDPM importée ne correspond${/^\d+$/.test(q) ? " à ce code" : ""}.</p>`;
      brancherResultats(res, (i) => propositionMedicament(l[i].cis ? { cis: l[i].cis } : { cip13: l[i].cip13 }));
      if (l.length === 1 && (entree || /^\d{7,13}$/.test(q))) propositionMedicament(l[0].cis ? { cis: l[0].cis, cip13: /^\d{7,13}$/.test(q) ? q : "" } : { cip13: l[0].cip13 });
    } else if (s.type === "dispositif") {
      await rechercheDispositifs(q, mien, entree);
    } else if (s.type === "fournisseur") {
      rechercheFournisseurs(q, mien);
    }
  } catch (err) { if (mien === s.jeton) res.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; }
}

/** Dispositifs : EUDAMED et la LPP répondent chacun à leur rythme, chaque liste s'affiche dès qu'elle est prête. */
async function rechercheDispositifs(q, mien, entree) {
  const s = etat.assistant, res = $("#as-resultats", s.zone);
  if (!$("#as-eu", res)) res.innerHTML = `<div id="as-eu"></div><div id="as-lpp"></div>`;
  const zEu = $("#as-eu", res), zLpp = $("#as-lpp", res);
  // Une réponse immédiate remplace la liste précédente sans clignotement ; au-delà, on dit ce qu'on attend.
  const lire = async (zone, nom, type, limite, dessiner) => {
    const attente = setTimeout(() => { if (mien === s.jeton) zone.innerHTML = `<p class="vide">Recherche dans ${nom}…</p>`; }, 200);
    const l = await api(`/api/officiel/recherche?type=${type}&limite=${limite}&q=${encodeURIComponent(q)}`).catch(() => []);
    clearTimeout(attente);
    if (mien === s.jeton) { zone.innerHTML = l.length ? dessiner(l) : ""; }
    return l;
  };
  const [eu, lpp] = await Promise.all([
    lire(zEu, "EUDAMED", "eudamed", 30, (l) => `<h3 class="as-titre">EUDAMED</h3><div class="tableau as-resultats"><table><thead><tr><th>Dispositif</th><th>Fabricant</th><th>Réf.</th><th>Classe</th><th>IUD-ID</th></tr></thead><tbody>
      ${l.map((x, i) => `<tr data-eu="${i}" tabindex="0"><td><b>${esc(nomDispositif(x))}</b>
        ${x.implantable ? `<span class="badge petit">implantable</span>` : ""}${x.sterile ? `<span class="badge petit">stérile</span>` : ""}
        ${x.sur_le_marche === false ? `<span class="badge petit alerte">${esc(x.statut || "retiré du marché")}</span>` : ""}</td>
        <td>${esc(x.fabricant || "")}</td><td class="court">${esc(x.reference_fabricant || "")}</td><td class="court">${esc(x.classe_dm || "")}</td>
        <td class="court"><span class="code-officiel">${esc(x.primary_di)}</span></td></tr>`).join("")}</tbody></table></div>`)
      .then((l) => { if (mien === s.jeton) brancherResultats(res, (i) => propositionDispositif({ di: l[i].primary_di }), "eu"); return l; }),
    lire(zLpp, "la LPP", "lpp", 15, (l) => `<h3 class="as-titre">LPP</h3><div class="tableau as-resultats"><table><thead><tr><th>Code</th><th>Libellé</th><th class="num">Tarif</th><th></th></tr></thead><tbody>
      ${l.map((x, i) => `<tr data-lpp="${i}" tabindex="0"><td class="court"><span class="code-officiel">${esc(x.code)}</span></td><td>${esc(x.libelle)}
        ${x.chapitre ? `<span class="discret"> · ${esc(x.chapitre)}</span>` : ""}</td><td class="num">${x.tarif ? `${nf.format(x.tarif)} €` : ""}</td>
        <td class="court">${x.en_sus ? `<span class="badge petit">en sus</span>` : ""}${x.date_fin ? `<span class="badge petit alerte">fin ${esc(dateFr(x.date_fin))}</span>` : ""}</td></tr>`).join("")}</tbody></table></div>`)
      .then((l) => { if (mien === s.jeton) brancherResultats(res, (i) => propositionDispositif({ lpp: l[i].code }), "lpp"); return l; })]);
  if (mien !== s.jeton) return;
  // L'index d'EUDAMED ne sert que les mots d'au moins trois lettres ou chiffres (filtre_eudamed, officiel.rs).
  const court = !/[\p{L}\p{N}]{3}/u.test(q);
  if (!eu.length && court) zEu.innerHTML = `<p class="vide">EUDAMED : ajoutez un mot d'au moins 3 lettres ou chiffres (ou tapez la référence exacte du fabricant).</p>`;
  else if (!eu.length && !lpp.length) zEu.innerHTML = `<p class="vide">Ni EUDAMED ni la LPP importés ne connaissent « ${esc(q)} ».</p>`;
  if ($("tr.choisi", res)) return; // déjà choisi pendant que l'autre liste arrivait
  if (eu.length === 1 && !lpp.length && (entree || /^\d{8,14}$/.test(q))) propositionDispositif({ di: eu[0].primary_di });
  else if (lpp.length === 1 && !eu.length && entree) propositionDispositif({ lpp: lpp[0].code });
}

function brancherResultats(res, ouvrir, attr = "i") {
  for (const tr of $$(`tr[data-${attr}]`, res)) {
    const go = () => { for (const x of $$("tr.choisi", res)) x.classList.remove("choisi"); tr.classList.add("choisi"); ouvrir(Number(tr.dataset[attr])); };
    tr.addEventListener("click", (ev) => { if (!ev.target.closest("a")) go(); });
    tr.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); go(); } });
  }
}

/** Champ de saisie d'un article, avec la source qui l'a proposé. */
const champAssistant = (col, lib, v, source, attrs = "") => `<label class="as-champ"><span>${esc(lib)} ${sourceHtml(source)}</span>
  <input name="${col}" value="${esc(v ?? "")}" autocomplete="off" ${attrs}></label>`;

/** Référentiel et type de produit d'un nouvel article ; le référentiel suit le type (celui du lieu de travail d'abord). */
async function enteteArticleHtml(type, nature) {
  const r = await referentielsPour(nature);
  return `<label class="as-champ"><span>Type de produit</span><select name="nature">${optionsHtml(naturesAssistant(type).map((n) => [n.code, n.libelle]), nature)}</select></label>
    <label class="as-champ"><span>Référentiel</span><select name="referentiel_id" required>${referentielOptions(r, r.defaut)}</select></label>
    <label class="as-case" ${etat.lieu ? "" : "hidden"}><input type="checkbox" name="_site" checked> Référencer à ${esc(etat.lieu ? etat.lieu.site : "")} (livret)</label>`;
}

function brancherEntete(form, surChange) {
  form.elements.nature.addEventListener("change", async () => {
    const r = await referentielsPour(form.elements.nature.value);
    form.elements.referentiel_id.innerHTML = referentielOptions(r, r.defaut);
    if (surChange) surChange();
  });
  form.elements.referentiel_id.addEventListener("change", () => surChange && surChange());
}

/** Valeurs communes lues dans le formulaire : référentiel, nature, établissement à référencer. */
function lireEntete(form) {
  return {
    article: { referentiel_id: Number(form.elements.referentiel_id.value) || null, nature: form.elements.nature.value },
    etablissement_id: form.elements._site && form.elements._site.checked && etat.lieu ? etat.lieu.etablissement_id : undefined,
  };
}

/** Ouvre une fiche, puis y affiche un message (la zone des messages n'existe que sur la fiche). */
function ouvrirAvecMessage(adresse, texte) {
  location.hash = adresse;
  const essai = (n) => ($("#message") ? message(texte, "ok") : n && setTimeout(() => essai(n - 1), 100));
  setTimeout(() => essai(30), 50);
}

/** Envoie la création (avec la confirmation que la base peut demander) ; puis la fiche créée, ou la liste. */
async function creerDepuisAssistant(articles, bouton) {
  const s = etat.assistant, msg = $("#as-message", s.zone);
  if (!articles.length) { msg.innerHTML = `<span class="message erreur">Rien à créer : cochez au moins une ligne.</span>`; return; }
  bouton.disabled = true;
  try {
    const r = await apiConfirme("/api/assistant/creer", "POST", { articles });
    if (!r) return;
    oublierEtiquettes("article");
    const crees = r.articles;
    if (s.opts.surCreation) { s.opts.surCreation(crees); return; }
    if (crees.length === 1) {
      const a = crees[0];
      ouvrirAvecMessage(`#article/${a.id}`, `Article ${a.code} créé : ${a.produits} produit${a.produits > 1 ? "s" : ""}, ${a.codes_barres} code${a.codes_barres > 1 ? "s" : ""}-barres${a.reference_site ? ", référencé au livret" : ""}.`);
      return;
    }
    msg.innerHTML = `<span class="message ok">${crees.length} articles créés : ${crees.map((a) => `<a href="#article/${a.id}">${codeHtml(a.code)} ${esc(a.designation)}</a>`).join(" · ")}</span>`;
  } catch (err) {
    msg.innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
  } finally { bouton.disabled = false; }
}

// ------------------------------------------------------------------ Médicament

async function propositionMedicament(cle) {
  const s = etat.assistant, z = $("#as-proposition", s.zone);
  z.innerHTML = `<p class="vide">Lecture de la BDPM…</p>`;
  let d;
  try { d = await api(`/api/assistant/medicament?${new URLSearchParams(Object.entries(cle).filter(([, v]) => v))}`); }
  catch (err) { z.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  const nature = natureProposee("@medicament");
  const a = d.article, src = d.sources;
  // Contenances différentes (flacon de 4 ml, de 16 ml) : un flacon de l'une ne vaut pas un de l'autre, un article par
  // contenance. Seules les présentations de la contenance de la première retenue sont cochées d'office.
  const contenances = [...new Map(d.presentations.filter((p) => p.contenance).map((p) => [p.contenance, p.recipient || p.contenance])).values()];
  const retenue = (p) => (cle.cip13 ? p.cip13 === cle.cip13 || p.cip7 === cle.cip13 : p.commercialise) && !p.deja.length;
  const premiere = d.presentations.find(retenue) || {}, contenanceRetenue = premiere.contenance;
  const choisie = (p) => retenue(p) && (!contenanceRetenue || !p.contenance || p.contenance === contenanceRetenue);
  // Désignation proposée : avec la contenance des présentations retenues (« …, flacon de 4 ml ») ; sans, si elles diffèrent.
  const designationPour = (l) => {
    const noms = [...new Set(l.map((p) => p.designation).filter(Boolean))];
    return noms.length === 1 ? noms[0] : noms.length ? d.designation_sans_contenance : a.designation;
  };
  a.designation = designationPour(d.presentations.filter(choisie));
  const ucds = [...new Map(d.presentations.filter((p) => p.ucd).map((p) => [p.ucd.ucd7, p.ucd])).values()];
  z.innerHTML = `<form class="as-prop" id="as-prop" novalidate>
    <div class="as-tete"><h2>${esc(d.specialite || "")}</h2><span class="discret">${esc(d.titulaire || "")}${d.cis ? ` · CIS ${esc(d.cis)}` : ""}</span>
      ${d.groupe ? `<span class="plan-puce" title="Répertoire des génériques">${d.princeps ? "princeps · " : ""}${esc(libelleCourt(d.groupe))}</span>` : ""}
      ${d.en_sus ? `<span class="badge petit attention" title="Une seule UCD par article (FICHCOMP)">en sus</span>` : d.en_sus_smr ? `<span class="badge petit attention" title="Liste en sus propre au SMR">en sus SMR</span>` : ""}
      ${d.mitm ? `<span class="badge petit" title="Médicament d'intérêt thérapeutique majeur (ANSM)">MITM</span>` : ""}
      ${d.surveillance_renforcee ? `<span class="badge petit attention" title="Surveillance renforcée (triangle noir)">▼ surveillance renforcée</span>` : ""}</div>
    <div id="as-apparentes"></div>
    <div class="as-grille">
      <fieldset class="as-bloc"><legend>Article</legend>
        ${await enteteArticleHtml("medicament", nature)}
        ${CHAMPS_MEDICAMENT.map(([col, lib]) => (col === "designation"
          // Deux lignes : la contenance, à la fin, doit se voir en entier.
          ? `<label class="as-champ"><span>${esc(lib)} ${sourceHtml(src[col])}</span><textarea name="designation" rows="2" required>${esc(a[col] ?? "")}</textarea></label>`
          : champAssistant(col, lib, a[col], src[col]))).join("")}
        ${d.atc_libelle ? `<p class="discret as-note">ATC ${esc(a.code_atc)} : ${esc(d.atc_libelle)}</p>` : ""}
        <label class="as-champ"><span>Classement ${a.liste ? sourceHtml(src.liste) : `<small class="as-source attention" title="Conditions de délivrance de la BDPM non importées">à vérifier</small>`}</span>
          <select name="liste">${optionsHtml(choixArticle("liste"), a.liste || "aucune")}</select></label>
        ${a.liste === "liste_I" || a.liste === "liste_II" ? `<p class="discret as-note">Assimilé stupéfiant : la BDPM ne le dit pas, à choisir s'il y a lieu.</p>` : ""}
        <label class="as-champ"><span>Prescription restreinte ${sourceHtml(src.prescription_restreinte)}</span>
          <select name="prescription_restreinte">${optionsHtml(choixArticle("prescription_restreinte"), a.prescription_restreinte || "aucune")}</select></label>
        ${(d.cpd || []).length ? `<p class="discret as-note" title="Conditions de prescription et de délivrance (BDPM)">${d.cpd.map(esc).join(" · ")}</p>` : ""}
        <label class="as-champ"><span>Conservation</span><select name="conservation">${optionsHtml(choixArticle("conservation"), "", "Celle du type de produit")}</select></label>
      </fieldset>
      <fieldset class="as-bloc"><legend>Produits : présentations de la BDPM</legend>
        <p class="discret as-note">Chaque présentation cochée devient un produit de l'article ; la base y reprend le laboratoire, l'UCD, la boîte et son code-barres.
          ${ucds.length > 1 ? "Plusieurs UCD : un médicament en sus n'en garde qu'une par article." : ""}</p>
        ${contenances.length > 1 ? `<p class="as-avertissement">Plusieurs contenances (${contenances.map(esc).join(", ")}) : le stock de l'article ne les distinguerait pas.
          Un article par contenance${contenanceRetenue ? ` ; seules les présentations « ${esc(premiere.recipient || contenanceRetenue)} » sont cochées` : ""}.</p>` : ""}
        <div class="tableau"><table><thead><tr><th></th><th>CIP 13</th><th>Présentation</th><th>UCD</th><th></th></tr></thead><tbody>
        ${d.presentations.map((p, i) => `<tr class="${p.commercialise ? "" : "as-arrete"}"><td><input type="checkbox" data-p="${i}" ${choisie(p) ? "checked" : ""} aria-label="Retenir ${esc(p.cip13)}"></td>
          <td class="court"><span class="code-officiel">${esc(p.cip13)}</span></td>
          <td>${esc(p.presentation || "")}${p.quantite ? ` <span class="discret">· ${nf.format(p.quantite)} ${esc(p.unite || "")}</span>` : ""}
            ${p.commercialise ? "" : `<span class="badge petit gris">${esc(p.etat || "non commercialisée")}</span>`}
            ${p.prix ? `<span class="discret"> · ${nf.format(p.prix)} €</span>` : ""}
            ${p.agrement === false ? `<span class="badge petit gris" title="Présentation non agréée aux collectivités">non agréée collectivités</span>` : ""}
            ${p.dispo ? badgeDisponibilite(p.dispo) : ""}</td>
          <td class="court">${p.ucd ? `<span class="code-officiel" title="${esc(p.ucd.libelle)}">${esc(p.ucd.ucd7)}</span>${p.ucd.en_sus ? ` <span class="badge petit attention">en sus</span>` : p.ucd.en_sus_smr ? ` <span class="badge petit attention" title="Liste en sus propre au SMR">en sus SMR</span>` : ""}` : `<span class="discret">${esc(p.ucd7 || "")}</span>`}</td>
          <td>${p.deja.length ? `déjà : ${articlesDejaHtml(p.deja)}` : ""}</td></tr>`).join("")}</tbody></table></div>
      </fieldset>
    </div>
    <div class="actions as-actions"><button type="submit" class="principal" id="as-creer">Créer l'article</button><span id="as-message"></span></div></form>`;
  const form = $("#as-prop", z);
  const apparentes = () => {
    const ref = Number(form.elements.referentiel_id.value);
    const l = d.apparentes.filter((x) => x.referentiel_id === ref);
    const niveau = { specialite: "même spécialité", groupe: "même groupe générique", composition: "mêmes substances, dosage et forme" };
    $("#as-apparentes", z).innerHTML = l.length ? `<div class="as-avertissement">Le référentiel a déjà ${l.length > 1 ? "des articles" : "un article"} pour ce médicament :
      ${l.map((x) => `<span class="as-apparente">${articlesDejaHtml([x], ref)} <span class="discret">(${esc(niveau[x.niveau] || x.niveau)})</span>
        <button type="button" class="petit" data-ajouter="${x.id}" title="Ajouter les présentations cochées comme produits de cet article">Y ajouter les présentations cochées</button></span>`).join("")}</div>` : "";
    for (const b of $$("[data-ajouter]", z)) b.addEventListener("click", () => ajouterPresentations(Number(b.dataset.ajouter), cochees(), b));
  };
  const cochees = () => $$("input[data-p]:checked", form).map((c) => d.presentations[Number(c.dataset.p)]);
  brancherEntete(form, apparentes);
  apparentes();
  // La désignation suit les présentations cochées, tant qu'elle n'a pas été corrigée à la main.
  form.elements.designation.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); form.requestSubmit(); } });
  let proposee = a.designation || "";
  for (const c of $$("input[data-p]", form)) c.addEventListener("change", () => {
    const champ = form.elements.designation;
    if (champ.value !== proposee) return;
    champ.value = proposee = designationPour(cochees()) || "";
  });
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const { article, etablissement_id } = lireEntete(form);
    for (const [col] of CHAMPS_MEDICAMENT) article[col] = form.elements[col].value.replace(/\s+/g, " ").trim() || null;
    article.liste = form.elements.liste.value;
    article.prescription_restreinte = form.elements.prescription_restreinte.value;
    if (form.elements.conservation.value) article.conservation = form.elements.conservation.value;
    if (!article.designation) { $("#as-message", z).innerHTML = `<span class="message erreur">Désignation obligatoire.</span>`; return; }
    const produits = cochees().map((p) => ({ reference: { cip13: p.cip13 } }));
    creerDepuisAssistant([{ article, produits, etablissement_id }], $("#as-creer", z));
  });
  form.elements.designation.focus();
}

/** Présentations ajoutées comme produits d'un article existant (la base demande confirmation si besoin). */
async function ajouterPresentations(articleId, presentations, bouton) {
  const msg = $("#as-message", etat.assistant.zone);
  if (!presentations.length) { msg.innerHTML = `<span class="message erreur">Cochez au moins une présentation.</span>`; return; }
  bouton.disabled = true;
  const faites = [];
  try {
    for (const p of presentations) {
      if (!(await apiConfirme("/api/e/reference", "POST", { article_id: articleId, cip13: p.cip13 }))) break;
      faites.push(p.cip13);
    }
    if (faites.length) {
      const texte = `${faites.length} présentation${faites.length > 1 ? "s" : ""} ajoutée${faites.length > 1 ? "s" : ""} à l'article.`;
      if (etat.assistant.opts.surCreation) etat.assistant.opts.surCreation([{ id: articleId }]);
      else ouvrirAvecMessage(`#article/${articleId}`, texte);
    }
  } catch (err) { msg.innerHTML = `<span class="message erreur">${esc(err.message)}${faites.length ? ` (${faites.length} déjà ajoutée${faites.length > 1 ? "s" : ""})` : ""}</span>`; }
  finally { bouton.disabled = false; }
}

// ------------------------------------------------------------------ Dispositif (EUDAMED, LPP)

/** Type d'un code-barres : GTIN s'il en a la forme (chiffres et clé), sinon IUD-ID (HIBC…). */
const typeCodeBarres = (v) => (/^\d{8,14}$/.test(v) && cleGs1Valide(v) ? "gtin" : "iud_id");
function cleGs1Valide(v) {
  const c = v.split("").map(Number), cle = c.pop();
  const somme = c.reverse().reduce((t, n, i) => t + n * (i % 2 ? 1 : 3), 0);
  return (10 - (somme % 10)) % 10 === cle;
}


async function propositionDispositif(cle) {
  const s = etat.assistant, z = $("#as-proposition", s.zone);
  z.innerHTML = `<p class="vide">Lecture ${cle.lpp ? "de la LPP" : "d'EUDAMED"}…</p>`;
  let d;
  try { d = await api(`/api/assistant/dispositif?${new URLSearchParams(cle)}`); }
  catch (err) { z.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  const e = d.dispositif;
  const implantable = e ? e.implantable : d.lpp.titre === "3";
  const nature = natureProposee("@dm", implantable);
  const gamme = e ? d.gamme : [];
  const memesNoms = new Set(gamme.map(nomDispositif)).size < gamme.length;
  const nomLigne = (x) => `${nomDispositif(x)}${memesNoms && x.reference_fabricant ? ` réf. ${x.reference_fabricant}` : ""}`;
  const lpps = e ? d.lpp : [d.lpp];
  const dejaRef = e ? d.deja_reference : d.deja;
  z.innerHTML = `<form class="as-prop" id="as-prop" novalidate>
    <div class="as-tete">${e ? `<h2>${esc(nomDispositif(e))}</h2><span class="discret">${ligneEudamed(e)}</span>`
      : `<h2>${esc(d.lpp.libelle)}</h2><span class="discret">LPP <span class="code-officiel">${esc(d.lpp.code)}</span>${d.lpp.chapitre ? ` · ${esc(d.lpp.chapitre)}` : ""}${d.lpp.tarif ? ` · ${nf.format(d.lpp.tarif)} €` : ""}</span>
        ${d.lpp.en_sus ? `<span class="badge petit attention">en sus</span>` : ""}`}</div>
    <div id="as-deja"></div>
    <div class="as-grille">
      <fieldset class="as-bloc"><legend>Article${gamme.length > 1 ? "s" : ""}</legend>
        ${await enteteArticleHtml("dispositif", nature)}
        ${gamme.length > 1 ? "" : champAssistant("designation", "Désignation", e ? nomDispositif(e) : libelleCourt(String(d.generique || d.lpp.libelle).replace(/\s+/g, " ")), e ? "EUDAMED" : "LPP", "required")}
        <label class="as-champ"><span>Classe du DM ${e && e.classe_dm ? sourceHtml("EUDAMED") : ""}</span><select name="classe_dm">${optionsHtml(choixArticle("classe_dm"), e ? e.classe_dm : "", "—")}</select></label>
        <label class="as-case"><input type="checkbox" name="sterile" ${e && e.sterile ? "checked" : ""}> Stérile ${e && e.sterile !== null ? sourceHtml("EUDAMED") : ""}</label>
        <label class="as-case"><input type="checkbox" name="usage_unique"> Usage unique <small class="as-source attention" title="EUDAMED importé ne le dit pas">à vérifier</small></label>
      </fieldset>
      <fieldset class="as-bloc"><legend>Produit</legend>
        ${champAssistant("laboratoire", "Fabricant", e ? e.fabricant : d.fabricant, e ? "EUDAMED" : d.fabricant ? "LPP" : "")}
        ${gamme.length > 1 ? "" : champAssistant("reference_fabricant", "Référence fabricant", e ? e.reference_fabricant : "", e && e.reference_fabricant ? "EUDAMED" : "")}
        <label class="as-champ"><span>Code LPP ${lpps.length ? sourceHtml(e ? "LPP (même fabricant)" : "LPP") : ""}</span>
          <select name="lpp">${e ? `<option value="">${lpps.length ? "Aucun (ou à choisir)" : "Aucun code LPP de ce fabricant"}</option>` : ""}${lpps.map((l) =>
            `<option value="${esc(l.code)}" ${e ? "" : "selected"}>${esc(l.code)} – ${esc(l.libelle)}${l.en_sus ? " (en sus)" : ""}</option>`).join("")}</select></label>
        ${e ? `<p class="discret as-note">${gamme.length > 1 ? "IUD-ID de chaque dispositif" : `IUD-ID <span class="code-officiel">${esc(e.primary_di)}</span>`} posé en code-barres du produit.
          ${(e.conditionnements || []).length ? "Les codes des conditionnements (boîte, carton) restent reconnus au scan par EUDAMED ; leur contenu se saisit sur la fiche." : ""}</p>` : ""}
      </fieldset>
    </div>
    ${gamme.length > 1 ? `<fieldset class="as-bloc"><legend>Gamme : même IUD-ID de base (${gamme.length})</legend>
      <p class="discret as-note">Un article par dispositif coché${implantable ? " (un DMI n'a qu'un produit)" : ""} ; la désignation se corrige ligne par ligne.</p>
      <div class="tableau"><table><thead><tr><th><input type="checkbox" id="as-tous" aria-label="Tout cocher"></th><th>Désignation</th><th>Réf.</th><th>IUD-ID</th><th></th></tr></thead><tbody>
      ${gamme.map((x, i) => `<tr class="${x.sur_le_marche === false ? "as-arrete" : ""}"><td><input type="checkbox" data-g="${i}" ${x.primary_di === e.primary_di && !x.deja.length ? "checked" : ""}></td>
        <td><input class="as-designation" data-d="${i}" value="${esc(nomLigne(x))}" aria-label="Désignation"></td>
        <td class="court">${esc(x.reference_fabricant || "")}</td><td class="court"><span class="code-officiel">${esc(x.primary_di)}</span></td>
        <td>${x.sur_le_marche === false ? `<span class="badge petit alerte">${esc(x.statut || "retiré")}</span> ` : ""}${x.deja.length ? `déjà : ${articlesDejaHtml(x.deja)}` : ""}</td></tr>`).join("")}</tbody></table></div></fieldset>` : ""}
    <div class="actions as-actions"><button type="submit" class="principal" id="as-creer">Créer l'article</button><span id="as-message"></span></div></form>`;
  const form = $("#as-prop", z);
  const autresRef = (vus) => dejaRef.filter((x) => !vus.some((y) => y.id === x.id));
  const majDeja = () => {
    const ref = form.elements.referentiel_id.value;
    const dejaCode = e && gamme.length <= 1 ? e.deja || [] : [];
    $("#as-deja", z).innerHTML = [
      dejaCode.length ? `Ce dispositif est déjà un produit de : ${articlesDejaHtml(dejaCode, ref)}` : "",
      autresRef(dejaCode).length ? `${e ? "Même référence fabricant" : "Même code LPP"} déjà chez : ${articlesDejaHtml(autresRef(dejaCode), ref)}` : "",
    ].filter(Boolean).map((t) => `<div class="as-avertissement">${t}</div>`).join("");
  };
  const majBouton = () => {
    const n = gamme.length > 1 ? $$("input[data-g]:checked", form).length : 1;
    $("#as-creer", z).textContent = n > 1 ? `Créer ${n} articles` : "Créer l'article";
  };
  brancherEntete(form, majDeja);
  majDeja();
  if (gamme.length > 1) {
    for (const c of $$("input[data-g]", form)) c.addEventListener("change", majBouton);
    $("#as-tous", form).addEventListener("change", (ev) => { for (const c of $$("input[data-g]", form)) c.checked = ev.target.checked; majBouton(); });
  }
  majBouton();
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const { article, etablissement_id } = lireEntete(form);
    article.classe_dm = form.elements.classe_dm.value || null;
    article.sterile = form.elements.sterile.checked;
    article.usage_unique = form.elements.usage_unique.checked;
    const commun = { laboratoire: form.elements.laboratoire.value.trim() || null, lpp: form.elements.lpp.value || null };
    const fiche = (designation, x, reference_fabricant) => ({
      article: { ...article, designation },
      produits: [{ reference: { ...commun, reference_fabricant, designation: x ? nomDispositif(x) : null },
                   codes_barres: x ? [{ type: typeCodeBarres(x.primary_di), valeur: x.primary_di }] : [] }],
      etablissement_id,
    });
    let articles;
    if (gamme.length > 1) {
      articles = $$("input[data-g]:checked", form).map((c) => {
        const i = Number(c.dataset.g), x = gamme[i];
        return fiche($(`[data-d="${i}"]`, form).value.trim() || nomLigne(x), x, x.reference_fabricant);
      });
    } else {
      const designation = form.elements.designation.value.trim();
      if (!designation) { $("#as-message", z).innerHTML = `<span class="message erreur">Désignation obligatoire.</span>`; return; }
      articles = [fiche(designation, e, form.elements.reference_fabricant.value.trim() || null)];
    }
    creerDepuisAssistant(articles, $("#as-creer", z));
  });
}

// ------------------------------------------------------------------ Économat (code EAN)

async function propositionEconomat(code) {
  const s = etat.assistant, z = $("#as-proposition", s.zone), res = $("#as-resultats", s.zone);
  res.innerHTML = "";
  z.innerHTML = `<p class="vide">Identification du code ${esc(code)} (sources en ligne)…</p>`;
  let r, articles;
  try {
    r = s.identifie && [s.identifie.lu.code, s.identifie.lu.texte].includes(code) ? s.identifie : await api(`/api/identifier?en_ligne=oui&code=${encodeURIComponent(code)}`);
    articles = await api(`/api/codes/trouver?code=${encodeURIComponent(r.lu.code)}`).catch(() => []);
  } catch (err) { z.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  s.identifie = null;
  if (r.cip || r.eudamed) {
    const vers = r.cip ? "medicament" : "dispositif";
    z.innerHTML = `<div class="as-avertissement">Ce code est ${r.cip ? `un médicament de la BDPM (${esc(r.cip.specialite || "")})` : `un dispositif d'EUDAMED (${esc(nomDispositif(r.eudamed))})`}.
      <button type="button" class="petit" id="as-vers">Ouvrir l'assistant ${esc(ASSISTANTS[vers][0])}</button></div>`;
    $("#as-vers", z).addEventListener("click", () => { s.q = r.cip ? r.cip.cip13 : r.eudamed.primary_di; changerAssistant(vers, true); });
    return;
  }
  const p = r.proposition;
  const nature = natureProposee(p && p.champs === "@dm" ? "@dm" : "economat") || (naturesAssistant("economat")[0] || {}).code;
  const type = p && p.champs === "@dm" ? "dispositif" : "economat";
  const sources = (r.en_ligne || []).map((x) => `${esc(x.libelle)} : ${x.erreur ? `<span class="badge petit attention">${esc(x.erreur)}</span>` : x.trouve ? "trouvé" : "inconnu"}`).join(" · ");
  z.innerHTML = `<form class="as-prop" id="as-prop" novalidate>
    <div class="as-tete"><h2>${p ? esc(p.designation || "") : `Code ${esc(r.lu.code)}`}</h2>
      <span class="discret">${p ? `d'après ${esc(p.source)}` : "aucune source ne connaît ce code : saisissez la désignation"}${sources ? ` · ${sources}` : ""}
      ${r.consultation_en_ligne === false ? " · consultation en ligne désactivée (Paramètres, Sources en ligne)" : ""}</span></div>
    ${articles.length ? `<div class="as-avertissement">Ce code est déjà porté par : ${articlesDejaHtml(articles)}</div>` : ""}
    <div class="as-grille">
      <fieldset class="as-bloc"><legend>Article</legend>
        ${await enteteArticleHtml(type, nature)}
        ${champAssistant("designation", "Désignation", p ? p.designation : "", p ? p.source : "", "required")}
        ${champAssistant("unite_stock", "Unité de stock", "", "", `placeholder="Celle du type de produit"`)}
      </fieldset>
      <fieldset class="as-bloc"><legend>Produit</legend>
        ${champAssistant("laboratoire", "Marque ou fabricant", p ? p.laboratoire : "", p && p.laboratoire ? p.source : "")}
        ${champAssistant("reference_fabricant", "Référence fabricant", p ? p.reference_fabricant : "", p && p.reference_fabricant ? p.source : "")}
        <label class="as-champ"><span>Code-barres ${sourceHtml("lu")}</span><input name="code" value="${esc(r.lu.code)}" readonly></label>
      </fieldset>
    </div>
    <div class="actions as-actions"><button type="submit" class="principal" id="as-creer">Créer l'article</button><span id="as-message"></span></div></form>`;
  const form = $("#as-prop", z);
  brancherEntete(form);
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const { article, etablissement_id } = lireEntete(form);
    article.designation = form.elements.designation.value.trim();
    article.unite_stock = form.elements.unite_stock.value.trim() || null;
    if (!article.designation) { $("#as-message", z).innerHTML = `<span class="message erreur">Désignation obligatoire.</span>`; return; }
    const code = form.elements.code.value;
    creerDepuisAssistant([{ article, etablissement_id, produits: [{
      reference: { laboratoire: form.elements.laboratoire.value.trim() || null, reference_fabricant: form.elements.reference_fabricant.value.trim() || null },
      codes_barres: [{ type: typeCodeBarres(code), valeur: code }] }] }], $("#as-creer", z));
  });
  form.elements.designation.focus();
}

// ------------------------------------------------------------------ Fournisseur

async function rechercheFournisseurs(q, mien) {
  const s = etat.assistant, res = $("#as-resultats", s.zone);
  const [soc, ent] = await Promise.all([
    api(`/api/officiel/societes?limite=15&q=${encodeURIComponent(q)}`).catch(() => []),
    q.length >= 3 ? api(`/api/en_ligne/entreprises?q=${encodeURIComponent(q)}`).then((r) => r.donnees || []).catch((err) => ({ erreur: err.message })) : [],
  ]);
  if (mien !== s.jeton) return;
  const entreprises = Array.isArray(ent) ? ent : [];
  s.fournisseurs = { soc, entreprises };
  res.innerHTML = `<div class="as-grille">
    <div><h3 class="as-titre">Sociétés des référentiels</h3>${soc.length ? `<div class="tableau as-resultats"><table><thead><tr><th>Société</th><th>Source</th><th></th></tr></thead><tbody>
      ${soc.map((x, i) => `<tr data-soc="${i}" tabindex="0"><td><b>${esc(x.nom)}</b><br><span class="discret">${esc((x.exemples || []).map(libelleCourt).join(" · "))}</span></td>
        <td class="court">${x.sources.map((t) => `<span class="plan-puce">${t === "cip" ? "BDPM" : "LPP"}</span>`).join("")}</td>
        <td class="court">${x.fournisseur_id ? `<a href="#fournisseur/${x.fournisseur_id}">déjà fournisseur</a>` : ""}</td></tr>`).join("")}</tbody></table></div>` : `<p class="vide">Aucune.</p>`}</div>
    <div><h3 class="as-titre">Répertoire des entreprises</h3>${ent.erreur ? `<p class="message erreur">${esc(ent.erreur)}</p>` : entreprises.length ? `<div class="tableau as-resultats"><table><thead><tr><th>Société</th><th>SIRET du siège</th><th>Commune</th></tr></thead><tbody>
      ${entreprises.map((x, i) => `<tr data-ent="${i}" tabindex="0"><td><b>${esc(x.nom || x.nom_complet || "")}</b>${x.actif === false ? ` <span class="badge petit alerte">cessée</span>` : ""}
        ${x.categorie ? `<span class="discret"> · ${esc(x.categorie)}</span>` : ""}</td><td class="court"><span class="code-officiel">${esc(x.siret || "")}</span></td>
        <td>${esc([x.code_postal, x.commune].filter(Boolean).join(" "))}</td></tr>`).join("")}</tbody></table></div>` : `<p class="vide">${q.length < 3 ? "Au moins 3 caractères." : "Aucune."}</p>`}</div></div>`;
  brancherResultats(res, (i) => propositionFournisseur({ societe: soc[i] }), "soc");
  brancherResultats(res, (i) => propositionFournisseur({ entreprise: entreprises[i] }), "ent");
}

/** Fiche fournisseur préremplie : nom (et type) d'une société des référentiels, SIRET et adresse du répertoire. Un
 *  second clic, dans l'autre liste, complète la même fiche. */
async function propositionFournisseur({ societe, entreprise }) {
  const s = etat.assistant, z = $("#as-proposition", s.zone);
  const f = (s.fiche ??= {});
  if (!$("#as-prop", z)) for (const k of Object.keys(f)) delete f[k];
  if (societe) { f.raison_sociale = societe.nom; f.type = societe.sources.includes("cip") ? "laboratoire" : "fournisseur"; f._src_nom = societe.sources.includes("cip") ? "BDPM" : "LPP"; }
  if (entreprise) {
    Object.assign(f, { siret: entreprise.siret, adresse: entreprise.adresse, code_postal: entreprise.code_postal, commune: entreprise.commune, _src: "INSEE" });
    if (!f.raison_sociale) { f.raison_sociale = entreprise.nom; f._src_nom = "INSEE"; }
  }
  const types = etat.entites.fournisseur.champs.find((c) => c.col === "type").extra;
  // Fournisseurs qui existent déjà : même SIRET, ou même nom (aux accents, espaces et ponctuation près).
  const [parSiret, parNom] = await Promise.all([
    f.siret ? api(`/api/e/fournisseur?siret=${encodeURIComponent(f.siret)}`).catch(() => []) : [],
    f.raison_sociale ? api(`/api/e/fournisseur?limit=50&q=${encodeURIComponent(f.raison_sociale)}`).catch(() => []) : []]);
  const existants = [...new Map([...parSiret, ...parNom.filter((x) => normaliser(x.raison_sociale) === normaliser(f.raison_sociale))]
    .map((x) => [x.id, x])).values()];
  z.innerHTML = `<form class="as-prop" id="as-prop" novalidate>
    <div class="as-tete"><h2>${esc(f.raison_sociale || "")}</h2><span class="discret">Cliquez une ligne de l'autre liste pour compléter la fiche.</span></div>
    ${existants.length ? `<div class="as-avertissement">Déjà fournisseur : ${existants.map((x) => `<a href="#fournisseur/${x.id}">${codeHtml(x.code)} ${esc(x.raison_sociale)}</a>
      <button type="button" class="petit" data-completer="${x.id}" title="Remplir les champs vides de cette fiche (SIRET, adresse) avec ceux-ci">Compléter sa fiche</button>`).join(" · ")}</div>` : ""}
    <div class="as-grille"><fieldset class="as-bloc"><legend>Fournisseur</legend>
      ${champAssistant("raison_sociale", "Raison sociale", f.raison_sociale, f._src_nom, "required")}
      <label class="as-champ"><span>Type</span><select name="type">${optionsHtml(types, f.type || "fournisseur")}</select></label>
      ${champAssistant("siret", "SIRET du siège", f.siret, f.siret ? f._src : "", `inputmode="numeric"`)}
    </fieldset><fieldset class="as-bloc"><legend>Adresse</legend>
      ${champAssistant("adresse", "Adresse", f.adresse, f.adresse ? f._src : "")}
      ${champAssistant("code_postal", "Code postal", f.code_postal, f.code_postal ? f._src : "")}
      ${champAssistant("commune", "Commune", f.commune, f.commune ? f._src : "")}
    </fieldset></div>
    <div class="actions as-actions"><button type="submit" class="principal" id="as-creer">Créer le fournisseur</button><span id="as-message"></span></div></form>`;
  const form = $("#as-prop", z);
  for (const el of $$("input, select", form)) el.addEventListener("change", () => { f[el.name] = el.value; });
  for (const b of $$("[data-completer]", form)) b.addEventListener("click", async () => {
    const x = existants.find((y) => y.id === Number(b.dataset.completer)), corps = {};
    for (const k of ["siret", "adresse", "code_postal", "commune"]) if (!x[k] && form.elements[k].value.trim()) corps[k] = form.elements[k].value.trim();
    if (!Object.keys(corps).length) { $("#as-message", z).innerHTML = `<span class="message">Rien à compléter : la fiche ${esc(x.code)} a déjà ces champs.</span>`; return; }
    try {
      await api(`/api/e/fournisseur/${x.id}`, { method: "PUT", body: JSON.stringify(corps) });
      ouvrirAvecMessage(`#fournisseur/${x.id}`, `Fiche ${x.code} complétée : ${Object.keys(corps).length} champ${Object.keys(corps).length > 1 ? "s" : ""}.`);
    } catch (err) { $("#as-message", z).innerHTML = `<span class="message erreur">${esc(err.message)}</span>`; }
  });
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const corps = { actif: true };
    for (const k of ["raison_sociale", "type", "siret", "adresse", "code_postal", "commune"]) corps[k] = form.elements[k].value.trim() || null;
    if (!corps.raison_sociale) { $("#as-message", z).innerHTML = `<span class="message erreur">Raison sociale obligatoire.</span>`; return; }
    try {
      const r = await api("/api/e/fournisseur", { method: "POST", body: JSON.stringify(corps) });
      oublierEtiquettes("fournisseur");
      ouvrirAvecMessage(`#fournisseur/${r.id}`, `Fournisseur ${r.code} créé.`);
    } catch (err) { $("#as-message", z).innerHTML = `<span class="message erreur">${esc(err.message)}</span>`; }
  });
}
