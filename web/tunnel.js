// Tunnels : pendant une saisie (réception, bon, commande, fiche en modification), une fiche s'ouvre par-dessus, dans
// une fenêtre, sans quitter ni perdre la saisie du dessous. La fenêtre est un cadre qui charge le logiciel entier :
// la fiche s'y lit, s'y modifie (F2, Ctrl+S) et s'y crée comme en page. Les fenêtres s'empilent sur la page du haut ;
// quand une fiche y est enregistrée, la page et les autres fenêtres reprennent son nouveau libellé, et une fiche créée
// depuis une liste de choix y est choisie d'office.
"use strict";

/** Vrai dans la fenêtre d'un tunnel (le logiciel chargé dans un cadre de la page). */
const EN_TUNNEL = (() => {
  try { return window !== window.top && !!window.frameElement && window.frameElement.classList.contains("tunnel-cadre"); }
  catch { return false; }
})();

/** Fenêtres ouvertes (page du haut seulement), de la plus basse à celle du dessus. */
const pileTunnels = [];

/** Saisie en cours, non enregistrée (lu par la page du haut avant de fermer une fenêtre). */
function saisieEnCours() { return !!etat.modifie; }

/** Vrai si cette page montre déjà `interne` : la même fiche (par son numéro, son code ou son adresse), ou la même page
 *  sans fiche. */
function montreAdresse(interne) {
  const [chemin] = interne.split("?"), [nom, id] = chemin.slice(1).split("/");
  if (!id || id === "nouveau") return etat.hash.split("?")[0] === chemin && id !== "nouveau";
  const f = etat.fiche;
  return !!f && !!etat.courant && etat.courant.nom === nom && [String(f.id), f.code, f._adresse].includes(decoder(id));
}

/** Destinations qui s'ouvrent par-dessus : fichiers (listes et fiches) et pages outils, pas l'accueil. */
function ouvrableEnTunnel(interne) {
  const nom = (interne || "").slice(1).split(/[/?]/)[0];
  return !!nom && (!!etat.entites[nom] || !!PAGES[nom]);
}

/** Fichiers qu'une liste de choix peut créer par-dessus : ceux qui se saisissent fiche par fiche. Les articles et produits
 *  se créent par l'assistant (référentiels), les commandes depuis les catalogues, les documents par leur saisie. */
const SANS_CREATION_TUNNEL = new Set(["article", "reference", "article_site", "commande", "commande_ligne", "mouvement", "conditionnement"]);
function creableEnTunnel(nom) {
  const e = etat.entites[nom];
  return !!e && e.mode === "normal" && !SANS_CREATION_TUNNEL.has(nom);
}

/** Valeurs d'une nouvelle fiche ouverte depuis une liste de choix, en requête d'adresse : les rattachements que la liste
 *  imposait (son contexte : l'établissement, le magasin…) et le texte tapé, comme nom ou libellé. */
function initialesTunnel(nom, contexte, texte) {
  const e = etat.entites[nom], p = new URLSearchParams();
  const saisissable = (col) => e.champs.some((c) => c.col === col && !c.calcule && col !== "code");
  for (const [k, v] of Object.entries(contexte || {})) {
    const col = k.replace(/^~/, "");
    if (col.startsWith("_") || col === "actif" || v === "" || v == null || !saisissable(col)) continue;
    p.set(col, v);
  }
  const nomme = ["libelle", "nom", "raison_sociale", "designation"].find((c) => e.champs.some((x) => x.col === c && x.genre === "texte"));
  if (texte && nomme && !/^\d+$/.test(texte)) p.set(nomme, texte);
  return p.toString();
}

/** Ouvre `interne` (« #fichier/id… ») dans une fenêtre par-dessus. `surCreation(nom, id)` : appelé quand une fiche y
 *  est créée, la fenêtre se fermant alors d'elle-même. */
