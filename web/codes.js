// Codes produits : ce que disent les référentiels officiels d'un article (ATC, LPP, UCD, CIP), recherche
// pour remplir ses codes, vue unifiée des codes entre référentiels, et scan (code-barres, DataMatrix GS1).
"use strict";

// ------------------------------------------------------------------ Fiche article : référentiels officiels

/** Libellé officiel (souvent en capitales) rendu lisible : minuscules, première lettre en capitale. */
const libelleCourt = (s) => { const t = String(s || "").trim().toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };

// Une bulle trop basse pour l'écran s'ouvre vers le haut.
for (const ev of ["mouseover", "focusin"]) {
  document.addEventListener(ev, (e) => {
    const zone = e.target.closest && e.target.closest(".infobulle");
    if (!zone) return;
    const b = zone.querySelector(".bulle");
    zone.classList.remove("vers-haut");
    requestAnimationFrame(() => {
      const r = b.getBoundingClientRect();
      if (r.bottom > innerHeight - 8 && zone.getBoundingClientRect().top > r.height + 16) zone.classList.add("vers-haut");
    });
  });
}

/** Code avec une bulle au survol (ou au focus clavier) : la hiérarchie, un niveau par ligne, décalé. */
function bulle(contenu, titre, niveaux) {
  return `<span class="infobulle" tabindex="0">${contenu}<span class="bulle" role="tooltip"><strong>${esc(titre)}</strong>
    ${niveaux.map(([code, lib], i) => `<span class="bulle-niveau" style="--decalage: ${i}"><b>${esc(code)}</b> ${esc(lib)}</span>`).join("")}</span></span>`;
}

/** Classement d'après la BDPM, tel qu'on le dit. */
const LISTES_BDPM = { aucune: "non listé", liste_I: "liste I", liste_II: "liste II", stupefiant: "stupéfiant" };

/** Le classement de l'article contredit-il la BDPM ? Un assimilé stupéfiant (que la BDPM ne connaît pas) est inscrit
 *  sur une liste I ou II. */
const ecartListe = (article, bdpm) => !!bdpm && !!article && article !== bdpm
  && !(article === "assimile_stupefiant" && ["liste_I", "liste_II"].includes(bdpm));

/** Fiche de disponibilité de l'ANSM en pastille : rupture ou arrêt en alerte, tension en attention, lien vers la fiche. */
function badgeDisponibilite(d) {
  const classe = { 1: "alerte", 2: "attention", 3: "alerte" }[d.statut] || "gris";
  const depuis = d.debut ? ` depuis le ${afficher({ genre: "date" }, d.debut)}` : "";
  const titre = `Disponibilité publiée par l'ANSM${d.mise_a_jour ? `, mise à jour le ${afficher({ genre: "date" }, d.mise_a_jour)}` : ""}${d.cip13 ? "" : " (toutes les présentations)"}`;
  const texte = `${esc(d.libelle)}${depuis}`;
  return d.lien ? `<a class="badge petit ${classe}" href="${esc(d.lien)}" target="_blank" rel="noopener" title="${esc(titre)}">${texte} ↗</a>`
    : `<span class="badge petit ${classe}" title="${esc(titre)}">${texte}</span>`;
}

/** Carte « Référentiels officiels » : sur l'article, sa classe ATC ; sur une référence, ses codes (CIP, UCD, LPP)
 *  et son groupe générique. `nom` : « article » ou « reference ». */
