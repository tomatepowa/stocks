"use strict";

// ------------------------------------------------------------------ Recherche avec raccourcis et filtres rapides
//
// Dans un champ de recherche de liste, « labo:zimmer », « nature:dmi », « fam:FAM0003 », « -actif:oui »
// deviennent des filtres (pastilles qu'on retire d'un clic) ; le reste du texte cherche partout, mot à mot.
// Les clés viennent du schéma (nom de la colonne, sans « _id ») et de quelques raccourcis par fichier.

/** Texte comparable : minuscules, sans accents (« œ » → « oe »), comme `sans_accent` de la base. À utiliser dans toute recherche à l'écran. */
const plier = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae").trim();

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
async function valeursCle(e, def, saisie, limite = 10) {
  const p = plier(saisie);
  if (def.genre === "booleen") return [["true", "Oui"], ["false", "Non"]].filter(([, l]) => plier(l).startsWith(p)).map(([v, l]) => ({ valeur: v, html: l }));
  if (def.genre === "choix") {
    const n = (k) => (etat.natures || []).find((x) => x.code === k);
    return def.champ.extra.filter(([k, l]) => plier(k).includes(p) || plier(l).includes(p))
      .map(([k, l]) => ({ valeur: k, html: def.champ.col === "nature" && n(k) ? typeProduitHtml(k) : esc(l) }));
  }
  if (def.genre === "ref" || def.genre === "fournisseur") {
    const cible = def.genre === "ref" ? def.champ.extra : "fournisseur";
    const lignes = await api(`/api/e/${cible}?${new URLSearchParams({ q: saisie, limit: String(limite) })}`).catch(() => []);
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
  const op = /^[%^!~:]/.test(col) ? col[0] : "", c = champDe(e, col.slice(op.length));
  if (!c) return null;
  // Dans un lien, « contient » cherche dans l'étiquette de la fiche liée ; « : » : des bornes, telles qu'on les tape.
  const valeur = op === ":" ? esc(DATES.includes(c.genre) ? libellePeriode(v, jourDePeriode(c.col), c.col) : texteBornes(c, v)) : op === "%" ? esc(v) : c.genre === "ref" ? avecCodes(await etiquette(c.extra, v))
    : c.genre === "booleen" ? (v === "true" ? "Oui" : "Non")
    : c.genre === "choix" ? (c.col === "nature" ? typeProduitHtml(v) : esc((c.extra.find(([k]) => k === v) || [v, v])[1]))
    : esc(v);
  const verbe = { "%": " contient", "^": " commence par", "!": " sauf", "~": "" }[op] || "";
  return `<span>${esc(c.libelle)}${verbe} :</span> ${valeur}`;
}

/** Pose un filtre en retirant ceux du même champ (contient, sauf…). */
function poserFiltre(m, col, valeur) {
  const base = col.replace(/^[%^!~:]/, "");
  for (const k of Object.keys(m.filtres)) if (k.replace(/^[%^!~:]/, "") === base) delete m.filtres[k];
  if (valeur !== null && valeur !== undefined && valeur !== "") m.filtres[col] = valeur;
}

/** Un filtre dont le sens s'inverse d'un clic : valeur choisie dans une liste, un lien ou une case. */
const filtreInversible = (e, col) => {
  const c = champDe(e, col.replace(/^!/, ""));
  return !!c && ["ref", "choix", "booleen"].includes(c.genre);
};

/** « est » ↔ « sauf » (ou Oui ↔ Non), sans changer la pastille de place. */
function inverserFiltre(e, m, col) {
  const base = col.replace(/^!/, ""), booleen = champDe(e, base).genre === "booleen";
  m.filtres = Object.fromEntries(Object.entries(m.filtres).map(([k, v]) => (k !== col ? [k, v]
    : col !== base ? [base, v] : booleen ? [base, v === "true" ? "false" : "true"] : [`!${base}`, v])));
}

/** Clic dans les pastilles : retire le filtre, ou inverse son sens. Rend la colonne touchée. */
function clicPuce(e, m, ev) {
  const croix = ev.target.closest("[data-retirer]"), sens = ev.target.closest("[data-inverser]");
  if (croix) { delete m.filtres[croix.dataset.retirer]; return croix.dataset.retirer; }
  if (sens) { inverserFiltre(e, m, sens.dataset.inverser); return sens.dataset.inverser; }
  return null;
}

/** Pastilles des filtres, chacune avec sa croix. `sauf(col, v)` : filtres déjà montrés (boutons rapides). */
async function pucesFiltresHtml(e, m, sauf = () => false) {
  let html = "";
  for (const [col, v] of Object.entries(m.filtres)) {
    if (sauf(col, v)) continue;
    const lib = await libelleFiltre(e, col, v);
    const booleen = (champDe(e, col) || {}).genre === "booleen";
    const texte = lib && filtreInversible(e, col)
      ? `<button type="button" class="puce-sens" data-inverser="${esc(col)}" title="${booleen ? "Passer de Oui à Non, ou l'inverse" : col[0] === "!" ? "Ne garder que cette valeur" : "Tout sauf cette valeur"}">${lib}</button>` : lib;
    if (lib) html += `<span class="puce-filtre${col[0] === "!" ? " sauf" : ""}">${texte}<button type="button" data-retirer="${esc(col)}" title="Retirer ce filtre">✕</button></span>`;
  }
  return html;
}

/** Filtres d'un clic, au-dessus des listes et de la liste latérale : types de produits, actifs, quelques cas fréquents.
 *  `menu` : au-dessus d'une liste, où les statuts sont dans « Ajouter un filtre » (une seule ligne). */
function filtresRapides(e, menu = false) {
  const r = [];
  if (e.champs.some((c) => c.col === "nature" && c.genre === "choix")) {
    for (const n of etat.natures || []) r.push({ lib: n.libelle, col: "nature", val: n.code, couleur: n.couleur });
  }
  if (e.champs.some((c) => c.col === "actif" && c.genre === "booleen")) r.push({ lib: "Actifs", col: "actif", val: "true", titre: "Seulement les fiches actives" });
  if (e.nom === "article") {
    if (!menu) for (const s of (etat.statuts || []).slice(1)) if (s.actif) r.push({ lib: s.libelle.replace(/ \(.*/, ""), col: "statut", val: s.code, titre: `Statut : ${s.libelle}` });
    if (etat.lieu) r.push({ lib: "En stock ici", col: "_en_stock_lieu", val: String(etat.lieu.id), titre: `En stock : ${etat.lieu.nom}` });
    if (etat.lieu) r.push({ lib: "Au livret", col: "_livret_lieu", val: String(etat.lieu.id), titre: "Au livret de l'établissement du lieu de travail" });
    r.push({ lib: "Stupéfiants", col: "liste", val: "stupefiant" });
  }
  if (e.nom === "prix_modifie") r.push({ lib: "Gros écarts", col: "_gros", val: "oui", titre: `Plus de ${seuilPrix()} % d'écart (paramètres généraux)` },
    { lib: "Commandes du bloc et des services", col: "_service", val: "oui", titre: "Commandés par un magasin de service : arsenal, bloc" });
  // Fournisseur : choisi dans la recherche (« fou: » et ses propositions).
  const fou = [...clesRecherche(e)].find(([, d]) => d.genre === "fournisseur" || (d.genre === "ref" && d.champ.extra === "fournisseur"));
  if (fou && e.nom !== "fournisseur") r.push({ lib: "Fournisseur…", col: fou[1].param, cle: fou[0], titre: "Choisir un fournisseur" });
  return r;
}

function filtresRapidesHtml(e, m, menu = false) {
  return filtresRapides(e, menu).map((f, i) => {
    const actif = f.cle ? m.filtres[f.col] !== undefined : m.filtres[f.col] === f.val;
    if (menu && f.cle && actif) return "";  // sa pastille suffit
    return `<button type="button" class="filtre-rapide${actif ? " actif" : ""}${f.couleur ? ` type-${f.couleur}` : ""}"
      data-rapide="${i}" title="${esc(actif && f.cle ? "Retirer ce filtre" : f.titre || f.lib)}" aria-pressed="${actif}">${esc(actif && f.cle ? f.lib.replace("…", " ✕") : f.lib)}</button>`;
  }).join("");
}

/** Un clic sur un filtre rapide : le pose, ou le retire s'il était posé. Rend la clé à saisir quand la valeur
 *  se choisit dans la recherche (fournisseur). */
function basculerFiltreRapide(e, m, i, menu = false) {
  const f = filtresRapides(e, menu)[i];
  if (f.cle) {
    if (m.filtres[f.col] !== undefined) { poserFiltre(m, f.col, null); return null; }
    return f.cle;
  }
  poserFiltre(m, f.col, m.filtres[f.col] === f.val ? null : f.val);
  return null;
}

// ------------------------------------------------------------------ Menu « Ajouter un filtre »

/** Critères du menu, rangés par thème de la fiche : [{ theme, libelle, defs: [{ def, titre }] }].
 *  Ceux d'un autre type de produit que celui filtré sont écartés. « … à la réception » et « … à la sortie » ne font
 *  qu'un critère. Les champs de texte (DCI, dosage…) n'y sont qu'en les cherchant (`textes`). */
function criteresFiltre(e, m, textes = false) {
  const r = [], pris = new Set();
  const convient = (c) => {
    const v = c.quand && m.filtres[c.quand.col];
    return !v || (c.quand.col === "nature" ? natureCorrespond(c.quand.valeurs, v) : c.quand.valeurs.includes(v));
  };
  const theme = (c) => (c.section || "Général").split(" › ").at(-1);
  for (const c of e.champs) {
    const texte = c.genre === "texte" && !c.derive;
    if (pris.has(c.col) || c.col === colOnglets(e) || !convient(c) || !(["ref", "choix", "booleen"].includes(c.genre) || (textes && texte))) continue;
    const def = (x) => ({ param: texte ? `%${x.col}` : x.col, champ: x, genre: x.genre, libelle: x.libelle });
    const base = (c.libelle.match(/^(.+) à la réception$/) || [])[1];
    const sortie = base && e.champs.find((x) => x.libelle === `${base} à la sortie` && x.genre === c.genre);
    if (sortie) pris.add(sortie.col);
    r.push(sortie ? { theme: theme(c), libelle: base, defs: [{ def: def(c), titre: "À la réception" }, { def: def(sortie), titre: "À la sortie" }] }
      : { theme: theme(c), libelle: c.libelle, defs: [{ def: def(c), titre: "" }] });
  }
  // Recherches qui ne sont pas des champs de la fiche : fournisseur, laboratoire, code.
  for (const [cle, def] of clesRecherche(e)) {
    if (def.champ || pris.has(def.param)) continue;
    pris.add(def.param);
    r.push({ theme: r.length ? r[0].theme : "", libelle: def.libelle, cle, defs: [{ def, titre: "" }] });
  }
  return r;
}

/** Menu « Ajouter un filtre » : on cherche ou on choisit un critère, puis sa valeur ; le filtre est posé et le menu se
 *  ferme. Rend { ouvrir(clé) } : ouvert directement sur le critère d'une clé de recherche. */
function activerMenuFiltres(bouton, boite, e, m, surFiltres) {
  if (!bouton) return { ouvrir: () => {} };
  let critere = null, sauf = false, choix = [], vif = -1, tour = 0, minuterie;
  boite.innerHTML = `<div class="mf-tete"><button type="button" class="discret mf-retour">‹ <b></b></button>
      <span class="mf-sens" role="group" aria-label="Sens du filtre"><button type="button" data-sens="est">est</button><button type="button" data-sens="sauf">sauf</button></span>
      <input type="search" autocomplete="off"></div><div class="mf-choix"></div>`;
  const champ = $("input", boite), zone = $(".mf-choix", boite), retour = $(".mf-retour", boite), sens = $(".mf-sens", boite);

  const marquer = () => $$("[data-i]", zone).forEach((b) => {
    const ici = Number(b.dataset.i) === vif;
    b.classList.toggle("vif", ici);
    if (ici) b.scrollIntoView({ block: "nearest" });
  });
  const dehors = (ev) => { if (!boite.contains(ev.target) && !bouton.contains(ev.target)) fermer(); };
  const fermer = () => {
    boite.hidden = true;
    tour++;
    bouton.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", dehors, true);
  };
  const poser = (def, valeur) => {
    poserFiltre(m, paramFiltre(def, sauf), valeur);
    fermer();
    bouton.focus();
    surFiltres();
  };
  /** Boutons numérotés, groupe par groupe : [{ titre, items: [{ html, pose, agir }], note }]. */
  const montrer = (groupes, vide) => {
    choix = groupes.flatMap((g) => g.items);
    let i = 0;
    zone.innerHTML = groupes.map((g) => `<div class="mf-groupe">${g.titre ? `<h4>${esc(g.titre)}</h4>` : ""}${
      g.items.map((x) => `<button type="button" data-i="${i++}" class="${x.pose ? "pose" : ""}">${x.html}</button>`).join("")}${
      g.note ? `<p class="note">${esc(g.note)}</p>` : ""}</div>`).join("") || `<p class="note">${esc(vide)}</p>`;
    vif = champ.value.trim() && choix.length ? 0 : -1;
    marquer();
  };

  const dessinerCriteres = () => {
    const p = plier(champ.value), groupes = new Map();
    for (const c of criteresFiltre(e, m, !!p)) {
      if (p && !plier(`${c.libelle} ${c.theme}`).includes(p)) continue;
      if (!groupes.has(c.theme)) groupes.set(c.theme, []);
      const pose = c.defs.some(({ def }) => Object.keys(m.filtres).some((k) => k.replace(/^[%^!~:]/, "") === def.param.replace(/^[%^]/, "")));
      groupes.get(c.theme).push({ html: esc(c.libelle), pose, agir: () => choisirCritere(c) });
    }
    montrer([...groupes].map(([titre, items]) => ({ titre: groupes.size > 1 ? titre : "", items })), "Aucun critère de ce nom");
  };
  const dessinerValeurs = async () => {
    const n = ++tour, saisie = champ.value.trim();
    const groupes = [];
    for (const { def, titre } of critere.defs) {
      const valeurs = await valeursCle(e, def, saisie, 30).catch(() => []);
      if (n !== tour) return;
      const items = valeurs.map((v) => ({ html: v.html, pose: m.filtres[paramFiltre(def, sauf)] === v.valeur, agir: () => poser(def, v.valeur) }));
      // Texte libre (laboratoire, DCI, code…) : ce qui est tapé se cherche tel quel.
      if (saisie && ["texte", "fournisseur"].includes(def.genre)) items.unshift({ html: `${def.param === "_code" ? "Commence par" : "Contient"} « ${esc(saisie)} »`, agir: () => poser(def, saisie) });
      groupes.push({ titre, items, note: valeurs.length === 30 ? "30 premiers : précisez la recherche" : items.length ? "" : saisie ? "Aucune valeur" : "Tapez ce que vous cherchez" });
    }
    montrer(groupes, "Aucune valeur");
  };
  const dessiner = () => {
    const inversible = !!critere && critere.defs.every(({ def }) => ["ref", "choix"].includes(def.genre));
    retour.hidden = !critere;
    sens.hidden = !inversible;
    $$("[data-sens]", sens).forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.sens === "sauf") === sauf)));
    champ.placeholder = critere ? "Chercher une valeur…" : "Quel critère ? stérile, lot, famille…";
    zone.classList.toggle("valeurs", !!critere);
    if (critere) { $("b", retour).textContent = critere.libelle; return dessinerValeurs(); }
    return dessinerCriteres();
  };
  function choisirCritere(c) {
    critere = c;
    sauf = !!c && c.defs.some(({ def }) => m.filtres[`!${def.param}`] !== undefined);
    champ.value = "";
    tour++;
    dessiner();
    champ.focus();
  }
  const ouvrir = (cle = null) => {
    boite.hidden = false;
    bouton.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", dehors, true);
    const def = cle && clesRecherche(e).get(cle);
    choisirCritere(def ? { libelle: def.libelle, defs: [{ def, titre: "" }] } : null);
  };

  bouton.addEventListener("click", () => (boite.hidden ? ouvrir() : fermer()));
  retour.addEventListener("click", () => choisirCritere(null));
  sens.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-sens]");
    if (b) { sauf = b.dataset.sens === "sauf"; dessiner(); champ.focus(); }
  });
  zone.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-i]");
    if (b) choix[Number(b.dataset.i)].agir();
  });
  champ.addEventListener("input", () => {
    clearTimeout(minuterie);
    if (!critere) dessinerCriteres(); else { vif = -1; choix = []; minuterie = setTimeout(() => { if (critere && !boite.hidden) dessinerValeurs(); }, 200); }
  });
  boite.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" || (ev.key === "Backspace" && ev.target === champ && !champ.value && critere)) {
      ev.preventDefault();
      ev.stopPropagation();
      if (critere) choisirCritere(null); else { fermer(); bouton.focus(); }
    } else if (ev.target === champ && (ev.key === "ArrowDown" || ev.key === "ArrowUp") && choix.length) {
      ev.preventDefault();
      vif = vif < 0 ? (ev.key === "ArrowDown" ? 0 : choix.length - 1) : (vif + (ev.key === "ArrowDown" ? 1 : -1) + choix.length) % choix.length;
      marquer();
    } else if (ev.target === champ && ev.key === "Enter") {
      ev.preventDefault();
      if (choix[vif]) choix[vif].agir();
    }
  });
  return { ouvrir };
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