async function ouvrirTunnel(interne, { surCreation = null, origine = window } = {}) {
  if (window !== window.top) {
    try { return window.top.ouvrirTunnel(interne, { surCreation, origine: window }); } catch { /* page du haut injoignable */ }
  }
  // Déjà ouverte, sur la page ou dans une fenêtre du dessous (article → prix → article…) : on y revient, en fermant
  // les fenêtres posées dessus, plutôt que d'empiler la même fiche.
  const couches = [window, ...pileTunnels.map((t) => t.cadre.contentWindow)];
  const deja = couches.findIndex((w) => { try { return w.montreAdresse(interne); } catch { return false; } });
  if (deja >= 0) {
    if (deja < couches.length - 1) await fermerTunnel(couches[deja + 1]);
    return null;
  }
  // Pas plus de `fenetres_par_dessus_max` fenêtres empilées : au-delà, la nouvelle remplace celle du dessus.
  const max = Math.max(1, Number(parametre("fenetres_par_dessus_max", 3)) || 3);
  if (pileTunnels.length >= max) {
    const choix = await demanderChoix(`Déjà ${max > 1 ? `${max} fenêtres ouvertes` : "une fenêtre ouverte"} par-dessus la page.\n`
      + "Pour ne pas s'y perdre, on n'en ouvre pas davantage (réglage « Fenêtres par-dessus, au plus » des paramètres généraux). "
      + "La page demandée peut remplacer la fenêtre du dessus.", [["remplacer", "Remplacer la fenêtre du dessus", true]]);
    if (choix !== "remplacer" || !(await fermerTunnel(pileTunnels.at(-1).cadre.contentWindow))) return null;
  }
  const voile = document.createElement("div");
  voile.className = "voile voile-tunnel";
  voile.style.setProperty("--rang", pileTunnels.length);
  voile.innerHTML = `<div class="fenetre fenetre-tunnel" role="dialog" aria-modal="true">
      <div class="tunnel-tete">
        <span class="tunnel-signe" title="Fenêtre ouverte par-dessus la saisie en cours">⧉</span>
        <span class="tunnel-titre"></span>
        <span class="tunnel-depuis"></span>
        <span class="espace"></span>
        <a class="bouton discret tunnel-page" target="_blank" title="Ouvrir cette page dans un nouvel onglet du navigateur">Nouvel onglet ↗</a>
        <button type="button" class="tunnel-fermer" title="Fermer et revenir à la saisie (Échap)">Fermer ✕</button>
      </div>
      <iframe class="tunnel-cadre" title="Fiche ouverte par-dessus"></iframe></div>`;
  document.body.appendChild(voile);
  const cadre = $("iframe", voile);
  const t = { voile, cadre, origine, surCreation };
  pileTunnels.push(t);
  document.body.classList.add("tunnel-ouvert");
  let depuis = "";
  // La page d'où l'on vient : son titre de fiche, sinon (page outil : tarifs, réception…) le titre affiché en tête.
  try {
    const d = origine.document, h1 = d.querySelector("#page h1");
    depuis = d.title !== parametre("nom_installation", "Stocks pharmacie et économat") || !h1 ? d.title : h1.textContent.trim();
  } catch { /* rien */ }
  $(".tunnel-depuis", voile).textContent = depuis ? `par-dessus « ${depuis} »` : "";
  // Le titre de la fenêtre suit celui de la page chargée (le libellé de la fiche).
  cadre.addEventListener("load", () => {
    const doc = cadre.contentDocument, titre = doc && doc.querySelector("title");
    const maj = () => {
      $(".tunnel-titre", voile).textContent = doc.title;
      try { $(".tunnel-page", voile).href = cadre.contentWindow.location.href; } catch { /* rien */ }
    };
    maj();
    if (titre) new MutationObserver(maj).observe(titre, { childList: true, characterData: true, subtree: true });
    cadre.contentWindow.addEventListener("popstate", maj);
    cadre.contentWindow.focus();
  });
  cadre.src = `/${interne}`;
  $(".tunnel-fermer", voile).addEventListener("click", () => fermerTunnel(cadre.contentWindow));
  $(".tunnel-page", voile).addEventListener("mousedown", () => {
    try { $(".tunnel-page", voile).href = cadre.contentWindow.location.href; } catch { /* rien */ }
  });
  voile.addEventListener("mousedown", (ev) => { if (ev.target === voile) ev.preventDefault(); });
  return t;
}

/** Ferme la fenêtre qui contient `fenetreCadre` (et celles posées dessus), après confirmation si sa saisie n'est pas
 *  enregistrée. Rend vrai si elle est fermée. */
async function fermerTunnel(fenetreCadre, { sansQuestion = false } = {}) {
  if (window !== window.top) return window.top.fermerTunnel(fenetreCadre, { sansQuestion });
  const i = pileTunnels.findIndex((t) => t.cadre.contentWindow === fenetreCadre);
  if (i < 0) return false;
  if (!sansQuestion) {
    for (const t of pileTunnels.slice(i)) {
      let enCours = false;
      try { enCours = t.cadre.contentWindow.saisieEnCours(); } catch { /* rien */ }
      if (enCours && !(await demander("Fermer sans enregistrer ?\nLa saisie de la fenêtre n'est pas enregistrée.", "Fermer"))) return false;
    }
  }
  for (const t of pileTunnels.splice(i)) t.voile.remove();
  if (!pileTunnels.length) document.body.classList.remove("tunnel-ouvert");
  const dessous = pileTunnels.at(-1);
  try { (dessous ? dessous.cadre.contentWindow : window).focus(); } catch { /* rien */ }
  return true;
}

