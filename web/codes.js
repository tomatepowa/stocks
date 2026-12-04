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

/** Carte « Référentiels officiels » en tête de la carte des codes de l'article. */
async function decorerArticleOfficiel(form, article) {
  const carte = $('.champ[data-col="gtin"]', form)?.closest(".carte");
  if (!carte) return;
  $(".officiel", carte)?.remove();
  const titreBloc = $("legend", carte);
  (titreBloc || carte).insertAdjacentHTML(titreBloc ? "afterend" : "afterbegin", `<div class="officiel"><div class="officiel-tete"><strong>Référentiels officiels</strong>
    <button type="button" class="petit" id="chercher-officiel">Chercher un code…</button></div><div class="officiel-corps">…</div></div>`);
  $("#chercher-officiel", carte).addEventListener("click", () => { passerEnSaisie(); ouvrirRechercheOfficielle(form); });
  if (!article) { $(".officiel-corps", carte).innerHTML = `<p class="discret">Choisissez les codes dans les référentiels officiels (ATC, LPP, UCD, CIP).</p>`; return; }
  const d = await api(`/api/officiel/article/${article.id}`);
  const date = (v) => (v ? afficher({ genre: "date" }, v) : "");
  const eur = (v) => (v === null || v === undefined ? "" : `${Number(v).toLocaleString("fr-FR", { minimumFractionDigits: 2 })} €`);
  const lignes = [];
  const alerte = (t) => `<span class="badge petit alerte">${esc(t)}</span>`;
  const info = (t) => `<span class="badge petit">${esc(t)}</span>`;
  const sansImport = (src) => !(d.imports || {})[src];
  if (article.code_atc) {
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
        ${u.en_sus ? info("en sus") : ""}${u.dci ? ` · <span class="discret">${esc(u.dci)}</span>` : ""}${u.radie_le ? alerte(`radiée le ${date(u.radie_le)}`) : ""}
        ${u.code_atc && u.code_atc !== article.code_atc ? `<span class="discret"> · ATC officiel ${esc(u.code_atc)}</span>` : ""}</div>`
      : `<div><b>UCD</b> ${esc(article.ucd7 || article.ucd13)} ${sansImport("ref_ucd") ? info("référentiel non importé") : alerte("UCD inconnue")}</div>`);
  }
  if (article.cip13 || article.cip7) {
    const c = d.cip;
    lignes.push(c ? `<div><b>CIP</b> ${esc(c.cip13)}${c.cip7 ? ` (${esc(c.cip7)})` : ""} · ${esc(c.specialite || "")}${c.presentation && c.presentation !== c.specialite ? ` · ${esc(c.presentation)}` : ""}
        ${c.titulaire ? ` · <span class="discret">${esc(c.titulaire)}</span>` : ""}${c.prix ? ` · ${eur(c.prix)}` : ""}
        ${c.commercialise && /arr[eê]t/i.test(c.commercialise) ? alerte(c.commercialise) : ""}${c.etat && /abrog|retir/i.test(c.etat) ? alerte(c.etat) : ""}</div>`
      : `<div><b>CIP</b> ${esc(article.cip13 || article.cip7)} ${sansImport("ref_cip") ? info("référentiel non importé") : alerte("présentation inconnue")}</div>`);
  }
  $(".officiel-corps", carte).innerHTML = lignes.join("") || `<p class="discret">Aucun code officiel sur cet article : « Chercher un code… » pour en choisir un.</p>`;
}

/** Recherche dans les référentiels officiels ; un clic remplit les codes de l'article en cours de saisie. */
function ouvrirRechercheOfficielle(form) {
  const champsMed = natureCorrespond(["@medicament"], form.elements.nature.value);
  const types = champsMed ? [["cip", "CIP (présentations)"], ["ucd", "UCD"], ["atc", "Classe ATC"], ["lpp", "LPP"]]
    : [["lpp", "LPP"], ["cip", "CIP (présentations)"], ["ucd", "UCD"], ["atc", "Classe ATC"]];
  const voile = document.createElement("div");
  voile.className = "voile";
  voile.innerHTML = `<div class="fenetre moyenne" role="dialog" aria-modal="true">
    <div class="fenetre-tete"><h2>Référentiels officiels</h2><span class="espace"></span><button type="button" class="discret icone fermer" title="Fermer">✕</button></div>
    <div class="ligne-champs"><select id="ro-type">${types.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
      <input type="search" id="ro-q" placeholder="Code ou libellé…" value="${esc((form.elements.designation.value || "").split(" ")[0])}" autocomplete="off"></div>
    <div id="ro-resultats" class="ro-resultats"></div>
    <p class="texte-aide">Un clic reprend les codes dans la fiche (à enregistrer ensuite). Les codes doivent être uniques dans le référentiel de l'article.</p></div>`;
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
      ucd: (r) => [r.ucd7, r.libelle, [r.dci, r.laboratoire, r.en_sus ? "en sus" : "", r.radie_le ? "radiée" : ""].filter(Boolean).join(" · ")],
      atc: (r) => [r.code, r.libelle, `niveau ${r.niveau}`],
      lpp: (r) => [r.code, r.libelle, [r.chapitre, r.tarif ? `${r.tarif} €` : "", r.en_sus ? "en sus" : "", r.date_fin ? `fin ${r.date_fin}` : ""].filter(Boolean).join(" · ")],
    }[type];
    $("#ro-resultats", voile).innerHTML = lignes.length ? lignes.map((r, i) => {
      const [code, lib, plus] = rendu(r);
      return `<button type="button" class="ro-ligne" data-i="${i}"><b>${esc(code)}</b> ${esc(lib)}<span class="discret">${esc(plus)}</span></button>`;
    }).join("") : `<p class="discret">Rien trouvé.</p>`;
    for (const b of $$(".ro-ligne", voile)) {
      b.addEventListener("click", () => {
        const r = lignes[Number(b.dataset.i)];
        const poser = (col, v) => { if (form.elements[col] && v) { form.elements[col].value = v; } };
        if (type === "cip") { poser("cip13", r.cip13); poser("cip7", r.cip7); }
        if (type === "ucd") { poser("ucd7", r.ucd7); poser("ucd13", r.ucd13); poser("code_atc", r.code_atc); }
        if (type === "atc") poser("code_atc", r.code);
        if (type === "lpp") poser("lpp", r.code);
        form.dispatchEvent(new Event("input"));
        form.dispatchEvent(new Event("change"));
        fermer();
        message("Codes repris du référentiel officiel : vérifiez, puis enregistrez.", "ok");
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
    <div class="ligne-champs"><label class="filtre"><span>Code, désignation ou code article</span>
      <input type="search" id="codes-q" value="${esc(v.q)}" placeholder="Vide : codes partagés entre référentiels"></label></div>
    <div id="codes-liste"></div>`;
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
          <td><a href="#article/${a.article_id}"><b class="cell-code">${esc(a.article)}</b> ${esc(a.designation)}</a>${a.actif ? "" : ` <span class="badge petit">inactif</span>`}</td>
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
    dire(`Code ${lu.code} : aucun article ne le porte. Ajoutez-le sur la fiche article (section Codes-barres).`, "erreur");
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
    zone.innerHTML = `<span>Le code ${esc(lu.code)} désigne plusieurs articles. Lequel ?</span>${articles.map((a, i) => `<button type="button" data-i="${i}"><b>${esc(a.code)}</b> ${esc(a.designation)}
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

/** Barre « Scanner » au-dessus d'un formulaire de mouvement : article, lot, péremption, série et IUD. */
function activerScan(form) {
  if (form.previousElementSibling?.classList.contains("scan-barre")) return;
  form.insertAdjacentHTML("beforebegin", `<div class="scan-barre"><label for="scan-${form.id || "rapide"}">Scanner</label>
    <input type="text" id="scan-${form.id || "rapide"}" placeholder="Code-barres, EAN, CIP ou DataMatrix (IUD) — Entrée" autocomplete="off">
    <span class="scan-message"></span></div>`);
  const barre = form.previousElementSibling, msg = $(".scan-message", barre);
  ecouterScan(barre, async (lu, dire) => {
    const val = (n) => (form.elements[n] && form.elements[n].value) || "";
    const source = val("magasin_source_id"), magasin = source || val("magasin_destination_id");
    const a = await articleScanne(barre, lu, dire, { magasin, stock: magasin && { magasin_id: magasin }, sortie: !!source, deja: new Set([Number(val("article_id"))]) });
    if (!a) return;
    remplirCombo("article_id", a.id, a.etiquette, form);
    if (form.elements.gtin && lu.gtin) form.elements.gtin.value = lu.gtin;
    if (form.elements.iud && lu.gs1) form.elements.iud.value = lu.gs1;
    if (form.elements.numero_serie && lu.serie) form.elements.numero_serie.value = lu.serie;
    // Code d'une boîte ou d'un carton : un conditionnement ; sinon une unité de stock.
    if (!lu.serie && a.conditionnement && form.elements.nombre && !form.elements.nombre.value && !form.elements.quantite.value) {
      form.elements.nombre.value = 1;
      if (form.elements.conditionnement_id) remplirCombo("conditionnement_id", a.conditionnement.id, a.conditionnement.libelle, form);
    } else if (form.elements.quantite && !form.elements.quantite.value) form.elements.quantite.value = lu.serie ? 1 : a.quantite;
    form.elements.article_id.dispatchEvent(new Event("change", { bubbles: true }));
    // Le champ « Lot » se redessine avec l'article : on y pose le lot lu, puis sa péremption.
    await aideMouvement(form);
    if (lu.lot && form.elements.lot) {
      form.elements.lot.value = lu.lot;
      const choix = $("select.choix-lot", form);
      if (choix && !choix.hidden && form._lignesLot) {
        const i = form._lignesLot.findIndex((l) => l.lot === lu.lot && (!lu.peremption || l.peremption === lu.peremption) && (!lu.serie || l.numero_serie === lu.serie));
        if (i >= 0) { choix.value = String(i); choix.dispatchEvent(new Event("change")); }
        else dire(`Lot ${lu.lot} absent de ce magasin`, "erreur");
      } else {
        form.elements.lot.dispatchEvent(new Event("input"));
      }
    }
    if (lu.peremption && form.elements.peremption && !form.elements.peremption.readOnly) form.elements.peremption.value = lu.peremption;
    if (!msg.classList.contains("erreur") || !lu.lot) {
      dire(`${a.code} – ${a.designation}${lu.lot ? ` · lot ${lu.lot}` : ""}${lu.peremption ? ` · périme le ${afficher({ genre: "date" }, lu.peremption)}` : ""}${lu.serie ? ` · n° ${lu.serie}` : ""}`, "ok");
    }
    form.dispatchEvent(new Event("input"));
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