async function decorerArticleOfficiel(form, article, nom = "article") {
  const ref = nom === "reference";
  const carte = $(`.champ[data-col="${ref ? "observations" : "code_atc"}"]`, form)?.closest(".carte");
  if (!carte) return;
  $(".officiel", carte)?.remove();
  const titreBloc = $("legend", carte);
  (titreBloc || carte).insertAdjacentHTML(titreBloc ? "afterend" : "afterbegin", `<div class="officiel"><div class="officiel-tete"><strong>Référentiels officiels</strong>
    <button type="button" class="petit" id="chercher-officiel">Chercher un code…</button></div><div class="officiel-corps">…</div></div>`);
  $("#chercher-officiel", carte).addEventListener("click", () => { passerEnSaisie(); ouvrirRechercheOfficielle(form, nom); });
  // La carte n'est plus vide : elle reste visible en lecture.
  carte.classList.remove("vide-lecture");
  carte.closest(".theme")?.classList.remove("vide-lecture");
  if (ref) {
    // Les champs d'un produit se montrent selon le type de produit de son article.
    const id = form.elements.article_id && form.elements.article_id.value;
    const a = id ? await api(`/api/e/article/${id}`).catch(() => null) : null;
    form.dataset.nature = a ? a.nature : "";
    form.dataset.article = a ? JSON.stringify({ designation: a.designation, code_atc: a.code_atc, liste: a.liste,
      prescription_restreinte: a.prescription_restreinte }) : "";
    appliquerConditions();
  }
  if (!article) { $(".officiel-corps", carte).innerHTML = `<p class="discret">${ref ? "Choisissez le CIP, l'UCD ou la LPP dans les référentiels officiels : la désignation et le laboratoire suivent." : "Choisissez la classe ATC dans la classification officielle."}</p>`; return; }
  const d = await api(`/api/officiel/${nom}/${article.id}`);
  const date = (v) => (v ? afficher({ genre: "date" }, v) : "");
  const eur = (v) => (v === null || v === undefined ? "" : `${Number(v).toLocaleString("fr-FR", { minimumFractionDigits: 2 })} €`);
  const lignes = [];
  const alerte = (t) => `<span class="badge petit alerte">${esc(t)}</span>`;
  const info = (t) => `<span class="badge petit">${esc(t)}</span>`;
  const sansImport = (src) => !(d.imports || {})[src];
  if (!ref && article.code_atc) {
    // Le niveau le plus fin ; les niveaux supérieurs dans une bulle au survol du code.
    const n = d.atc && d.atc[d.atc.length - 1];
    lignes.push(n
      ? `<div><b>ATC</b> ${bulle(`<b class="code-officiel">${esc(n.code)}</b>`, "Classification ATC",
          d.atc.map((x) => [x.code, libelleCourt(x.libelle)]))} ${esc(libelleCourt(n.libelle))}</div>`
      : `<div><b>ATC</b> ${esc(article.code_atc)} ${sansImport("ref_atc") ? info("classification non importée") : alerte("classe inconnue")}</div>`);
  }
  if (article.lpp) {
    const l = d.lpp && d.lpp.ligne;
    lignes.push(l ? `<div><b>LPP</b> ${bulle(`<b class="code-officiel">${esc(l.code)}</b>`, "Arborescence de la LPP",
          [...(d.lpp.arbo || []).map((x) => [x.chemin, libelleCourt(x.libelle.replace(/^TITRE \d+ : /, ""))]), [l.code, libelleCourt(l.libelle)]])}
        ${esc(l.libelle)} · ${eur(l.tarif)}${l.en_sus ? " " + info("en sus") : ""}
        ${l.date_fin && l.date_fin < dateReference() ? alerte(`fin de prise en charge le ${date(l.date_fin)}`) : ""}</div>`
      : `<div><b>LPP</b> ${esc(article.lpp)} ${sansImport("ref_lpp") ? info("nomenclature non importée") : alerte("code inconnu de la nomenclature")}</div>`);
  }
  if (article.ucd7 || article.ucd13) {
    const u = d.ucd;
    lignes.push(u ? `<div><b>UCD</b> ${esc(u.ucd7)} · ${esc(u.libelle)}${u.laboratoire ? ` · ${esc(u.laboratoire)}` : ""}${u.prix_ht ? ` · ${eur(u.prix_ht)} HT` : ""}
        ${u.en_sus ? info("en sus") : u.en_sus_smr ? info("en sus en SMR seulement") : ""}${u.dci ? ` · <span class="discret">${esc(u.dci)}</span>` : ""}${u.radie_le ? alerte(`radiée le ${date(u.radie_le)}`) : ""}
        ${u.code_atc ? `<span class="discret"> · ATC officiel ${esc(u.code_atc)}</span>` : ""}</div>`
      : `<div><b>UCD</b> ${esc(article.ucd7 || article.ucd13)} ${sansImport("ref_ucd") ? info("référentiel non importé") : alerte("UCD inconnue")}</div>`);
  }
  if (article.cip13 || article.cip7) {
    const c = d.cip;
    lignes.push(c ? `<div><b>CIP</b> ${esc(c.cip13)}${c.cip7 ? ` (${esc(c.cip7)})` : ""} · ${esc(c.specialite || "")}${c.presentation && c.presentation !== c.specialite ? ` · ${esc(c.presentation)}` : ""}
        ${c.titulaire ? ` · <span class="discret">${esc(c.titulaire)}</span>` : ""}${c.prix ? ` · ${eur(c.prix)}` : ""}
        ${c.commercialise && /arr[eê]t/i.test(c.commercialise) ? alerte(c.commercialise) : ""}${c.etat && /abrog|retir/i.test(c.etat) ? alerte(c.etat) : ""}
        ${c.agrement_collectivites === false ? alerte("non agréée aux collectivités") : ""}${c.surveillance_renforcee ? `<span class="badge petit attention" title="Triangle noir">▼ surveillance renforcée</span>` : ""}
        ${d.disponibilite ? badgeDisponibilite(d.disponibilite) : ""}${d.mitm ? ` <span class="badge petit" title="Médicament d'intérêt thérapeutique majeur (ANSM), publié le ${esc(date(d.mitm.publie_le))}">MITM</span>` : ""}</div>`
      : `<div><b>CIP</b> ${esc(article.cip13 || article.cip7)} ${sansImport("ref_cip") ? info("référentiel non importé") : alerte("présentation inconnue")}</div>`);
  }
  if (ref && (d.cpd || []).length) {
    // Conditions de délivrance, et le classement qui s'en déduit, comparé à celui de l'article.
    const a = form.dataset.article ? JSON.parse(form.dataset.article) : {};
    const choix = (col, v) => ((etat.entites.article.champs.find((x) => x.col === col) || {}).extra || []).find(([k]) => k === v)?.[1] || v;
    const ecarts = [ecartListe(a.liste, d.liste) && `l'article est classé « ${choix("liste", a.liste)} »`,
      d.prescription && a.prescription_restreinte && d.prescription !== a.prescription_restreinte
        && `prescription de l'article : « ${choix("prescription_restreinte", a.prescription_restreinte)} »`].filter(Boolean);
    lignes.push(`<div><b>Délivrance</b> ${d.liste ? `<b>${esc(LISTES_BDPM[d.liste] || d.liste)}</b>` : ""}
      ${d.cpd.filter((x) => !/^(liste I|liste II|stup.fiants)$/i.test(x)).map(esc).join(" · ")}
      ${ecarts.length ? alerte(`à vérifier : ${ecarts.join(", ")}`) : ""}</div>`);
  }
  if (ref && (d.avis || []).length) {
    lignes.push(`<div><b>HAS</b> ${d.avis.map((h) => `<span title="${esc(h.libelle || "")}">${esc(h.avis)} ${esc(h.avis === "ASMR" ? h.valeur : (h.valeur || "").toLowerCase())}</span>`).join(" · ")}
      <span class="discret">· ${esc(d.avis[0].motif || "avis")} du ${esc(date(d.avis[0].date_avis))}</span>
      ${d.avis[0].lien ? `<a href="${esc(d.avis[0].lien)}" target="_blank" rel="noopener">avis de la commission ↗</a>` : ""}</div>`);
  }
  if (ref && d.eudamed) lignes.push(`<div><b>EUDAMED</b> ${ligneEudamed(d.eudamed)}${boutonMajEudamed(article.id)}</div>`);
  if (ref && d.generique) {
    const types = { 0: "princeps", 1: "générique", 2: "complémentarité posologique", 4: "substituable" };
    lignes.push(`<div><b>Groupe</b> ${esc(libelleCourt(d.generique.libelle))} ${info(types[d.generique.type] || "")}</div>`);
  }
  $(".officiel-corps", carte).innerHTML = lignes.join("") || `<p class="discret">${ref ? "Aucun code officiel sur ce produit" : "Aucune classe ATC sur cet article"} : « Chercher un code… » pour en choisir un.</p>`;
  if (ref && d.eudamed) brancherMajEudamed(carte, { [article.id]: d.eudamed });
}

/** Recherche dans les référentiels officiels ; un clic remplit les codes de la fiche en cours de saisie (classe ATC
 *  d'un article ; CIP, UCD ou LPP d'une référence, avec sa désignation et son laboratoire). */
