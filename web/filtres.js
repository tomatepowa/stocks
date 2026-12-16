"use strict";

// ------------------------------------------------------------------ Recherche avec raccourcis et filtres rapides
//
// Dans un champ de recherche de liste, « labo:zimmer », « nature:dmi », « fam:FAM0003 », « -actif:oui »
// deviennent des filtres (pastilles qu'on retire d'un clic) ; le reste du texte cherche partout, mot à mot.
// Les clés viennent du schéma (nom de la colonne, sans « _id ») et de quelques raccourcis par fichier.

const plier = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** Raccourcis propres à un fichier : clé → filtre (`%col` contient, `^col` commence par, `_x` filtre spécial). */
const RACCOURCIS_RECHERCHE = {
  article: {
    labo: "_labo", fabricant: "_labo", fou: "_fournisseur", fournisseur: "_fournisseur",
    fam: "famille_id", ref: "referentiel_id", type: "nature", atc: "^code_atc", dci: "%dci", forme: "%forme",
    cip: "_code", ucd: "_code", lpp: "_code", gtin: "_code", code: "_code", classe: "classe_dm",
  },
};
/** Clés montrées en exemple sous un champ vide. */
const EXEMPLES_RECHERCHE = { article: ["nature:", "labo:", "fou:", "fam:", "atc:", "statut:"] };

/** Clés de recherche d'un fichier : clé → { param, champ, genre, libelle }. */
function clesRecherche(e) {
  if (e._cles) return e._cles;
  const cles = new Map();
  const ajouter = (cle, param) => {
    if (cles.has(cle)) return;
    if (param === "_fournisseur") { cles.set(cle, { param, genre: "fournisseur", libelle: "Fournisseur" }); return; }
    if (param === "_labo") { cles.set(cle, { param, genre: "texte", libelle: "Laboratoire ou fabricant" }); return; }
    if (param === "_code") { cles.set(cle, { param, genre: "texte", libelle: "Code (CIP, UCD, LPP, GTIN)" }); return; }
    const champ = e.champs.find((c) => c.col === param.replace(/^[%^]/, ""));
    if (champ) cles.set(cle, { param, champ, genre: champ.genre, libelle: champ.libelle });
  };
  for (const [k, p] of Object.entries(RACCOURCIS_RECHERCHE[e.nom] || {})) ajouter(k, p);
  for (const c of e.champs) {
    if (c.genre === "texte" && !c.derive) ajouter(c.col, `%${c.col}`);
    else if (["ref", "choix", "booleen"].includes(c.genre)) ajouter(c.col.replace(/_id$/, ""), c.col);
  }
  return (e._cles = cles);
}

