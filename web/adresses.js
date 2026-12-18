// Adresses lisibles : /articles/MED000005, /commandes/CDE000022, /receptions/REC000012. Les liens des pages
// s'écrivent « #fichier/id » ; l'adresse affichée est la même en clair, à copier, à enregistrer ou à taper (singulier,
// pluriel, majuscules et zéros du numéro sont indifférents ; /sorties/SOR000003 vaut /bons/SOR000003). Une fiche sans code
// prend ceux de ce qu'elle relie (/seuils-de-stock/MED000005-CHE-MAG01). Filtres, recherche, tri, section regardée et
// réglages des pages outils suivent « ? » : une adresse copiée rouvre la même vue.
"use strict";

/** Pages qui ne sont pas des fichiers, et leur dessin. */
const PAGES = {
  import: () => pageImport(), admin_pui: () => pageAdminPui(), registre: () => pageRegistre(),
  rappel: () => pageRappel(), cessions: () => pageCessions(), plan: () => pagePlan(),
  vue_stock: () => pageVueStock(), parametres: () => pageParametres(), carte_referentiels: () => pageCarteReferentiels(), mises_a_jour: () => pageMisesAJour(), echanges: () => pageEchanges(), codes: () => pageCodes(),
  societes: () => pageSocietes(), receptionner: () => pageReception(), creer: () => pageCreer(),
  achats: () => pageAchats(), ruptures: () => pageRuptures(), tarifs: () => pageTarifs(), preparer: () => pagePreparer(), bon_commande: () => pageBonCommande(), imprimer_bon: () => pageImprimerBon(), comptes: () => pageComptes(), en_sus: () => pageEnSus(), fichcomp: () => pageFichcomp(),
};

const enSegment = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const decoder = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Nom interne d'une page d'après ce qui est écrit dans l'adresse (« articles », « Réception », « vue-stock »…). */
function pageNommee(mot) {
  if (etat.entites[mot] || PAGES[mot]) return mot;
  const n = normaliser(mot), fichiers = Object.values(etat.entites);
  if (/^mouvements?$/.test(n)) return "mouvement";
  if (/^(sortie|transfert|deplacement|retour|destruction|inventaire)s?/.test(n)) return "bon";
  const e = fichiers.find((x) => n === normaliser(x.pluriel)) || fichiers.find((x) => n === normaliser(x.nom));
  return (e && e.nom) || Object.keys(PAGES).find((p) => normaliser(p) === n)
    || (fichiers.find((x) => n === normaliser(x.libelle)) || {}).nom
    || (fichiers.find((x) => n.length > 3 && normaliser(x.pluriel).startsWith(n)) || {}).nom || mot;  // « seuils »
}

/** Adresse demandée, sous sa forme interne « #fichier/id?filtres » (vide : accueil). */
function lireAdresse() {
  const brute = location.hash.length > 1 ? location.hash.slice(1) : location.pathname.slice(1) + location.search;
  const i = brute.indexOf("?"), [mot, id] = (i < 0 ? brute : brute.slice(0, i)).split("/");
  if (!mot || mot === "accueil") return "";
  return `#${pageNommee(decoder(mot))}${id ? `/${id}` : ""}${i < 0 ? "" : brute.slice(i)}`;
}

/** Affiche l'adresse en clair dans la barre du navigateur. */
function poserAdresse(interne) {
  const [, nom, suite] = /^#?([^/?]*)(.*)$/.exec(interne);
  const e = etat.entites[nom];
  history.replaceState(null, "", nom ? `/${e ? enSegment(e.pluriel) : encodeURIComponent(nom.replace(/_/g, "-"))}${suite}` : "/");
  etat.hash = interne;
  etat.href = location.href;
}

/** Change ce qui suit « ? » dans l'adresse, sans redessiner la page. */
function noterRequete(requete) {
  const but = etat.hash.split("?")[0] + (requete ? `?${requete}` : "");
  if (but !== etat.hash) poserAdresse(but);
}

/** Réglages d'une page outil écrits dans l'adresse ; ceux qui n'y sont pas prennent leur valeur par défaut.
 *  Adresse sans réglage (menu) : la page garde les siens. */