function ouvrirRechercheOfficielle(form, nom = "article") {
  const nature = form.elements.nature ? form.elements.nature.value : form.dataset.nature;
  const champsMed = natureCorrespond(["@medicament"], nature), champsDm = natureCorrespond(["@dm"], nature);
  const eudamed = ["eudamed", "EUDAMED (dispositifs)"];
  const types = nom === "article" ? (champsDm ? [eudamed, ["atc", "Classe ATC"]] : [["atc", "Classe ATC"]])
    : champsMed ? [["cip", "CIP (présentations)"], ["ucd", "UCD"], ["lpp", "LPP"]]
    : champsDm ? [eudamed, ["lpp", "LPP"], ["cip", "CIP (présentations)"], ["ucd", "UCD"]] : [["lpp", "LPP"], ["cip", "CIP (présentations)"], ["ucd", "UCD"], eudamed];
  const article = form.dataset.article ? JSON.parse(form.dataset.article) : {};
  const nomCherche = (form.elements.designation && form.elements.designation.value) || article.designation || "";
  const voile = document.createElement("div");
  voile.className = "voile";
  voile.innerHTML = `<div class="fenetre moyenne" role="dialog" aria-modal="true">
    <div class="fenetre-tete"><h2>Référentiels officiels</h2><span class="espace"></span><button type="button" class="discret icone fermer" title="Fermer">✕</button></div>
    <div class="ligne-champs"><select id="ro-type">${types.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
      <input type="search" id="ro-q" placeholder="Code ou libellé…" value="${esc(nomCherche.split(" ")[0])}" autocomplete="off"></div>
    <div id="ro-resultats" class="ro-resultats"></div>
    <p class="texte-aide">Un clic reprend les codes dans la fiche (à enregistrer ensuite). Un produit n'appartient qu'à un article : ses codes sont uniques dans le référentiel.</p></div>`;
  document.body.appendChild(voile);
  const fermer = () => voile.remove();
  $(".fermer", voile).addEventListener("click", fermer);
  let jeton = 0;
  const chercher = async () => {
    const q = $("#ro-q", voile).value.trim(), type = $("#ro-type", voile).value, mien = ++jeton;
    if (q.length < 2) { $("#ro-resultats", voile).innerHTML = `<p class="discret">Au moins 2 caractères.</p>`; return; }
    const lignes = await api(`/api/officiel/recherche?type=${type}&q=${encodeURIComponent(q)}`);
    if (mien !== jeton) return;
    const rendu = {
      cip: (r) => [`${r.cip13}${r.cip7 ? ` · ${r.cip7}` : ""}`, `${r.specialite || ""}${r.presentation && r.presentation !== r.specialite ? ` – ${r.presentation}` : ""}`, [r.titulaire, r.commercialise].filter(Boolean).join(" · ")],
      ucd: (r) => [r.ucd7, r.libelle, [r.dci, r.laboratoire, r.en_sus ? "en sus" : r.en_sus_smr ? "en sus en SMR seulement" : "", r.radie_le ? "radiée" : ""].filter(Boolean).join(" · ")],
      atc: (r) => [r.code, r.libelle, `niveau ${r.niveau}`],
      lpp: (r) => [r.code, r.libelle, [r.chapitre, r.tarif ? `${r.tarif} €` : "", r.en_sus ? "en sus" : "", r.date_fin ? `fin ${r.date_fin}` : ""].filter(Boolean).join(" · ")],
      eudamed: (r) => [r.primary_di, nomDispositif(r), [r.fabricant, r.reference_fabricant && `réf. ${r.reference_fabricant}`, r.classe,
        r.sterile ? "stérile" : "", r.implantable ? "implantable" : "", r.sur_le_marche ? "" : "retiré du marché"].filter(Boolean).join(" · ")],
    }[type];
    $("#ro-resultats", voile).innerHTML = lignes.length ? lignes.map((r, i) => {
      const [code, lib, plus] = rendu(r);
      return `<button type="button" class="ro-ligne" data-i="${i}"><b>${esc(code)}</b> ${esc(lib)}<span class="discret">${esc(plus)}</span></button>`;
    }).join("") : `<p class="discret">Rien trouvé.</p>`;
    for (const b of $$(".ro-ligne", voile)) {
      b.addEventListener("click", () => {
        const r = lignes[Number(b.dataset.i)];
        const poser = (col, v) => { if (form.elements[col] && v) { form.elements[col].value = v; } };
        // Nom et laboratoire : repris seulement s'ils sont vides (la base les complète aussi à l'enregistrement).
        const completer = (col, v) => { if (form.elements[col] && !form.elements[col].value && v) form.elements[col].value = v; };
        // L'UCD 13 d'une autre UCD est effacée : la base la recalcule d'après l'UCD 7.
        if (r.ucd7 && form.elements.ucd13 && !form.elements.ucd13.value.includes(r.ucd7)) form.elements.ucd13.value = "";
        if (type === "cip") { poser("cip13", r.cip13); poser("cip7", r.cip7); poser("ucd7", r.ucd7); completer("designation", r.specialite); completer("laboratoire", r.titulaire); }
        if (type === "ucd") { poser("ucd7", r.ucd7); poser("ucd13", r.ucd13); completer("designation", r.libelle); completer("laboratoire", r.laboratoire); }
        if (type === "atc") poser("code_atc", r.code);
        if (type === "lpp") poser("lpp", r.code);
        if (type === "eudamed") {
          completer("designation", nomDispositif(r)); completer("laboratoire", r.fabricant); completer("reference_fabricant", r.reference_fabricant);
          poser("classe_dm", r.classe_dm);
          if (form.elements.sterile && r.sterile !== null) form.elements.sterile.checked = r.sterile;
        }
        form.dispatchEvent(new Event("input"));
        form.dispatchEvent(new Event("change"));
        fermer();
        message(type === "eudamed" && nom === "reference"
          ? `Repris d'EUDAMED : vérifiez, enregistrez, puis ajoutez l'IUD-ID ${r.primary_di} dans les codes-barres du produit.`
          : "Codes repris du référentiel officiel : vérifiez, puis enregistrez.", "ok");
      });
    }
  };
  $("#ro-q", voile).addEventListener("input", chercher);
  $("#ro-type", voile).addEventListener("change", chercher);
  $("#ro-q", voile).focus();
  chercher();
}

// ------------------------------------------------------------------ Vue unifiée des codes

