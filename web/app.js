// Pages des fichiers de base, dessinées à partir de /api/schema.
// Adresses : #fichier (liste), #fichier/123 (fiche), #fichier/nouveau?col=valeur (nouvelle fiche).
"use strict";

const etat = {
  entites: {},     // nom -> description
  ordre: [],       // noms dans l'ordre du menu
  refs: {},        // nom -> Map(id -> étiquette), cache des listes liées
  memo: {},        // nom -> { filtres, q } : la liste retrouve sa recherche au retour
  courant: null,   // entité affichée
  fiche: null,     // fiche ouverte (null : nouvelle)
  nav: { cle: null },  // liste latérale : clé (fichier, recherche, filtres), lignes, total
  sectionVue: {},  // nom -> section regardée sur la fiche (gardée en passant à la suivante)
  modifie: false,  // fiche modifiée et non enregistrée
};

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 4 });
/** Quantité avec son unité de stock, accordée comme le fait la base : « 300 comprimés ». */
const enUnites = (n, unite) => {
  const q = +Number(n).toFixed(3), u = unite || "unité";
  return `${nf.format(q)} ${Math.abs(q) > 1 && !/[sxz]$/i.test(u) ? `${u}s` : u}`;
};

async function api(url, options = {}) {
  const r = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  if (r.status === 204) return null;
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error((d && d.erreur) || `Erreur ${r.status}`);
  return d;
}

/** Liste complète d'un petit fichier (sources externes…) ; les gros fichiers passent par combo(). */
async function refs(nom) {
  if (!etat.refs[nom]) {
    const lignes = await api(`/api/e/${nom}`);
    etat.refs[nom] = new Map(lignes.map((l) => [l.id, l._etiquette]));
  }
  return etat.refs[nom];
}

/** Liste avec son total (en-tête X-Total). */
async function apiListe(url) {
  const r = await fetch(url);
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error((d && d.erreur) || `Erreur ${r.status}`);
  return { lignes: d, total: Number(r.headers.get("x-total") ?? d.length) };
}

/** Étiquette d'une fiche (mise en cache). */
const cacheEtiquettes = new Map();
async function etiquette(nom, id) {
  if (id === null || id === undefined || id === "") return "";
  const cle = `${nom}/${id}`;
  if (!cacheEtiquettes.has(cle)) {
    try { cacheEtiquettes.set(cle, (await api(`/api/e/${nom}/${id}`))._etiquette); }
    catch { return `#${id}`; }
  }
  return cacheEtiquettes.get(cle);
}
const oublierEtiquettes = (nom) => { for (const k of [...cacheEtiquettes.keys()]) if (k.startsWith(`${nom}/`)) cacheEtiquettes.delete(k); };

// ------------------------------------------------------------------ Champ de lien avec recherche

/** HTML d'un champ de lien : texte de recherche, valeur cachée (name = col), liste de propositions. */
async function comboHtml(col, cible, valeur, { id = "", placeholder = "Rechercher…" } = {}) {
  const texte = await etiquette(cible, valeur);
  return `<div class="combo" data-cible="${cible}" data-col="${col}">
    <input type="text" class="combo-texte" ${id ? `id="${id}"` : ""} value="${esc(texte)}" placeholder="${esc(placeholder)}" autocomplete="off">
    <input type="hidden" name="${col}" value="${esc(valeur ?? "")}">
    <div class="combo-liste" hidden></div></div>`;
}

/** Active un champ de lien : recherche côté serveur (30 propositions), filtres de contexte, clavier.
 *  `contexte()` : paramètres de filtre ; `surChoix(id)` : appelé après un choix ou un effacement. */
function activerCombo(div, contexte = () => ({}), surChoix = null) {
  const texte = $(".combo-texte", div), cache = $("input[type=hidden]", div), liste = $(".combo-liste", div);
  let options = [], courant = -1, minuterie, libelle = texte.value;
  const fermer = () => { liste.hidden = true; courant = -1; };
  // Création à la volée (ex. : un conditionnement depuis un code-barres) : seulement quand le contexte
  // fournit le rattachement obligatoire (l'article).
  const aReprendre = CREATION_VOLEE[div.dataset.cible];
  const creable = () => aReprendre && aReprendre.every((k) => Number(contexte()[k]) > 0);
  const nb = () => options.length + (creable() ? 1 : 0);
  const creer = async () => {
    fermer();
    const ctx = contexte(), initiales = {};
    for (const k of aReprendre) initiales[k] = ctx[k];
    const cree = await creerALaVolee(div.dataset.cible, initiales);
    if (cree) choisir(cree); else texte.focus();
  };
  const choisir = (o) => {
    cache.value = o ? o.id : "";
    texte.value = libelle = o ? o._etiquette : "";
    if (o) cacheEtiquettes.set(`${div.dataset.cible}/${o.id}`, o._etiquette);
    fermer();
    cache.dispatchEvent(new Event("change", { bubbles: true }));
    if (surChoix) surChoix(cache.value);
  };
  const dessiner = (total) => {
    liste.innerHTML = (options.length
      ? options.map((o, i) => `<div class="combo-option${i === courant ? " active" : ""}" data-i="${i}">${esc(o._etiquette)}</div>`).join("")
        + (total > options.length ? `<div class="combo-pied">${options.length} sur ${nf.format(total)} : précisez la recherche</div>` : "")
      : `<div class="combo-pied">Aucune fiche</div>`)
      + (creable() ? `<div class="combo-option combo-creer${courant === options.length ? " active" : ""}" data-creer="1">＋ Nouveau ${esc(etat.entites[div.dataset.cible].libelle.toLowerCase())}…</div>` : "");
    liste.hidden = false;
  };
  const chercher = async () => {
    const p = new URLSearchParams({ ...contexte(), limit: "30" });
    if (texte.value.trim() && texte.value !== libelle) p.set("q", texte.value.trim());
    try {
      const r = await apiListe(`/api/e/${div.dataset.cible}?${p}`);
      options = r.lignes; courant = -1; dessiner(r.total);
    } catch { /* liste laissée telle quelle */ }
  };
  texte.addEventListener("rempli", () => { libelle = texte.value; });
  texte.addEventListener("focus", () => { texte.select(); chercher(); });
  texte.addEventListener("input", () => { clearTimeout(minuterie); minuterie = setTimeout(chercher, 200); });
  texte.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!nb()) return;
      courant = courant < 0 && ev.key === "ArrowUp" ? nb() - 1 : (courant + (ev.key === "ArrowDown" ? 1 : -1) + nb()) % nb();
      dessiner(0);
    } else if (ev.key === "Enter") {
      if (!liste.hidden) {
        ev.preventDefault();
        if (courant === options.length && creable()) creer();
        else if (courant >= 0) choisir(options[courant]); else if (options.length === 1) choisir(options[0]);
      }
    } else if (ev.key === "Escape") { fermer(); texte.value = libelle; }
  });
  liste.addEventListener("mousedown", (ev) => {
    const o = ev.target.closest(".combo-option");
    if (o && o.dataset.creer) { ev.preventDefault(); creer(); }
    else if (o) { ev.preventDefault(); choisir(options[Number(o.dataset.i)]); }
  });
  texte.addEventListener("blur", () => {
    setTimeout(fermer, 150);
    if (!texte.value.trim() && cache.value) choisir(null);
    else texte.value = libelle;
  });
}

/** Fichiers qu'on peut créer depuis une liste de choix, avec les champs repris du contexte (obligatoires). */
const CREATION_VOLEE = { conditionnement: ["article_id"] };

/** Petite fenêtre de création (champs saisissables du fichier), pré-remplie ; rend la fiche créée
 *  (avec son étiquette) ou null si on ferme. */
function creerALaVolee(nom, initiales) {
  return new Promise(async (rendre) => {
    const e = etat.entites[nom];
    const visibles = e.champs.filter((c) => !c.calcule && c.col !== "code" && c.genre !== "horodatage");
    let champs = "";
    for (const c of visibles) champs += await champHtml(c, c.col in initiales ? initiales[c.col] : (c.col === "actif" ? true : null), true);
    const voile = document.createElement("div");
    voile.className = "voile";
    voile.innerHTML = `<div class="fenetre moyenne" role="dialog" aria-modal="true" style="--teinte: ${teinte(e)}">
        <div class="fenetre-tete">${pastille(e, "petite")}<h2>Nouveau ${esc(e.libelle.toLowerCase())}</h2>
          <span class="espace"></span><button type="button" class="discret icone fermer" title="Fermer">✕</button></div>
        <form class="saisie-rapide" novalidate>
          <div class="grille">${champs}</div>
          <p class="apercu-volee"></p>
          <div class="actions"><button type="submit" class="principal">Créer</button>
            <button type="button" class="fermer">Annuler</button><span class="message-volee"></span></div>
        </form></div>`;
    document.body.appendChild(voile);
    const form = $("form", voile);
    const fermer = (r) => { voile.remove(); document.removeEventListener("keydown", echap, true); rendre(r); };
    // Échap ferme la fenêtre du dessus seulement (une boîte créée depuis la fenêtre d'un carton).
    const echap = (ev) => {
      if (ev.key !== "Escape" || $$(".voile").at(-1) !== voile) return;
      if ($$(".combo-liste", voile).some((l) => !l.hidden)) return;  // Échap referme d'abord la liste
      ev.stopPropagation(); fermer(null);
    };
    document.addEventListener("keydown", echap, true);
    for (const b of $$(".fermer", voile)) b.addEventListener("click", () => fermer(null));
    for (const div of $$(".combo", form)) {
      const c = e.champs.find((x) => x.col === div.dataset.col);
      activerCombo(div, () => contexteFormulaire(form, c, e));
    }
    // Le rattachement repris du contexte (l'article) est montré mais ne se change pas ici.
    for (const k of Object.keys(initiales)) {
      const t = $(`.combo[data-col="${k}"] .combo-texte`, form);
      if (t) { t.readOnly = true; t.tabIndex = -1; t.classList.add("fige"); }
    }
    const apercu = APERCU_VOLEE[nom];
    if (apercu) {
      const maj = () => apercu(form).then((t) => { $(".apercu-volee", voile).textContent = t || ""; });
      form.addEventListener("input", maj);
      form.addEventListener("change", maj);
      maj();
    }
    const premier = visibles.find((c) => !(c.col in initiales) && c.genre !== "booleen");
    if (premier) {
      const el = form.elements[premier.col].type === "hidden" ? $(`.combo[data-col="${premier.col}"] .combo-texte`, form) : form.elements[premier.col];
      el.focus();
    }
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const corps = {};
      for (const c of visibles) {
        const el = form.elements[c.col];
        if (!el) continue;
        if (c.genre === "booleen") corps[c.col] = el.checked;
        else if (el.value !== "") corps[c.col] = c.genre === "ref" || c.genre === "entier" ? Number(el.value) : el.value;
      }
      try {
        const r = await api(`/api/e/${nom}`, { method: "POST", body: JSON.stringify(corps) });
        oublierEtiquettes(nom);
        delete etat.refs[nom];
        fermer(await api(`/api/e/${nom}/${r.id}`));
      } catch (err) {
        $(".message-volee", voile).innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
      }
    });
  });
}

/** Aperçu de ce qui sera créé, calculé comme le fait la base. */
const APERCU_VOLEE = {
  async conditionnement(form) {
    const val = (k) => (form.elements[k] ? form.elements[k].value : "");
    const forme = val("forme_id") && $(`.combo[data-col="forme_id"] .combo-texte`, form).value;
    const n = Number(String(val("nombre")).replace(",", "."));
    if (!forme || !(n > 0)) return "Choisissez la forme et ce qu'elle contient.";
    const pluriel = (t) => (/[sxz]$/i.test(t) ? t : t + "s");
    const a = await api(`/api/e/article/${val("article_id")}`).catch(() => null);
    const u = (a && a.unite_stock) || "unité";
    let suite = `${nf.format(n)} ${n > 1 ? pluriel(u) : u}`, total = n;
    if (val("contenu_id")) {
      const k = await api(`/api/e/conditionnement/${val("contenu_id")}`).catch(() => null);
      if (k) {
        const lib = k.libelle.replace(/ \(.*\)$/, "");
        const [tete, ...reste] = lib.split(" de ");
        suite = `${nf.format(n)} ${(n > 1 ? pluriel(tete) : tete).toLowerCase()} de ${reste.join(" de ")}`;
        total = n * Number(k.quantite);
      }
    }
    const comp = val("complement").trim();
    return `Sera créé : « ${forme} de ${suite}${comp ? ` (${comp})` : ""} », soit ${nf.format(total)} ${total > 1 ? pluriel(u) : u}.`;
  },
};

/** Filtres de contexte d'un champ de lien dans un formulaire : les champs de la fiche cible qui
 *  existent aussi dans le formulaire (même nom) la restreignent ; ex. le service d'une UF est pris
 *  dans l'établissement de l'UF, la famille d'un article dans son référentiel et sa nature. */
function contexteFormulaire(form, c, source = etat.courant) {
  const cible = etat.entites[c.extra];
  const p = {};
  // Carton de 5 boîtes : la boîte est un conditionnement du même article.
  if (source.nom === "conditionnement" && c.col === "contenu_id") {
    return { actif: "true", article_id: form.elements.article_id && form.elements.article_id.value ? form.elements.article_id.value : 0 };
  }
  // Lien vers le même fichier (ex. : magasin d'approvisionnement, souvent sur un autre site) :
  // pas de filtre de contexte, la base vérifie la règle.
  if (c.extra === source.nom) return cible.champs.some((x) => x.col === "actif") ? { actif: "true" } : {};
  // Un champ du formulaire ne restreint la recherche que s'il désigne la même chose des deux côtés :
  // même nom ET même lien (même fichier) ou même liste de valeurs. Ex. : le « type » d'un mouvement
  // (réception…) n'a rien à voir avec le « type » d'un magasin (PUI…) ou d'un fournisseur.
  const memesValeurs = (a, b) => JSON.stringify((a || []).map(([k]) => k)) === JSON.stringify((b || []).map(([k]) => k));
  for (const tc of cible.champs) {
    if (tc.col === "actif" || !["ref", "choix"].includes(tc.genre)) continue;
    const el = form.elements[tc.col];
    if (!el || el.value === "" || tc.col === c.col) continue;
    const sc = source.champs.find((x) => x.col === tc.col);
    if (!sc || sc.genre !== tc.genre) continue;
    if (tc.genre === "ref" ? sc.extra !== tc.extra : !memesValeurs(sc.extra, tc.extra)) continue;
    p[(tc.requis ? "" : "~") + tc.col] = el.value;
  }
  // Même suffixe : l'emplacement « de départ » est pris dans le magasin « de départ ».
  const suffixe = c.col.startsWith(c.extra) ? c.col.slice(c.extra.length) : "";
  if (suffixe && suffixe !== "_id") {
    for (const tc of cible.champs) {
      if (tc.genre !== "ref") continue;
      const el = form.elements[tc.extra + suffixe];
      if (el && el.value) p[tc.col] = el.value;
    }
  }
  // Conditionnements choisis sur la fiche article : ceux de cet article.
  if (c.extra === "conditionnement" && source.nom === "article") p.article_id = etat.fiche ? etat.fiche.id : 0;
  if (c.extra === "article" && form.elements.etablissement_id && form.elements.etablissement_id.value) {
    p._utilisable_par = form.elements.etablissement_id.value;
  }
  if (c.extra === "article") {
    const magasin = ["magasin_id", "magasin_source_id", "magasin_destination_id"].map((k) => form.elements[k]).find((el) => el && el.value);
    if (magasin) p._utilisable_magasin = magasin.value;
  }
  // Mouvement : on ne propose que ce qui a un sens pour le type choisi.
  if (source.nom === "mouvement" && form.elements.type) {
    const type = form.elements.type.value;
    const val = (k) => (form.elements[k] ? form.elements[k].value : "");
    const depuisStock = ["transfert", "deplacement", "sortie", "retour_fournisseur", "destruction", "inventaire_moins"].includes(type);
    // Réception : seulement les magasins pouvant recevoir cet article d'un fournisseur (tête de chaîne,
    // bon type, coffre pour un stupéfiant).
    if (c.col === "magasin_destination_id" && type === "reception" && val("article_id")) p._reception = val("article_id");
    // Sorties, transferts… : seulement les magasins ayant l'article en stock, et inversement.
    if (c.col === "bon_id") p._ajoutable = type;
    if (c.col === "magasin_source_id" && depuisStock && val("article_id")) p._avec_stock = val("article_id");
    if (c.col === "article_id" && depuisStock && val("magasin_source_id")) p._en_stock = val("magasin_source_id");
    // UF : celles que le magasin peut servir (une PUI centrale sert les UF des établissements desservis).
    const magasin = depuisStock ? val("magasin_source_id") : val("magasin_destination_id");
    if (c.col === "uf_id" && magasin) { delete p.etablissement_id; delete p["~etablissement_id"]; p._admis_magasin = magasin; }
    // Propriétaires : établissements dont le magasin garde le stock, et qui utilisent l'article.
    if (c.col === "proprietaire_id" && val("magasin_source_id")) p._admis_magasin = val("magasin_source_id");
    if (c.col === "proprietaire_destination_id" && val("magasin_destination_id")) p._admis_magasin = val("magasin_destination_id");
    if (c.col.startsWith("proprietaire") && val("article_id")) p._utilise_article = val("article_id");
  }
  if (cible.champs.some((x) => x.col === "actif")) p.actif = "true";
  return p;
}

function afficher(c, v, liees) {
  if (v === null || v === undefined || v === "") return "";
  switch (c.genre) {
    case "booleen": return v ? "✓" : "";
    case "ref": return liees || `#${v}`;
    case "choix": { const o = c.extra.find(([k]) => k === v); return o ? o[1] : v; }
    case "decimal": case "entier": return nf.format(Number(v));
    case "date": return new Date(v + "T00:00:00").toLocaleDateString("fr-FR");
    case "horodatage": return new Date(v).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
    default: return v;
  }
}

// ------------------------------------------------------------------ Démarrage, menu et adresses

/** Préférences d'affichage de ce poste (menu replié, groupes ouverts…) ; sans stockage, valeurs par défaut. */
const prefs = {
  lire(cle, defaut) {
    try { const v = localStorage.getItem(`stocks.${cle}`); return v === null ? defaut : JSON.parse(v); } catch { return defaut; }
  },
  ecrire(cle, v) {
    try { localStorage.setItem(`stocks.${cle}`, JSON.stringify(v)); } catch { /* sans stockage */ }
  },
};

async function demarrer() {
  try {
    const schema = await api("/api/schema");
    for (const e of schema.entites) { etat.entites[e.nom] = e; etat.ordre.push(e.nom); }
    etat.natures = schema.natures;
    etat.roles = schema.roles_magasin;
    etat.parametres = schema.parametres;
    document.title = parametre("nom_installation", "Stocks pharmacie et économat");
    await chargerLieux();
    $("#etat-serveur").textContent = "connecté";
    $("#etat-serveur").title = "Serveur connecté";
  } catch (err) {
    $("#etat-serveur").textContent = "serveur injoignable";
    $("#page").innerHTML = `<p class="message erreur">${esc(err.message)}</p>`;
    return;
  }
  dessinerMenu();
  dessinerLieu();
  activerDateReference();
  document.body.classList.toggle("nav-repliee", prefs.lire("navRepliee", false));
  $("#aller").addEventListener("click", ouvrirPalette);
  activerAdresses();
  window.addEventListener("beforeunload", (ev) => { if (etat.modifie) { ev.preventDefault(); ev.returnValue = ""; } });
  window.addEventListener("scroll", () => requestAnimationFrame(suivreSommaire), { passive: true });
  for (const ev of ["wheel", "touchmove", "mousedown", "keydown"]) window.addEventListener(ev, () => { etat.sectionDemandee = null; }, { passive: true });
  let minuterieTaille;
  window.addEventListener("resize", () => { clearTimeout(minuterieTaille); minuterieTaille = setTimeout(dessinerSommaire, 150); });
  document.addEventListener("keydown", raccourcis);
  document.addEventListener("click", (ev) => {
    for (const d of $$(".plus-actions[open]")) if (!d.contains(ev.target)) d.open = false;
    if (etat.panneau && !ev.target.closest("#panneau-menu, #espaces")) fermerPanneau();
  });
  etat.hash = lireAdresse();
  router();
}

// ------------------------------------------------------------------ Menu : espaces en haut, panneaux de tuiles

/** Pages outils : nom → [titre, signe, ce qu'on y fait, adresse si ce n'est pas #nom]. */
const OUTILS = {
  parametres: ["Back-office", "⚙", "Types de produits, réglages globaux, compteurs."],
  societes: ["Sociétés des référentiels", "◎", "Titulaires CIP et fabricants LPP, à reprendre comme fournisseurs."],
  achats: ["Préparer des commandes", "＋", "Articles à commander et catalogues, une commande par fournisseur."],
  tarifs: ["Tarifs des fournisseurs", "€", "Tous les prix d'un fournisseur, à mettre à jour ensemble."],
  a_verifier: ["Conditionnements à vérifier", "?", "Boîtes déduites de la BDPM.", "#conditionnement?origine=bdpm"],
  receptionner: ["Réceptionner un colis", "▤", "Plusieurs références d'un même bon de livraison, en une fois."],
  vue_stock: ["Vue du stock", "▦", "Stock par établissement, magasin et lot, valorisé, péremptions."],
  plan: ["Plan de la structure", "⌗", "Établissements, PUI, magasins et circuits, d'un coup d'œil."],
  registre: ["Registre des stupéfiants", "§", "Entrées, sorties et soldes par mois, imprimable."],
  rappel: ["Rappel de lot", "⚠", "Où est le lot, à qui il a été délivré."],
  codes: ["Vue unifiée des codes", "#", "CIP, UCD, LPP, GTIN : tout ce qui désigne un article."],
  cessions: ["Cessions entre établissements", "⇄", "Transferts à facturer, valorisés au PUMP du cédant."],
  admin_pui: ["Administration de la PUI", "℞", "Contrôle des stupéfiants, magasins sécurisés, écarts."],
  import: ["Import de catalogues", "⇪", "Fichiers des centrales, colonne par colonne."],
  attendues: ["Livraisons attendues", "◷", "Commandes validées qui restent à livrer.", "#commande?etape=Recevoir&_attendue=oui"],
  retour_fournisseur: ["Retour au fournisseur", "↩", "Renvoyer un produit livré.", "#preparer?type=retour_fournisseur"],
  transfert: ["Transfert entre magasins", "⇆", "Réserve, frigo, armoires, autres sites.", "#preparer?type=transfert"],
  destruction: ["Destruction", "✕", "Périmés, casse.", "#preparer?type=destruction"],
  sortie: ["Sortie vers un service", "→", "Délivrer à une UF, au besoin pour un séjour.", "#preparer?type=sortie"],
  retour_service: ["Retour d'un service", "←", "Reprendre ce qu'une UF renvoie.", "#mouvement/nouveau?etape=Distribuer&type=retour_service"],
  armoires: ["Armoires à remplir", "▥", "Articles sous leur seuil dans les services.", "#article_magasin?etape=Distribuer&_lieu=&_a_remplir=lieu"],
  bons_sortie: ["Bons de sortie", "▭", "Délivrances aux services, par numéro.", "#bon?etape=Distribuer&type=sortie"],
  distributions: ["Sorties et retours", "≡", "Historique de la distribution.", "#mouvement?etape=Distribuer&circuit=distribution"],
};
const entreeOutil = (nom) => ({ nom, pluriel: OUTILS[nom][0], outil: true, lien: OUTILS[nom][3] });
const lienEntree = (e) => esc(e.lien || `#${e.nom}`);

/** Toutes les destinations du menu, à plat (pour la recherche). */
const destinations = () => [...etat.groupes].flatMap(([g, l]) => l.map((e) => ({ ...e, groupe: g })));
const descDestination = (e) => (e.outil ? OUTILS[e.nom][2] : description(e) || "");

function tuileHtml(e) {
  const signe = e.outil ? `<span class="pastille-fichier outil">${esc(OUTILS[e.nom][1])}</span>` : pastille(e, "petite");
  return `<a class="tuile${e.nom === etat.nomCourant ? " actif" : ""}" href="${lienEntree(e)}" style="--teinte: ${e.outil ? "#6b6862" : teinte(e)}">
    ${signe}<span class="tuile-texte"><b>${esc(e.pluriel)}</b><small>${esc(descDestination(e))}</small></span></a>`;
}