function lireReglages(page, reglages, defauts) {
  const p = new URLSearchParams(etat.hash.split("?")[1] || "");
  if (!Object.keys(defauts).some((k) => p.has(k))) return reglages;
  for (const [k, d] of Object.entries(defauts)) reglages[k] = !p.has(k) ? d : typeof d === "boolean" ? p.get(k) === "oui" : p.get(k);
  return reglages;
}

/** Écrit dans l'adresse les réglages d'une page outil qui diffèrent de leur valeur par défaut. */
function noterReglages(page, reglages, defauts) {
  if (etat.hash.slice(1).split(/[/?]/)[0] !== page) return;  // page quittée entre-temps
  const p = new URLSearchParams();
  for (const [k, d] of Object.entries(defauts)) {
    const v = reglages[k] ?? "";
    if (String(v) !== String(d)) p.set(k, typeof d === "boolean" ? (v ? "oui" : "non") : v);
  }
  noterRequete(p.toString());
}

/** Filtres, recherche et tri d'une liste, tels qu'ils s'écrivent dans l'adresse (vide : liste d'origine).
 *  Ce qui pourrait nommer un patient (nom cherché, n° de séjour, IPP) n'y va jamais : gardé le temps de la visite. */
function requeteListe(nom) {
  if (["patient", "sejour", "sejour_mouvement"].includes(nom)) return "";
  const m = etat.memo[nom], defauts = filtresAdresse(nom), p = new URLSearchParams();
  const cles = [...new Set([...Object.keys(defauts), ...Object.keys(m.filtres)])].filter((k) => !/sejour|patient|ipp/.test(k));
  const change = cles.some((k) => String(defauts[k] ?? "") !== String(m.filtres[k] ?? ""));
  if (!change && !m.q.trim() && !m.tri && !m.etape) return "";
  if (m.etape) p.set("etape", m.etape);
  if (m.voir) p.set("_voir", m.voir);
  for (const k of cles) p.set(k, m.filtres[k] ?? "");
  if (m.q.trim()) p.set("q", m.q.trim());
  if (m.tri) p.set("tri", (m.tri.sens < 0 ? "-" : "") + m.tri.col);
  return p.toString();
}

function noterListe(nom) {
  const [page, id] = etat.hash.slice(1).split("?")[0].split("/");
  if (page === nom && !id) noterRequete(requeteListe(nom));
}

/** Dernière partie de l'adresse (code ou numéro de la fiche). */
const codeAdresse = () => decoder(etat.hash.split("?")[0].split("/")[1] || "");

function activerAdresses() {
  // Un clic sur un lien fait partir les deux événements : le second trouve l'adresse déjà traitée.
  // « Page précédente » alors qu'une fenêtre est ouverte par-dessus : elle se ferme, la page du dessous ne bouge pas.
  const suivre = () => { if (location.href !== etat.href && !retourAvecTunnel()) router(); };
  window.addEventListener("hashchange", suivre);
  window.addEventListener("popstate", suivre);
  // Les liens « #… » partent de la racine (<base>), pour se copier proprement ; un clic simple reste dans la page.
  document.addEventListener("click", (ev) => {
    const a = ev.target.closest && ev.target.closest('a[href^="#"]');
    if (!a || ev.defaultPrevented || ev.button || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey || a.target) return;
    ev.preventDefault();
    // Saisie en cours : un lien du contenu de la page (article, magasin, fournisseur d'une ligne…) s'ouvre par-dessus,
    // sans la quitter. Le menu, la liste latérale et « Aller à… » demandent plutôt quoi faire (router).
    // Un lien marqué `data-tunnel` (ligne d'une page de saisie ou de travail : tarifs, réception, bon…) s'ouvre toujours
    // par-dessus, jamais dans un autre onglet ; Ctrl+clic reste au navigateur.
    const but = a.getAttribute("href");
    if ((a.dataset.tunnel || (etat.modifie && a.closest("#page"))) && ouvrableEnTunnel(but) && but.split("?")[0] !== etat.hash.split("?")[0]) {
      ouvrirTunnel(but);
      return;
    }
    location.hash = a.getAttribute("href");
  });
}