/** Articles de référentiels différents qui portent un même code : regroupés en « produits ». */
async function pageCodes() {
  const v = lireReglages("codes", (etat.codes ??= { q: "" }), { q: "" });
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Vue unifiée des codes</h1>
      <span class="compte">Un même produit (GTIN, EAN, CIP, UCD, IUD-ID) déclaré dans plusieurs référentiels</span></div>
    <div class="ligne-champs"><label class="filtre"><span>Identifier un code-barres (douchette ou saisie, puis Entrée)</span>
      <input type="search" id="codes-identifier" placeholder="EAN, CIP, IUD-ID, DataMatrix (01)…(17)…(10)…" autocomplete="off"></label></div>
    <div id="codes-identite"></div>
    <div class="ligne-champs"><label class="filtre"><span>Code, désignation ou code article</span>
      <input type="search" id="codes-q" value="${esc(v.q)}" placeholder="Vide : codes partagés entre référentiels"></label></div>
    <div id="codes-liste"></div>`;
  $("#codes-identifier").addEventListener("keydown", async (ev) => {
    if (ev.key !== "Enter" || !ev.target.value.trim()) return;
    ev.preventDefault();
    const zone = $("#codes-identite");
    zone.innerHTML = `<p class="discret">Recherche…</p>`;
    try { zone.innerHTML = await ficheIdentite(ev.target.value, "oui"); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; }
    ev.target.select();
  });
  let jeton = 0;
  const dessiner = async () => {
    const mien = ++jeton;
    noterReglages("codes", v, { q: "" });
    const lignes = await api(`/api/codes_unifies${v.q.trim() ? `?q=${encodeURIComponent(v.q.trim())}` : ""}`);
    if (mien !== jeton) return;
    // Regroupement : deux articles reliés par un code commun forment un même produit.
    const parent = new Map();
    const racine = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
    for (const l of lignes) { if (!parent.has(`a${l.article_id}`)) parent.set(`a${l.article_id}`, `a${l.article_id}`); if (!parent.has(l.cle)) parent.set(l.cle, l.cle); }
    for (const l of lignes) parent.set(racine(`a${l.article_id}`), racine(l.cle));
    const groupes = new Map();
    for (const l of lignes) {
      const g = racine(l.cle);
      if (!groupes.has(g)) groupes.set(g, { codes: new Map(), articles: new Map() });
      const x = groupes.get(g);
      x.codes.set(l.cle, l);
      x.articles.set(l.article_id, l);
    }
    const nature = (c) => ((etat.natures || []).find((n) => n.code === c) || { libelle: c }).libelle;
    const liste = [...groupes.values()].sort((a, b) => b.articles.size - a.articles.size);
    $("#codes-liste").innerHTML = liste.length ? liste.map((g) => {
      const arts = [...g.articles.values()];
      const officiel = [...g.codes.values()].map((c) => c.officiel).find(Boolean);
      const desig = new Set(arts.map((a) => a.designation.trim().toLowerCase())).size > 1;
      const natures = new Set(arts.map((a) => a.nature)).size > 1;
      return `<section class="code-groupe">
        <div class="code-tete">${[...g.codes.values()].map((c) => `<span class="plan-puce"><b>${esc(c.type.toUpperCase())}</b> ${esc(c.code)}</span>`).join("")}
          ${officiel ? `<span class="discret">${esc(officiel)}</span>` : ""}
          <span class="espace"></span>${arts.length > 1 ? `<span class="badge petit">${arts.length} articles</span>` : ""}
          ${natures ? `<span class="badge petit alerte">types de produit différents</span>` : desig ? `<span class="badge petit attention">désignations différentes</span>` : ""}</div>
        <table class="vs-lignes"><tbody>${arts.map((a) => `<tr><td class="court">${esc(a.referentiel)}</td>
          <td><a href="#article/${a.article_id}">${codeHtml(a.article)} ${esc(a.designation)}</a>${a.actif ? "" : ` <span class="badge petit">archivé</span>`}</td>
          <td class="court">${esc(nature(a.nature))}</td><td class="num">${nf.format(Number(a.stock))} en stock</td></tr>`).join("")}</tbody></table></section>`;
    }).join("") : `<p class="vide">${v.q.trim() ? "Aucun article ne porte ce code." : "Aucun code n'est encore partagé entre référentiels : renseignez les GTIN, CIP ou UCD des articles (« Chercher un code… » sur la fiche article)."}</p>`;
  };
  $("#codes-q").addEventListener("input", (ev) => { v.q = ev.target.value; dessiner(); });
  dessiner();
}

// ------------------------------------------------------------------ Scan : code-barres, DataMatrix GS1

const AI_FIXES = { "00": 18, "01": 14, "02": 14, "11": 6, "12": 6, "13": 6, "15": 6, "16": 6, "17": 6, "20": 2 };

/** Lit un code scanné : GS1 entre parenthèses « (01)…(17)…(10)… », GS1 brut (séparateur GS) ou
 *  simple code-barres (EAN, CIP, code interne). Rend { gtin, peremption, lot, serie, brut }. */
function lireCodeScanne(texte) {
  let s = (texte || "").trim().replace(/^\]d2|^\]C1|^\]Q3/, "").replace(/<GS>|\u001d|\|/g, "\u001d");
  const r = { brut: s.replace(/\u001d/g, "") };
  const ai = {};
  if (/^\(\d{2,4}\)/.test(s)) {
    for (const m of s.matchAll(/\((\d{2,4})\)([^(]*)/g)) ai[m[1]] = m[2].trim();
  } else if (/^0[12]\d{14}/.test(s.replace(/^\u001d/, ""))) {
    s = s.replace(/^\u001d/, "");
    while (s.length) {
      const code = s.slice(0, 2);
      if (AI_FIXES[code]) { ai[code] = s.slice(2, 2 + AI_FIXES[code]); s = s.slice(2 + AI_FIXES[code]); }
      else {
        const k = ["240", "241", "710", "711", "712", "713", "714"].find((p) => s.startsWith(p)) || code;
        const fin = s.indexOf("\u001d");
        ai[k] = fin < 0 ? s.slice(k.length) : s.slice(k.length, fin);
        s = fin < 0 ? "" : s.slice(fin + 1);
      }
      if (s.startsWith("\u001d")) s = s.slice(1);
    }
  } else {
    return { ...r, code: r.brut };
  }
  const date = (v) => {
    if (!/^\d{6}$/.test(v || "")) return null;
    const a = 2000 + Number(v.slice(0, 2)), m = Number(v.slice(2, 4));
    const j = v.slice(4) === "00" ? new Date(a, m, 0).getDate() : Number(v.slice(4));
    return `${a}-${String(m).padStart(2, "0")}-${String(j).padStart(2, "0")}`;
  };
  r.gtin = ai["01"] || ai["02"] || null;
  r.peremption = date(ai["17"]);
  r.lot = ai["10"] || null;
  r.serie = ai["21"] || null;
  r.code = r.gtin || r.brut;
  const ordre = ["01", "02", "11", "17", "10", "21"];
  const rang = (k) => (ordre.includes(k) ? ordre.indexOf(k) : 99);
  r.gs1 = Object.keys(ai).sort((x, y) => rang(x) - rang(y)).map((k) => `(${k})${ai[k]}`).join("");
  return r;
}

/** Écoute une barre « Scanner » : chaque code lu est traité à son tour par `traiter(lu, dire)`. Le champ se vide aussitôt :
 *  les boîtes scannées pendant un traitement (ou un choix d'article) attendent, et leurs erreurs restent affichées. */
function ecouterScan(barre, traiter) {
  const entree = $("input", barre), msg = $(".scan-message", barre);
  let file = Promise.resolve(), attente = 0, erreurs = [];
  const dire = (t, genre = "") => {
    if (genre === "erreur") erreurs.push(t);
    msg.className = `scan-message ${erreurs.length ? "erreur" : genre}`;
    msg.textContent = [...erreurs, genre === "erreur" ? "" : t].filter(Boolean).join(" · ");
  };
  entree.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    const texte = entree.value, lu = { ...lireCodeScanne(texte), texte };
    if (!lu.code) return;
    entree.value = "";
    if (!attente++) { erreurs = []; dire(""); }
    file = file.then(async () => {
      try { if (barre.isConnected) await traiter(lu, dire); } catch (err) { dire(err.message, "erreur"); }
      attente--;
    });
  });
}

/** Article que désigne un code scanné ; null si aucun, ou si l'on renonce. Quand plusieurs le portent (référentiels
 *  différents), on garde ceux qui sont attendus, puis (en sortie) ceux qui ont le lot lu ou du stock, puis celui déjà
 *  saisi (`deja`) ; s'il en reste plusieurs, on choisit. `stock` : filtre du stock regardé ; `attendus`, `deja` : ids. */
async function articleScanne(barre, lu, dire, { magasin, stock, sortie, attendus = new Set(), deja = new Set() }) {
  const url = `/api/codes/trouver?code=${encodeURIComponent(lu.code)}`;
  let articles = await api(magasin ? `${url}&magasin_id=${magasin}` : url);
  if (!articles.length && magasin) articles = await api(url);
  if (!articles.length) {
    const entree = $("input", barre);
    dire(`Code ${lu.code} : aucun article ne le porte. Ajoutez-le sur la fiche article (section Codes-barres)${sortie || etat.lectureSeule ? "" : ", ou créez l'article"}.`, "erreur");
    const boutonCreer = () => {
      if (sortie || etat.lectureSeule) return;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "petit";
      b.textContent = "Créer l'article…";
      b.title = "Assistant de création d'après les référentiels ; le code est ensuite relu";
      b.addEventListener("click", () => ouvrirAssistantCreation({ code: lu.texte || lu.code, surCreation: () => {
        entree.value = lu.texte || lu.code;
        entree.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      } }));
      $(".scan-message", barre).append(" ", b);
    };
    boutonCreer();
    identifierEnBref(lu.texte || lu.code).then((t) => { if (t) { dire(t, "erreur"); boutonCreer(); } });
    if (!entree.value) { entree.value = lu.texte; entree.select(); }
    return null;
  }
  const garder = (test) => { const l = articles.filter(test); if (l.length) articles = l; };
  garder((a) => attendus.has(a.id));
  if (articles.length > 1 && stock) {
    await Promise.all(articles.map(async (a) => {
      a.stock = (await api(`/api/e/stock?${new URLSearchParams({ article_id: a.id, ...stock })}`)).filter((s) => Number(s.quantite) > 0);
    }));
    if (sortie) {
      garder((a) => a.stock.length);
      if (lu.lot) garder((a) => a.stock.some((s) => s.lot === lu.lot));
    }
  }
  garder((a) => deja.has(a.id));
  return articles.length > 1 ? choisirArticleScanne(barre, lu, dire, articles) : articles[0];
}

/** Plusieurs articles possibles : un bouton chacun sous la barre. Le champ garde la main (la douchette valide par Entrée). */
async function choisirArticleScanne(barre, lu, dire, articles) {
  const unites = await Promise.all(articles.map((a) => a.stock && api(`/api/e/article/${a.id}`).then((x) => x.unite_stock)));
  return new Promise((fini) => {
    const zone = document.createElement("div");
    zone.className = "scan-choix";
    zone.innerHTML = `<span>Le code ${esc(lu.code)} désigne plusieurs articles. Lequel ?</span>${articles.map((a, i) => `<button type="button" data-i="${i}">${codeHtml(a.code)} ${esc(a.designation)}
      <span class="discret">${esc(a.referentiel)}${a.stock ? ` · stock ${esc(enUnites(a.stock.reduce((n, s) => n + Number(s.quantite), 0), unites[i]))}` : ""}</span></button>`).join("")}
      <button type="button" class="discret">Ne pas compter</button>`;
    barre.append(zone);
    for (const b of $$("button", zone)) b.addEventListener("click", () => {
      zone.remove();
      $("input", barre).focus();
      if (!b.dataset.i) dire(`Code ${lu.code} non compté`, "erreur");
      fini(b.dataset.i ? articles[b.dataset.i] : null);
    });
  });
}

// ------------------------------------------------------------------ Sociétés des référentiels officiels

/** Titulaires d'AMM (CIP) et fabricants (LPP) : on coche, on crée les fiches fournisseurs (nom seul :
 *  les référentiels ne donnent ni adresse ni SIRET, à compléter ensuite). */
async function pageSocietes() {
  const v = lireReglages("societes", (etat.societes ??= { q: "", masquer: true }), { q: "", masquer: true });
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Sociétés des référentiels officiels</h1>
      <span class="compte">Titulaires d'AMM (BDPM) et fabricants de la LPP, à reprendre comme fournisseurs</span></div>
    <div class="ligne-champs">
      <label class="filtre"><span>Nom</span><input type="search" id="soc-q" value="${esc(v.q)}" placeholder="Stryker, Biogaran…"></label>
      <label class="case"><input type="checkbox" id="soc-masquer" ${v.masquer ? "checked" : ""}> Masquer celles déjà fournisseurs</label>
      <span class="espace"></span>
      <button type="button" class="principal" id="soc-creer" disabled>Créer les fiches cochées</button>
    </div>
    <p class="texte-aide">Classées par poids : codes LPP en sus, présentations commercialisées, codes LPP. Seul le nom est repris
      (les noms de la LPP sont parfois tronqués à 80 caractères : vérifiez-les) ; adresse, SIRET et contacts sont à compléter sur la fiche.</p>
    <p id="soc-message"></p><div id="soc-liste"></div>`;
  let lignes = [], jeton = 0;
  const dessiner = async () => {
    const mien = ++jeton;
    noterReglages("societes", v, { q: "", masquer: true });
    const l = await api(`/api/officiel/societes?limite=400${v.q.trim() ? `&q=${encodeURIComponent(v.q.trim())}` : ""}`);
    if (mien !== jeton) return;
    lignes = v.masquer ? l.filter((x) => !x.fournisseur_id) : l;
    const types = etat.entites.fournisseur.champs.find((c) => c.col === "type").extra;
    const typeDefaut = (x) => (x.sources.includes("cip") ? "laboratoire" : "fournisseur");
    $("#soc-liste").innerHTML = lignes.length ? `<div class="tableau"><table><thead><tr><th></th><th>Société</th><th>Source</th>
        <th class="num">Présentations commercialisées</th><th class="num">Codes LPP</th><th class="num">dont en sus</th><th>Exemples</th><th>Créer comme</th></tr></thead><tbody>
      ${lignes.map((x, i) => `<tr><td>${x.fournisseur_id ? `<a href="#fournisseur/${x.fournisseur_id}">fiche</a>` : `<input type="checkbox" data-i="${i}" aria-label="Choisir ${esc(x.nom)}">`}</td>
        <td><b>${esc(x.nom)}</b></td><td class="court">${x.sources.map((s) => `<span class="plan-puce">${s === "cip" ? "CIP (BDPM)" : "LPP"}</span>`).join("")}</td>
        <td class="num">${x.commercialisees || ""}</td><td class="num">${x.codes_lpp || ""}</td><td class="num">${x.en_sus || ""}</td>
        <td><span class="discret">${esc((x.exemples || []).map(libelleCourt).join(" · "))}</span></td>
        <td>${x.fournisseur_id ? `<span class="discret">déjà fournisseur</span>`
          : `<select data-type="${i}">${types.map(([k, lib]) => `<option value="${k}" ${k === typeDefaut(x) ? "selected" : ""}>${esc(lib)}</option>`).join("")}</select>`}</td></tr>`).join("")}
      </tbody></table></div>` : `<p class="vide">Aucune société${v.q ? " pour cette recherche" : ""}${v.masquer ? " qui ne soit déjà fournisseur" : ""}.</p>`;
    const majBouton = () => {
      const n = $$("#soc-liste input[data-i]:checked").length;
      $("#soc-creer").disabled = !n;
      $("#soc-creer").textContent = n ? `Créer ${n} fiche${n > 1 ? "s" : ""}` : "Créer les fiches cochées";
    };
    for (const c of $$("#soc-liste input[data-i]")) c.addEventListener("change", majBouton);
    majBouton();
  };
  $("#soc-q").addEventListener("input", (ev) => { v.q = ev.target.value; dessiner(); });
  $("#soc-masquer").addEventListener("change", (ev) => { v.masquer = ev.target.checked; dessiner(); });
  $("#soc-creer").addEventListener("click", async () => {
    const choisies = $$("#soc-liste input[data-i]:checked").map((c) => Number(c.dataset.i));
    const faites = [], erreurs = [];
    for (const i of choisies) {
      const x = lignes[i];
      try {
        await api("/api/e/fournisseur", { method: "POST", body: JSON.stringify({ raison_sociale: x.nom, type: $(`[data-type="${i}"]`).value, actif: true }) });
        faites.push(x.nom);
      } catch (err) { erreurs.push(`${x.nom} : ${err.message}`); }
    }
    oublierEtiquettes("fournisseur");
    $("#soc-message").innerHTML = (faites.length ? `<span class="message ok">${faites.length} fiche${faites.length > 1 ? "s" : ""} créée${faites.length > 1 ? "s" : ""} : ${esc(faites.join(", "))}.</span> ` : "")
      + (erreurs.length ? `<span class="message erreur">${esc(erreurs.join(" ; "))}</span>` : "");
    dessiner();
  });
  dessiner();
}