/** Morceaux « clé:valeur » d'un texte (clés connues seulement), avec leur position. */
function morceauxRecherche(e, texte) {
  const cles = clesRecherche(e), r = [];
  for (const m of texte.matchAll(/(^|\s)(-?)([\p{L}_]+):("[^"]*"?|\S*)/gu)) {
    const def = cles.get(plier(m[3]));
    if (!def) continue;
    const debut = m.index + m[1].length;
    r.push({ debut, fin: debut + m[0].length - m[1].length, negatif: m[2] === "-", cle: plier(m[3]), def, valeur: m[4].replace(/^"|"$/g, "") });
  }
  return r;
}

/** Texte libre : sans les morceaux « clé:valeur ». */
function texteLibre(e, texte) {
  let t = texte;
  for (const m of morceauxRecherche(e, texte).reverse()) t = t.slice(0, m.debut) + t.slice(m.fin);
  // « -fa… » : une exclusion en cours de frappe, pas un mot à chercher.
  return t.split(/\s+/).filter((mot) => mot && !mot.startsWith("-")).join(" ");
}

/** Paramètre de filtre d'une clé : `!col` pour « sauf » (listes, liens, cases seulement). */
function paramFiltre(def, negatif) {
  return negatif && ["ref", "choix", "booleen"].includes(def.genre) ? `!${def.param}` : def.param;
}

const OUI = ["oui", "o", "vrai", "1", "true", "yes"], NON = ["non", "n", "faux", "0", "false", "no"];

/** Valeurs possibles d'une clé pour un début de saisie : [{ valeur, html }]. */
async function valeursCle(e, def, saisie) {
  const p = plier(saisie);
  if (def.genre === "booleen") return [["true", "Oui"], ["false", "Non"]].filter(([, l]) => plier(l).startsWith(p)).map(([v, l]) => ({ valeur: v, html: l }));
  if (def.genre === "choix") {
    const n = (k) => (etat.natures || []).find((x) => x.code === k);
    return def.champ.extra.filter(([k, l]) => plier(k).includes(p) || plier(l).includes(p))
      .map(([k, l]) => ({ valeur: k, html: def.champ.col === "nature" && n(k) ? typeProduitHtml(k) : esc(l) }));
  }
  if (def.genre === "ref" || def.genre === "fournisseur") {
    const cible = def.genre === "ref" ? def.champ.extra : "fournisseur";
    const lignes = await api(`/api/e/${cible}?${new URLSearchParams({ q: saisie, limit: "10" })}`).catch(() => []);
    return lignes.map((l) => ({ valeur: def.genre === "ref" ? String(l.id) : l.code, html: avecCodes(l._etiquette), code: decouper(l._etiquette)[0] }));
  }
  if (def.param === "_code") return [];
  // Laboratoires : ceux des références des articles.
  const [nom, col] = def.param === "_labo" ? ["reference", "laboratoire"] : [e.nom, def.param.replace(/^[%^]/, "")];
  const lignes = await api(`/api/e/${nom}/valeurs/${col}?${new URLSearchParams({ q: saisie })}`).catch(() => []);
  return lignes.map((l) => ({ valeur: l.valeur, html: `${esc(l.valeur)} <small>${nf.format(l.nombre)}</small>` }));
}

/** Valeur tapée en entier (« nature:dmi », « fam:FAM0003 ») : la valeur du filtre, ou les choix possibles. */
async function resoudreMorceau(e, m) {
  const { def, valeur } = m, p = plier(valeur);
  if (!valeur) return { erreur: `Que chercher dans « ${def.libelle} » ?` };
  if (["texte", "fournisseur"].includes(def.genre)) return { valeur };
  if (def.genre === "booleen") {
    if (OUI.includes(p)) return { valeur: "true" };
    if (NON.includes(p)) return { valeur: "false" };
    return { erreur: `« ${def.libelle} » : oui ou non ?` };
  }
  const choix = await valeursCle(e, def, def.genre === "ref" ? valeur : "");
  const exact = choix.filter((c) => plier(c.valeur) === p || plier(c.code) === p || plier(c.html.replace(/<[^>]*>/g, "")) === p);
  const proches = def.genre === "ref" ? choix : choix.filter((c) => plier(c.valeur).includes(p) || plier(c.html.replace(/<[^>]*>/g, "")).includes(p));
  const retenus = exact.length ? exact : proches;
  if (retenus.length === 1) return { valeur: retenus[0].valeur };
  if (!retenus.length) return { erreur: `« ${valeur} » : rien de tel dans « ${def.libelle} »` };
  return { choix: retenus };
}

/** Pastille d'un filtre : « Laboratoire contient : zimmer ». Rien pour un filtre montré ailleurs (onglets). */
async function libelleFiltre(e, col, v) {
  if (col === colOnglets(e)) return null;
  if (typeof FILTRES_SPECIAUX !== "undefined" && FILTRES_SPECIAUX[col]) return esc(FILTRES_SPECIAUX[col](v));
  if (col === "_fournisseur") {
    const f = (await api(`/api/e/fournisseur?${new URLSearchParams({ code: v, limit: "1" })}`).catch(() => []))[0];
    return `<span>Fournisseur${f ? "" : " contient"} :</span> ${f ? avecCodes(f._etiquette) : esc(v)}`;
  }
  if (col === "_labo") return `<span>Laboratoire ou fabricant contient :</span> ${esc(v)}`;
  if (col === "_code") return `<span>Code commence par :</span> ${esc(v)}`;
  if (col === "_en_stock_lieu") return `<span>En stock :</span> ${esc((lieuDuMagasin(v) || {}).nom || v)}`;
  const op = /^[%^!~]/.test(col) ? col[0] : "", c = e.champs.find((x) => x.col === col.slice(op.length));
  if (!c) return null;
  const valeur = c.genre === "ref" ? avecCodes(await etiquette(c.extra, v))
    : c.genre === "booleen" ? (v === "true" ? "Oui" : "Non")
    : c.genre === "choix" ? (c.col === "nature" ? typeProduitHtml(v) : esc((c.extra.find(([k]) => k === v) || [v, v])[1]))
    : esc(v);
  const verbe = { "%": " contient", "^": " commence par", "!": " sauf", "~": "" }[op] || "";
  return `<span>${esc(c.libelle)}${verbe} :</span> ${valeur}`;
}

/** Pose un filtre en retirant ceux du même champ (contient, sauf…). */
function poserFiltre(m, col, valeur) {
  const base = col.replace(/^[%^!~]/, "");
  for (const k of Object.keys(m.filtres)) if (k.replace(/^[%^!~]/, "") === base) delete m.filtres[k];
  if (valeur !== null && valeur !== undefined && valeur !== "") m.filtres[col] = valeur;
}

/** Pastilles des filtres, chacune avec sa croix. `sauf(col, v)` : filtres déjà montrés (boutons rapides). */
async function pucesFiltresHtml(e, m, sauf = () => false) {
  let html = "";
  for (const [col, v] of Object.entries(m.filtres)) {
    if (sauf(col, v)) continue;
    const lib = await libelleFiltre(e, col, v);
    if (lib) html += `<span class="puce-filtre">${lib}<button type="button" data-retirer="${esc(col)}" title="Retirer ce filtre">✕</button></span>`;
  }
  return html;
}

/** Filtres d'un clic, au-dessus de la liste latérale : types de produits, actifs, quelques cas fréquents. */
function filtresRapides(e) {
  const r = [];
  if (e.champs.some((c) => c.col === "nature" && c.genre === "choix")) {
    for (const n of etat.natures || []) r.push({ lib: n.libelle, col: "nature", val: n.code, couleur: n.couleur });
  }
  if (e.champs.some((c) => c.col === "actif" && c.genre === "booleen")) r.push({ lib: "Actifs", col: "actif", val: "true", titre: "Seulement les fiches actives" });
  if (e.nom === "article") {
    for (const s of (etat.statuts || []).slice(1)) if (s.actif) r.push({ lib: s.libelle.replace(/ \(.*/, ""), col: "statut", val: s.code, titre: `Statut : ${s.libelle}` });
    if (etat.lieu) r.push({ lib: "En stock ici", col: "_en_stock_lieu", val: String(etat.lieu.id), titre: `En stock : ${etat.lieu.nom}` });
    if (etat.lieu) r.push({ lib: "Au livret", col: "_livret_lieu", val: String(etat.lieu.id), titre: "Au livret de l'établissement du lieu de travail" });
    r.push({ lib: "Stupéfiants", col: "liste", val: "stupefiant" });
  }
  // Fournisseur : choisi dans la recherche (« fou: » et ses propositions).
  const fou = [...clesRecherche(e)].find(([, d]) => d.genre === "fournisseur" || (d.genre === "ref" && d.champ.extra === "fournisseur"));
  if (fou && e.nom !== "fournisseur") r.push({ lib: "Fournisseur…", col: fou[1].param, cle: fou[0], titre: "Choisir un fournisseur" });
  return r;
}

function filtresRapidesHtml(e, m) {
  return filtresRapides(e).map((f, i) => {
    const actif = f.cle ? m.filtres[f.col] !== undefined : m.filtres[f.col] === f.val;
    return `<button type="button" class="filtre-rapide${actif ? " actif" : ""}${f.couleur ? ` type-${f.couleur}` : ""}"
      data-rapide="${i}" title="${esc(actif && f.cle ? "Retirer ce filtre" : f.titre || f.lib)}" aria-pressed="${actif}">${esc(actif && f.cle ? f.lib.replace("…", " ✕") : f.lib)}</button>`;
  }).join("");
}

/** Un clic sur un filtre rapide : le pose, ou le retire s'il était posé. Rend la clé à saisir quand la valeur
 *  se choisit dans la recherche (fournisseur). */
function basculerFiltreRapide(e, m, i) {
  const f = filtresRapides(e)[i];
  if (f.cle) {
    if (m.filtres[f.col] !== undefined) { poserFiltre(m, f.col, null); return null; }
    return f.cle;
  }
  poserFiltre(m, f.col, m.filtres[f.col] === f.val ? null : f.val);
  return null;
}

/** Branche un champ de recherche : propositions sous le champ, morceaux « clé:valeur » changés en filtres.
 *  `surTexte()` : le texte libre (m.q) a changé ; `surFiltres()` : les filtres ont changé. */
function activerRecherche(champ, e, m, { surTexte, surFiltres }) {
  const enveloppe = document.createElement("div");
  enveloppe.className = "recherche-avancee";
  champ.replaceWith(enveloppe);
  const boite = document.createElement("div");
  boite.className = "propositions-recherche";
  boite.hidden = true;
  enveloppe.append(champ, boite);
  let tour = 0, minuterie, choix = [], vif = -1;

  const fermer = () => { boite.hidden = true; choix = []; vif = -1; };
  const marquer = () => $$("[data-i]", boite).forEach((b) => b.classList.toggle("vif", Number(b.dataset.i) === vif));
  const montrer = (items, aide = "") => {
    choix = items.filter((x) => x.agir);
    vif = choix.length ? 0 : -1;
    boite.innerHTML = items.map((x) => (x.agir ? `<button type="button" data-i="${choix.indexOf(x)}">${x.html}</button>` : `<div class="note">${x.html}</div>`)).join("")
      + (aide ? `<div class="note">${aide}</div>` : "");
    boite.hidden = !boite.innerHTML;
    marquer();
  };
  // Retire du champ le morceau [debut, fin[ et pose le filtre.
  const appliquer = (morceau, valeur) => {
    champ.value = (champ.value.slice(0, morceau.debut) + champ.value.slice(morceau.fin)).replace(/\s+/g, " ").replace(/^ /, "");
    poserFiltre(m, paramFiltre(morceau.def, morceau.negatif), valeur);
    m.q = texteLibre(e, champ.value);
    fermer();
    champ.focus();
    surFiltres();
  };
  const remplacer = (debut, fin, par) => {
    champ.value = champ.value.slice(0, debut) + par + champ.value.slice(fin);
    champ.setSelectionRange(debut + par.length, debut + par.length);
    champ.focus();
    proposer();
  };

  async function proposer() {
    const n = ++tour, texte = champ.value, curseur = champ.selectionStart ?? texte.length;
    const morceau = morceauxRecherche(e, texte).find((x) => curseur >= x.debut && curseur <= x.fin);
    if (morceau) {
      const valeurs = await valeursCle(e, morceau.def, morceau.valeur).catch(() => []);
      if (n !== tour) return;
      const tete = { html: `${morceau.negatif ? "Sauf : " : ""}${esc(morceau.def.libelle)}` };
      montrer([tete, ...valeurs.slice(0, 10).map((v) => ({ html: v.html, agir: () => appliquer(morceau, v.valeur) }))],
        valeurs.length ? "" : morceau.valeur ? (["texte", "fournisseur"].includes(morceau.def.genre) ? "Entrée : chercher ce texte" : "Aucune valeur") : "");
      return;
    }
    const mot = (texte.slice(0, curseur).match(/(?:^|\s)(-?)([\p{L}_]{2,})$/u) || []);
    if (mot[2]) {
      const p = plier(mot[2]), debut = curseur - mot[2].length - mot[1].length;
      const cles = [...clesRecherche(e)].filter(([k]) => k.startsWith(p)).slice(0, 5);
      if (cles.length) {
        montrer(cles.map(([k, d]) => ({ html: `<b>${mot[1]}${esc(k)}:</b> ${esc(d.libelle)}`, agir: () => remplacer(debut, curseur, `${mot[1]}${k}:`) })));
        return;
      }
    }
    fermer();
  }

  // Entrée : chaque morceau complet devient un filtre ; s'il est ambigu, ses choix s'affichent.
  async function convertir() {
    for (const x of morceauxRecherche(e, champ.value).reverse()) {
      const r = await resoudreMorceau(e, x);
      if (r.erreur) { montrer([{ html: esc(r.erreur) }]); return; }
      if (r.choix) {
        montrer([{ html: `${esc(x.def.libelle)} : lequel ?` }, ...r.choix.slice(0, 10).map((v) => ({ html: v.html, agir: () => appliquer(x, v.valeur) }))]);
        return;
      }
      appliquer(x, r.valeur);
    }
  }

  champ.setAttribute("autocomplete", "off");
  const exemples = EXEMPLES_RECHERCHE[e.nom] || [...clesRecherche(e).keys()].slice(0, 5).map((k) => `${k}:`);
  champ.title = `Plusieurs mots : chacun doit se trouver.\nFiltrer par un champ : ${exemples.join(" ")}…\n« -clé:valeur » pour exclure. Entrée ou espace pose le filtre.`;
  champ.addEventListener("input", () => {
    clearTimeout(minuterie);
    proposer();
    minuterie = setTimeout(() => {
      const q = texteLibre(e, champ.value);
      if (q !== m.q.trim()) { m.q = q; surTexte(); }
    }, 250);
  });
  champ.addEventListener("focus", proposer);
  champ.addEventListener("click", proposer);
  champ.addEventListener("blur", () => setTimeout(() => { if (!enveloppe.contains(document.activeElement)) fermer(); }, 150));
  champ.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      if (!choix.length) return;
      ev.preventDefault();
      vif = (vif + (ev.key === "ArrowDown" ? 1 : -1) + choix.length) % choix.length;
      marquer();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      if (vif >= 0 && choix[vif]) choix[vif].agir();
      else convertir();
    } else if (ev.key === "Escape" && !boite.hidden) {
      ev.preventDefault();
      ev.stopPropagation();
      fermer();
    } else if (ev.key === " ") {
      // Espace après « nature:dmi » : le morceau devient un filtre, si sa valeur se comprend sans hésiter.
      const curseur = champ.selectionStart;
      const x = morceauxRecherche(e, champ.value).find((y) => y.fin === curseur && y.valeur && !/^"[^"]*$/.test(champ.value.slice(y.debut, y.fin).split(":")[1]));
      if (!x) return;
      resoudreMorceau(e, x).then((r) => { if (r.valeur !== undefined) appliquer(x, r.valeur); });
    }
  });
  boite.addEventListener("mousedown", (ev) => ev.preventDefault());  // garder le champ actif
  boite.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-i]");
    if (b && choix[Number(b.dataset.i)]) choix[Number(b.dataset.i)].agir();
  });
  // Commence un morceau « clé: » au bout du champ et montre ses valeurs.
  const saisir = (debut) => {
    champ.value = (champ.value.trim() ? `${champ.value.trim()} ` : "") + debut;
    champ.focus();
    champ.setSelectionRange(champ.value.length, champ.value.length);
    proposer();
  };
  return { proposer, fermer, saisir };
}