function plansHtml(liste) {
  // Les référentiels se lisent par rubrique (articles, fournisseurs, structure).
  const blocs = liste.flatMap(([g, entrees]) => (entrees.some((e) => e.rubrique)
    ? [...new Set(entrees.map((e) => e.rubrique))].map((r) => [r, entrees.filter((e) => e.rubrique === r)]) : [[g, entrees]]));
  return blocs.map(([g, entrees]) => `<section class="plan-groupe"><h3>${esc(g)}</h3>
    <div class="tuiles">${entrees.map(tuileHtml).join("")}</div></section>`).join("");
}

function dessinerMenu() {
  etat.groupes = groupesMenu();
  $("#espaces").innerHTML = `<button type="button" class="espace-tout" data-groupe="*" title="Tout le menu">☰</button>`
    + [...etat.groupes.keys()].map((g) => `<button type="button" data-groupe="${esc(g)}" class="${ETAPES[g] ? "pas" : "hors-parcours"}">${esc(g)}</button>`).join("");
  for (const b of $$("#espaces button")) {
    b.addEventListener("click", () => (etat.panneau === b.dataset.groupe ? fermerPanneau() : ouvrirPanneau(b.dataset.groupe)));
    // Panneau déjà ouvert : survoler un autre espace l'affiche (comme une barre de menus).
    b.addEventListener("mouseenter", () => { if (etat.panneau && etat.panneau !== b.dataset.groupe) ouvrirPanneau(b.dataset.groupe); });
  }
}

function ouvrirPanneau(g) {
  const p = $("#panneau-menu");
  etat.panneau = g;
  const liste = g === "*" ? [...etat.groupes] : [[g, etat.groupes.get(g)]];
  p.className = `panneau-menu${g === "*" || liste[0][1].some((e) => e.rubrique) ? " tout" : ""}`;
  p.innerHTML = `<div class="panneau-dedans">${plansHtml(liste)}
    <div class="panneau-pied"><button type="button" class="lien-aller">⌕ Chercher une fiche ou une page… <kbd>Ctrl K</kbd></button></div></div>`;
  p.hidden = false;
  $(".lien-aller", p).addEventListener("click", () => { fermerPanneau(); ouvrirPalette(); });
  p.onclick = (ev) => { if (ev.target.closest("a")) fermerPanneau(); else if (ev.target === p) fermerPanneau(); };
  for (const b of $$("#espaces button")) b.classList.toggle("ouvert", b.dataset.groupe === g);
}

function fermerPanneau() {
  etat.panneau = null;
  $("#panneau-menu").hidden = true;
  for (const b of $$("#espaces button")) b.classList.remove("ouvert");
}

/** Étape en cours : celle du lien suivi, sinon celle où la page est rangée. */
function marquerMenu(nom, etape) {
  etat.nomCourant = nom;
  const g = etape || (HORS_MENU.has(nom) && nom !== "commande_ligne" && "Référentiels") || (nom && ([...(etat.groupes || [])].find(([, l]) => l.some((e) => e.nom === nom)) || [])[0]);
  for (const b of $$("#espaces button")) b.classList.toggle("actif", !!g && b.dataset.groupe === g);
}

// ------------------------------------------------------------------ Fiches récentes et « Aller à… »

function noterRecent(e, ligne) {
  const r = prefs.lire("recents", []).filter((x) => !(x.nom === e.nom && x.id === ligne.id));
  r.unshift({ nom: e.nom, id: ligne.id, etiquette: ligne._etiquette });
  prefs.ecrire("recents", r.slice(0, 12));
}
const recents = () => prefs.lire("recents", []).filter((x) => etat.entites[x.nom]);

function ligneFicheHtml(nom, id, etiq, i) {
  const e = etat.entites[nom];
  const [code, lib] = decouper(etiq);
  return `<a class="pal-ligne" href="#${nom}/${id}" data-i="${i}">${pastille(e, "petite")}
    <span class="pal-texte"><b>${esc(lib)}</b><small>${esc(e.libelle)}${code ? ` · ${esc(code)}` : ""}</small></span></a>`;
}

/** Fichiers où « Aller à… » cherche des fiches. */
const CIBLES_RECHERCHE = ["article", "commande", "reception", "bon", "etablissement", "magasin", "fournisseur", "uf", "service", "pui", "famille"];

function ouvrirPalette() {
  fermerPanneau();
  if ($(".palette")) return;
  const voile = document.createElement("div");
  voile.className = "voile palette-voile";
  voile.innerHTML = `<div class="palette" role="dialog" aria-modal="true" aria-label="Aller à">
    <div class="pal-champ"><span>⌕</span><input type="search" id="pal-q" autocomplete="off"
      placeholder="Fichier, outil, ou fiche : désignation, code, CIP, UCD, magasin, UF…"></div>
    <div class="pal-res" id="pal-res"></div>
    <div class="pal-pied"><span>↑ ↓ choisir</span><span>Entrée ouvrir</span><span>Échap fermer</span></div></div>`;
  document.body.appendChild(voile);
  const q = $("#pal-q", voile), res = $("#pal-res", voile);
  let courant = 0, jeton = 0, minuterie;
  const fermer = () => voile.remove();
  voile.addEventListener("click", (ev) => { if (ev.target === voile || ev.target.closest("a")) fermer(); });
  const liens = () => $$("a.pal-ligne", res);
  const marquer = () => liens().forEach((a, i) => { a.classList.toggle("active", i === courant); if (i === courant) a.scrollIntoView({ block: "nearest" }); });
  const dessiner = (blocs) => {
    let i = 0, html = "";
    for (const [titre, lignes] of blocs) {
      if (!lignes.length) continue;
      html += `<div class="pal-titre">${esc(titre)}</div>` + lignes.map((f) => f(i++)).join("");
    }
    res.innerHTML = html || `<p class="vide pal-vide">Rien trouvé.</p>`;
    courant = 0; marquer();
  };
  const pageHtml = (e) => (i) => `<a class="pal-ligne" href="${lienEntree(e)}" data-i="${i}">${e.outil
    ? `<span class="pastille-fichier petite outil">${esc(OUTILS[e.nom][1])}</span>` : pastille(e, "petite")}
    <span class="pal-texte"><b>${esc(e.pluriel)}</b><small>${esc(e.groupe)} · ${esc(descDestination(e))}</small></span></a>`;
  const chercher = async () => {
    const texte = q.value.trim(), n = normaliser(texte), mon = ++jeton;
    if (!texte) {
      dessiner([["Fiches récentes", recents().slice(0, 6).map((r) => (i) => ligneFicheHtml(r.nom, r.id, r.etiquette, i))],
        ["Pages", destinations().slice(0, 40).map(pageHtml)]]);
      return;
    }
    const pages = destinations().filter((e) => normaliser(`${e.pluriel} ${e.groupe} ${descDestination(e)}`).includes(n)).slice(0, 6);
    dessiner([["Pages", pages.map(pageHtml)], ["Fiches", []]]);
    if (texte.length < 2) return;
    res.insertAdjacentHTML("beforeend", `<p class="vide pal-vide" id="pal-attente">Recherche des fiches…</p>`);
    const trouves = await Promise.all(CIBLES_RECHERCHE.filter((nom) => etat.entites[nom]).map((nom) =>
      apiListe(`/api/e/${nom}?${new URLSearchParams({ q: texte, limit: nom === "article" ? "8" : "4" })}`).then((r) => r.lignes.map((l) => [nom, l])).catch(() => [])));
    if (mon !== jeton) return;
    dessiner([["Pages", pages.map(pageHtml)], ["Fiches", trouves.flat().map(([nom, l]) => (i) => ligneFicheHtml(nom, l.id, l._etiquette, i))]]);
  };
  q.addEventListener("input", () => { clearTimeout(minuterie); minuterie = setTimeout(chercher, 180); });
  q.addEventListener("keydown", (ev) => {
    const n = liens().length;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") { ev.preventDefault(); if (n) { courant = (courant + (ev.key === "ArrowDown" ? 1 : -1) + n) % n; marquer(); } }
    else if (ev.key === "Enter") { ev.preventDefault(); const a = liens()[courant]; if (a) { location.hash = a.getAttribute("href"); fermer(); } }
    else if (ev.key === "Escape") { ev.preventDefault(); fermer(); }
  });
  q.focus();
  chercher();
}

// ------------------------------------------------------------------ Clavier et adresses

function raccourcis(ev) {
  const form = $("#formulaire");
  const saisie = ev.target.closest && ev.target.closest("input, textarea, select, [contenteditable]");
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") { ev.preventDefault(); ouvrirPalette(); return; }
  if (ev.key === "/" && !saisie) { ev.preventDefault(); ouvrirPalette(); return; }
  if (ev.key === "Escape" && etat.panneau) { fermerPanneau(); return; }
  if ((ev.ctrlKey || ev.metaKey) && ev.key === "s" && form) { ev.preventDefault(); if (!form.classList.contains("lecture")) form.requestSubmit(); }
  if (ev.key === "F2" && form && form.classList.contains("lecture")) { ev.preventDefault(); passerEnSaisie(); }
  if (ev.altKey && (ev.key === "ArrowDown" || ev.key === "ArrowUp") && etat.fiche) {
    ev.preventDefault();
    allerVoisin(ev.key === "ArrowDown" ? 1 : -1);
  }
}

function router(demandee = lireAdresse()) {
  // Saisie en cours : on reste sur la page le temps de confirmer qu'on la quitte.
  if (etat.modifie && demandee !== etat.hash) {
    poserAdresse(etat.hash);
    demander("Abandonner la saisie en cours ?\nElle n'est pas enregistrée.", "Abandonner").then((oui) => {
      if (!oui) return;
      etat.modifie = false;
      router(demandee);
    });
    return;
  }
  fermerPanneau();
  const ancien = etat.hash;
  poserAdresse(demandee);
  document.title = parametre("nom_installation", "Stocks pharmacie et économat");
  const requete = demandee.split("?")[1], nom = demandee.slice(1).split(/[/?]/)[0], id = codeAdresse();
  document.body.classList.toggle("mode-fiche", !!id && !!etat.entites[nom]);
  // Même fichier, autre fiche (liste latérale, ‹ ›) : on garde la section regardée.
  const avant = (ancien || "").slice(1).split("?")[0].split("/");
  const garder = !!id && id !== "nouveau" && avant[0] === nom && !!avant[1] && avant[1] !== "nouveau";
  etat.sectionAGarder = new URLSearchParams(requete || "").get("section") || (garder ? (etat.sectionVue || {})[nom] : null);
  // Une commande se prépare depuis les catalogues, pas sur une fiche vide.
  if (nom === "commande" && id === "nouveau") { poserAdresse(`#achats${requete ? `?${requete}` : ""}`); router(); return; }
  if (!nom) { marquerMenu(null); pageAccueil(); return; }
  if (PAGES[nom]) {
    marquerMenu(nom);
    etat.fiche = null;
    PAGES[nom]();
    return;
  }
  const e = etat.entites[nom];
  if (!e) { marquerMenu(null); $("#page").innerHTML = `<h1>Adresse inconnue</h1><p class="vide">« ${esc(decoder(nom))} » ne correspond à aucune page. <a href="#accueil">Retour à l'accueil</a></p>`; return; }
  const initiales = Object.fromEntries(new URLSearchParams(requete || ""));
  delete initiales.etape;
  if (!id) preparerListe(nom, requete, ancien);
  marquerMenu(nom, new URLSearchParams(requete || "").get("etape") || (etat.memo[nom] || {}).etape);
  if (etat.courant !== e) etat.nav = { cle: null };
  etat.courant = e;
  window.scrollTo(0, 0);
  if (!id) pageListe();
  else if (id === "nouveau") pageFiche(null, initiales);
  else pageFiche(id);
}

/** « CODE – libellé » : le code à part, pour l'afficher en petit au-dessus du titre. */
function decouper(etiq) {
  const i = (etiq || "").indexOf(" – ");
  return i < 0 ? ["", etiq || ""] : [etiq.slice(0, i), etiq.slice(i + 3)];
}

// ------------------------------------------------------------------ Liste

// Filtres : toutes les listes de choix, tous les liens et toutes les cases du fichier.
const filtrables = (e) => e.champs.filter((c) => ["ref", "choix", "booleen"].includes(c.genre));
const memo = (e) => (etat.memo[e.nom] ??= { filtres: filtresAdresse(e.nom), q: "", tri: null, panneau: false });
const optionsFiltre = (c) => (c.genre === "booleen" ? [["true", "Oui"], ["false", "Non"]] : c.extra);

async function filtresHtml(e, m) {
  // Les filtres les plus utiles d'abord : colonnes, rattachements, pastilles, actif.
  const principal = (c) => c.liste || (c.genre === "ref" && c.requis) || c.badge || c.col === "actif";
  const champs = [...filtrables(e).filter(principal), ...filtrables(e).filter((c) => !principal(c))].filter((c) => c.col !== "circuit");
  let html = "";
  for (const c of champs) {
    const actif = m.filtres[c.col] !== undefined;
    html += `<div class="filtre${actif ? " actif" : ""}" data-filtre-col="${c.col}"><span>${esc(c.libelle)}</span>`;
    if (c.genre === "ref") {
      html += (await comboHtml(`filtre-${c.col}`, c.extra, m.filtres[c.col], { placeholder: "Tous" })) + `</div>`;
      continue;
    }
    html += `<select data-filtre="${c.col}"><option value="">Tous</option>`;
    for (const [k, lib] of optionsFiltre(c)) html += `<option value="${esc(k)}" ${String(m.filtres[c.col]) === String(k) ? "selected" : ""}>${esc(lib)}</option>`;
    html += `</select></div>`;
  }
  return html;
}

/** Filtres actifs en pastilles supprimables, et nombre sur le bouton « Filtres ». */
async function dessinerPucesFiltres() {
  const e = etat.courant, m = memo(e);
  let html = "";
  for (const [col, v] of Object.entries(m.filtres)) {
    const c = e.champs.find((x) => x.col === col);
    if (FILTRES_SPECIAUX[col]) {
      html += `<span class="puce-filtre">${esc(FILTRES_SPECIAUX[col](v))}<button type="button" data-retirer="${col}" title="Retirer ce filtre">✕</button></span>`;
    }
    if (!c || col === "circuit") continue;  // le circuit a ses onglets
    const lib = c.genre === "ref" ? await etiquette(c.extra, v) : afficher(c, c.genre === "booleen" ? v === "true" : v) || (v === "false" ? "Non" : v);
    html += `<span class="puce-filtre"><span>${esc(c.libelle)} :</span> ${esc(lib)}<button type="button" data-retirer="${col}" title="Retirer ce filtre">✕</button></span>`;
  }
  $("#puces-filtres").innerHTML = html;
  const n = Object.keys(m.filtres).filter((k) => k !== "circuit").length;
  $("#bouton-filtres").textContent = n ? `Filtres (${n})` : "Filtres";
  $("#bouton-filtres").classList.toggle("actif", n > 0);
  for (const b of $$("[data-retirer]")) {
    b.addEventListener("click", () => { delete m.filtres[b.dataset.retirer]; pageListe(); });
  }
}

/** Onglets des circuits (mouvements) : approvisionnement, distribution, interne, tous. */
function ongletsCircuit(e, m) {
  const c = e.champs.find((x) => x.col === "circuit" && x.genre === "choix");
  if (!c) return "";
  const onglets = [...c.extra, ["", "Tous"]];
  return `<nav class="onglets-circuit" aria-label="${esc(c.libelle)}">${onglets.map(([k, lib]) =>
    `<button type="button" data-circuit="${k}" class="${(m.filtres.circuit || "") === k ? "actif" : ""}">${esc(lib)}</button>`).join("")}
    <span class="discret">${esc(c.aide)}</span></nav>`;
}

async function pageListe() {
  const e = etat.courant, m = memo(e);
  // Les mouvements s'ouvrent sur le circuit d'approvisionnement.
  if (!m.vu && e.champs.some((x) => x.col === "circuit")) { m.vu = true; m.filtres.circuit ??= "approvisionnement"; }
  etat.fiche = null;
  const action = actionListe(e.nom, m.filtres);
  $("#page").innerHTML = `
    <div class="bandeau-type" style="--teinte: ${teinte(e)}">${pastille(e)}<div><strong>${esc(e.pluriel)}</strong>
      <span>${esc(description(e))}</span></div></div>
    <div class="tete-liste">
      <h1 class="sr">${esc(e.pluriel)}</h1>
      <input type="search" id="recherche" placeholder="Rechercher : code, libellé…" value="${esc(m.q)}">
      <button type="button" id="bouton-filtres" class="filtres-bouton">Filtres</button>
      <span class="compte" id="compte"></span>
      <span class="espace"></span>
      ${action ? `<a class="bouton principal" href="${action[1]}">${action[0]}</a>` : ""}
      ${["mouvement", "reception"].includes(e.nom) ? `<a class="bouton" href="#receptionner" title="Plusieurs références d'un même bon de livraison">Réceptionner un colis</a>` : ""}
      ${["reception", "bon"].includes(e.nom) ? "" : e.mode === "lecture" ? `<span class="compte">Calculé par la base</span>` : `<button type="button" class="${action ? "" : "principal"}" id="nouveau">Nouveau</button>`}
    </div>
    ${ongletsCircuit(e, m)}
    <div class="puces-filtres" id="puces-filtres"></div>
    <div class="panneau-filtres" id="panneau-filtres"${m.panneau ? "" : " hidden"}>${await filtresHtml(e, m)}</div>
    <div id="liste"></div>`;
  for (const b of $$("[data-circuit]")) {
    b.addEventListener("click", () => {
      if (b.dataset.circuit) m.filtres.circuit = b.dataset.circuit; else delete m.filtres.circuit;
      pageListe();
    });
  }

  let minuterie;
  $("#recherche").addEventListener("input", (ev) => {
    clearTimeout(minuterie);
    minuterie = setTimeout(() => { m.q = ev.target.value; chargerListe(); }, 250);
  });
  $("#bouton-filtres").addEventListener("click", () => { m.panneau = !m.panneau; $("#panneau-filtres").hidden = !m.panneau; });
  const appliquerFiltre = (col, valeur, el) => {
    if (valeur) m.filtres[col] = valeur; else delete m.filtres[col];
    el.closest(".filtre").classList.toggle("actif", !!valeur);
    dessinerPucesFiltres();
    chargerListe();
  };
  for (const s of $$("select[data-filtre]")) s.addEventListener("change", () => appliquerFiltre(s.dataset.filtre, s.value, s));
  for (const div of $$(".filtre .combo")) {
    const col = div.closest(".filtre").dataset.filtreCol;
    activerCombo(div, () => ({}), (valeur) => appliquerFiltre(col, valeur, div));
  }
  if ($("#nouveau")) $("#nouveau").addEventListener("click", () => {
    const f = Object.fromEntries(Object.entries(m.filtres).filter(([k]) => !k.startsWith("_")));
    // Un circuit n'est pas un champ saisi : il propose le type de mouvement le plus courant.
    if (f.circuit) {
      if (!f.type) f.type = { approvisionnement: "reception", distribution: "sortie" }[f.circuit];
      delete f.circuit;
      if (!f.type) delete f.type;
    }
    const p = new URLSearchParams(f).toString();
    location.hash = `#${e.nom}/nouveau${p ? "?" + p : ""}`;
  });
  $("#recherche").focus();
  await dessinerPucesFiltres();
  await chargerListe();
}