// ------------------------------------------------------------------ Identifier un code : référentiels et sources en ligne

/** Nom d'un dispositif d'EUDAMED : nom commercial et désignation, sans redite. */
function nomDispositif(e) {
  const n = (e.nom_commercial || "").trim(), d = (e.designation || "").trim();
  if (!n || d.toLowerCase().includes(n.toLowerCase())) return d || n || e.modele || "";
  return d && !n.toLowerCase().includes(d.toLowerCase()) ? `${n} – ${d}` : n;
}

/** Une ligne lisible sur un dispositif d'EUDAMED : nom, fabricant, référence, classe, propriétés, statut. */
function ligneEudamed(e) {
  const info = (t) => `<span class="badge petit">${esc(t)}</span>`;
  const niveau = e.niveau === "conditionnement" ? " (code d'un conditionnement)" : e.niveau === "unite" ? " (unité d'utilisation)" : "";
  return `<b class="code-officiel">${esc(e.primary_di)}</b>${esc(niveau)} · ${esc(nomDispositif(e))}
    ${e.fabricant ? ` · <span class="discret">${esc(e.fabricant)}${e.srn ? ` (${esc(e.srn)})` : ""}</span>` : ""}
    ${e.reference_fabricant ? ` · réf. ${esc(e.reference_fabricant)}` : ""}${e.classe ? ` ${info(e.classe)}` : ""}
    ${e.sterile ? info("stérile") : ""}${e.implantable ? info("implantable") : ""}${e.latex ? info("latex") : ""}
    ${e.emdn ? ` <span class="discret">EMDN ${esc(e.emdn)}</span>` : ""}
    ${e.sur_le_marche === false ? `<span class="badge petit alerte">${esc(e.statut || "retiré du marché")}</span>` : ""}
    ${e.legislation && !/^(MDR|IVDR)/.test(e.legislation) ? ` <span class="discret">· ${esc(e.legislation.replace(/ \(.*/, ""))} (ancien régime)</span>` : ""}
    ${e.ajoute_le ? ` <span class="badge petit">nouveau dans EUDAMED le ${esc(dateFr(e.ajoute_le))}</span>` : e.modifie_le ? ` <span class="discret">· modifié dans EUDAMED le ${esc(dateFr(e.modifie_le))}</span>` : ""}`;
}

/** Bouton « Mettre à jour d'après EUDAMED » d'un produit dont un code-barres est connu d'EUDAMED. */
const boutonMajEudamed = (referenceId) => (etat.lectureSeule ? ""
  : ` <button type="button" class="petit" data-maj-eudamed="${referenceId}" title="Comparer le produit et l'article à EUDAMED, et reprendre ce qui diffère">Mettre à jour d'après EUDAMED</button>`);

function brancherMajEudamed(zone, dispositifs) {
  for (const b of $$("[data-maj-eudamed]", zone)) {
    b.addEventListener("click", (ev) => { ev.stopPropagation(); majEudamed(Number(b.dataset.majEudamed), dispositifs[b.dataset.majEudamed]); });
  }
}

/** Ligne EUDAMED de la fiche article (lecture) : le dispositif de chaque produit dont un code-barres est connu. */
async function completerEudamed(a) {
  if (natureCorrespond(["@medicament"], a.nature)) return;
  const refs = await api(`/api/e/reference?article_id=${a.id}&limit=50`).catch(() => []);
  const actives = refs.filter((r) => r.actif);
  const trouves = (await Promise.all(actives.map((r) => api(`/api/officiel/reference/${r.id}`).then((d) => [r, d.eudamed]).catch(() => [r, null]))))
    .filter(([, e]) => e);
  const carte = $("#carte-article .fa-carte");
  if (!trouves.length || !carte || etat.fiche !== a) return;
  const dispositifs = Object.fromEntries(trouves.map(([r, e]) => [r.id, e]));
  carte.insertAdjacentHTML("beforeend", `<div class="entier" id="ca-eudamed"><label>EUDAMED</label>${trouves.map(([r, e]) =>
    `<span>${actives.length > 1 ? `${codeHtml(r.code)} ` : ""}${ligneEudamed(e)}${boutonMajEudamed(r.id)}</span>`).join("")}</div>`);
  brancherMajEudamed($("#ca-eudamed"), dispositifs);
}

/** Compare un produit (et son article) au dispositif d'EUDAMED, et enregistre les champs cochés. Ne remplace pas une
 *  classe plus précise (I stérile, I avec mesurage) par « I ». */
async function majEudamed(referenceId, e) {
  const r = await api(`/api/e/reference/${referenceId}`);
  const a = await api(`/api/e/article/${r.article_id}`);
  const dm = natureCorrespond(["@dm"], a.nature);
  const ouiNon = (v) => (v === true ? "oui" : v === false ? "non" : "");
  const classe = /^I[sm]$/.test(a.classe_dm || "") && e.classe_dm === "I" ? null : e.classe_dm;
  const champs = [
    ["reference", "designation", "Désignation du produit", r.designation, nomDispositif(e)],
    ["reference", "laboratoire", "Fabricant", r.laboratoire, e.fabricant],
    ["reference", "reference_fabricant", "Référence fabricant", r.reference_fabricant, e.reference_fabricant],
    ...(dm ? [["article", "classe_dm", "Classe du DM", a.classe_dm, classe], ["article", "sterile", "Stérile", a.sterile, e.sterile, ouiNon]] : []),
  ].filter(([, , , actuel, nouveau]) => nouveau !== null && nouveau !== undefined && nouveau !== "" && String(actuel ?? "") !== String(nouveau));
  const retire = e.sur_le_marche === false ? `<p class="badge alerte">${esc(e.statut || "Retiré du marché")} dans EUDAMED</p>` : "";
  if (!champs.length) {
    message(`${r.code} est déjà à jour d'après EUDAMED${e.sur_le_marche === false ? ` (dispositif ${(e.statut || "retiré du marché").toLowerCase()})` : ""}.`, e.sur_le_marche === false ? "erreur" : "ok");
    return;
  }
  const voile = document.createElement("div");
  voile.className = "voile";
  voile.innerHTML = `<div class="fenetre moyenne" role="dialog" aria-modal="true">
    <div class="fenetre-tete"><h2>Mettre à jour d'après EUDAMED</h2><span class="espace"></span><button type="button" class="discret icone fermer" title="Fermer">✕</button></div>
    <p>${ligneEudamed(e)}</p>${retire}
    <table class="maj-eudamed"><thead><tr><th></th><th>Champ</th><th>Actuel</th><th>EUDAMED</th></tr></thead><tbody>
    ${champs.map(([fiche, col, lib, actuel, nouveau, vue = (v) => v], i) => `<tr><td><input type="checkbox" data-i="${i}" checked></td>
      <td>${esc(lib)} <span class="discret">${fiche === "article" ? `article ${esc(a.code)}, tous ses produits` : `produit ${esc(r.code)}`}</span></td>
      <td class="discret">${esc(vue(actuel) || "vide")}</td><td><b>${esc(vue(nouveau))}</b></td></tr>`).join("")}</tbody></table>
    <div class="actions"><button type="button" class="principal" id="maj-eudamed-ok">Enregistrer les champs cochés</button><button type="button" class="fermer">Annuler</button></div></div>`;
  document.body.appendChild(voile);
  const fermer = () => voile.remove();
  for (const b of $$(".fermer", voile)) b.addEventListener("click", fermer);
  $("#maj-eudamed-ok", voile).addEventListener("click", async () => {
    const corps = { reference: {}, article: {} };
    for (const c of $$("input[data-i]", voile)) if (c.checked) { const [fiche, col, , , nouveau] = champs[Number(c.dataset.i)]; corps[fiche][col] = nouveau; }
    try {
      if (Object.keys(corps.reference).length && !(await apiConfirme(`/api/e/reference/${r.id}`, "PUT", corps.reference))) return;
      if (Object.keys(corps.article).length) await api(`/api/e/article/${a.id}`, { method: "PUT", body: JSON.stringify(corps.article) });
      fermer();
      message(`Repris d'EUDAMED : ${[...Object.keys(corps.reference), ...Object.keys(corps.article)].length} champ(s) enregistré(s).`, "ok");
      router();
    } catch (err) { message(err.message, "erreur"); }
  });
}

/** Nature proposée pour un nouvel article d'après la source : « @medicament », « @dm » ou « economat » (circuit). Un
 *  dispositif implantable va au type de DM à traçabilité de bout en bout (DMI), les autres à un type sans. */
function natureProposee(champs, implantable) {
  const n = (etat.natures || []).filter((x) => x.actif !== false);
  const dm = (dmi) => n.find((x) => x.champs_dm && (x.tracabilite_minimale === "lot_ou_serie") === dmi);
  const t = champs === "@medicament" ? n.find((x) => x.champs_medicament) : champs === "@dm" ? dm(!!implantable) || n.find((x) => x.champs_dm)
    : champs === "economat" ? n.find((x) => x.circuit === "economat") : null;
  return t ? t.code : "";
}

/** Assistant de création ouvert sur le code lu : l'article naît avec ses produits et ses codes (CIP, IUD-ID, EAN). */
function lienCreerArticle(p, texte) {
  if (!p) return "";
  return `<a class="bouton petit" href="#creer?${new URLSearchParams({ code: texte.trim() })}">＋ Créer l'article</a>`;
}

/** Ce que l'on sait d'un code (texte lu par la douchette) : lecture GS1, BDPM, EUDAMED, sources en ligne. */
async function ficheIdentite(texte, enLigne = "auto") {
  const r = await api(`/api/identifier?en_ligne=${enLigne}&code=${encodeURIComponent(texte.trim())}`);
  const [articles] = await Promise.all([api(`/api/codes/trouver?code=${encodeURIComponent(r.lu.code)}`).catch(() => [])]);
  const lu = r.lu, l = [];
  const date = (v) => (v ? afficher({ genre: "date" }, v) : "");
  l.push(`<div><b>Lu</b> ${esc(lu.code)} <span class="discret">${esc({ gs1: "GS1", hibc: "HIBC", simple: "code simple" }[lu.norme] || "")}</span>
    ${lu.lot ? ` · lot ${esc(lu.lot)}` : ""}${lu.serie ? ` · série ${esc(lu.serie)}` : ""}${lu.peremption ? ` · péremption ${esc(date(lu.peremption))}` : ""}
    ${lu.cle_valide === false ? `<span class="badge petit alerte">clé de contrôle fausse : code mal lu ?</span>` : ""}</div>`);
  if (articles.length) l.push(`<div><b>Articles</b> ${articles.map((a) => `<a href="#article/${a.id}">${codeHtml(a.code)} ${esc(a.designation)}</a>
    <span class="discret">${esc(a.referentiel || "")}</span>`).join(" · ")}</div>`);
  if (r.cip) l.push(`<div><b>BDPM</b> ${esc(r.cip.cip13)} · ${esc(r.cip.specialite || "")}${r.cip.presentation ? ` · ${esc(r.cip.presentation)}` : ""}
    <span class="discret">· ${esc(r.cip.titulaire || "")}</span></div>`);
  if (r.eudamed) l.push(`<div><b>EUDAMED</b> ${ligneEudamed(r.eudamed)}</div>`);
  else if (!r.cip && !(r.imports || {}).ref_eudamed) l.push(`<div><b>EUDAMED</b> <span class="discret">non importé (outils/import_officiel.py)</span></div>`);
  for (const s of r.en_ligne || []) {
    const d = s.donnees || {};
    const corps = s.erreur ? `<span class="badge petit attention">${esc(s.erreur)}</span>`
      : !s.trouve ? `<span class="discret">inconnu</span>`
      : s.source === "gudid" ? `${esc([d.nom_commercial, d.designation].filter(Boolean).join(" – "))} · <span class="discret">${esc(d.fabricant || "")}</span>
          ${d.reference_fabricant || d.modele ? ` · réf. ${esc(d.reference_fabricant || d.modele)}` : ""}${d.gmdn ? ` <span class="discret">GMDN ${esc(d.gmdn)}</span>` : ""}
          ${d.sterile ? `<span class="badge petit">stérile</span>` : ""}${d.usage_unique ? `<span class="badge petit">usage unique</span>` : ""}
          ${(d.identifiants || []).filter((i) => i.quantite).map((i) => `<span class="discret"> · ${esc(i.di)} : ${esc(i.quantite)} × ${esc(i.contient || "")}</span>`).join("")}`
      : `${d.image ? `<img class="vignette-produit" src="${esc(d.image)}" alt="" loading="lazy">` : ""}${esc(d.nom || "")}${d.marque ? ` · <span class="discret">${esc(d.marque)}</span>` : ""}
          ${d.quantite ? ` · ${esc(d.quantite)}` : ""}${d.adresse ? ` · <a href="${esc(d.adresse)}" target="_blank" rel="noopener">fiche</a>` : ""}`;
    l.push(`<div><b>${esc(s.libelle)}</b> ${corps}${s.consulte_le && s.consulte_le !== "à l'instant" ? ` <span class="discret">(réponse du ${esc(date(s.consulte_le.slice(0, 10)))})</span>` : ""}</div>`);
  }
  if (!r.consultation_en_ligne && !r.cip && !r.eudamed) l.push(`<div class="discret">Consultation en ligne désactivée (Paramètres, Sources en ligne).</div>`);
  const p = r.proposition;
  return `<section class="code-groupe identite">${l.join("")}
    ${p && !articles.length ? `<div class="identite-pied"><span class="discret">D'après ${esc(p.source)} : ${esc(p.designation || "")}${p.laboratoire ? `, ${esc(p.laboratoire)}` : ""}${p.reference_fabricant ? `, réf. ${esc(p.reference_fabricant)}` : ""}</span>
      ${etat.lectureSeule ? "" : lienCreerArticle(p, texte)}</div>` : ""}
    ${!p && !articles.length ? `<div class="discret">Aucune source ne connaît ce code.</div>` : ""}</section>`;
}

/** Une phrase pour la barre de scan : ce qu'est le produit d'un code inconnu des articles (null si personne ne sait). */
async function identifierEnBref(texte) {
  try {
    const r = await api(`/api/identifier?code=${encodeURIComponent(texte)}`);
    const p = r.proposition;
    return p ? `C'est « ${p.designation}${p.laboratoire ? `, ${p.laboratoire}` : ""} » d'après ${p.source}.` : null;
  } catch { return null; }
}

// ------------------------------------------------------------------ Fiche fournisseur : répertoire des entreprises

/** Bouton « Répertoire des entreprises » sur la fiche fournisseur : SIRET, adresse, code postal, commune du siège. */
function decorerFournisseur(form) {
  const champ = $('.champ[data-col="raison_sociale"]', form);
  if (!champ || etat.lectureSeule) return;
  $(".repertoire", form)?.remove();
  champ.insertAdjacentHTML("beforeend", `<button type="button" class="petit discret repertoire" title="Siège de la société au répertoire des entreprises (INSEE) : SIRET et adresse">Répertoire des entreprises…</button>`);
  $(".repertoire", form).addEventListener("click", () => { passerEnSaisie(); ouvrirRepertoire(form); });
}

function ouvrirRepertoire(form) {
  const depart = (form.elements.siret && form.elements.siret.value) || (form.elements.raison_sociale && form.elements.raison_sociale.value) || "";
  const voile = document.createElement("div");
  voile.className = "voile";
  voile.innerHTML = `<div class="fenetre moyenne" role="dialog" aria-modal="true">
    <div class="fenetre-tete"><h2>Répertoire des entreprises</h2><span class="espace"></span><button type="button" class="discret icone fermer" title="Fermer">✕</button></div>
    <div class="ligne-champs"><input type="search" id="re-q" placeholder="Nom, SIREN ou SIRET…" value="${esc(depart)}" autocomplete="off"></div>
    <div id="re-resultats" class="ro-resultats"></div>
    <p class="texte-aide">Source : recherche d'entreprises de l'État (INSEE, siège de chaque société). Un clic reprend le SIRET et l'adresse du siège dans la fiche (à enregistrer ensuite).</p></div>`;
  document.body.appendChild(voile);
  const fermer = () => voile.remove();
  $(".fermer", voile).addEventListener("click", fermer);
  let jeton = 0, minuteur;
  const chercher = async () => {
    const q = $("#re-q", voile).value.trim(), mien = ++jeton;
    if (q.length < 3) { $("#re-resultats", voile).innerHTML = `<p class="discret">Au moins 3 caractères.</p>`; return; }
    $("#re-resultats", voile).innerHTML = `<p class="discret">Recherche…</p>`;
    let r;
    try { r = await api(`/api/en_ligne/entreprises?q=${encodeURIComponent(q)}`); }
    catch (err) { if (mien === jeton) $("#re-resultats", voile).innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
    if (mien !== jeton) return;
    const lignes = r.trouve ? r.donnees : [];
    $("#re-resultats", voile).innerHTML = lignes.length ? lignes.map((e, i) => `<button type="button" class="ro-ligne" data-i="${i}">
        <b>${esc(e.nom)}</b> ${e.actif ? "" : `<span class="badge petit alerte">cessée</span>`}
        <span class="discret">SIRET ${esc(e.siret || "?")} · ${esc([e.adresse, [e.code_postal, e.commune].filter(Boolean).join(" "), e.pays].filter(Boolean).join(", "))} · NAF ${esc(e.naf || "")}</span></button>`).join("")
      : `<p class="discret">Rien trouvé.</p>`;
    for (const b of $$(".ro-ligne", voile)) b.addEventListener("click", () => {
      const e = lignes[Number(b.dataset.i)];
      const poser = (col, v) => { if (form.elements[col] && v) form.elements[col].value = v; };
      if (form.elements.raison_sociale && !form.elements.raison_sociale.value) poser("raison_sociale", e.nom);
      poser("siret", e.siret); poser("adresse", e.adresse); poser("code_postal", e.code_postal); poser("commune", e.commune);
      form.dispatchEvent(new Event("input"));
      form.dispatchEvent(new Event("change"));
      fermer();
      message(`Siège de ${e.nom} repris du répertoire des entreprises : vérifiez, puis enregistrez.`, "ok");
    });
  };
  $("#re-q", voile).addEventListener("input", () => { clearTimeout(minuteur); minuteur = setTimeout(chercher, 350); });
  $("#re-q", voile).focus();
  chercher();
}