/** « Page précédente » (bouton, Alt+←, bouton de la souris) a quitté la page du haut alors qu'une fenêtre est ouverte
 *  par-dessus : on remet la page du haut à son adresse et on ferme la fenêtre du dessus (après la question habituelle si
 *  sa saisie n'est pas enregistrée). Les pas faits dans la fenêtre se défont d'abord dans la fenêtre, comme d'habitude.
 *  Rend vrai si l'adresse a été prise en charge ainsi. */
function retourAvecTunnel() {
  if (window !== window.top || !pileTunnels.length) return false;
  history.pushState(null, "", etat.href);
  fermerTunnel(pileTunnels.at(-1).cadre.contentWindow);
  return true;
}

/** Une fiche vient d'être enregistrée dans `source` (une fenêtre de tunnel) : les autres pages reprennent son libellé, et
 *  une fiche créée pour une liste de choix y est choisie. */
function ficheEnregistree(source, nom, id, cree) {
  const t = pileTunnels.find((x) => x.cadre.contentWindow === source);
  const fenetres = [window, ...pileTunnels.map((x) => x.cadre.contentWindow)].filter((w) => w !== source);
  for (const w of fenetres) { try { w.rafraichirFiche(nom, id); } catch { /* fenêtre fermée */ } }
  if (t && cree && t.surCreation) {
    const rappel = t.surCreation;
    t.surCreation = null;
    fermerTunnel(source, { sansQuestion: true }).then(() => rappel(nom, id));
  }
}

/** Appelé après un enregistrement de fiche réussi : prévient la page du haut si l'on est dans un tunnel. */
function signalerEnregistrement(nom, id, cree) {
  if (!EN_TUNNEL) return;
  try { window.top.ficheEnregistree(window, nom, id, cree); } catch { /* rien */ }
}

/** Une fiche a changé ailleurs (dans un tunnel) : libellés oubliés, listes de choix qui la montrent mises à jour, fiche
 *  affichée en lecture redessinée ; l'événement « fiche-enregistree » prévient les pages qui veulent en faire plus. */
async function rafraichirFiche(nom, id) {
  delete etat.refs[nom];
  oublierEtiquettes(nom);
  for (const div of $$(`.combo[data-cible="${nom}"]`)) {
    const cache = $("input[type=hidden]", div), texte = $(".combo-texte", div);
    if (String(cache.value) !== String(id)) continue;
    texte.value = await etiquette(nom, id);
    texte.dispatchEvent(new Event("rempli"));
  }
  document.dispatchEvent(new CustomEvent("fiche-enregistree", { detail: { nom, id } }));
  if (etat.fiche && etat.courant && etat.courant.nom === nom && String(etat.fiche.id) === String(id) && !etat.modifie) {
    pageFiche(etat.fiche.id);
  }
}

/** Mise en place au démarrage. Dans un tunnel : sans barre ni liste latérale, Échap ferme la fenêtre (quand rien
 *  d'autre ne l'attend : liste de choix ouverte, question, petite fenêtre). Page du haut : Échap ferme celle du dessus
 *  quand c'est la page qui a la main. */
function activerTunnels() {
  const occupe = () => $$(".combo-liste").some((l) => !l.hidden) || !!$("dialog[open], .voile:not(.voile-tunnel)") || !!etat.panneau;
  if (EN_TUNNEL) {
    document.body.classList.add("en-tunnel");
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape" || occupe()) return;
      ev.preventDefault(); ev.stopPropagation();
      fermerTunnel(window);
    }, true);
    return;
  }
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || !pileTunnels.length || occupe()) return;
    ev.preventDefault(); ev.stopPropagation();
    fermerTunnel(pileTunnels.at(-1).cadre.contentWindow);
  }, true);
}

/** Lien suivi pendant une saisie : depuis le contenu de la page, il s'ouvre par-dessus ; sinon (menu, « Aller à… »), on
 *  demande s'il faut abandonner la saisie ou ouvrir la page par-dessus. Rend vrai si la navigation est prise en charge. */
async function navigationPendantSaisie(demandee) {
  const choix = await demanderChoix("Une saisie est en cours.\nElle n'est pas enregistrée.",
    [...(ouvrableEnTunnel(demandee) ? [["tunnel", "Ouvrir par-dessus", true]] : []), ["abandon", "Abandonner la saisie"]]);
  if (choix === "tunnel") ouvrirTunnel(demandee);
  return choix;
}