async function chargerListe() {
  const e = etat.courant, m = memo(e);
  noterListe(e.nom);
  const p = parametresListe(m.filtres);
  if (m.q.trim()) p.set("q", m.q.trim());
  let lignes, total;
  try { ({ lignes, total } = await apiListe(`/api/e/${e.nom}?${p}`)); }
  catch (err) { $("#liste").innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  const filtre = !!m.q.trim() || Object.keys(m.filtres).length > 0;
  $("#compte").textContent = `${nf.format(total)} fiche${total > 1 ? "s" : ""}${total > lignes.length ? ` · ${nf.format(lignes.length)} affichées, affinez la recherche` : ""}`;
  $("#liste").innerHTML = lignes.length
    ? await tableau(e, lignes, null, m.tri, true)
    : `<p class="vide">Aucune fiche${filtre ? " pour ces critères" : ""}.</p>`;
  lierLignes($("#liste"), e.nom);
  for (const th of $$("#liste th[data-col]")) {
    th.addEventListener("click", () => {
      m.tri = m.tri && m.tri.col === th.dataset.col ? { col: th.dataset.col, sens: -m.tri.sens } : { col: th.dataset.col, sens: 1 };
      chargerListe();
    });
  }
}

/** Tableau des colonnes « liste » d'une entité ; `sauf` : colonne à taire (rattachement connu) ;
 *  `tri` : { col, sens } ; `principal` : liste de page (en-tête fixe, colonnes triables). */
/** Colonnes qui se cumulent dans la cellule d'une autre (petite ligne grise dessous), pour que les
 *  listes tiennent dans un petit écran. Les cases à cocher deviennent des pastilles dans la cellule
 *  principale de la ligne. */
const FUSIONS = {
  bon: { type: ["fournisseur_id"], magasin_id: ["etablissement_id"], uf_id: ["magasin_destination_id"] },
  reception: { fournisseur_id: ["document"], magasin_id: ["etablissement_id"], le: ["montant"] },
  mouvement: { type: ["reception_id", "bon_id", "etablissement_id"], code: ["le"], article_id: ["lot"], quantite: ["saisi_en"], magasin_source_id: ["proprietaire_id"], magasin_destination_id: ["proprietaire_destination_id"] },
  stock: { magasin_id: ["emplacement_id"], etablissement_id: ["proprietaire_id"], lot: ["numero_serie", "peremption"] },
  magasin: { etablissement_id: ["pui_id"], type: ["role"] },
  article: { referentiel_id: ["famille_id"], code: ["ucd13"], designation: ["dci"], nature: ["liste"] },
  article_fournisseur: { fournisseur_id: ["reference_fournisseur", "etablissement_id"] },
  article_magasin: { magasin_id: ["etablissement_id", "emplacement_principal_id"] },
  commande: { fournisseur_id: ["montant"], magasin_id: ["etablissement_id"], validee_le: ["livraison_prevue"] },
  etablissement: { raison_sociale: ["commune"], entite_juridique_id: ["finess_geographique"] },
  pui: { libelle: ["pharmacien_gerant"], controle_stupefiants: ["cadre"] },
  emplacement: { magasin_id: ["etablissement_id"] },
  risque_service: { service_id: ["etablissement_id"] },
  uf: { libelle: ["centre_cout"] },
  entite_juridique: { raison_sociale: ["code_societe_compta"], finess_ej: ["siren"] },
  lot: { lot: ["gtin"] },
  valorisation: { pump: ["maj_le"] },
};
const CELLULE_TITRE = ["designation", "libelle", "raison_sociale", "type", "lot"];

/** Contenu d'une cellule : un lien sur deux lignes (code, puis libellé), le reste en texte. */
/** Prix fournisseur avec son unité de stock : « 0,25 € HT / compresse » (le prix du conditionnement,
 *  « 15,00 € HT / carton de 6 boîtes de 10 », est déjà rédigé par la base). */
function prixUnite(c, l) {
  const v = l[c.col];
  if (v === null || v === undefined || v === "" || c.col !== "prix_unitaire_ht" || !l.unite_stock) return null;
  return `${nf.format(Number(v))} € HT / ${l.unite_stock}`;
}

/** Colonnes comptées en unités de stock : l'unité est écrite à côté du nombre. */
const EN_UNITES = ["quantite", "recu", "reste"];

function celluleHtml(c, l) {
  const pu = prixUnite(c, l);
  if (pu) return esc(pu);
  if (EN_UNITES.includes(c.col) && l.unite_stock && l[c.col] !== null) return esc(enUnites(l[c.col], l.unite_stock));
  if (c.col === "statut" && "validee_le" in l) return avancementCommande(l);
  const v = afficher(c, l[c.col], l[`_l_${c.col}`]);
  if (c.genre !== "ref" || !v) return esc(v);
  const [code, lib] = decouper(v);
  return `<span class="cell-ref" title="${esc(v)}">${code ? `<b class="cell-code">${esc(code)}</b> ` : ""}${esc(lib)}</span>`;
}

async function tableau(e, lignes, sauf, tri = null, principal = false) {
  const visibles = e.champs.filter((c) => c.liste && c.col !== sauf);
  // Cases à cocher : pastilles (et « Inactif » se lit déjà sur la ligne grisée).
  const cases = visibles.filter((c) => c.genre === "booleen");
  const fusions = FUSIONS[e.nom] || {};
  const dessous = new Map();
  for (const [col, autres] of Object.entries(fusions)) {
    if (!visibles.some((c) => c.col === col)) continue;
    dessous.set(col, autres.map((a) => visibles.find((c) => c.col === a)).filter(Boolean));
  }
  const absorbees = new Set([...dessous.values()].flat().map((c) => c.col));
  const cols = visibles.filter((c) => c.genre !== "booleen" && !absorbees.has(c.col));
  const titre = (cols.find((c) => CELLULE_TITRE.includes(c.col)) || cols[0] || {}).col;
  // Étiquette d'un lien : calculée par le serveur (_l_<col>).
  const lien = (l, c) => l[`_l_${c.col}`];
  if (tri) {
    const c = e.champs.find((x) => x.col === tri.col);
    const cle = (l) => {
      const v = l[tri.col];
      if (v === null || v === undefined || v === "") return null;
      if (c.genre === "decimal" || c.genre === "entier") return Number(v);
      return afficher(c, v, lien(l, c));
    };
    lignes = [...lignes].sort((a, b) => {
      const x = cle(a), y = cle(b);
      if (x === null) return 1;
      if (y === null) return -1;
      return (typeof x === "number" ? x - y : String(x).localeCompare(String(y), "fr", { numeric: true })) * tri.sens;
    });
  }
  const entete = cols.map((c) => {
    const fleche = tri && tri.col === c.col ? (tri.sens > 0 ? " ▲" : " ▼") : "";
    const sous = (dessous.get(c.col) || []).map((x) => x.libelle).join(" · ");
    return `<th${principal ? ` data-col="${c.col}" class="triable"` : ""}>${esc(c.libelle)}${fleche}${sous ? `<span class="th-sous">${esc(sous)}</span>` : ""}</th>`;
  }).join("");
  let html = `<div class="tableau${principal ? " principal" : ""}"><table><thead><tr>${entete}</tr></thead><tbody>`;
  for (const l of lignes) {
    html += `<tr data-id="${l.id}" class="${l.actif === false ? "inactif" : ""}">`;
    for (const c of cols) {
      const classe = c.genre === "decimal" || c.genre === "entier" ? "num" : c.col === "code" ? "code"
        : ["date", "horodatage", "choix"].includes(c.genre) ? "court" : "";
      let contenu = celluleHtml(c, l);
      const plus = (dessous.get(c.col) || []).map((x) => {
        const v = afficher(x, l[x.col], lien(l, x));
        const per = x.col === "peremption" ? ` ${classePeremption(l.peremption)}` : "";
        return v ? `<span class="cell-sous${per}" title="${esc(x.libelle)}">${esc(v)}</span>` : "";
      }).join("");
      if (c.col === titre) {
        contenu += cases.filter((x) => x.col === "actif" ? l.actif === false : l[x.col] === true)
          .map((x) => ` <span class="badge petit${x.col === "actif" ? "" : " alerte"}">${esc(x.col === "actif" ? "Inactif" : x.badge || x.libelle)}</span>`).join("");
      }
      const per = c.col === "peremption" ? ` ${classePeremption(l.peremption)}` : "";
      html += `<td class="${c.col === titre || plus ? classe.replace("court", "") : classe}${per}">${contenu}${plus}</td>`;
    }
    html += `</tr>`;
  }
  return html + `</tbody></table></div>`;
}

function lierLignes(conteneur, nom) {
  for (const tr of $$("tbody tr", conteneur)) tr.addEventListener("click", () => { location.hash = `#${nom}/${tr.dataset.id}`; });
}

// ------------------------------------------------------------------ Liste latérale (fiche)

/** À côté de la fiche : les fiches de la liste (mêmes recherche et filtres), pour passer de l'une à
 *  l'autre. Rechargée seulement quand le fichier, la recherche ou les filtres changent. */
async function dessinerNavigation() {
  const e = etat.courant, m = memo(e);
  const cle = JSON.stringify([e.nom, m.filtres, m.q]);
  const nav = $("#navigation");
  if (etat.nav.cle !== cle) {
    const p = parametresListe(m.filtres);
    if (m.q.trim()) p.set("q", m.q.trim());
    p.set("limit", "2000");
    let r;
    try { r = await apiListe(`/api/e/${e.nom}?${p}`); } catch { return; }
    etat.nav = { cle, lignes: r.lignes, total: r.total };
    const nbFiltres = Object.keys(m.filtres).length;
    const enRecherche = document.activeElement && document.activeElement.id === "nav-recherche";
    nav.innerHTML = `
      <div class="nav-tete">
        <div class="nav-titre">${pastille(e, "petite")}<a href="#${e.nom}" title="Revenir à la liste">${esc(e.pluriel)}</a>
          <span class="compte">${nf.format(r.total)}</span>
          <button type="button" class="discret icone" id="replier-nav" title="Masquer cette liste">«</button></div>
        <input type="search" id="nav-recherche" placeholder="Filtrer…" value="${esc(m.q)}">
        ${nbFiltres ? `<a class="nav-filtres" href="#${e.nom}">${nbFiltres} filtre${nbFiltres > 1 ? "s" : ""} actif${nbFiltres > 1 ? "s" : ""}</a>` : ""}
      </div>
      <div class="nav-liste">${r.lignes.map((l) => {
        const [code, lib] = decouper(l._etiquette);
        return `<a class="nav-item${l.actif === false ? " inactif" : ""}" href="#${e.nom}/${l.id}" data-id="${l.id}">
          ${code ? `<span class="nav-code">${esc(code)}</span>` : ""}<span class="nav-lib" title="${esc(lib)}">${esc(lib)}</span></a>`;
      }).join("") || `<p class="vide" style="padding: 8px">Aucune fiche.</p>`}</div>
      ${r.total > r.lignes.length ? `<div class="nav-pied">${nf.format(r.lignes.length)} premières sur ${nf.format(r.total)} : affinez</div>` : ""}`;
    let minuterie;
    const champ = $("#nav-recherche", nav);
    champ.addEventListener("input", () => {
      clearTimeout(minuterie);
      minuterie = setTimeout(() => { m.q = champ.value; dessinerNavigation(); }, 250);
    });
    if (enRecherche) { champ.focus(); champ.setSelectionRange(champ.value.length, champ.value.length); }
    $("#replier-nav", nav).addEventListener("click", () => {
      document.body.classList.add("nav-repliee");
      prefs.ecrire("navRepliee", true);
    });
  }
  const courant = etat.fiche ? String(etat.fiche.id) : "";
  // Fiche ouverte hors de la liste chargée (au-delà de la limite, ou écartée par les filtres) : en tête.
  const ancienne = $(".nav-item.hors-liste", nav);
  if (ancienne) ancienne.outerHTML = "";
  if (courant && !$(`.nav-item[data-id="${courant}"]`, nav)) {
    const [code, lib] = decouper(etat.fiche._etiquette);
    $(".nav-liste", nav).insertAdjacentHTML("afterbegin", `<a class="nav-item hors-liste" href="#${e.nom}/${courant}" data-id="${courant}"
      title="Fiche ouverte, hors de la liste chargée">${code ? `<span class="nav-code">${esc(code)}</span>` : ""}<span class="nav-lib">${esc(lib)}</span></a>`);
  }
  for (const a of $$(".nav-item", nav)) {
    const actif = a.dataset.id === courant;
    a.classList.toggle("actif", actif);
    if (actif) a.scrollIntoView({ block: "nearest" });
  }
  majPosition();
}

function majPosition() {
  const pos = $("#position");
  if (!pos || !etat.fiche || !etat.nav.lignes) return;
  const i = etat.nav.lignes.findIndex((l) => l.id === etat.fiche.id);
  pos.textContent = i < 0 ? `— / ${nf.format(etat.nav.total)}` : `${nf.format(i + 1)} / ${nf.format(etat.nav.total)}`;
  $("#precedent").disabled = i <= 0;
  $("#suivant").disabled = i < 0 || i >= etat.nav.lignes.length - 1;
}

function allerVoisin(sens) {
  const lignes = etat.nav.lignes || [];
  const i = lignes.findIndex((l) => l.id === (etat.fiche && etat.fiche.id));
  const cible = lignes[i + sens];
  if (i >= 0 && cible) location.hash = `#${etat.courant.nom}/${cible.id}`;
}

// ------------------------------------------------------------------ Fiche

/** Champs « x_entree » / « x_sortie » d'un même bloc : une grille (ligne x, colonnes entrée et sortie). */
function paireEntreeSortie(champs) {
  const paires = new Map();
  for (const c of champs) {
    const m = c.genre === "choix" && c.col.match(/^(.+)_(entree|sortie)$/);
    if (!m) continue;
    if (!paires.has(m[1])) paires.set(m[1], {});
    paires.get(m[1])[m[2]] = c;
  }
  const completes = [...paires].filter(([, p]) => p.entree && p.sortie);
  return completes.length >= 2 ? completes : [];
}

/** Libellé de ligne et d'en-tête de colonne tirés de « Lot à la réception », « Péremption à l'entrée »… */
const sansMoment = (lib) => lib.replace(/\s+à\s+(la |l')?(réception|entrée|sortie)$/i, "");
const moment = (lib) => { const m = lib.match(/à\s+(la |l')?(réception|entrée|sortie)$/i); return m ? `À ${m[1] || ""}${m[2]}` : ""; };

/** Un bloc : champs en grille, puis les cases à cocher en pastilles, puis la grille entrée / sortie. */
async function blocHtml(champs, ligne, valeursInitiales, nouveau) {
  const valeur = (c) => {
    let v = ligne ? ligne[c.col] : valeursInitiales[c.col];
    if (nouveau && c.genre === "booleen" && v === undefined) v = c.col === "actif" || c.col === "au_livret";
    return v;
  };
  const matrice = paireEntreeSortie(champs);
  const dansMatrice = new Set(matrice.flatMap(([, p]) => [p.entree.col, p.sortie.col]));
  let grille = "", cases = "";
  for (const c of champs) {
    if (dansMatrice.has(c.col)) continue;
    const h = await champHtml(c, valeur(c), nouveau);
    if (c.genre === "booleen") cases += h; else grille += h;
  }
  let html = grille ? `<div class="champs">${grille}</div>` : "";
  if (cases) html += `<div class="marqueurs">${cases}</div>`;
  if (matrice.length) {
    const [, p0] = matrice[0];
    html += `<table class="matrice"><thead><tr><th></th><th>${esc(moment(p0.entree.libelle) || "Entrée")}</th><th>${esc(moment(p0.sortie.libelle) || "Sortie")}</th></tr></thead><tbody>`;
    for (const [, p] of matrice) {
      html += `<tr><th>${esc(sansMoment(p.entree.libelle))}</th><td>${await champHtml(p.entree, valeur(p.entree), nouveau)}</td>
        <td>${await champHtml(p.sortie, valeur(p.sortie), nouveau)}</td></tr>`;
    }
    html += `</tbody></table>`;
  }
  return html;
}

/** Thèmes de la fiche : section « Thème › Bloc » du schéma ; les blocs d'un thème se rangent côte à côte. */
async function themesHtml(e, ligne, valeursInitiales, nouveau) {
  const themes = new Map();
  for (const c of e.champs) {
    const [theme, bloc = ""] = (c.section || "Général").split(" › ");
    if (!themes.has(theme)) themes.set(theme, new Map());
    const blocs = themes.get(theme);
    if (!blocs.has(bloc)) blocs.set(bloc, []);
    blocs.get(bloc).push(c);
  }
  // Une seule section générique : on l'appelle simplement « Fiche ».
  const seul = themes.size === 1;
  let html = "", n = 0;
  for (const [theme, blocs] of themes) {
    n++;
    let corps = "";
    for (const [bloc, champs] of blocs) {
      corps += `<fieldset class="carte bloc" data-section="${esc(bloc ? `${theme} › ${bloc}` : theme)}">${bloc ? `<legend>${esc(bloc)}</legend>` : ""}
        ${await blocHtml(champs, ligne, valeursInitiales, nouveau)}</fieldset>`;
    }
    const titre = seul && theme === "Général" ? "Fiche" : theme;
    html += `<section class="theme" id="s-t${n}" data-sommaire="${esc(titre)}">
      <header class="theme-titre"><span class="theme-num">${String(n).padStart(2, "0")}</span><h2>${esc(titre)}</h2></header>
      <div class="theme-corps${blocs.size > 1 ? " plusieurs" : ""}">${corps}</div></section>`;
  }
  return html;
}

/** Réglage local d'un article-site nommé autrement que le champ de l'article qu'il remplace. */
const COL_ARTICLE = { designation_locale: "designation" };

/** Article tel qu'il s'applique dans un établissement : les réglages de son article-site remplacent
 *  ceux de l'article (unités d'achat, coefficients, traçabilité…). */
async function articleDuSite(articleId, etabId) {
  const [a, sites] = await Promise.all([api(`/api/e/article/${articleId}`),
    etabId ? api(`/api/e/article_site?article_id=${articleId}&etablissement_id=${etabId}&limit=1`) : Promise.resolve([])]);
  const s = sites[0];
  if (s) for (const c of etat.entites.article_site.champs) if (c.herite && s[c.col] !== null && s[c.col] !== undefined) a[COL_ARTICLE[c.col] || c.col] = s[c.col];
  return a;
}

/** Article-site : chaque réglage local laissé vide montre, en indication, la valeur de l'article qui s'applique. */
async function decorerHeritage(form) {
  const champs = etat.courant.champs.filter((c) => c.herite);
  if (!champs.length || !form.elements.article_id) return;
  const id = form.elements.article_id.value;
  const a = id ? await api(`/api/e/article/${id}`).catch(() => null) : null;
  if (form !== $("#formulaire") || form.elements.article_id.value !== id) return;
  form.dataset.nature = a ? a.nature : "";
  const herite = {};
  for (const c of champs) {
    const v = a ? a[COL_ARTICLE[c.col] || c.col] : null;
    let t = "";
    if (v !== null && v !== undefined && v !== "") {
      if (c.genre === "choix") { const o = c.extra.find(([k]) => k === String(v)); t = o ? o[1] : String(v); }
      else if (c.genre === "ref") t = await etiquette(c.extra, v);
      else if (c.genre === "decimal" || c.genre === "entier") t = nf.format(Number(v));
      else t = String(v);
    }
    herite[c.col] = t;
    const div = $(`.champ[data-col="${c.col}"]`, form), el = form.elements[c.col];
    if (!div || !el) continue;
    const indication = a ? `Article : ${t || "—"}` : "";
    if (el.tagName === "SELECT") { const o = $('option[value=""]', el); if (o) o.textContent = indication || "—"; }
    else { const saisie = $(".combo-texte", div) || el; if (saisie.type !== "hidden") saisie.placeholder = indication; }
  }
  form._herite = a ? herite : null;
  marquerRedefinis(form);
  appliquerConditions();
}

/** Réglages locaux renseignés : repérés dans la fiche (ils masquent la valeur de l'article). */
function marquerRedefinis(form) {
  for (const c of etat.courant.champs) {
    if (!c.herite) continue;
    const div = $(`.champ[data-col="${c.col}"]`, form), el = form.elements[c.col];
    if (div && el) div.classList.toggle("redefini", el.value !== "");
  }
}

async function pageFiche(id, valeursInitiales = {}) {
  const e = etat.courant, adresse = etat.hash;
  let ligne = null;
  etat.sectionsPretes = false;
  etat.sectionDemandee = null;
  if (id) {
    try { ligne = await api(`/api/e/${e.nom}/${encodeURIComponent(id)}`); }
    catch (err) { $("#page").innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
    if (etat.hash !== adresse) return;  // une autre page a été demandée entre-temps
    // L'adresse montre le code de la fiche plutôt que son identifiant interne.
    if (ligne._adresse && !/^\d+$/.test(ligne._adresse)) poserAdresse(`#${e.nom}/${encodeURIComponent(ligne._adresse)}`);
    document.title = ligne._etiquette;
    noterRecent(e, ligne);
  } else if (e.nom === "mouvement" && valeursInitiales.bon_id) {
    try { valeursInitiales = await valeursDuBon(valeursInitiales); }
    catch (err) { $("#page").innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
    if (etat.hash !== adresse) return;
  }
  etat.fiche = ligne;
  const nouveau = !ligne;
  etat.lectureSeule = e.mode === "lecture" || (e.mode === "ajout" && !nouveau);
  dessinerNavigation();

  const themes = await themesHtml(e, ligne, valeursInitiales, nouveau);
  const [code, titre] = nouveau ? ["", `Nouvel élément : ${e.libelle.toLowerCase()}`] : decouper(ligne._etiquette);
  // Fiche d'un article, même vu d'un site ou d'un magasin : commander, réceptionner, délivrer d'un clic.
  const article = nouveau || !MOUVEMENT_RAPIDE.includes(e.nom) || e.nom === "magasin" ? null
    : e.nom === "article" ? ligne : await api(`/api/e/article/${ligne.article_id}`);
  const gestes = article ? `<a class="bouton" href="#achats?vue=catalogue&q=${encodeURIComponent(article.code)}" title="Commander cet article">Commander</a>
    <a class="bouton" href="#receptionner?article=${encodeURIComponent(article.code)}" title="Réceptionner cet article">Réceptionner</a>
    <a class="bouton" href="#preparer?type=sortie&article=${encodeURIComponent(article.code)}" title="Délivrer à un service (UF)">Délivrer</a>` : "";
  const mouvement = !nouveau && MOUVEMENT_RAPIDE.includes(e.nom) ? `${gestes}<details class="plus-actions mouvement-rapide">
      <summary title="Saisir un mouvement pour cette fiche">${article ? "Autre mouvement" : "Mouvement"} ▾</summary><div class="menu-actions">
      ${TYPES_RAPIDES.filter(([k]) => !article || !["reception", "sortie"].includes(k)).map(([k, l]) => `<button type="button" data-mouvement="${k}">${esc(l)}</button>`).join("")}</div></details>` : "";
  const extra = mouvement + (nouveau ? "" : {
    article: `<button type="button" id="sources" title="Comparer et reprendre les données des centrales">Centrales</button>`,
    fournisseur: `<a class="bouton" href="#achats?fournisseur_id=${ligne && ligne.id}">Commander</a><a class="bouton" href="#tarifs?fournisseur_id=${ligne && ligne.id}" title="Tous ses prix, à mettre à jour ensemble">Tarifs</a>`,
    etablissement: `<button type="button" id="referencer" title="Créer les articles-sites manquants">Référencer des articles</button>`,
  }[e.nom] || "");
  $("#page").innerHTML = `
    <div class="tete" style="--teinte: ${teinte(e)}">
      <div class="tete-ligne">
        <div class="titre">${pastille(e)}
          <div class="titre-texte">
            <div class="fil" id="fil"><a href="#${e.nom}">${esc(e.pluriel)}</a></div>
            <div class="titre-ligne"><h1>${code ? `<span class="titre-code">${esc(code)}</span>` : ""}<span id="titre-texte">${esc(titre)}</span></h1>
              <div class="badges" id="badges"></div></div>
            <div class="sous-titre-fiche" id="sous-titre" hidden></div></div></div>
        <div class="actions-tete">
        <span class="etat-saisie" id="etat-saisie" hidden>● Non enregistré</span>
        ${nouveau ? "" : `<div class="pagination">
          <button type="button" class="discret icone" id="montrer-nav" title="Afficher la liste">»</button>
          <button type="button" class="discret icone" id="precedent" title="Fiche précédente (Alt+↑)">‹</button>
          <span id="position"></span>
          <button type="button" class="discret icone" id="suivant" title="Fiche suivante (Alt+↓)">›</button></div>`}
        ${extra}
        ${etat.lectureSeule ? `<span class="compte">${e.mode === "lecture" && !["reception", "bon"].includes(e.nom) ? "Calculé par la base" : "Enregistré : ne se modifie pas"}</span>`
          : `${nouveau ? "" : `<button type="button" class="${e.nom === "commande" ? "" : "principal"}" id="modifier" title="Modifier la fiche (F2 ou double-clic sur un champ)">Modifier</button>
             <button type="button" id="annuler" hidden>Annuler</button>`}
             <button type="submit" form="formulaire" class="principal" id="enregistrer" title="Enregistrer (Ctrl+S)"${nouveau ? "" : " hidden"}>Enregistrer</button>`}
        ${nouveau || etat.lectureSeule ? "" : `<details class="plus-actions"><summary title="Autres actions">⋯</summary>
          <div class="menu-actions"><button type="button" class="danger" id="supprimer">Supprimer la fiche…</button></div></details>`}
        </div>
      </div>
      <div class="tete-infos"><div class="puces" id="puces"></div><div class="resume-stock" id="resume-stock" hidden></div></div>
      <nav class="sommaire" id="sommaire" aria-label="Sections de la fiche"></nav>
      <div id="message"></div>
    </div>
    <div id="impacts" class="impacts" hidden></div>
    ${e.nom === "article" && !nouveau ? `<div id="parcours-article" class="parcours-article" hidden></div>` : ""}
    ${["commande", "reception", "bon"].includes(e.nom) ? `<div id="bloc-${e.nom}" class="prix-connus"></div>` : ""}
    ${e.nom === "article_fournisseur" ? `<div id="prix-connus" class="prix-connus" hidden></div>` : ""}
    <form id="formulaire" class="sections feuille" novalidate style="--teinte: ${teinte(e)}">${themes}</form>
    <div id="lies" class="lies"></div>`;
  suivreHauteurTete();

  const form = $("#formulaire");
  form.addEventListener("submit", enregistrer);
  etat.modifie = false;
  const modifie = () => { etat.modifie = true; $("#etat-saisie").hidden = false; afficherImpacts(); marquerRedefinis(form); };
  form.addEventListener("input", modifie);
  form.addEventListener("change", (ev) => {
    if (e.nom === "article" && nouveau && ev.target.name === "nature") valeursDuType(form);
    if (ev.target.name === "article_id" && e.champs.some((c) => c.herite)) decorerHeritage(form);
    modifie();
    appliquerConditions();
    dessinerBadges();
    dessinerSommaire();
    if (ev.target.tagName === "SELECT" || ev.target.type === "hidden") dessinerRattachement();
    if (e.nom === "article_fournisseur" && ["article_id", "fournisseur_id", "etablissement_id", "rang", "actif"].includes(ev.target.name)) {
      afficherPrixConnus();
    }
  });
  if (e.nom === "article_fournisseur") afficherPrixConnus();
  if (e.nom === "mouvement" && nouveau) {
    form.addEventListener("change", (ev) => {
      if (["type", "article_id", "magasin_source_id", "magasin_destination_id"].includes(ev.target.name)) aideMouvement();
      else if (["conditionnement_id", "fournisseur_id"].includes(ev.target.name)) uniteMouvement(form);
    });
    aideMouvement();
    activerScan(form);
  }
  for (const div of $$(".combo", form)) {
    const c = e.champs.find((x) => x.col === div.dataset.col);
    activerCombo(div, () => contexteFormulaire(form, c));
  }
  if (etat.lectureSeule) {
    for (const el of $$("input, select, textarea", form)) { el.disabled = true; }
  }
  if (!nouveau && $("#supprimer")) $("#supprimer").addEventListener("click", supprimer);
  if (!nouveau) {
    $("#precedent").addEventListener("click", () => allerVoisin(-1));
    $("#suivant").addEventListener("click", () => allerVoisin(1));
    $("#montrer-nav").addEventListener("click", () => { document.body.classList.remove("nav-repliee"); prefs.ecrire("navRepliee", false); });
    majPosition();
  }
  if (!nouveau && e.nom === "etablissement") $("#referencer").addEventListener("click", ouvrirReferencement);
  if (!nouveau && MOUVEMENT_RAPIDE.includes(e.nom)) {
    for (const b of $$("[data-mouvement]")) {
      b.addEventListener("click", () => { const d = b.closest("details"); if (d) d.open = false; ouvrirMouvementRapide(b.dataset.mouvement); });
    }
    dessinerResumeStock();
  }
  if (e.nom === "article" && nouveau && form.elements.nature && form.elements.nature.value) valeursDuType(form);
  appliquerConditions();
  dessinerBadges();
  dessinerSommaire();
  if (ligne) {
    titreLisible(e, ligne).then((t) => {
      if (!t || etat.fiche !== ligne) return;
      $("#titre-texte").textContent = t.titre;
      if (t.sous) { $("#sous-titre").textContent = t.sous; $("#sous-titre").hidden = false; }
    });
  }
  if (e.nom === "article" && ligne) dessinerParcoursArticle(ligne);
  if (e.nom === "commande") dessinerCommande(ligne.id);
  if (e.nom === "reception") dessinerReception(ligne);
  if (e.nom === "bon") dessinerBon(ligne);
  await dessinerRattachement();
  if (!nouveau && e.nom === "article") {
    $("#sources").addEventListener("click", () => ouvrirSources(null));
    await decorerChampsExternes();
  }
  if (e.nom === "article") decorerArticleOfficiel(form, ligne);
  if (e.champs.some((c) => c.herite)) await decorerHeritage(form);
  if (!nouveau) {
    passerEnLecture();
    if (!etat.lectureSeule) {
      $("#modifier").addEventListener("click", () => passerEnSaisie());
      $("#annuler").addEventListener("click", () => { etat.modifie = false; pageFiche(ligne.id); });
      form.addEventListener("dblclick", (ev) => { if (form.classList.contains("lecture")) passerEnSaisie(ev.target.closest(".champ")); });
    }
  }
  if (nouveau) { const premier = $("input:not([type=checkbox]):not([type=hidden]), select", form); if (premier) premier.focus(); }
  else await chargerLies(ligne);
}

// ------------------------------------------------------------------ Sommaire de la fiche (défilement par sections)

/** Hauteur de l'en-tête fixe, pour que les sections s'arrêtent juste dessous. */
function suivreHauteurTete() {
  const tete = $(".tete");
  if (!tete) return;
  const maj = () => document.documentElement.style.setProperty("--tete-h", `${tete.offsetHeight}px`);
  maj();
  etat.obsTete?.disconnect();
  etat.obsTete = new ResizeObserver(maj);
  etat.obsTete.observe(tete);
}

/** Pastilles du sommaire : les thèmes de la fiche, puis les fiches liées (avec leur nombre), puis l'historique. */
function dessinerSommaire() {
  const nav = $("#sommaire");
  if (!nav) return;
  const sections = $$("#page [data-sommaire]").filter((s) => !s.hidden && !s.classList.contains("vide-lecture"));
  let html = "", lie = false;
  for (const s of sections) {
    if (s.classList.contains("lie") && !lie) { lie = true; html += `<span class="sommaire-sep" aria-hidden="true"></span>`; }
    const n = s.dataset.nombre;
    html += `<a href="#${s.id}" data-cible="${s.id}" style="${s.dataset.teinte ? `--teinte: ${s.dataset.teinte}` : ""}"${s.classList.contains("lie") ? ` class="lie"` : ""}>${esc(s.dataset.sommaire)}${n ? `<span class="nombre">${nf.format(Number(n))}</span>` : ""}</a>`;
  }
  nav.innerHTML = html;
  nav.hidden = sections.length < 2;
  for (const a of $$("a", nav)) {
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      const d = a.closest("details");
      if (d) d.open = false;
      allerSection(a.dataset.cible);
    });
  }
  replierSommaire(nav);
  suivreSommaire();
}

/** Le sommaire tient sur une ligne : les fiches liées qui débordent vont dans « +N ▾ ». */
function replierSommaire(nav) {
  if (nav.hidden) return;
  const premiers = $$("a", nav);
  if (!premiers.length) return;
  nav.insertAdjacentHTML("beforeend", `<details class="plus-actions sommaire-plus"><summary></summary><div class="menu-actions"></div></details>`);
  const plus = $(".sommaire-plus", nav), menu = $(".menu-actions", plus), resume = $("summary", plus);
  const haut = premiers[0].offsetTop;
  const candidats = premiers.filter((a) => a.classList.contains("lie") || a.dataset.cible === "s-historique");
  resume.textContent = "+0 ▾";
  while (plus.offsetTop > haut + 4 && candidats.length) {
    menu.prepend(candidats.pop());
    resume.textContent = `+${menu.children.length} ▾`;
    resume.title = `Autres sections : ${$$("a", menu).map((a) => a.textContent).join(", ")}`;
  }
  if (!menu.children.length) plus.outerHTML = "";
  const sep = $(".sommaire-sep", nav);
  if (sep && !sep.nextElementSibling?.matches("a")) sep.hidden = true;
}

function allerSection(id, doux = true) {
  const s = document.getElementById(id);
  if (!s) return;
  etat.sectionDemandee = id;
  // L'en-tête se replie d'abord : la section s'arrête juste sous sa taille finale.
  if (s.getBoundingClientRect().top > 200) document.body.classList.add("defile");
  const tete = $(".tete");
  if (tete) document.documentElement.style.setProperty("--tete-h", `${tete.offsetHeight}px`);
  requestAnimationFrame(() => s.scrollIntoView({ behavior: doux ? "smooth" : "auto", block: "start" }));
  s.classList.remove("eclair"); void s.offsetWidth; s.classList.add("eclair");
}

/** La section sous l'en-tête est allumée dans le sommaire, et retenue pour la fiche suivante. */
function suivreSommaire() {
  const nav = $("#sommaire");
  if (!nav || !document.body.classList.contains("mode-fiche")) { document.body.classList.remove("defile"); return; }
  // En-tête replié au défilement (avec une marge, pour qu'il ne batte pas au seuil).
  if (scrollY > 60) document.body.classList.add("defile");
  else if (scrollY < 4) document.body.classList.remove("defile");
  const tete = $(".tete");
  const limite = (tete ? tete.getBoundingClientRect().bottom : 0) + 40;
  const sections = $$("#page [data-sommaire]").filter((s) => s.offsetParent);
  let courante = sections[0];
  for (const s of sections) if (s.getBoundingClientRect().top <= limite) courante = s;
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4 && sections.length) courante = sections[sections.length - 1];
  // Section demandée (sommaire, adresse) : elle reste la courante, même trop basse pour monter sous l'en-tête,
  // jusqu'à ce qu'on fasse défiler la page soi-même.
  courante = sections.find((s) => s.id === etat.sectionDemandee) || courante;
  for (const a of $$("a", nav)) a.classList.toggle("actif", !!courante && a.dataset.cible === courante.id);
  const plus = $(".sommaire-plus summary", nav);
  if (plus) plus.classList.toggle("actif", !!$(".menu-actions a.actif", nav));
  if (courante && etat.courant) (etat.sectionVue ??= {})[etat.courant.nom] = scrollY > 10 ? courante.id : null;
  if (courante && etat.sectionsPretes) noterRequete(scrollY > 10 ? `section=${enSegment(courante.dataset.sommaire)}` : "");
}

// ------------------------------------------------------------------ Sources externes (centrales…)

/** Bouton « prendre d'une source » au bout de chaque champ reprenable, et provenance sous le champ. */
async function decorerChampsExternes() {
  try { etat.sources = await api(`/api/article/${etat.fiche.id}/sources`); }
  catch { return; }
  const form = $("#formulaire");
  for (const c of etat.courant.champs.filter((x) => x.externe)) {
    const div = $(`.champ[data-col="${c.col}"]`, form);
    if (!div) continue;
    const valeurs = etat.sources.sources.filter((s) => s.donnees && s.donnees[c.col] !== undefined);
    // Bouton seulement quand une source liée donne ce champ.
    if (valeurs.length) {
      const bouton = document.createElement("button");
      bouton.type = "button";
      bouton.className = "prendre";
      bouton.textContent = `${valeurs.length} source${valeurs.length > 1 ? "s" : ""}`;
      bouton.title = `Comparer avec ${valeurs.map((s) => s.source).join(", ")} et reprendre une valeur`;
      bouton.addEventListener("click", (ev) => { ev.preventDefault(); ouvrirSources(c.col); });
      $("label", div).appendChild(bouton);
    }
    const p = etat.sources.provenance[c.col];
    if (p) {
      div.insertAdjacentHTML("beforeend", `<div class="provenance">Repris de ${esc(p.source)} (${esc(p.code_externe)}) le ${esc(new Date(p.le).toLocaleDateString("fr-FR"))}</div>`);
    }
  }
}

const egal = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

/** Fenêtre de comparaison : fiche actuelle face à chaque source ; on coche, champ par champ,
 *  la valeur à reprendre. `seul` : n'afficher que ce champ. */
async function ouvrirSources(seul) {
  if (etat.modifie && !(await demander("Abandonner les modifications ?\nCelles de la fiche ne sont pas enregistrées.", "Abandonner"))) return;
  etat.sources = await api(`/api/article/${etat.fiche.id}/sources`);
  const e = etat.courant, fiche = etat.fiche;
  const sources = etat.sources.sources;
  const liees = sources.filter((s) => s.donnees);
  const champs = e.champs.filter((c) => c.externe && (c.col === seul || (!seul && liees.some((s) => s.donnees[c.col] !== undefined))));

  let tableauHtml = "";
  if (liees.length && champs.length) {
    tableauHtml = `<div class="tableau"><table class="comparaison"><thead><tr><th>Champ</th><th>Fiche actuelle</th>`;
    for (const s of liees) {
      tableauHtml += `<th>${esc(s.source)}<br><small>${esc(s.code_externe)} · ${esc(new Date(s.importe_le).toLocaleDateString("fr-FR"))}</small>
        ${seul ? "" : `<br><button type="button" class="tout" data-source="${s.source_id}">Tout prendre</button>`}</th>`;
    }
    tableauHtml += `</tr></thead><tbody>`;
    for (const c of champs) {
      tableauHtml += `<tr><th>${esc(c.libelle)}</th>
        <td><label class="cellule"><input type="radio" name="r-${c.col}" value="" checked> ${esc(afficher(c, fiche[c.col])) || "<em>vide</em>"}</label></td>`;
      for (const s of liees) {
        const v = s.donnees[c.col];
        if (v === undefined) { tableauHtml += `<td class="absent">—</td>`; continue; }
        const diff = !egal(afficher(c, v), afficher(c, fiche[c.col]));
        tableauHtml += `<td class="${diff ? "diff" : "pareil"}"><label class="cellule"><input type="radio" name="r-${c.col}" value="${s.source_id}" data-col="${c.col}" ${diff ? "" : "disabled"}> ${esc(afficher(c, v))}</label></td>`;
      }
      tableauHtml += `</tr>`;
    }
    tableauHtml += `</tbody></table></div>`;
  } else if (liees.length) {
    tableauHtml = `<p class="vide">Aucune source liée ne donne ${seul ? "ce champ" : "de champ reprenable"}.</p>`;
  }

  // Sources non liées (ou fiche absente du catalogue) : recherche pour lier l'article.
  let liens = "";
  for (const s of sources.filter((x) => !x.donnees)) {
    liens += `<div class="lier" data-source="${s.source_id}">
      <div><strong>${esc(s.source)}</strong> : ${s.code_externe ? `code ${esc(s.code_externe)} absent du catalogue importé` : "article non lié"}</div>
      ${s.code_externe ? "" : `<input type="search" placeholder="Chercher dans le catalogue (code, désignation, UCD, CIP, GTIN…)"><div class="resultats"></div>`}
    </div>`;
  }
  if (!sources.length) liens = `<p class="vide">Aucune source externe : créez-en dans Achats › Sources externes, puis importez leur catalogue (Outils › Import de catalogues).</p>`;

  const voile = document.createElement("div");
  voile.className = "voile";
  voile.innerHTML = `<div class="fenetre" role="dialog" aria-modal="true">
      <div class="fenetre-tete"><h2>${seul ? `${esc(e.champs.find((c) => c.col === seul).libelle)} : sources` : "Comparer avec les sources"}</h2>
        <span class="espace"></span><button type="button" class="discret icone fermer" title="Fermer">✕</button></div>
      <p class="aide">Cochez la valeur à reprendre ; les valeurs égales à la fiche ne se cochent pas.</p>
      ${tableauHtml}
      ${liens ? `<h3>Lier l'article à une source</h3>${liens}` : ""}
      <div class="actions"><button type="button" class="principal" id="appliquer" disabled>Reprendre la sélection</button>
        <button type="button" class="fermer">Fermer</button><span id="message-sources"></span></div>
    </div>`;
  document.body.appendChild(voile);
  const fermer = () => voile.remove();
  for (const b of $$(".fermer", voile)) b.addEventListener("click", fermer);
  voile.addEventListener("click", (ev) => { if (ev.target === voile) fermer(); });
  document.addEventListener("keydown", function echap(ev) { if (ev.key === "Escape") { fermer(); document.removeEventListener("keydown", echap); } });

  const choix = () => Object.fromEntries($$("input[type=radio]:checked", voile).filter((r) => r.value).map((r) => [r.dataset.col, Number(r.value)]));
  const majBouton = () => {
    const n = Object.keys(choix()).length;
    $("#appliquer", voile).disabled = !n;
    $("#appliquer", voile).textContent = n ? `Reprendre ${n} champ${n > 1 ? "s" : ""}` : "Reprendre la sélection";
  };
  voile.addEventListener("change", majBouton);
  for (const b of $$(".tout", voile)) {
    b.addEventListener("click", () => {
      for (const r of $$(`input[type=radio][value="${b.dataset.source}"]:not(:disabled)`, voile)) r.checked = true;
      majBouton();
    });
  }
  $("#appliquer", voile).addEventListener("click", async () => {
    try {
      await api(`/api/article/${fiche.id}/reprendre`, { method: "POST", body: JSON.stringify({ choix: choix() }) });
      const n = Object.keys(choix()).length;
      fermer();
      await pageFiche(fiche.id);
      message(`${n} champ${n > 1 ? "s" : ""} repris des sources.`, "ok");
    } catch (err) {
      $("#message-sources", voile).innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
    }
  });

  // Recherche dans le catalogue des sources non liées, d'abord par les codes connus de l'article.
  const codeConnu = ["ucd13", "cip13", "gtin", "lpp", "ucd7"].map((k) => fiche[k]).find((v) => v);
  for (const bloc of $$(".lier", voile)) {
    const champ = $("input", bloc);
    if (!champ) continue;
    const chercher = async (q) => {
      const res = await api(`/api/catalogue?source_id=${bloc.dataset.source}&q=${encodeURIComponent(q)}`);
      $(".resultats", bloc).innerHTML = res.length
        ? res.map((r) => `<div class="resultat"><span><strong>${esc(r.code_externe)}</strong> ${esc(r.designation || "")}</span>
            <button type="button" data-code="${esc(r.code_externe)}">Lier</button></div>`).join("")
        : (q ? `<p class="vide">Aucune fiche trouvée.</p>` : "");
      for (const b of $$("button[data-code]", bloc)) {
        b.addEventListener("click", async () => {
          try {
            await api(`/api/e/article_code_externe`, { method: "POST", body: JSON.stringify({ article_id: fiche.id, source_id: Number(bloc.dataset.source), code_externe: b.dataset.code }) });
            fermer();
            etat.modifie = false;
            await pageFiche(fiche.id);
            ouvrirSources(seul);
          } catch (err) {
            $(".resultats", bloc).insertAdjacentHTML("afterbegin", `<p class="message erreur">${esc(err.message)}</p>`);
          }
        });
      }
    };
    let minuterie;
    champ.addEventListener("input", () => { clearTimeout(minuterie); minuterie = setTimeout(() => chercher(champ.value.trim()), 250); });
    const depart = codeConnu || fiche.designation;
    if (depart) { champ.value = depart; chercher(depart); }
  }
  majBouton();
}

// ------------------------------------------------------------------ Import de catalogues

/** Lecture d'un CSV (guillemets, séparateur détecté : point-virgule, virgule ou tabulation). */
function lireCsv(texte) {
  const premiere = texte.split(/\r?\n/, 1)[0];
  const sep = [";", "\t", ","].map((s) => [s, premiere.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const lignes = [];
  let ligne = [], champ = "", guillemets = false;
  for (let i = 0; i < texte.length; i++) {
    const ch = texte[i];
    if (guillemets) {
      if (ch === '"' && texte[i + 1] === '"') { champ += '"'; i++; }
      else if (ch === '"') guillemets = false;
      else champ += ch;
    } else if (ch === '"') guillemets = true;
    else if (ch === sep) { ligne.push(champ); champ = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && texte[i + 1] === "\n") i++;
      ligne.push(champ); champ = "";
      if (ligne.some((x) => x.trim() !== "")) lignes.push(ligne);
      ligne = [];
    } else champ += ch;
  }
  ligne.push(champ);
  if (ligne.some((x) => x.trim() !== "")) lignes.push(ligne);
  return { sep, entetes: (lignes.shift() || []).map((h) => h.trim()), lignes };
}

const normaliser = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Valeur d'une cellule convertie selon le genre du champ d'article. */
function convertir(c, brut) {
  const v = String(brut ?? "").trim();
  if (v === "") return null;
  if (c.genre === "decimal" || c.genre === "entier") {
    const n = Number(v.replace(/\s/g, "").replace(",", "."));
    return Number.isFinite(n) ? n : v;
  }
  if (c.genre === "booleen") return ["oui", "o", "1", "true", "vrai", "x", "yes"].includes(normaliser(v));
  if (c.genre === "choix") {
    const o = c.extra.find(([k, lib]) => normaliser(k) === normaliser(v) || normaliser(lib) === normaliser(v));
    return o ? o[0] : v;
  }
  return v;
}

async function pageImport() {
  const article = etat.entites.article;
  const externes = article.champs.filter((c) => c.externe);
  const sources = [...(await refs("source_externe"))];
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Import de catalogues</h1></div>
    <p class="texte-aide">Fichier CSV d'une centrale ou d'une autre source (export Excel en CSV). Chaque ligne est une fiche produit,
      repérée par le code article de la source ; un nouvel import de la même source remplace les fiches de même code.</p>
    <div class="ligne-champs">
      <label class="filtre"><span>Source</span><select id="imp-source">${sources.map(([id, lib]) => `<option value="${id}">${esc(lib)}</option>`).join("")}</select></label>
      <label class="filtre"><span>Encodage</span><select id="imp-encodage"><option value="utf-8">UTF-8</option><option value="windows-1252">Windows (Excel)</option></select></label>
      <label class="filtre"><span>Fichier</span><input type="file" id="imp-fichier" accept=".csv,.txt,text/csv"></label>
    </div>
    ${sources.length ? "" : `<p class="message erreur">Créez d'abord une source dans Achats › Sources externes.</p>`}
    <div id="imp-correspondance"></div>
    <h2 class="sous-titre-page">Derniers imports</h2><div id="imp-historique"></div>`;

  const historique = async () => {
    const lignes = await api("/api/catalogue/imports");
    $("#imp-historique").innerHTML = lignes.length
      ? `<div class="tableau"><table><thead><tr><th>Date</th><th>Source</th><th>Fichier</th><th>Lignes</th><th>Fiches au catalogue</th><th>Par</th></tr></thead><tbody>
        ${lignes.map((l) => `<tr><td>${esc(new Date(l.le).toLocaleString("fr-FR"))}</td><td>${esc(l.source)}</td><td>${esc(l.fichier)}</td>
          <td class="num">${nf.format(l.lignes)}</td><td class="num">${nf.format(l.catalogue)}</td><td>${esc(l.utilisateur)}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="vide">Aucun import.</p>`;
  };
  historique();

  let csv = null, nomFichier = "";
  const lire = async () => {
    const f = $("#imp-fichier").files[0];
    if (!f) return;
    nomFichier = f.name;
    const texte = new TextDecoder($("#imp-encodage").value).decode(await f.arrayBuffer());
    csv = lireCsv(texte.replace(/^﻿/, ""));
    dessinerCorrespondance();
  };
  $("#imp-fichier").addEventListener("change", lire);
  $("#imp-encodage").addEventListener("change", lire);

  // Colonne du fichier -> code de la source, désignation, ou champ d'article (deviné sur le nom).
  const deviner = (entete) => {
    const n = normaliser(entete);
    if (["code", "codearticle", "ref", "reference", "refarticle", "codeproduit", "codecentrale"].includes(n)) return "code_externe";
    const c = externes.find((x) => normaliser(x.col) === n || normaliser(x.libelle) === n);
    return c ? c.col : "";
  };
  const dessinerCorrespondance = () => {
    const options = (choisi) => `<option value="">— ignorer —</option>
      <option value="code_externe" ${choisi === "code_externe" ? "selected" : ""}>Code article de la source</option>
      ${externes.map((c) => `<option value="${c.col}" ${choisi === c.col ? "selected" : ""}>${esc(c.libelle)}</option>`).join("")}`;
    const apercu = csv.lignes.slice(0, 3);
    $("#imp-correspondance").innerHTML = `
      <h2 class="sous-titre-page">${esc(nomFichier)} : ${nf.format(csv.lignes.length)} lignes, ${csv.entetes.length} colonnes</h2>
      <p class="texte-aide">Choisissez, pour chaque colonne, le champ d'article qu'elle renseigne. La colonne « Code article de la source » est obligatoire.</p>
      <div class="tableau"><table><thead><tr><th>Colonne du fichier</th><th>Champ</th><th>Exemples</th></tr></thead><tbody>
      ${csv.entetes.map((h, i) => `<tr><td>${esc(h)}</td><td><select data-colonne="${i}">${options(deviner(h))}</select></td>
        <td class="exemples">${apercu.map((l) => esc(l[i] ?? "")).join(" · ")}</td></tr>`).join("")}
      </tbody></table></div>
      <div class="actions"><button class="principal" id="imp-lancer">Importer</button><span id="imp-message"></span></div>`;
    $("#imp-lancer").addEventListener("click", importer);
  };

  const importer = async () => {
    const correspondance = $$("[data-colonne]").map((s) => [Number(s.dataset.colonne), s.value]).filter(([, v]) => v);
    const iCode = correspondance.find(([, v]) => v === "code_externe");
    if (!iCode) { $("#imp-message").innerHTML = `<span class="message erreur">Indiquez la colonne du code article de la source.</span>`; return; }
    const lignes = csv.lignes.map((l) => {
      const donnees = {};
      for (const [i, col] of correspondance) {
        if (col === "code_externe") continue;
        const c = externes.find((x) => x.col === col);
        const v = convertir(c, l[i]);
        if (v !== null) donnees[col] = v;
      }
      return {
        code_externe: String(l[iCode[0]] ?? "").trim(),
        designation: donnees.designation ?? null,
        donnees,
        brut: Object.fromEntries(csv.entetes.map((h, i) => [h, l[i] ?? ""])),
      };
    });
    const bouton = $("#imp-lancer");
    bouton.disabled = true;
    let total = 0;
    try {
      for (let i = 0; i < lignes.length; i += 2000) {
        $("#imp-message").textContent = `Import… ${nf.format(i)} / ${nf.format(lignes.length)}`;
        const r = await api("/api/catalogue/import", { method: "POST", body: JSON.stringify({
          source_id: Number($("#imp-source").value), fichier: nomFichier, lignes: lignes.slice(i, i + 2000) }) });
        total += r.lignes;
      }
      $("#imp-message").innerHTML = `<span class="message ok">${nf.format(total)} fiches importées.</span>`;
      historique();
    } catch (err) {
      $("#imp-message").innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
    } finally {
      bouton.disabled = false;
    }
  };
}

/** En-tête : chaîne des parents (ex. entité juridique › établissement › pôle › service pour une UF),
 *  puis les autres liens de la fiche en pastilles. Suit les valeurs du formulaire. */
async function dessinerRattachement() {
  const e = etat.courant, form = $("#formulaire");
  const valeurs = {};
  for (const c of e.champs) {
    const el = form.elements[c.col];
    if (c.genre === "ref" && el && el.value !== "") valeurs[c.col] = Number(el.value);
  }
  const chaine = [], vus = new Set([e.nom]);
  let ent = e, v = valeurs, premier = null;
  for (let i = 0; i < 10; i++) {
    const c = ent.champs.filter((x) => x.parent > 0).sort((a, b) => a.parent - b.parent)
      .find((x) => v[x.col] !== null && v[x.col] !== undefined && v[x.col] !== "");
    if (!c || vus.has(c.extra)) break;
    if (i === 0) premier = c.col;
    const cible = etat.entites[c.extra];
    let fiche;
    try { fiche = await api(`/api/e/${cible.nom}/${v[c.col]}`); } catch { break; }
    chaine.unshift({ entite: cible, fiche });
    vus.add(cible.nom);
    ent = cible;
    v = fiche;
  }
  // Prix, conditionnement, seuil… : un morceau d'article, rangé sous lui.
  const morceau = e.nom in MORCEAUX_ARTICLE;
  let fil = morceau ? `<a href="#article">Articles</a>` : `<a href="#${e.nom}">${esc(e.pluriel)}</a>`;
  for (const { entite, fiche } of chaine) {
    fil += `<span class="sep">›</span><a href="#${entite.nom}/${fiche.id}" title="${esc(entite.libelle)}"><small>${esc(entite.libelle)}</small> ${esc(fiche._etiquette)}</a>`;
  }
  if (morceau) fil += `<span class="sep">›</span>${esc(e.libelle)}`;
  $("#fil").innerHTML = fil;

  let puces = "";
  for (const c of e.champs) {
    // Lien vers le même fichier (ex. : magasin d'approvisionnement) : toujours montré.
    if (c.genre !== "ref" || c.col === premier || valeurs[c.col] === undefined || (vus.has(c.extra) && c.extra !== e.nom)) continue;
    const lib = await etiquette(c.extra, valeurs[c.col]);
    puces += `<a class="puce" href="#${c.extra}/${valeurs[c.col]}"><span>${esc(c.libelle)}</span> ${esc(lib)}</a>`;
  }
  $("#puces").innerHTML = puces;
}

async function champHtml(c, v, nouveau) {
  const id = `f-${c.col}`;
  const etoile = c.requis ? ` <span class="requis" title="Obligatoire">*</span>` : "";
  // L'aide reste à portée (info-bulle) sans encombrer la fiche.
  const info = c.aide ? ` <span class="info" title="${esc(c.aide)}">?</span>` : "";
  const large = c.genre === "texte_long" ? " large" : "";
  if (c.genre === "booleen") {
    return `<div class="champ case" data-col="${c.col}"><label><input type="checkbox" name="${c.col}" ${v ? "checked" : ""}> ${esc(c.libelle)}${info}</label></div>`;
  }
  let input;
  if (c.derive && c.genre === "ref") {
    // Lien déduit (ex. établissement d'un emplacement) : en grisé, cliquable, jamais saisi.
    const lib = v ? await etiquette(c.extra, v) : "";
    return `<div class="champ derive" data-col="${c.col}"><label>${esc(c.libelle)}${info}</label>
      ${v ? `<a class="valeur-derivee" href="#${c.extra}/${v}">${esc(lib)}</a>` : `<span class="valeur-derivee vide">${nouveau ? "Déduit à l'enregistrement" : "—"}</span>`}</div>`;
  }
  if (c.calcule || c.genre === "horodatage") {
    const texte = c.genre === "horodatage" ? afficher(c, v) : (v ?? "");
    input = `<input id="${id}" type="text" class="fige" readonly tabindex="-1" value="${esc(texte)}"
      placeholder="${nouveau ? "Calculé à l'enregistrement" : ""}">`;
    return `<div class="champ" data-col="${c.col}"><label for="${id}">${esc(c.libelle)}${info}</label>${input}</div>`;
  }
  if (c.genre === "ref") {
    input = await comboHtml(c.col, c.extra, v, { id, placeholder: c.requis ? "Rechercher…" : "Aucun (rechercher pour choisir)" });
  } else if (c.genre === "choix") {
    // Liste obligatoire laissée vide à la création : valeur par défaut de la base.
    const vide = c.requis ? (nouveau ? `<option value="">Par défaut</option>` : "") : `<option value="">—</option>`;
    input = `<select id="${id}" name="${c.col}">${vide}`;
    for (const [k, lib] of c.extra) input += `<option value="${esc(k)}" ${String(v) === String(k) ? "selected" : ""}>${esc(lib)}</option>`;
    input += `</select>`;
  } else if (c.genre === "texte_long") {
    input = `<textarea id="${id}" name="${c.col}" rows="4">${esc(v ?? "")}</textarea>`;
  } else {
    const type = { entier: "number", decimal: "number", date: "date" }[c.genre] || "text";
    const pas = c.genre === "decimal" ? ` step="any"` : c.genre === "entier" ? ` step="1"` : "";
    if (c.col === "code") {
      // Le code est attribué par la base à l'enregistrement et ne se modifie jamais.
      input = `<input id="${id}" type="text" class="fige" readonly tabindex="-1" value="${esc(v ?? "")}"
        placeholder="${nouveau ? "Attribué à l'enregistrement" : ""}">`;
    } else {
      input = `<input id="${id}" name="${c.col}" type="${type}"${pas} value="${esc(v ?? "")}">`;
    }
  }
  return `<div class="champ${large}" data-col="${c.col}"><label for="${id}">${esc(c.libelle)}${etoile}${info}</label>${input}</div>`;
}

/** Montre les champs selon la valeur d'un autre champ (ex. : nature de l'article), et masque les cartes vides. */
function appliquerConditions() {
  const form = $("#formulaire");
  for (const c of etat.courant.champs) {
    if (!c.quand) continue;
    // Pilote absent du formulaire (ex. : nature d'un article-site) : valeur notée par decorerHeritage.
    const pilote = form.elements[c.quand.col] || (form.dataset[c.quand.col] !== undefined ? { value: form.dataset[c.quand.col] } : null);
    const visible = pilote && (c.quand.col === "nature" ? natureCorrespond(c.quand.valeurs, pilote.value) : c.quand.valeurs.includes(pilote.value));
    $(`.champ[data-col="${c.col}"]`, form).hidden = !visible;
  }
  if (etat.courant.nom === "magasin") filtrerRoles(form);
  for (const carte of $$(".carte", form)) carte.hidden = $$(".champ", carte).every((d) => d.hidden);
  for (const theme of $$(".theme", form)) theme.hidden = $$(".carte", theme).every((d) => d.hidden);
}

function dessinerBadges() {
  const form = $("#formulaire");
  let html = "";
  const actif = form.elements.actif;
  if (actif && !actif.checked) html += `<span class="badge gris">Inactif</span>`;
  for (const c of etat.courant.champs) {
    if (!c.badge) continue;
    const el = form.elements[c.col];
    if (!el || $(`.champ[data-col="${c.col}"]`, form).hidden) continue;
    if (c.genre === "booleen" && el.checked) html += `<span class="badge alerte">${esc(c.badge)}</span>`;
    if (c.genre === "choix" && el.value && !["aucune", "saisie"].includes(el.value)) {
      const o = c.extra.find(([k]) => k === el.value);
      const fort = ["stupefiant", "assimile_stupefiant", "reserve_hospitaliere"].includes(el.value);
      html += `<span class="badge ${fort ? "alerte" : ""}">${esc(o ? o[1] : el.value)}</span>`;
    }
  }
  $("#badges").innerHTML = html;
}

function lireFormulaire() {
  const e = etat.courant, form = $("#formulaire");
  const corps = {};
  for (const c of e.champs) {
    const el = form.elements[c.col];
    if (!el) continue;
    // Champ masqué (sans objet pour cette nature) : remis à sa valeur neutre, ou laissé tel quel.
    if ($(`.champ[data-col="${c.col}"]`, form).hidden) {
      if (!etat.fiche) continue;
      if (c.genre === "booleen") corps[c.col] = false;
      else if (c.genre === "choix" && c.extra.some(([k]) => k === "aucune")) corps[c.col] = "aucune";
      else if (!c.requis) corps[c.col] = null;
      continue;
    }
    if (c.genre === "booleen") corps[c.col] = el.checked;
    else if ((c.genre === "ref" || c.genre === "entier") && el.value !== "") corps[c.col] = Number(el.value);
    else corps[c.col] = el.value;
  }
  return corps;
}

function message(texte, genre) {
  $("#message").innerHTML = texte ? `<div class="message ${genre}">${esc(texte)}</div>` : "";
}

/** Question posée dans une fenêtre du logiciel (celles du navigateur peuvent être bloquées) : vrai si on confirme par le
 *  bouton `oui`. « Retour » a la main : une Entrée de la douchette ne confirme rien. */
function demander(question, oui) {
  const [titre, ...suite] = question.split("\n"), d = document.createElement("dialog");
  for (const x of $$("dialog.question")) x.close("");  // une seule question à la fois
  d.className = "question";
  d.innerHTML = `<form method="dialog"><h2>${esc(titre)}</h2>${suite.length ? `<p>${esc(suite.join("\n").trim())}</p>` : ""}
    <div class="actions"><button value="" autofocus>Retour</button><button value="oui" class="principal">${esc(oui)}</button></div></form>`;
  document.body.append(d);
  d.addEventListener("keydown", (ev) => ev.stopPropagation());  // pas de raccourci de la page derrière
  return new Promise((rendre) => {
    d.addEventListener("close", () => { d.remove(); rendre(d.returnValue === "oui"); });
    d.showModal();
  });
}

async function enregistrer(ev) {
  ev.preventDefault();
  const e = etat.courant;
  try {
    const saisie = lireFormulaire();
    if (e.nom === "article_fournisseur" && etat.fiche && prixSuspect(saisie.prix_unitaire_ht, etat.fiche.prix_unitaire_ht)) {
      if (!(await confirmerPrix([{ nom: "Prix unitaire", prix: Number(saisie.prix_unitaire_ht), connu: Number(etat.fiche.prix_unitaire_ht) }], "Ce tarif servira à toutes les prochaines commandes. Est-ce bien le bon prix ?", "Garder ce prix"))) return;
      saisie._prix_confirme = true;
    }
    const corps = JSON.stringify(saisie);
    const ligne = etat.fiche
      ? await api(`/api/e/${e.nom}/${etat.fiche.id}`, { method: "PUT", body: corps })
      : await api(`/api/e/${e.nom}`, { method: "POST", body: corps });
    delete etat.refs[e.nom];
    oublierEtiquettes(e.nom);
    etat.nav.cle = null;  // le libellé ou les filtres de la liste latérale ont pu changer
    etat.modifie = false;
    // Un mouvement saisi mène à son document numéroté (bon ou réception).
    if (!etat.fiche) { location.hash = ligne.bon_id ? `#bon/${ligne.bon_id}` : ligne.reception_id ? `#reception/${ligne.reception_id}` : `#${e.nom}/${ligne.id}`; return; }
    await pageFiche(ligne.id);
    message("Fiche enregistrée.", "ok");
    setTimeout(() => { if ($("#message .ok")) message(""); }, 3000);
  } catch (err) {
    message(err.message, "erreur");
  }
}

async function supprimer() {
  const e = etat.courant;
  $(".plus-actions").open = false;
  if (!(await demander(`Supprimer définitivement « ${etat.fiche._etiquette} » ?\nSi d'autres fiches y sont liées, la suppression sera refusée : décochez plutôt « Actif ».`, "Supprimer"))) return;
  try {
    await api(`/api/e/${e.nom}/${etat.fiche.id}`, { method: "DELETE" });
    delete etat.refs[e.nom];
    oublierEtiquettes(e.nom);
    etat.nav.cle = null;
    etat.modifie = false;
    location.hash = `#${e.nom}`;
  } catch (err) {
    message(err.message, "erreur");
  }
}

// ------------------------------------------------------------------ Prix fournisseur : prix déjà connus

/** Fiche « prix fournisseur » : dès qu'un article est choisi, ses autres prix (chez qui, pour quelle
 *  portée, à quel rang), avec deux avertissements : même fournisseur déjà présent sur la même
 *  portée (doublon probable), et principal actuel qui passera au rang 2 si cette fiche est principale. */
async function afficherPrixConnus() {
  const zone = $("#prix-connus"), form = $("#formulaire");
  if (!zone || !form) return;
  const article = form.elements.article_id.value;
  if (!article) { zone.hidden = true; return; }
  let lignes;
  try { lignes = (await apiListe(`/api/e/article_fournisseur?article_id=${article}&limit=100`)).lignes; }
  catch { zone.hidden = true; return; }
  if (form.elements.article_id.value !== article) return;  // un autre article a été choisi entre-temps
  const unite = (await api(`/api/e/article/${article}`).catch(() => ({}))).unite_stock || "unité de stock";
  if (form.elements.prix_unitaire_ht) form.elements.prix_unitaire_ht.placeholder = `€ HT par ${unite}`;
  const autres = lignes.filter((l) => !etat.fiche || l.id !== etat.fiche.id);
  const fournisseur = form.elements.fournisseur_id.value;
  const portee = form.elements.etablissement_id.value || "";
  const rang = Number(form.elements.rang.value || 1);
  const actif = form.elements.actif ? form.elements.actif.checked : true;
  const memePortee = (l) => String(l.etablissement_id ?? "") === portee;
  const prix = (v) => (v === null || v === undefined ? "—" : `${nf.format(Number(v))} € / ${unite}`);
  const nom = (l) => l._l_fournisseur_id || `#${l.fournisseur_id}`;
  const lieu = (l) => l._l_etablissement_id || "Tout le groupe";

  const alertes = [];
  const doublon = autres.find((l) => fournisseur && String(l.fournisseur_id) === fournisseur && memePortee(l));
  if (doublon) {
    alertes.push(`${esc(nom(doublon))} a déjà un prix pour cet article sur la même portée (${esc(lieu(doublon))}, ${prix(doublon.prix_unitaire_ht)}, rang ${doublon.rang}). `
      + `<a href="#article_fournisseur/${doublon.id}">Modifier plutôt cette fiche</a>.`);
  }
  const principal = autres.find((l) => l.rang === 1 && l.actif && memePortee(l));
  if (principal && rang === 1 && actif) {
    alertes.push(`Enregistrer en rang 1 fera passer le principal actuel, ${esc(nom(principal))} (${prix(principal.prix_unitaire_ht)}), au rang 2.`);
  }

  const actifs = autres.filter((l) => l.actif && l.prix_unitaire_ht !== null);
  const moinsCher = actifs.reduce((m, l) => (m === null || Number(l.prix_unitaire_ht) < Number(m.prix_unitaire_ht) ? l : m), null);
  zone.hidden = false;
  zone.innerHTML = `
    <div class="prix-connus-tete"><strong>Prix déjà connus pour cet article</strong>
      <span class="compte">${autres.length ? `${autres.length} prix${moinsCher ? ` · le moins cher : ${esc(nom(moinsCher))}, ${prix(moinsCher.prix_unitaire_ht)}` : ""}` : "aucun autre prix"}</span></div>
    ${alertes.map((a) => `<div class="message attention">${a}</div>`).join("")}
    ${autres.length ? `<table><thead><tr><th>Fournisseur</th><th>Portée</th><th>Référence</th><th>Rang</th><th class="num">Prix HT</th><th class="num">Par conditionnement</th><th class="num">TVA</th><th>Validité</th></tr></thead><tbody>
      ${autres.sort((a, b) => a.rang - b.rang || Number(a.prix_unitaire_ht) - Number(b.prix_unitaire_ht)).map((l) => `
        <tr data-id="${l.id}" class="${l.actif ? "" : "inactif"}${memePortee(l) ? " meme-portee" : ""}">
          <td>${esc(nom(l))}</td><td>${esc(lieu(l))}</td><td>${esc(l.reference_fournisseur || "")}</td>
          <td>${l.rang === 1 ? "Principal" : l.rang}${l.actif ? "" : " (inactif)"}</td>
          <td class="num">${prix(l.prix_unitaire_ht)}</td><td class="num">${esc(l.prix_conditionnement || "")}</td><td class="num">${l.taux_tva === null ? "" : `${nf.format(Number(l.taux_tva))} %`}</td>
          <td>${[l.date_debut, l.date_fin].some((d) => d) ? `${l.date_debut ? afficher({ genre: "date" }, l.date_debut) : "…"} → ${l.date_fin ? afficher({ genre: "date" }, l.date_fin) : "…"}` : ""}</td></tr>`).join("")}
      </tbody></table>` : ""}`;
  lierLignes(zone, "article_fournisseur");
}

// ------------------------------------------------------------------ Mouvement : stock disponible et emplacement proposé

/** Donne une valeur à un champ de lien (texte affiché et valeur cachée). */
function remplirCombo(col, id, libelle, form = $("#formulaire")) {
  const div = $(`.combo[data-col="${col}"]`, form);
  if (!div) return;
  $("input[type=hidden]", div).value = id ?? "";
  $(".combo-texte", div).value = libelle ?? "";
  $(".combo-texte", div).dispatchEvent(new Event("rempli"));
  if (id) cacheEtiquettes.set(`${div.dataset.cible}/${id}`, libelle);
}

/** Champ « Lot » d'un mouvement.
 *  Départ d'un magasin (sortie, transfert…) : liste des seuls lots disponibles ; le choix remplit la
 *  péremption (verrouillée), le n° de série et l'emplacement.
 *  Entrée : saisie libre avec les lots connus de l'article ; un lot connu reprend sa péremption. */
const DEPUIS_STOCK = ["transfert", "deplacement", "sortie", "retour_fournisseur", "destruction", "inventaire_moins"];
async function champLot(form) {
  const el = form.elements.lot, per = form.elements.peremption;
  if (!el || !per) return;
  const div = el.closest(".champ");
  const type = form.elements.type ? form.elements.type.value : "";
  const article = form.elements.article_id ? form.elements.article_id.value : "";
  let choix = $("select.choix-lot", div);
  if (!choix) {
    form._idLots = form._idLots || `lots-${Math.random().toString(36).slice(2)}`;
    el.insertAdjacentHTML("afterend", `<select class="choix-lot" hidden></select><datalist id="${form._idLots}"></datalist>`);
    choix = $("select.choix-lot", div);
  }
  const date = (v) => afficher({ genre: "date" }, v);
  if (DEPUIS_STOCK.includes(type)) {
    el.hidden = true;
    choix.hidden = false;
    per.readOnly = true;
    per.title = "Péremption du lot choisi";
    const source = form.elements.magasin_source_id ? form.elements.magasin_source_id.value : "";
    if (!article || !source) {
      choix.innerHTML = `<option value="">Choisissez d'abord l'article et le magasin de départ</option>`;
      choix.disabled = true;
      return;
    }
    const lignes = (await api(`/api/e/stock?article_id=${article}&magasin_id=${source}&limit=300`))
      .sort((a, b) => (a.peremption || "9999").localeCompare(b.peremption || "9999"));
    form._lignesLot = lignes;
    choix.disabled = !lignes.length;
    const plusieurs = new Set(lignes.map((l) => l.proprietaire_id)).size > 1 || lignes.some((l) => l.proprietaire_id !== l.etablissement_id);
    const proprio = (l) => (plusieurs && l._l_proprietaire_id ? ` · à ${esc(decouper(l._l_proprietaire_id)[0])}` : "");
    choix.innerHTML = `<option value="">${lignes.length ? "Choisir un lot disponible…" : "Aucun lot disponible dans ce magasin"}</option>`
      + lignes.map((l, i) => `<option value="${i}" class="${classePeremption(l.peremption)}">${etatPeremption(l.peremption) === "perime" ? "PÉRIMÉ · " : ""}${esc(l.lot || "sans lot")} · ${l.peremption ? `périme le ${date(l.peremption)}` : "sans péremption"}`
        + ` · ${nf.format(Number(l.quantite))} disponible${Number(l.quantite) > 1 ? "s" : ""}${l.emplacement_id ? ` · ${esc(decouper(l._l_emplacement_id)[1])}` : ""}${proprio(l)}</option>`).join("");
    const prop = form.elements.proprietaire_id ? form.elements.proprietaire_id.value : "";
    const actuel = lignes.findIndex((l) => (l.lot || "") === el.value && (l.peremption || "") === per.value && (!prop || String(l.proprietaire_id) === prop));
    choix.value = actuel >= 0 ? String(actuel) : "";
    choix.onchange = () => {
      const l = lignes[Number(choix.value)];
      if (!l) { el.value = ""; per.value = ""; return; }
      el.value = l.lot || "";
      remplirCombo("proprietaire_id", l.proprietaire_id, l._l_proprietaire_id || "", form);
      per.value = l.peremption || "";
      if (form.elements.numero_serie) form.elements.numero_serie.value = l.numero_serie || "";
      remplirCombo("emplacement_source_id", l.emplacement_id, l._l_emplacement_id || "", form);
      form.elements.quantite.max = l.quantite;
      form.dispatchEvent(new Event("input"));
    };
  } else {
    el.hidden = false;
    choix.hidden = true;
    el.setAttribute("list", form._idLots);
    el.setAttribute("autocomplete", "off");
    form._lots = article ? await api(`/api/e/lot?article_id=${article}&limit=500`) : [];
    $(`#${form._idLots}`).innerHTML = form._lots.map((l) => `<option value="${esc(l.lot)}">${l.peremption ? `périme le ${date(l.peremption)}` : ""}${l.gtin ? ` · GTIN ${esc(l.gtin)}` : ""}</option>`).join("");
    const reprendre = () => {
      const memes = form._lots.filter((x) => x.lot === el.value.trim());
      // Même n° chez deux fabricants : on ne devine pas, la saisie reste libre (GTIN ou péremption).
      const l = memes.length === 1 ? memes[0] : null;
      if (l && l.gtin && form.elements.gtin && !form.elements.gtin.value) form.elements.gtin.value = l.gtin;
      if (l && l.peremption) {
        per.value = l.peremption;
        per.readOnly = true;
        per.title = `Lot connu : il périme le ${date(l.peremption)}`;
      } else {
        per.readOnly = false;
        per.title = "";
      }
    };
    el.oninput = reprendre;
    reprendre();
  }
}

/** Nouveau mouvement. Avec un départ : stock disponible de l'article dans ce magasin, du premier au
 *  dernier périmé, avec « Prendre ce lot » (emplacement, lot, série, péremption). Avec une arrivée :
 *  emplacement principal de l'article dans ce magasin, proposé s'il n'est pas déjà choisi. */
/** Conservation : un article réfrigéré ou congelé qui n'entre pas dans un frigo de pharmacie, ou un
 *  article à température ambiante qui y entre. Simple alerte : la saisie reste possible. */
async function alerteConservation(form, article, destination) {
  let el = $(".alerte-conservation", form.parentElement);
  if (!el) {
    form.insertAdjacentHTML("beforebegin", `<p class="message attention alerte-conservation" hidden></p>`);
    el = $(".alerte-conservation", form.parentElement);
  }
  el.hidden = true;
  if (!article || !destination || parametre("alerte_conservation", "oui") !== "oui") return;
  const [a, m] = await Promise.all([api(`/api/e/article/${article}`), api(`/api/e/magasin/${destination}`)]);
  if (m.type !== "pui") return;
  const froid = !!roleMagasin(m.role)?.refrigere;
  const garde = { refrigere: "au réfrigérateur (entre +2 et +8 °C)", congele: "congelé" }[a.conservation];
  if (garde && !froid) el.textContent = `Cet article se conserve ${garde} : ${m.code} n'est pas un frigo.`;
  else if (!garde && froid) el.textContent = `Cet article se conserve à température ambiante : vous le rangez dans un frigo (${m.code}).`;
  else return;
  el.hidden = false;
}

/** Conditionnement choisi, sinon celui qui s'appliquera (fournisseur, établissement, article), et total en unités de stock. */
async function uniteMouvement(form) {
  const article = form.elements.article_id.value;
  if (!form.elements.nombre) return;
  if (!article) { form._unites = null; direUnites(form); return; }
  const tour = (form._tourUnites = (form._tourUnites || 0) + 1);
  const mag = form.elements.magasin_destination_id && form.elements.magasin_destination_id.value || form.elements.magasin_source_id && form.elements.magasin_source_id.value;
  const etab = mag ? (await api(`/api/e/magasin/${mag}`).catch(() => ({}))).etablissement_id : null;
  const a = await articleDuSite(article, etab);
  const type = form.elements.type ? form.elements.type.value : "";
  const delivrance = ["sortie", "retour_service"].includes(type);
  let cond = form.elements.conditionnement_id && form.elements.conditionnement_id.value;
  const fournisseur = form.elements.fournisseur_id && form.elements.fournisseur_id.value;
  if (!cond && fournisseur && !delivrance) {
    const prix = await api(`/api/e/article_fournisseur?article_id=${article}&fournisseur_id=${fournisseur}&actif=true&limit=20`);
    const p = prix.filter((x) => x.conditionnement_id && (!x.etablissement_id || x.etablissement_id === etab))
      .sort((x, y) => (x.etablissement_id ? 0 : 1) - (y.etablissement_id ? 0 : 1) || x.rang - y.rang)[0];
    if (p) cond = p.conditionnement_id;
  }
  cond = cond || (delivrance ? a.conditionnement_delivrance_id : a.conditionnement_achat_id);
  const k = cond ? await api(`/api/e/conditionnement/${cond}`).catch(() => null) : null;
  if (form._tourUnites !== tour) return;  // un autre choix a été fait entre-temps
  const us = a.unite_stock || "unité";
  form.elements.nombre.placeholder = k ? `${k.libelle} (= ${nf.format(Number(k.quantite))} × ${us})` : "aucun conditionnement par défaut";
  if (form.elements.prix_achat) form.elements.prix_achat.placeholder = k ? `€ HT par ${k.libelle.toLowerCase()}` : "";
  if (form.elements.quantite) form.elements.quantite.placeholder = `en ${us}`;
  form._unites = { unite: us, contenu: k ? Number(k.quantite) : null };
  if (!form._direUnites) {
    form._direUnites = true;
    form.addEventListener("input", () => direUnites(form));
  }
  direUnites(form);
}

/** Sous la quantité et le nombre de conditionnements saisis : ce que cela fait en unités de stock. */
function direUnites(form) {
  const u = form._unites;
  for (const [col, coef] of [["quantite", 1], ["nombre", u && u.contenu]]) {
    const el = form.elements[col], div = el && el.closest(".champ");
    if (!div) continue;
    if (!$(".soit", div)) div.insertAdjacentHTML("beforeend", `<div class="soit"></div>`);
    const n = Number(el.value.replace(",", "."));
    $(".soit", div).textContent = u && coef && n ? `= ${enUnites(n * coef, u.unite)}` : "";
  }
}

async function aideMouvement(form = $("#formulaire")) {
  // Un emplacement n'a de sens que dans son magasin : changer de magasin vide celui qui n'en est pas
  // (l'emplacement habituel du nouveau magasin est ensuite proposé).
  for (const [mag, emp] of [["magasin_source_id", "emplacement_source_id"], ["magasin_destination_id", "emplacement_destination_id"]]) {
    const m = form.elements[mag], e = form.elements[emp];
    if (!m || !e || !e.value) continue;
    const lieu = await api(`/api/e/emplacement/${e.value}`).catch(() => null);
    if (!lieu || String(lieu.magasin_id) !== m.value) remplirCombo(emp, "", "", form);
  }
  await champLot(form);
  let zone = form.previousElementSibling;
  if (!zone || !zone.classList.contains("aide-mouvement")) {
    form.insertAdjacentHTML("beforebegin", `<div class="prix-connus aide-mouvement" hidden></div>`);
    zone = form.previousElementSibling;
  }
  const article = form.elements.article_id.value;
  const visible = (col) => { const d = $(`.champ[data-col="${col}"]`, form); return d && !d.hidden; };
  const source = visible("magasin_source_id") ? form.elements.magasin_source_id.value : "";
  const destination = visible("magasin_destination_id") ? form.elements.magasin_destination_id.value : "";

  await alerteConservation(form, article, destination);

  // Emplacement proposé à l'arrivée.
  if (article && destination && !form.elements.emplacement_destination_id.value) {
    const am = (await api(`/api/e/article_magasin?article_id=${article}&magasin_id=${destination}&limit=1`))[0];
    if (am && am.emplacement_principal_id) {
      remplirCombo("emplacement_destination_id", am.emplacement_principal_id, await etiquette("emplacement", am.emplacement_principal_id), form);
    }
  }
  // Réception : fournisseur principal et son dernier prix (de l'établissement, sinon du groupe).
  if (article && destination && form.elements.type.value === "reception" && form.elements.fournisseur_id && !form.elements.fournisseur_id.value) {
    const magasin = await api(`/api/e/magasin/${destination}`);
    const prix = await api(`/api/e/article_fournisseur?article_id=${article}&rang=1&actif=true&limit=20`);
    const p = prix.find((x) => x.etablissement_id === magasin.etablissement_id) || prix.find((x) => !x.etablissement_id);
    if (p) {
      remplirCombo("fournisseur_id", p.fournisseur_id, p._l_fournisseur_id, form);
      if (!form.elements.prix_unitaire.value && p.prix_unitaire_ht !== null) form.elements.prix_unitaire.value = p.prix_unitaire_ht;
    }
  }
  await uniteMouvement(form);
  if (!article || !source) { zone.hidden = true; return; }
  const lignes = (await api(`/api/e/stock?article_id=${article}&magasin_id=${source}&limit=200`))
    .sort((a, b) => (a.peremption || "9999").localeCompare(b.peremption || "9999"));
  const total = lignes.reduce((n, l) => n + Number(l.quantite), 0);
  zone.hidden = false;
  zone.innerHTML = `
    <div class="prix-connus-tete"><strong>Stock disponible dans ce magasin</strong>
      <span class="compte">${lignes.length ? `${enUnites(total, form._unites && form._unites.unite)} en ${lignes.length} ligne${lignes.length > 1 ? "s" : ""}, du premier au dernier périmé` : "aucun stock"}</span></div>
    ${lignes.length ? `<table><thead><tr><th>Emplacement</th><th>Propriétaire</th><th>Lot</th><th>N° de série</th><th>Péremption</th><th class="num">Quantité</th><th></th></tr></thead><tbody>
      ${lignes.map((l, i) => `<tr><td>${esc(l._l_emplacement_id || "—")}</td><td>${esc(decouper(l._l_proprietaire_id || "")[0])}</td><td>${esc(l.lot || "")}</td><td>${esc(l.numero_serie || "")}</td>
        <td class="${classePeremption(l.peremption)}">${l.peremption ? afficher({ genre: "date" }, l.peremption) : ""}</td><td class="num">${nf.format(Number(l.quantite))}</td>
        <td><button type="button" class="petit" data-prendre="${i}">Prendre ce lot</button></td></tr>`).join("")}
      </tbody></table>` : `<p class="vide">Rien à prélever : choisissez un autre magasin, ou faites d'abord une entrée.</p>`}`;
  for (const b of $$("[data-prendre]", zone)) {
    b.addEventListener("click", async () => {
      const l = lignes[Number(b.dataset.prendre)];
      remplirCombo("emplacement_source_id", l.emplacement_id, l._l_emplacement_id || "", form);
      remplirCombo("proprietaire_id", l.proprietaire_id, l._l_proprietaire_id || "", form);
      const choix = $("select.choix-lot", form);
      if (choix && form._lignesLot) { const i = form._lignesLot.findIndex((x) => x.id === l.id); if (i >= 0) choix.value = String(i); }
      form.elements.lot.value = l.lot || "";
      form.elements.numero_serie.value = l.numero_serie || "";
      form.elements.peremption.value = l.peremption || "";
      if (!form.elements.quantite.value) form.elements.quantite.value = l.quantite;
      form.elements.quantite.max = l.quantite;
      form.dispatchEvent(new Event("input"));
      form.elements.quantite.focus();
    });
  }
}

// ------------------------------------------------------------------ Saisie rapide d'un mouvement depuis une fiche

const MOUVEMENT_RAPIDE = ["article", "article_site", "article_magasin", "magasin"];
const TYPES_RAPIDES = [["reception", "Réception fournisseur"], ["sortie", "Sortie vers une UF"], ["transfert", "Transfert"],
  ["inventaire_plus", "Inventaire : écart en plus"], ["inventaire_moins", "Inventaire : écart en moins"], ["destruction", "Destruction"]];

/** Ce que la fiche ouverte apporte au mouvement : article, magasin, établissement. */
function contexteMouvement() {
  const e = etat.courant, f = etat.fiche;
  if (e.nom === "article") return { article: f.id };
  if (e.nom === "article_site") return { article: f.article_id, etab: f.etablissement_id };
  if (e.nom === "article_magasin") return { article: f.article_id, magasin: f.magasin_id, etab: f.etablissement_id };
  if (e.nom === "magasin") return { magasin: f.id, etab: f.etablissement_id };
  return {};
}

/** Fenêtre de saisie d'un mouvement, pré-remplie selon la fiche ; seuls les champs du type choisi.
 *  « Enregistrer et continuer » garde la fenêtre ouverte pour la ligne suivante (autre lot…). */
async function ouvrirMouvementRapide(type) {
  const m = etat.entites.mouvement, ctx = contexteMouvement();
  const entree = ["reception", "inventaire_plus", "retour_service"].includes(type);
  const valeurs = { article_id: ctx.article, [entree ? "magasin_destination_id" : "magasin_source_id"]: ctx.magasin };
  const libelle = m.champs.find((c) => c.col === "type").extra.find(([k]) => k === type)[1];
  const visibles = m.champs.filter((c) => !c.calcule && c.col !== "type" && (!c.quand || c.quand.valeurs.includes(type)));
  let champs = "";
  for (const c of visibles) champs += await champHtml(c, valeurs[c.col], true);
  const voile = document.createElement("div");
  voile.className = "voile";
  voile.innerHTML = `<div class="fenetre moyenne" role="dialog" aria-modal="true">
      <div class="fenetre-tete"><h2>${esc(libelle)}</h2><span class="compte">depuis ${esc(etat.fiche._etiquette)}</span>
        <span class="espace"></span><button type="button" class="discret icone fermer" title="Fermer">✕</button></div>
      <form class="saisie-rapide" novalidate>
        <input type="hidden" name="type" value="${type}">
        ${ctx.etab ? `<input type="hidden" name="etablissement_id" value="${ctx.etab}">` : ""}
        <div class="grille">${champs}</div>
        <div class="actions"><button type="submit" class="principal" data-suite="0">Enregistrer</button>
          <button type="submit" data-suite="1">Enregistrer et continuer</button>
          <button type="button" class="fermer">Fermer</button><span class="message-mouvement"></span></div>
      </form></div>`;
  document.body.appendChild(voile);
  const form = $("form", voile);
  const fermer = () => voile.remove();
  for (const b of $$(".fermer", voile)) b.addEventListener("click", fermer);
  for (const div of $$(".combo", form)) {
    const c = m.champs.find((x) => x.col === div.dataset.col);
    activerCombo(div, () => contexteFormulaire(form, c, m));
  }
  form.addEventListener("change", (ev) => {
    if (["article_id", "magasin_source_id", "magasin_destination_id"].includes(ev.target.name)) aideMouvement(form);
    else if (["conditionnement_id", "fournisseur_id"].includes(ev.target.name)) uniteMouvement(form);
  });
  aideMouvement(form);
  activerScan(form);
  const premier = visibles.find((c) => !valeurs[c.col]);
  if (premier && form.elements[premier.col]) {
    const el = form.elements[premier.col].type === "hidden" ? $(`.combo[data-col="${premier.col}"] .combo-texte`, form) : form.elements[premier.col];
    el.focus();
  }

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const suite = ev.submitter && ev.submitter.dataset.suite === "1";
    const corps = { type };
    for (const c of visibles) {
      const el = form.elements[c.col];
      if (!el || el.value === "") continue;
      corps[c.col] = c.genre === "ref" || c.genre === "entier" ? Number(el.value) : el.value;
    }
    const zone = $(".message-mouvement", voile);
    try {
      const r = await api("/api/e/mouvement", { method: "POST", body: JSON.stringify(corps) });
      const quoi = `${enUnites(r.quantite, form._unites && form._unites.unite)}${r.lot ? ` · lot ${r.lot}` : ""}, valeur ${nf.format(Number(r.valeur_unitaire))} €`;
      etat.nav.cle = null;
      if (suite) {
        for (const k of ["quantite", "nombre", "lot", "gtin", "numero_serie", "peremption"]) if (form.elements[k]) form.elements[k].value = "";
        zone.innerHTML = `<span class="message ok">Enregistré : ${esc(quoi)}.</span>`;
        aideMouvement(form);
      } else {
        fermer();
        message(`Mouvement enregistré : ${libelle.charAt(0).toLowerCase() + libelle.slice(1)}, ${quoi}.`, "ok");
      }
      dessinerResumeStock();
      if (etat.fiche) chargerLies(etat.fiche);
    } catch (err) {
      zone.innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
    }
  });
}

/** En-tête d'un article, d'un article-site ou d'un seuil de stock : quantité en stock, répartition
 *  et prochain lot à périmer. */
async function dessinerResumeStock() {
  const zone = $("#resume-stock"), e = etat.courant, f = etat.fiche;
  if (!zone || !f) return;
  const ctx = contexteMouvement();
  if (!ctx.article) { zone.hidden = true; return; }
  const p = new URLSearchParams({ article_id: ctx.article, limit: "1000" });
  if (e.nom === "article_magasin") p.set("magasin_id", ctx.magasin);
  else if (ctx.etab) p.set("etablissement_id", ctx.etab);
  let lignes;
  try { lignes = await api(`/api/e/stock?${p}`); } catch { return; }
  if (etat.fiche !== f) return;
  const total = lignes.reduce((n, l) => n + Number(l.quantite), 0);
  const unite = (await api(`/api/e/article/${ctx.article}`)).unite_stock || "";
  let detail = "";
  if (e.nom === "article") {
    const parEtab = new Map();
    for (const l of lignes) parEtab.set(l._l_etablissement_id, (parEtab.get(l._l_etablissement_id) || 0) + Number(l.quantite));
    detail = [...parEtab].map(([k, q]) => `${esc(decouper(k)[1] || k)} ${nf.format(q)}`).join(" · ");
  } else {
    const parMagasin = new Map();
    for (const l of lignes) parMagasin.set(l._l_magasin_id, (parMagasin.get(l._l_magasin_id) || 0) + Number(l.quantite));
    if (e.nom !== "article_magasin") detail = [...parMagasin].map(([k, q]) => `${esc(decouper(k)[0] || k)} ${nf.format(q)}`).join(" · ");
  }
  const prochain = lignes.filter((l) => l.peremption).sort((a, b) => a.peremption.localeCompare(b.peremption))[0];
  zone.hidden = false;
  zone.innerHTML = total
    ? `<strong>En stock : ${nf.format(total)} ${esc(unite)}</strong>${detail ? ` <span>(${detail})</span>` : ""}
       ${prochain ? `<span class="prochain ${classePeremption(prochain.peremption)}">${etatPeremption(prochain.peremption) === "perime" ? "Périmé" : "Prochain à périmer"} : lot ${esc(prochain.lot || "?")} au ${afficher({ genre: "date" }, prochain.peremption)}, ${nf.format(Number(prochain.quantite))}</span>` : ""}`
    : `<strong>Aucun stock</strong>`;
}

// ------------------------------------------------------------------ Fiche en lecture

/** Identité de chaque type de fiche : couleur, sigle et phrase qui dit ce qu'il contient. On la
 *  retrouve partout (menu, liste, liste latérale, en-tête de fiche) pour savoir ce que l'on regarde. */
const IDENTITE = {
  entite_juridique: ["#37474f", "EJ", "Société qui porte un ou plusieurs établissements et leur comptabilité."],
  etablissement: ["#1e6fd0", "ÉTAB", "Établissement géographique : clinique, centre SMR, HAD."],
  pui: ["#0d47a1", "PUI", "Pharmacie à usage intérieur : autorisation, pharmacien gérant, établissements desservis."],
  pole: ["#3949ab", "PÔLE", "Regroupement de services d'un établissement."],
  service: ["#5c6bc0", "SERV", "Service d'un établissement : soins, médico-technique, logistique, administratif."],
  uf: ["#7e57c2", "UF", "Unité fonctionnelle : maille de l'activité, des consommations et de l'analytique."],
  magasin: ["#795548", "MAG", "Lieu de stock : réserve de pharmacie, coffre, armoire de service, économat."],
  emplacement: ["#a1887f", "EMP", "Adresse de rangement à l'intérieur d'un magasin."],
  nature: ["#455a64", "TYPE", "Type de produit : circuit, champs, règles et valeurs proposées à ses articles."],
  magasin_partage: ["#8d6e63", "PART", "Magasin où un autre établissement garde son propre stock."],
  referentiel: ["#546e7a", "RÉF", "Catalogue d'articles, partagé par plusieurs établissements ou propre à un seul."],
  etablissement_referentiel: ["#607d8b", "UTIL", "Établissement qui utilise ce référentiel, pour un type de produit."],
  famille: ["#689f38", "FAM", "Famille d'articles, commune au groupe ou propre à un référentiel."],
  article: ["#2e7d32", "ART", "Fiche produit : ce qu'est l'article, pour tous les établissements qui partagent son référentiel."],
  article_site: ["#00897b", "SITE", "Un article référencé dans un établissement, avec ses réglages locaux."],
  article_magasin: ["#00695c", "SEU", "Stock mini, stock maxi et point de commande d'un article dans un magasin, avec son emplacement habituel."],
  risque_service: ["#c62828", "RISQ", "Médicament à risque dans un service, en plus de la liste de la PUI."],
  article_code_externe: ["#00838f", "CODE", "Code d'un article chez une centrale ou une autre source."],
  conditionnement: ["#558b2f", "COND", "Conditionnement d'un article (boîte, carton…) et son contenu en unités de stock, commun ou propre à un fournisseur."],
  code_barre: ["#00796b", "CB", "Code-barres d'un article : GTIN ou EAN d'un conditionnement, IUD-ID d'un dispositif."],
  commande: ["#ef6c00", "CDE", "Commande à un fournisseur : en préparation, attendue, reçue en partie ou terminée."],
  bon: ["#9d174d", "BON", "Sortie, transfert, retour, destruction ou inventaire : un numéro et ses lignes."],
  reception: ["#c2410c", "REC", "Colis reçu d'un fournisseur : son bon de livraison, ses lots et les commandes servies."],
  commande_ligne: ["#f57c00", "LIGN", "Article commandé : quantité, reçu et reste à livrer."],
  fournisseur: ["#e65100", "FOUR", "Laboratoire, grossiste, fournisseur ou centrale d'achat."],
  article_fournisseur: ["#b26a00", "PRIX", "Prix d'achat d'un article chez un fournisseur, pour le groupe ou un établissement."],
  source_externe: ["#8e24aa", "SRC", "Centrale ou référentiel dont on importe les fiches produit."],
  stock: ["#6a1b9a", "STK", "Quantité en stock d'un article par magasin, emplacement et lot (calculée par les mouvements)."],
  mouvement: ["#ad1457", "MVT", "Entrée, sortie ou transfert de stock (enregistré, ne se modifie pas)."],
  valorisation: ["#4527a0", "PUMP", "Prix unitaire moyen pondéré d'un article dans un établissement (calculé)."],
  compteur: ["#616161", "CPT", "Numérotation automatique des codes d'un fichier."],
  forme_conditionnement: ["#827717", "FORM", "Forme de conditionnement (boîte, carton, sachet…) qui compose le libellé des conditionnements."],
};
const teinte = (e) => (IDENTITE[e.nom] || ["#6b6862"])[0];
const sigle = (e) => (IDENTITE[e.nom] || [null, e.libelle.slice(0, 3).toUpperCase()])[1];
const description = (e) => (IDENTITE[e.nom] || [null, null, ""])[2];
const pastille = (e, classe = "") => `<span class="pastille-fichier ${classe}" style="--teinte: ${teinte(e)}" title="${esc(e.libelle)}">${esc(sigle(e))}</span>`;

/** Titre qui dit ce que l'on regarde, pour les fiches qui relient deux choses (null : l'étiquette suffit). */
async function titreLisible(e, l) {
  const nom = async (fichier, id) => (id ? decouper(await etiquette(fichier, id))[1] || "" : "");
  const article = async () => (await nom("article", l.article_id)).replace(/ · [^·]+$/, "");
  const choix = (fichier, col, v) => {
    const o = etat.entites[fichier].champs.find((c) => c.col === col).extra.find(([k]) => k === v);
    return o ? o[1] : v;
  };
  switch (e.nom) {
    case "article_site": return { titre: `${await article()} — ${await nom("etablissement", l.etablissement_id)}` };
    case "article_fournisseur": return {
      titre: `${await article()} chez ${await nom("fournisseur", l.fournisseur_id)}`,
      sous: [prixUnite({ col: "prix_unitaire_ht" }, l) || "", l.prix_conditionnement || "", l.rang === 1 ? "fournisseur principal" : `rang ${l.rang}`,
        l.etablissement_id ? `pour ${await nom("etablissement", l.etablissement_id)}` : "pour tout le groupe"].filter(Boolean).join(" · "),
    };
    case "article_magasin": return { titre: `${await article()} dans ${await nom("magasin", l.magasin_id)}` };
    case "stock": return {
      titre: `${await article()} dans ${await nom("magasin", l.magasin_id)}`,
      sous: [`${nf.format(Number(l.quantite))} en stock`, l.lot ? `lot ${l.lot}` : "", l.peremption ? `péremption ${afficher({ genre: "date" }, l.peremption)}` : ""].filter(Boolean).join(" · "),
    };
    case "risque_service": return { titre: `${await article()} à risque en ${await nom("service", l.service_id)}` };
    case "conditionnement": return {
      titre: `${l.libelle} — ${await article()}`,
      sous: [`${nf.format(Number(l.quantite))} × ${l.unite_stock || "unité de stock"}`, l.fournisseur_id ? `propre à ${await nom("fournisseur", l.fournisseur_id)}` : "commun à tous les fournisseurs",
        l.origine === "bdpm" ? "déduit de la BDPM, à vérifier" : ""].filter(Boolean).join(" · "),
    };
    case "article_code_externe": return { titre: `${await article()} chez ${await nom("source_externe", l.source_id)} : ${l.code_externe}` };
    case "etablissement_referentiel": return {
      titre: `${await nom("etablissement", l.etablissement_id)} : ${choix("etablissement_referentiel", "nature", l.nature).toLowerCase()}`,
      sous: `référentiel ${await nom("referentiel", l.referentiel_id)}`,
    };
    case "mouvement": return {
      titre: `${choix("mouvement", "type", l.type)} : ${enUnites(l.quantite, l.unite_stock)} · ${await article()}`,
      sous: [afficher({ genre: "horodatage" }, l.le), l.utilisateur ? `par ${l.utilisateur}` : ""].filter(Boolean).join(" · "),
    };
    case "valorisation": return { titre: `PUMP de ${await article()} — ${await nom("etablissement", l.etablissement_id)}`,
      sous: `${nf.format(Number(l.pump))} € par unité de stock` };
    default: return null;
  }
}

/** Valeur d'un champ, telle qu'on la lit : texte, lien (fiche liée) ou rien. */
function valeurLecture(div) {
  const form = $("#formulaire");
  const c = etat.courant.champs.find((x) => x.col === div.dataset.col);
  if (!c || div.classList.contains("derive")) return null;
  if (c.genre === "booleen") { const el = form.elements[c.col]; return el && el.checked ? "Oui" : ""; }
  if (c.genre === "ref") {
    const el = form.elements[c.col], texte = $(".combo-texte", div);
    return el && el.value ? { lien: `#${c.extra}/${el.value}`, texte: texte ? texte.value : `#${el.value}` } : "";
  }
  if (c.genre === "choix") { const el = form.elements[c.col]; return el && el.value ? el.selectedOptions[0].text : ""; }
  if (etat.fiche && etat.courant.nom === "article_fournisseur" && c.col === "prix_unitaire_ht") {
    const pu = prixUnite(c, { ...etat.fiche, prix_unitaire_ht: form.elements.prix_unitaire_ht && form.elements.prix_unitaire_ht.value });
    if (pu) return pu;
  }
  if (c.col === "code" || c.calcule || c.genre === "horodatage") { const el = $("input", div); return el ? el.value : ""; }
  const el = form.elements[c.col];
  if (!el || el.value === "") return "";
  if (c.genre === "date") return afficher(c, el.value);
  if (EN_UNITES.includes(c.col) && etat.fiche && etat.fiche.unite_stock) return enUnites(el.value, etat.fiche.unite_stock);
  if (c.genre === "decimal" || c.genre === "entier") return nf.format(Number(el.value));
  return el.value;
}

/** Lecture : chaque champ en « libellé : valeur », les champs et les cartes vides masqués. */
function dessinerLecture() {
  const form = $("#formulaire");
  for (const div of $$(".champ", form)) {
    const v = valeurLecture(div);
    if (v === null) continue;
    let zone = $(".valeur-lecture", div);
    if (!zone) { div.insertAdjacentHTML("beforeend", `<div class="valeur-lecture"></div>`); zone = $(".valeur-lecture", div); }
    zone.innerHTML = typeof v === "object" ? `<a href="${v.lien}">${esc(v.texte)}</a>` : esc(v);
    div.classList.toggle("vide", !v);
    const herite = form._herite && form._herite[div.dataset.col];
    if (herite !== undefined) {
      // Article-site : réglage local, ou valeur de l'article qui s'applique faute de réglage local.
      if (v) zone.insertAdjacentHTML("beforeend", ` <small class="origine local" title="Redéfini pour cet établissement">local</small>`);
      else if (herite) {
        zone.innerHTML = `<span class="valeur-heritee">${esc(herite)}</span> <small class="origine" title="Valeur de l'article (aucun réglage local)">article</small>`;
        div.classList.remove("vide");
      }
    }
    const el = form.elements[div.dataset.col];
    if (el && el.tagName === "SELECT") div.dataset.v = el.value;
  }
  for (const carte of $$(".carte", form)) {
    carte.classList.toggle("vide-lecture", !$(".officiel", carte) && $$(".champ", carte).every((d) => d.hidden || d.classList.contains("vide")));
  }
  for (const theme of $$(".theme", form)) theme.classList.toggle("vide-lecture", $$(".carte", theme).every((d) => d.hidden || d.classList.contains("vide-lecture")));
  dessinerChaineUnites(form);
}

/** Conditionnements d'un article, du plus grand à l'unité de stock : carton de 50, boîte de 10, 1 compresse.
 *  Chacun dit combien il contient du suivant quand c'est un nombre entier (carton = 5 × boîte de 10). */
async function dessinerChaineUnites(form) {
  const el = (k) => form.elements[k];
  const bloc = el("unite_stock") && el("unite_stock").closest(".carte");
  if (!bloc || etat.courant.nom !== "article") return;
  const ancienne = $(".chaine-unites", bloc);
  if (ancienne) ancienne.outerHTML = "";
  const us = el("unite_stock").value;
  if (!us || !etat.fiche) return;
  const conds = (await api(`/api/e/conditionnement?article_id=${etat.fiche.id}&actif=true&limit=50`).catch(() => []))
    .sort((a, b) => Number(b.quantite) - Number(a.quantite));
  if (form !== $("#formulaire") || $(".chaine-unites", bloc)) return;
  const achat = el("conditionnement_achat_id").value, deliv = el("conditionnement_delivrance_id").value;
  const role = (k) => [String(k.id) === achat ? "achat" : "", String(k.id) === deliv ? "délivrance" : "",
    k.fournisseur_id ? decouper(k._l_fournisseur_id || "")[1] || "fournisseur" : "", k.origine === "bdpm" ? "BDPM, à vérifier" : ""].filter(Boolean).join(" · ");
  // Le libellé dit déjà la composition (carton de 5 boîtes de 10 compresses) ; un conditionnement
  // d'autres conditionnements montre en plus son total en unités de stock.
  const maillon = (k) => {
    const total = k.contenu_id ? ` = ${nf.format(Number(k.quantite))} × ${esc(us)}` : "";
    return `<a class="maillon${k.origine === "bdpm" ? " a-verifier" : ""}" href="#conditionnement/${k.id}"><b>${esc(k.libelle)}</b>${total}<small>${esc(role(k))}</small></a>`;
  };
  // L'unité de stock d'abord, à part : c'est elle qui compte le stock, le PUMP, les cessions et le registre.
  const html = `<span class="maillon unite-stock" title="Le stock, le PUMP, les cessions et le registre se comptent dans cette unité ; elle ne change plus après le premier mouvement">`
      + `${esc(us)}<small>unité de stock${deliv ? "" : " · délivrance"}</small></span>`
    + `<span class="chaine-sep">${conds.length ? "Conditionnements" : "Aucun conditionnement"}</span>`
    + conds.map(maillon).join("")
    + `<a class="bouton petit discret" href="#conditionnement/nouveau?article_id=${etat.fiche.id}">＋ Conditionnement</a>`;
  bloc.insertAdjacentHTML("beforeend", `<div class="chaine-unites" title="Conditionnements de l'article">${html}</div>`);
}

function passerEnLecture() {
  const form = $("#formulaire");
  if (!form) return;
  dessinerLecture();
  form.classList.add("lecture");
  for (const [id, visible] of [["#modifier", true], ["#annuler", false], ["#enregistrer", false]]) { const b = $(id); if (b) b.hidden = !visible; }
  dessinerSommaire();
}

function passerEnSaisie(champ = null) {
  const form = $("#formulaire");
  if (!form || etat.lectureSeule || !form.classList.contains("lecture")) return;
  form.classList.remove("lecture");
  for (const [id, visible] of [["#modifier", false], ["#annuler", true], ["#enregistrer", true]]) { const b = $(id); if (b) b.hidden = !visible; }
  dessinerSommaire();
  const el = champ && ($(".combo-texte", champ) || $("input:not([type=hidden]):not([readonly]), select, textarea", champ));
  if (el) el.focus();
}

// ------------------------------------------------------------------ Structure d'un établissement

/** Onglet « Structure » : pôles, services et UF en arbre ; magasins avec leur chaîne d'approvisionnement. */
async function afficherStructure(vue) {
  const id = etat.fiche.id;
  const [poles, services, ufs, magasins] = await Promise.all(["pole", "service", "uf", "magasin"]
    .map((n) => api(`/api/e/${n}?etablissement_id=${id}&limit=2000`)));
  const libelleChoix = (entite, col, v) => {
    const c = etat.entites[entite].champs.find((x) => x.col === col);
    const o = c && c.extra.find(([k]) => k === v);
    return o ? o[1] : v;
  };
  const lien = (nom, l, suite = "") => `<a href="#${nom}/${l.id}"><span class="code">${esc(l.code)}</span> ${esc(l.libelle)}</a>${suite}`;
  const ufHtml = (s) => ufs.filter((u) => u.service_id === s.id).map((u) => `<li>${lien("uf", u,
    ` <span class="badge">${esc(u.activite)}</span>${u.centre_cout ? ` <span class="discret">${esc(u.centre_cout)}</span>` : ""}`)}</li>`).join("");
  const servicesHtml = (liste) => liste.map((s) => `<li>${lien("service", s, ` <span class="discret">${esc(libelleChoix("service", "type", s.type))}</span>`)}
    ${ufHtml(s) ? `<ul>${ufHtml(s)}</ul>` : ""}</li>`).join("");
  let soins = poles.map((p) => `<li class="pole">${lien("pole", p)}<ul>${servicesHtml(services.filter((s) => s.pole_id === p.id))}</ul></li>`).join("");
  const sansPole = services.filter((s) => !s.pole_id);
  if (sansPole.length) soins += poles.length ? `<li class="pole"><span class="discret">Hors pôle</span><ul>${servicesHtml(sansPole)}</ul></li>` : servicesHtml(sansPole);

  const ici = new Set(magasins.map((m) => m.id));
  const enfants = (m) => magasins.filter((x) => x.magasin_source_id === m.id);
  const magasinHtml = (m) => `<li>${lien("magasin", m, m.role ? ` <span class="badge">${esc(libelleChoix("magasin", "role", m.role))}</span>` : ""
    + (m.securise_stupefiants ? ` <span class="badge alerte">Sécurisé stupéfiants</span>` : "")
    + (m.magasin_source_id && !ici.has(m.magasin_source_id) ? ` <span class="discret">approvisionné par ${esc(m._l_magasin_source_id)}</span>` : ""))}
    ${enfants(m).length ? `<ul>${enfants(m).map(magasinHtml).join("")}</ul>` : ""}</li>`;
  const racines = magasins.filter((m) => !m.magasin_source_id || !ici.has(m.magasin_source_id));
  vue.innerHTML = `<p class="compte">${poles.length} pôle${poles.length > 1 ? "s" : ""} · ${services.length} services · ${ufs.length} UF · ${magasins.length} magasins</p>
    <div class="structure">
      <section><h3>Organisation des soins</h3><ul class="arbre">${soins || `<li class="vide">Aucun service.</li>`}</ul></section>
      <section><h3>Magasins et approvisionnement</h3><ul class="arbre">${racines.map(magasinHtml).join("") || `<li class="vide">Aucun magasin.</li>`}</ul></section>
    </div>`;
}

// ------------------------------------------------------------------ Administration de la PUI

/** Réglages du pharmacien gérant : contrôle des stupéfiants, magasins sécurisés, écarts à régulariser. */
async function pageAdminPui() {
  const voulu = lireReglages("admin_pui", { pui: etat.adminPui || "" }, { pui: "" });
  etat.adminPui = voulu.pui;
  const puis = await api("/api/e/pui");
  if (!puis.length) { $("#page").innerHTML = `<h1>Administration de la PUI</h1><p class="vide">Aucune PUI.</p>`; return; }
  const pui = puis.find((p) => String(p.id) === String(etat.adminPui || (etat.lieu && etat.lieu.pui_id))) || puis[0];
  etat.adminPui = pui.id;
  noterReglages("admin_pui", { pui: pui.id }, { pui: "" });
  const magasins = await api(`/api/e/magasin?pui_id=${pui.id}&limit=2000`);
  const ici = new Set(magasins.map((m) => m.id));
  const hors = (await api("/api/e/mouvement?hors_regle=true&limit=1000"))
    .filter((m) => ici.has(m.magasin_source_id) || ici.has(m.magasin_destination_id));
  const champ = (col) => etat.entites.pui.champs.find((c) => c.col === col);
  const role = (v) => (etat.entites.magasin.champs.find((c) => c.col === "role").extra.find(([k]) => k === v) || [v, v])[1];
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Administration de la PUI</h1>
      <select id="admin-pui">${puis.map((p) => `<option value="${p.id}" ${p.id === pui.id ? "selected" : ""}>${esc(p._etiquette)}</option>`).join("")}</select>
      <span class="compte">Réglages du pharmacien gérant${pui.pharmacien_gerant ? ` : ${esc(pui.pharmacien_gerant)}` : ""}</span></div>
    <p class="texte-aide">Ces réglages s'appliquent à tous les établissements desservis par la PUI. La page n'est pas encore réservée
      au pharmacien gérant : elle le sera avec la connexion des utilisateurs.</p>
    <div class="admin-grille">
      <section class="panneau-admin"><h3>Contrôle des stupéfiants</h3>
        ${champ("controle_stupefiants").extra.map(([k, l]) => `<label class="choix-carte${pui.controle_stupefiants === k ? " actif" : ""}">
          <input type="radio" name="controle" value="${k}" ${pui.controle_stupefiants === k ? "checked" : ""}>
          <span><strong>${k === "strict" ? "Strict" : "Souple"}</strong><br>${esc(l.split(" : ")[1] || l)}</span></label>`).join("")}
        <p class="texte-aide">En souple, un stupéfiant peut aller dans un magasin non sécurisé ou sortir sans séjour, à condition
          d'indiquer un motif : le mouvement est marqué « hors règle » et listé ci-dessous.</p></section>
      <section class="panneau-admin"><h3>PUI</h3>
        <div class="champ"><label>Pharmacien gérant</label><input type="text" id="admin-gerant" value="${esc(pui.pharmacien_gerant || "")}"></div>
        <div class="champ"><label>Cadre</label><select id="admin-cadre">${champ("cadre").extra.map(([k, l]) => `<option value="${k}" ${pui.cadre === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>
        <div class="actions"><button type="button" class="principal" id="admin-enregistrer">Enregistrer</button>
          <a class="bouton" href="#pui/${pui.id}">Fiche complète</a><span id="admin-message"></span></div></section>
    </div>
    <h2 class="sous-titre-page">Magasins de la PUI <span class="compte">${magasins.length}</span></h2>
    <p class="texte-aide">Cochez les lieux fermés à clé où les stupéfiants peuvent être stockés. Un magasin dont le rôle est sécurisé d'office (coffre) l'est toujours.</p>
    <div class="tableau"><table><thead><tr><th>Établissement</th><th>Magasin</th><th>Rôle</th><th>Sécurisé pour les stupéfiants</th></tr></thead><tbody>
      ${magasins.map((m) => `<tr><td>${esc(m._l_etablissement_id)}</td><td><a href="#magasin/${m.id}">${esc(m._etiquette)}</a></td><td>${esc(role(m.role))}</td>
        <td><label class="interrupteur"><input type="checkbox" data-securise="${m.id}" ${m.securise_stupefiants ? "checked" : ""} ${roleMagasin(m.role)?.securise_stupefiants ? "disabled" : ""}>
        <span>${m.securise_stupefiants ? "Oui" : "Non"}</span></label></td></tr>`).join("")}
    </tbody></table></div>
    <h2 class="sous-titre-page">Mouvements hors règle à régulariser <span class="compte">${hors.length}</span></h2>
    <div id="admin-hors">${hors.length ? await tableau(etat.entites.mouvement, hors, null) : `<p class="vide">Aucun écart.</p>`}</div>`;
  lierLignes($("#admin-hors"), "mouvement");
  $("#admin-pui").addEventListener("change", (ev) => { noterReglages("admin_pui", { pui: ev.target.value }, { pui: "" }); pageAdminPui(); });
  const enregistrer = async (corps, ok) => {
    try {
      await api(`/api/e/pui/${pui.id}`, { method: "PUT", body: JSON.stringify(corps) });
      oublierEtiquettes("pui");
      $("#admin-message").innerHTML = `<span class="message ok">${esc(ok)}</span>`;
    } catch (err) { $("#admin-message").innerHTML = `<span class="message erreur">${esc(err.message)}</span>`; }
  };
  for (const r of $$("[name=controle]")) {
    r.addEventListener("change", async () => {
      for (const l of $$(".choix-carte")) l.classList.toggle("actif", $("input", l).checked);
      await enregistrer({ controle_stupefiants: r.value }, `Contrôle des stupéfiants : ${r.value}.`);
    });
  }
  $("#admin-enregistrer").addEventListener("click", () => enregistrer(
    { pharmacien_gerant: $("#admin-gerant").value, cadre: $("#admin-cadre").value }, "PUI enregistrée."));
  for (const c of $$("[data-securise]")) {
    c.addEventListener("change", async () => {
      try {
        await api(`/api/e/magasin/${c.dataset.securise}`, { method: "PUT", body: JSON.stringify({ securise_stupefiants: c.checked }) });
        c.nextElementSibling.textContent = c.checked ? "Oui" : "Non";
      } catch (err) { c.checked = !c.checked; $("#admin-message").innerHTML = `<span class="message erreur">${esc(err.message)}</span>`; }
    });
  }
}

// ------------------------------------------------------------------ Registre des stupéfiants

/** Registre déduit des mouvements : périmètre (PUI, établissement ou magasin), période, article facultatif. */
const REGLAGES_REGISTRE = { pui: "", etab: "", magasin: "", mois: "", article: "" };
async function pageRegistre() {
  const r = lireReglages("registre", (etat.registre ??= {}), REGLAGES_REGISTRE);
  const [puis, etabs] = await Promise.all([api("/api/e/pui"), api("/api/e/etablissement?actif=true")]);
  if (!r.pui && !r.magasin && !r.etab && puis.length) r.pui = String((etat.lieu && etat.lieu.pui_id) || puis[0].id);
  const auj = new Date();
  r.mois ||= `${auj.getFullYear()}-${String(auj.getMonth() + 1).padStart(2, "0")}`;
  $("#page").innerHTML = `
    <div class="tete-liste sans-impression"><h1>Registre des stupéfiants</h1></div>
    <div class="ligne-champs sans-impression">
      <label class="filtre"><span>PUI (magasins de la pharmacie)</span><select id="reg-pui"><option value="">—</option>
        ${puis.map((p) => `<option value="${p.id}" ${r.pui === String(p.id) ? "selected" : ""}>${esc(p._etiquette)}</option>`).join("")}</select></label>
      <label class="filtre"><span>ou un établissement (son stock)</span><select id="reg-etab"><option value="">—</option>
        ${etabs.map((e) => `<option value="${e.id}" ${r.etab === String(e.id) ? "selected" : ""}>${esc(e._etiquette)}</option>`).join("")}</select></label>
      <div class="filtre"><span>ou un magasin précis</span>${await comboHtml("reg-magasin", "magasin", r.magasin, { placeholder: "Armoire, dépôt…" })}</div>
      <label class="filtre"><span>Mois</span><input type="month" id="reg-mois" value="${r.mois}"></label>
      <div class="filtre"><span>Article (facultatif)</span>${await comboHtml("reg-article", "article", r.article, { placeholder: "Tous les stupéfiants" })}</div>
      <span class="espace"></span>
      <button type="button" id="reg-csv">Exporter (CSV)</button>
      <button type="button" class="principal" id="reg-imprimer">Imprimer ou PDF</button>
    </div>
    <div id="registre"></div>`;
  activerCombo($(".filtre .combo[data-cible=magasin]"), () => ({}), (v) => { r.magasin = v; if (v) { r.pui = r.etab = ""; $("#reg-pui").value = $("#reg-etab").value = ""; } dessinerRegistre(); });
  activerCombo($(".filtre .combo[data-cible=article]"), () => ({ actif: "true" }), (v) => { r.article = v; dessinerRegistre(); });
  $("#reg-pui").addEventListener("change", (ev) => {
    r.pui = ev.target.value;
    if (r.pui) { r.magasin = r.etab = ""; $("#reg-etab").value = ""; remplirCombo("reg-magasin", "", "", $("#page")); }
    dessinerRegistre();
  });
  $("#reg-etab").addEventListener("change", (ev) => {
    r.etab = ev.target.value;
    if (r.etab) { r.magasin = r.pui = ""; $("#reg-pui").value = ""; remplirCombo("reg-magasin", "", "", $("#page")); }
    dessinerRegistre();
  });
  $("#reg-mois").addEventListener("change", (ev) => { r.mois = ev.target.value; dessinerRegistre(); });
  $("#reg-imprimer").addEventListener("click", () => window.print());
  $("#reg-csv").addEventListener("click", exporterRegistre);
  await dessinerRegistre();
}

function periodeRegistre() {
  const [a, m] = etat.registre.mois.split("-").map(Number);
  const fin = new Date(a, m, 0).getDate();
  return { du: `${a}-${String(m).padStart(2, "0")}-01`, au: `${a}-${String(m).padStart(2, "0")}-${fin}` };
}

async function chargerRegistre() {
  const r = etat.registre, { du, au } = periodeRegistre();
  const p = new URLSearchParams({ du, au });
  if (r.magasin) p.set("magasin_id", r.magasin); else if (r.etab) p.set("etablissement_id", r.etab); else if (r.pui) p.set("pui_id", r.pui); else return null;
  if (r.article) p.set("article_id", r.article);
  return { ...(await api(`/api/registre?${p}`)), du, au };
}

async function dessinerRegistre() {
  const zone = $("#registre");
  noterReglages("registre", etat.registre, REGLAGES_REGISTRE);
  let d;
  try { d = await chargerRegistre(); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (!d) { zone.innerHTML = `<p class="vide">Choisissez une PUI, un établissement ou un magasin.</p>`; return; }
  const type = (v) => (etat.entites.mouvement.champs.find((c) => c.col === "type").extra.find(([k]) => k === v) || [v, v])[1];
  const n = (v) => (Number(v) ? nf.format(Number(v)) : "");
  const date = (v) => afficher({ genre: "date" }, v);
  const e = d.entete || {};
  const adresse = [e.adresse, [e.code_postal, e.commune].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const aujourdhui = new Date().toISOString().slice(0, 10);
  const enCours = d.au >= aujourdhui;
  const entete = `${esc(e.etablissement || "")}${adresse ? ` · ${esc(adresse)}` : ""}${e.finess ? ` · FINESS ${esc(e.finess)}` : ""}`;
  let html = `<div class="entete-registre">
      <div><strong>${entete || "Établissement non renseigné"}</strong></div>
      <div>Registre des stupéfiants · ${esc(e.perimetre || "")}${e.pharmacien_gerant ? ` · pharmacien gérant : ${esc(e.pharmacien_gerant)}` : ""}</div>
      <div>Période du ${date(d.du)} au ${date(d.au)} · édité le ${new Date().toLocaleString("fr-FR")}</div></div>`;
  if (!d.articles.length) {
    zone.innerHTML = html + `<p class="vide">Aucun mouvement de stupéfiant dans ce périmètre.</p>`;
    return;
  }
  html += `<h2 class="sous-titre-page">Balance de la période</h2>
    <div class="tableau"><table class="registre"><thead><tr><th>Article</th><th>Unité</th><th class="num">Solde initial</th><th class="num">Entrées</th>
      <th class="num">Sorties</th><th class="num">Solde final</th>${enCours ? `<th class="num">Stock physique</th><th class="num">Écart</th>` : ""}</tr></thead><tbody>
    ${d.articles.map((a) => {
      const ecart = Number(a.stock_physique) - Number(a.solde_final);
      return `<tr><td><a href="#article/${a.id}">${esc(a.code)} – ${esc(a.designation)}</a></td><td>${esc(a.unite_stock)}</td>
        <td class="num">${nf.format(Number(a.solde_initial))}</td><td class="num">${n(a.entrees)}</td><td class="num">${n(a.sorties)}</td>
        <td class="num"><strong>${nf.format(Number(a.solde_final))}</strong></td>
        ${enCours ? `<td class="num">${nf.format(Number(a.stock_physique))}</td><td class="num ${ecart ? "ecart" : ""}">${ecart ? nf.format(ecart) : "—"}</td>` : ""}</tr>`;
    }).join("")}</tbody></table></div>`;
  for (const a of d.articles) {
    const lignes = d.lignes.filter((l) => l.article_id === a.id);
    const colonnes = 11;
    html += `<section class="registre-article">
      <table class="registre"><thead>
        <tr class="entete-page"><th colspan="${colonnes}">${entete} · Registre des stupéfiants · ${date(d.du)} au ${date(d.au)}</th></tr>
        <tr class="titre-article"><th colspan="${colonnes}">${esc(a.code)} – ${esc(a.designation)} <span class="discret">(${esc(a.unite_stock)})</span></th></tr>
        <tr><th>Date</th><th>Mouvement</th><th>Lot</th><th>Origine</th><th>Destination</th><th class="num">Entrée</th><th class="num">Sortie</th>
          <th class="num">Solde</th><th>Séjour, prescripteur</th><th>Motif ou pièce</th><th>Saisi par</th></tr></thead><tbody>
        <tr class="solde"><td>${date(d.du)}</td><td colspan="6">Solde au début de la période</td><td class="num">${nf.format(Number(a.solde_initial))}</td><td colspan="3"></td></tr>
        ${lignes.map((l) => `<tr class="${l.hors_regle ? "hors-regle" : ""}${l.interne ? " interne" : ""}">
          <td>${esc(new Date(l.le).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }))}</td>
          <td><a href="#mouvement/${l.id}">${esc(type(l.type))}</a>${l.interne ? ` <span class="discret">interne</span>` : ""}${l.cession ? ` <span class="badge">Cession</span>` : ""}${l.hors_regle ? ` <span class="badge alerte">Hors règle</span>` : ""}</td>
          <td>${esc(l.lot || "")}${l.peremption ? `<br><span class="discret">${date(l.peremption)}</span>` : ""}</td>
          <td>${esc(l.origine || l.fournisseur || "")}</td><td>${esc(l.destination || l.uf || "")}</td>
          <td class="num">${n(l.entree)}</td><td class="num">${n(l.sortie)}</td><td class="num"><strong>${nf.format(Number(l.solde_apres))}</strong></td>
          <td>${esc([l.sejour, l.prescripteur].filter(Boolean).join(" · "))}</td><td>${esc([l.motif, l.document].filter(Boolean).join(" · "))}</td>
          <td>${esc(l.utilisateur)}</td></tr>`).join("")}
        <tr class="solde"><td>${date(d.au)}</td><td colspan="4">Solde à la fin de la période</td><td class="num">${n(a.entrees)}</td><td class="num">${n(a.sorties)}</td>
          <td class="num"><strong>${nf.format(Number(a.solde_final))}</strong></td><td colspan="3"></td></tr>
      </tbody></table></section>`;
  }
  zone.innerHTML = html;
}

async function exporterRegistre() {
  const d = await chargerRegistre();
  if (!d) return;
  const articles = Object.fromEntries(d.articles.map((a) => [a.id, a]));
  const champ = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lignes = [["Article", "Désignation", "Unité", "Date", "Mouvement", "Lot", "Péremption", "Origine", "Destination", "Entrée", "Sortie",
    "Solde", "Séjour", "Prescripteur", "Motif", "Pièce", "Saisi par", "Hors règle"].map(champ).join(";")];
  for (const l of d.lignes) {
    const a = articles[l.article_id];
    lignes.push([a.code, a.designation, a.unite_stock, new Date(l.le).toLocaleString("fr-FR"), l.type, l.lot, l.peremption,
      l.origine || l.fournisseur, l.destination || l.uf, String(l.entree).replace(".", ","), String(l.sortie).replace(".", ","),
      String(l.solde_apres).replace(".", ","), l.sejour, l.prescripteur, l.motif, l.document, l.utilisateur, l.hors_regle ? "oui" : ""].map(champ).join(";"));
  }
  const lien = document.createElement("a");
  lien.href = URL.createObjectURL(new Blob(["\uFEFF" + lignes.join("\r\n")], { type: "text/csv;charset=utf-8" }));
  lien.download = `registre-stupefiants-${etat.registre.mois}.csv`;
  lien.click();
  URL.revokeObjectURL(lien.href);
}

// ------------------------------------------------------------------ Rappel de lot

/** Rappel de lot : où le lot est encore en stock (à bloquer), et chaque délivrance (patients à retrouver). */
const REGLAGES_RAPPEL = { lot: "", code: "" };
async function pageRappel() {
  const r = lireReglages("rappel", (etat.rappel ??= { ...REGLAGES_RAPPEL }), REGLAGES_RAPPEL);
  $("#page").innerHTML = `
    <div class="tete-liste sans-impression"><h1>Rappel de lot</h1>
      <span class="compte">Tous les articles qui portent ce code (GTIN, CIP, UCD) ou ce n° de lot</span></div>
    <form class="ligne-champs sans-impression" id="rappel-form">
      <label class="filtre"><span>N° de lot rappelé</span><input id="rappel-lot" value="${esc(r.lot)}" required autocomplete="off"></label>
      <label class="filtre"><span>GTIN, CIP ou UCD (facultatif)</span><input id="rappel-code" value="${esc(r.code)}" autocomplete="off" inputmode="numeric"></label>
      <button type="submit" class="principal">Rechercher</button><span class="espace"></span>
      <button type="button" id="rappel-imprimer">Imprimer ou PDF</button>
    </form>
    <div id="rappel"></div>`;
  $("#rappel-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    r.lot = $("#rappel-lot").value.trim();
    r.code = $("#rappel-code").value.trim();
    dessinerRappel();
  });
  $("#rappel-imprimer").addEventListener("click", () => window.print());
  if (r.lot) dessinerRappel(); else $("#rappel-lot").focus();
}

async function dessinerRappel() {
  const r = etat.rappel, zone = $("#rappel");
  noterReglages("rappel", r, REGLAGES_RAPPEL);
  const p = new URLSearchParams({ lot: r.lot });
  if (r.code) p.set("code", r.code);
  let d;
  try { d = await api(`/api/rappel?${p}`); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (!d.lots.length) { zone.innerHTML = `<p class="vide">Aucun lot « ${esc(r.lot)} » connu${r.code ? " pour ce code" : ""}.</p>`; return; }
  const date = (v) => afficher({ genre: "date" }, v);
  const type = (v) => (etat.entites.mouvement.champs.find((c) => c.col === "type").extra.find(([k]) => k === v) || [v, v])[1];
  const sorties = d.mouvements.filter((m) => m.type === "sortie");
  zone.innerHTML = `
    <div class="cartes-resume">
      <div class="carte-chiffre"><strong>${d.lots.length}</strong><span>lot${d.lots.length > 1 ? "s" : ""} concerné${d.lots.length > 1 ? "s" : ""}</span></div>
      <div class="carte-chiffre ${d.stock.length ? "alerte" : ""}"><strong>${nf.format(d.stock.reduce((n, s) => n + Number(s.quantite), 0))}</strong><span>encore en stock, à bloquer (${d.stock.length} ligne${d.stock.length > 1 ? "s" : ""})</span></div>
      <div class="carte-chiffre"><strong>${sorties.length}</strong><span>délivrance${sorties.length > 1 ? "s" : ""} aux UF, dont ${sorties.filter((m) => m.sejour).length} nominative${sorties.filter((m) => m.sejour).length > 1 ? "s" : ""}</span></div>
    </div>
    <h2 class="sous-titre-page">Lots</h2>
    <div class="tableau"><table><thead><tr><th>Article</th><th>Lot</th><th>GTIN</th><th>Péremption</th><th class="num">En stock</th><th class="num">Délivré (net)</th></tr></thead><tbody>
      ${d.lots.map((l) => `<tr><td><a href="#article/${l.article_id}">${esc(l.article)}</a></td><td>${esc(l.lot)}</td><td>${esc(l.gtin || "")}</td>
        <td class="${classePeremption(l.peremption)}">${l.peremption ? date(l.peremption) : ""}</td><td class="num">${nf.format(Number(l.en_stock))} ${esc(l.unite)}</td><td class="num">${nf.format(Number(l.delivre))}</td></tr>`).join("")}
    </tbody></table></div>
    <h2 class="sous-titre-page">Encore en stock</h2>
    ${d.stock.length ? `<div class="tableau"><table><thead><tr><th>Établissement</th><th>Magasin</th><th>Emplacement</th><th>Propriétaire</th><th>Article</th><th>Lot</th><th>N° de série</th><th class="num">Quantité</th><th class="sans-impression"></th></tr></thead><tbody>
      ${d.stock.map((s) => `<tr><td>${esc(s.etablissement)}</td><td><a href="#magasin/${s.magasin_id}">${esc(s.magasin)}</a></td><td>${esc(s.emplacement || "")}</td>
        <td>${esc(s.proprietaire)}</td><td>${esc(s.article)}</td><td>${esc(s.lot)}</td><td>${esc(s.numero_serie || "")}</td><td class="num">${nf.format(Number(s.quantite))}</td>
        <td class="sans-impression"><a class="petit" href="#mouvement/nouveau?type=destruction&article_id=${s.article_id}&magasin_source_id=${s.magasin_id}">Détruire ou retourner…</a></td></tr>`).join("")}
    </tbody></table></div>` : `<p class="vide">Plus aucune unité en stock.</p>`}
    <h2 class="sous-titre-page">Mouvements du lot</h2>
    <div class="tableau"><table><thead><tr><th>Date</th><th>Mouvement</th><th>Article</th><th class="num">Quantité</th><th>Origine</th><th>Destination</th><th>Séjour ou IPP</th><th>Prescripteur</th></tr></thead><tbody>
      ${d.mouvements.map((m) => `<tr class="${m.type === "sortie" ? "a-retrouver" : ""}"><td>${esc(new Date(m.le).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }))}</td>
        <td><a href="#mouvement/${m.id}">${esc(type(m.type))}</a>${m.cession ? ` <span class="badge">Cession</span>` : ""}</td><td>${esc(m.article)}</td>
        <td class="num">${nf.format(Number(m.quantite))}</td><td>${esc(m.origine || m.fournisseur || "")}</td><td>${esc(m.destination || m.uf || "")}</td>
        <td>${esc(m.sejour || "")}</td><td>${esc(m.prescripteur || "")}</td></tr>`).join("")}
    </tbody></table></div>`;
}

// ------------------------------------------------------------------ Cessions entre établissements

/** Cessions : marchandise passée d'un établissement propriétaire à un autre, valorisée au PUMP du cédant. */
const REGLAGES_CESSIONS = { mois: "", etab: "" };
async function pageCessions() {
  const r = lireReglages("cessions", (etat.cessions ??= {}), REGLAGES_CESSIONS);
  const auj = new Date();
  r.mois ||= `${auj.getFullYear()}-${String(auj.getMonth() + 1).padStart(2, "0")}`;
  const etabs = await api("/api/e/etablissement?actif=true");
  $("#page").innerHTML = `
    <div class="tete-liste sans-impression"><h1>Cessions entre établissements</h1>
      <span class="compte">Transferts et délivrances qui changent d'établissement propriétaire, à facturer</span></div>
    <div class="ligne-champs sans-impression">
      <label class="filtre"><span>Mois</span><input type="month" id="ces-mois" value="${r.mois}"></label>
      <label class="filtre"><span>Établissement (cédant ou cessionnaire)</span><select id="ces-etab"><option value="">Tous</option>
        ${etabs.map((e) => `<option value="${e.id}" ${r.etab === String(e.id) ? "selected" : ""}>${esc(e._etiquette)}</option>`).join("")}</select></label>
      <span class="espace"></span><button type="button" id="ces-csv">Exporter (CSV)</button>
      <button type="button" class="principal" id="ces-imprimer">Imprimer ou PDF</button>
    </div>
    <div id="cessions"></div>`;
  $("#ces-mois").addEventListener("change", (ev) => { r.mois = ev.target.value; dessinerCessions(); });
  $("#ces-etab").addEventListener("change", (ev) => { r.etab = ev.target.value; dessinerCessions(); });
  $("#ces-imprimer").addEventListener("click", () => window.print());
  $("#ces-csv").addEventListener("click", exporterCessions);
  await dessinerCessions();
}

async function chargerCessions() {
  const r = etat.cessions, [a, m] = r.mois.split("-").map(Number);
  const mm = String(m).padStart(2, "0");
  const p = new URLSearchParams({ du: `${a}-${mm}-01`, au: `${a}-${mm}-${new Date(a, m, 0).getDate()}` });
  if (r.etab) p.set("etablissement_id", r.etab);
  return api(`/api/cessions?${p}`);
}

async function dessinerCessions() {
  const zone = $("#cessions");
  noterReglages("cessions", etat.cessions, REGLAGES_CESSIONS);
  let d;
  try { d = await chargerCessions(); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (!d.lignes.length) { zone.innerHTML = `<p class="vide">Aucune cession ce mois-ci.</p>`; return; }
  const eur = (v) => `${nf.format(Number(v || 0))} €`;
  const type = (v) => (etat.entites.mouvement.champs.find((c) => c.col === "type").extra.find(([k]) => k === v) || [v, v])[1];
  zone.innerHTML = `
    <h2 class="sous-titre-page">Synthèse par couple d'établissements</h2>
    <div class="tableau"><table><thead><tr><th>Cédant</th><th>Cessionnaire</th><th>Entités juridiques</th><th class="num">Mouvements</th><th class="num">Montant HT</th></tr></thead><tbody>
      ${d.synthese.map((s) => `<tr><td>${esc(s.cedant)}</td><td>${esc(s.cessionnaire)}</td>
        <td>${s.meme_ej ? `<span class="discret">même entité (${esc(s.ej_cedant)}) : mouvement interne</span>` : `${esc(s.ej_cedant)} → ${esc(s.ej_cessionnaire)}`}</td>
        <td class="num">${s.mouvements}</td><td class="num"><strong>${eur(s.montant)}</strong></td></tr>`).join("")}
    </tbody></table></div>
    <h2 class="sous-titre-page">Détail</h2>
    <div class="tableau"><table><thead><tr><th>Date</th><th>Mouvement</th><th>Article</th><th>Lot</th><th class="num">Quantité</th><th class="num">PUMP</th><th class="num">Montant</th><th>Cédant</th><th>Cessionnaire</th><th>Vers</th></tr></thead><tbody>
      ${d.lignes.map((l) => `<tr><td>${esc(new Date(l.le).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }))}</td>
        <td><a href="#mouvement/${l.id}">${esc(type(l.type))}</a></td><td>${esc(l.article)}</td><td>${esc(l.lot || "")}</td>
        <td class="num">${nf.format(Number(l.quantite))}</td><td class="num">${nf.format(Number(l.valeur_unitaire || 0))}</td><td class="num">${eur(l.montant)}</td>
        <td>${esc(l.cedant)}</td><td>${esc(l.cessionnaire)}</td><td>${esc(l.destination || "")}</td></tr>`).join("")}
    </tbody></table></div>`;
}

async function exporterCessions() {
  const d = await chargerCessions();
  const champ = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const num = (v) => String(v ?? "").replace(".", ",");
  const lignes = [["Date", "Mouvement", "Article", "Lot", "Quantité", "PUMP", "Montant HT", "Cédant", "Cessionnaire", "Même entité juridique", "Origine", "Destination", "Pièce"].map(champ).join(";")];
  for (const l of d.lignes) {
    lignes.push([new Date(l.le).toLocaleString("fr-FR"), l.type, l.article, l.lot, num(l.quantite), num(l.valeur_unitaire), num(l.montant),
      l.cedant, l.cessionnaire, l.meme_ej ? "oui" : "non", l.origine, l.destination, l.document].map(champ).join(";"));
  }
  const lien = document.createElement("a");
  lien.href = URL.createObjectURL(new Blob(["\uFEFF" + lignes.join("\r\n")], { type: "text/csv;charset=utf-8" }));
  lien.download = `cessions-${etat.cessions.mois}.csv`;
  lien.click();
  URL.revokeObjectURL(lien.href);
}

// ------------------------------------------------------------------ Impacts d'une modification en cours

const IMPACTS_DETAILLES = 3;  // au-delà, on affiche le nombre (cliquable) plutôt que chaque fiche

/** Fiche existante en cours de modification : les fiches qui en dépendent (tous fichiers confondus).
 *  Peu nombreuses : chacune, avec un lien ; sinon leur nombre, qui mène à la section où elles sont toutes.
 *  Désactiver la fiche : message plus appuyé. */
function afficherImpacts() {
  const zone = $("#impacts");
  if (!zone || !etat.fiche || !etat.modifie) { if (zone) zone.hidden = true; return; }
  const blocs = (etat.blocs || []).filter((b) => b.total > 0);
  if (!blocs.length) { zone.hidden = true; return; }
  const form = $("#formulaire");
  const desactive = form.elements.actif && etat.fiche.actif && !form.elements.actif.checked;
  const total = blocs.reduce((n, b) => n + b.total, 0);
  const parBloc = blocs.map((b) => {
    if (b.total <= IMPACTS_DETAILLES) {
      const liens = b.lignes.slice(0, IMPACTS_DETAILLES)
        .map((l) => `<a href="#${b.autre.nom}/${l.id}">${esc(l._etiquette)}</a>`).join(", ");
      return `<li><span class="impact-fichier">${esc(b.titre)}</span> ${liens}</li>`;
    }
    return `<li><span class="impact-fichier">${esc(b.titre)}</span>
      <button type="button" class="lien-nombre" data-onglet-impact="${b.cle}">${nf.format(b.total)} fiches</button></li>`;
  }).join("");
  zone.hidden = false;
  zone.classList.toggle("fort", !!desactive);
  zone.innerHTML = `
    <div class="impacts-tete">${desactive
      ? `<strong>Désactiver cette fiche</strong> concerne ${nf.format(total)} fiche${total > 1 ? "s" : ""} qui en dépendent :`
      : `<strong>Modification en cours.</strong> ${nf.format(total)} fiche${total > 1 ? "s" : ""} dépendent de celle-ci et seront concernées :`}</div>
    <ul>${parBloc}</ul>`;
  for (const b of $$("[data-onglet-impact]", zone)) b.addEventListener("click", () => allerSection((etat.courant.nom === "article" && MORCEAUX_ARTICLE[b.dataset.ongletImpact.split(".")[0]]) || `s-${b.dataset.ongletImpact.replace(/[^a-z0-9]/gi, "-")}`));
}

// ------------------------------------------------------------------ Fiches liées et historique, à la suite de la fiche

const LIGNES_VISIBLES = 6;  // au-delà, « Afficher les N » déplie la section

/** Sous la fiche, une section par fichier rattaché (ex. : articles-sites, prix, stock d'un article), avec
 *  son nombre de fiches ; les fichiers sans fiche se résument en une ligne « Ajouter » ; l'historique à la fin.
 *  Tout se lit en faisant défiler, le sommaire de l'en-tête y mène directement. */
async function chargerLies(ligne) {
  const e = etat.courant;
  const liens = [];
  for (const nom of etat.ordre) {
    for (const c of etat.entites[nom].champs) {
      if ((e.nom === "commande" && nom === "commande_ligne") || (["reception", "bon", "commande"].includes(e.nom) && nom === "mouvement")) continue;  // déjà en tête de la fiche
      if (c.genre === "ref" && c.extra === e.nom) liens.push({ autre: etat.entites[nom], col: c.col });
    }
  }
  const resultats = await Promise.all(liens.map(({ autre, col }) =>
    apiListe(`/api/e/${autre.nom}?${col}=${ligne.id}&limit=50`).catch(() => ({ lignes: [], total: 0 }))));
  if (etat.fiche !== ligne) return;
  etat.blocs = liens.map(({ autre, col }, i) => {
    // Plusieurs liens vers cette fiche, ou lien vers le même fichier : on précise lequel.
    const precise = liens.filter((b) => b.autre === autre).length > 1 || autre === e;
    const titre = precise ? `${autre.pluriel} (${autre.champs.find((c) => c.col === col).libelle.toLowerCase()})` : autre.pluriel;
    return { cle: `${autre.nom}.${col}`, autre, col, titre, ...resultats[i] };
  });
  // Fiche article : prix, conditionnements, sites et magasins sont regroupés (voir article.js) ; les lots se lisent dans le stock.
  const regroupe = (b) => e.nom === "article" && (b.autre.nom in MORCEAUX_ARTICLE || b.autre.nom === "lot");
  const pleins = etat.blocs.filter((b) => b.total > 0 && !regroupe(b));
  const vides = etat.blocs.filter((b) => b.total === 0 && b.autre.mode !== "lecture" && !regroupe(b) && !["commande_ligne", "mouvement"].includes(b.autre.nom));
  const idSection = (b) => `s-${b.cle.replace(/[^a-z0-9]/gi, "-")}`;
  const groupees = e.nom === "article" ? await sectionsArticle(ligne) : "";
  if (etat.fiche !== ligne) return;

  let html = groupees;
  if (e.nom === "etablissement") {
    html += `<section class="lie" id="s-structure" data-sommaire="Structure"><header class="lie-tete">
      <h2>Structure</h2><span class="compte">pôles, services, UF et magasins</span></header><div class="lie-corps" id="lie-structure"><p class="vide">…</p></div></section>`;
  }
  for (const b of pleins) {
    const plus = b.total > b.lignes.length;
    html += `<section class="lie" id="${idSection(b)}" data-sommaire="${esc(b.titre)}" data-nombre="${b.total}" data-teinte="${teinte(b.autre)}" style="--teinte: ${teinte(b.autre)}">
      <header class="lie-tete">${pastille(b.autre, "petite")}<h2>${esc(b.titre)}</h2><span class="lie-nombre">${nf.format(b.total)}</span>
        <span class="espace"></span>
        ${b.lignes.length > LIGNES_VISIBLES ? `<button type="button" class="petit discret deplier">Afficher ${plus ? "les " + b.lignes.length + " premières" : "les " + b.lignes.length}</button>` : ""}
        ${plus ? `<a class="bouton petit voir-tout" href="#${b.autre.nom}" data-cle="${b.cle}">Ouvrir les ${nf.format(b.total)} dans la liste</a>` : ""}
        ${b.autre.mode === "lecture" || (e.nom === "article" && ["commande_ligne", "mouvement"].includes(b.autre.nom)) ? "" : `<a class="bouton petit" href="#${b.autre.nom}/nouveau?${b.col}=${ligne.id}">＋ Ajouter</a>`}</header>
      <div class="lie-corps" data-cle="${b.cle}">${await tableau(b.autre, b.lignes.slice(0, LIGNES_VISIBLES), b.col)}</div></section>`;
  }
  if (vides.length) {
    html += `<div class="lie-vides"><span>Rien de lié pour l'instant :</span>${vides.map((b) =>
      `<a href="#${b.autre.nom}/nouveau?${b.col}=${ligne.id}" style="--teinte: ${teinte(b.autre)}" title="Ajouter : ${esc(b.autre.libelle)}">＋ ${esc(b.titre)}</a>`).join("")}</div>`;
  }
  html += `<section class="lie" id="s-historique" data-sommaire="Historique"><header class="lie-tete"><h2>Historique</h2>
    <span class="compte">qui a créé ou modifié la fiche, et quoi</span></header><div class="lie-corps" id="lie-historique"><p class="vide">…</p></div></section>`;
  const zone = $("#lies");
  zone.innerHTML = html;
  if (groupees) lierSectionsArticle(zone, ligne);

  const filtrer = (b) => { etat.memo[b.autre.nom] = { filtres: { [b.col]: String(ligne.id) }, q: "", tri: null, panneau: false }; };
  for (const corps of $$(".lie-corps[data-cle]", zone)) {
    const b = etat.blocs.find((x) => x.cle === corps.dataset.cle);
    lierLignes(corps, b.autre.nom);
    // La liste latérale de la fiche ouverte depuis ici reprend ce filtre.
    corps.addEventListener("click", () => filtrer(b), { capture: true });
    const deplier = $(".deplier", corps.closest("section"));
    if (deplier) {
      deplier.addEventListener("click", async () => {
        corps.innerHTML = await tableau(b.autre, b.lignes, b.col);
        lierLignes(corps, b.autre.nom);
        deplier.remove();
      });
    }
  }
  for (const a of $$(".voir-tout", zone)) a.addEventListener("click", () => filtrer(etat.blocs.find((x) => x.cle === a.dataset.cle)));

  dessinerSommaire();
  afficherImpacts();
  // Chargés avant de rejoindre une section : leur hauteur compte.
  await Promise.all([historique($("#lie-historique")), e.nom === "etablissement" && afficherStructure($("#lie-structure"))]);
  if (etat.fiche !== ligne) return;
  // Section demandée par l'adresse (« ?section=lots »), ou regardée sur la fiche précédente.
  const voulue = etat.sectionAGarder && (document.getElementById(etat.sectionAGarder)
    || $$("#page [data-sommaire]").find((s) => enSegment(s.dataset.sommaire) === etat.sectionAGarder));
  if (voulue) allerSection(voulue.id, false);
  etat.sectionAGarder = null;
  etat.sectionsPretes = true;
}

async function historique(vue) {
  const e = etat.courant;
  const lignes = await api(`/api/journal/${e.nom}/${etat.fiche.id}`);
  const libelles = Object.fromEntries(e.champs.map((c) => [c.col, c.libelle]));
  let html = `<ul class="journal">`;
  for (const j of lignes) {
    const quand = new Date(j.le).toLocaleString("fr-FR");
    let detail = "";
    if (j.operation === "modification") {
      const changes = Object.keys(j.apres).filter((k) => JSON.stringify(j.avant[k]) !== JSON.stringify(j.apres[k]));
      detail = changes.map((k) => `${libelles[k] || k} : ${j.avant[k] ?? "—"} → ${j.apres[k] ?? "—"}`).join(" ; ");
    }
    html += `<li><span class="quand">${esc(quand)} · ${esc(j.utilisateur)}</span>${esc(j.operation)}${detail ? " : " + esc(detail) : ""}</li>`;
  }
  vue.innerHTML = lignes.length ? html + `</ul>` : `<p class="vide">Aucun historique.</p>`;
}

/** Fiche établissement : crée en une fois les articles-sites manquants (par nature, par famille),
 *  avec des seuils par défaut. */
function ouvrirReferencement() {
  const etab = etat.fiche;
  const natures = etat.entites.article.champs.find((c) => c.col === "nature").extra;
  const voile = document.createElement("div");
  voile.className = "voile";
  voile.innerHTML = `<div class="fenetre petite" role="dialog" aria-modal="true">
      <div class="fenetre-tete"><h2>Référencer des articles</h2><span class="espace"></span><button type="button" class="discret icone fermer" title="Fermer">✕</button></div>
      <p class="aide">Crée un article-site pour chaque article actif des référentiels utilisés par ${esc(etab._etiquette)}
        qui n'y est pas encore. Les articles déjà référencés ne changent pas.</p>
      <form id="form-referencer">
        <div class="champ"><label>Nature</label><select name="nature"><option value="">Toutes</option>
          ${natures.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select></div>
        <div class="champ"><label>Famille (facultatif)</label>
          <div class="combo" data-cible="famille" data-col="famille_id"><input type="text" class="combo-texte" placeholder="Toutes" autocomplete="off">
          <input type="hidden" name="famille_id" value=""><div class="combo-liste" hidden></div></div></div>
        <div class="actions"><button type="submit" class="principal">Référencer</button><button type="button" class="fermer">Fermer</button>
          <span id="message-referencer"></span></div>
      </form></div>`;
  document.body.appendChild(voile);
  const form = $("#form-referencer", voile);
  const fermer = () => voile.remove();
  for (const b of $$(".fermer", voile)) b.addEventListener("click", fermer);
  voile.addEventListener("click", (ev) => { if (ev.target === voile) fermer(); });
  activerCombo($(".combo", voile), () => (form.elements.nature.value ? { nature: form.elements.nature.value } : {}));
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const corps = Object.fromEntries(["nature", "famille_id"].map((k) => [k, form.elements[k].value]));
    try {
      const r = await api(`/api/etablissement/${etab.id}/referencer`, { method: "POST", body: JSON.stringify(corps) });
      $("#message-referencer", voile).innerHTML = `<span class="message ok">${nf.format(r.crees)} article${r.crees > 1 ? "s" : ""} référencé${r.crees > 1 ? "s" : ""}.</span>`;
      await chargerLies(etab);
    } catch (err) {
      $("#message-referencer", voile).innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
    }
  });
}

demarrer();
