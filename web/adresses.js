// Adresses lisibles : /articles/MED000005, /commandes/CDE000022, /receptions/REC000012. Les liens des pages
// s'écrivent « #fichier/id » ; l'adresse affichée est la même en clair, à copier, à enregistrer ou à taper (singulier,
// pluriel, majuscules et zéros du numéro sont indifférents ; /sorties/SOR000003 vaut /bons/SOR000003).
"use strict";

/** Pages qui ne sont pas des fichiers, et leur dessin. */
const PAGES = {
  import: () => pageImport(), admin_pui: () => pageAdminPui(), registre: () => pageRegistre(),
  rappel: () => pageRappel(), cessions: () => pageCessions(), plan: () => pagePlan(),
  vue_stock: () => pageVueStock(), parametres: () => pageParametres(), codes: () => pageCodes(),
  societes: () => pageSocietes(), receptionner: () => pageReception(),
  achats: () => pageAchats(), bon_commande: () => pageBonCommande(),
};

const enSegment = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const decoder = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Nom interne d'une page d'après ce qui est écrit dans l'adresse (« articles », « Réception », « vue-stock »…). */
function pageNommee(mot) {
  if (etat.entites[mot] || PAGES[mot]) return mot;
  const n = normaliser(mot), fichiers = Object.values(etat.entites);
  if (/^(sortie|transfert|deplacement|retour|destruction|inventaire)s?/.test(n)) return "bon";
  const e = fichiers.find((x) => n === normaliser(x.pluriel)) || fichiers.find((x) => n === normaliser(x.nom));
  return (e && e.nom) || Object.keys(PAGES).find((p) => normaliser(p) === n)
    || (fichiers.find((x) => n === normaliser(x.libelle)) || {}).nom || mot;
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

/** Dernière partie de l'adresse (code ou numéro de la fiche). */
const codeAdresse = () => decoder(etat.hash.split("?")[0].split("/")[1] || "");

function activerAdresses() {
  // Un clic sur un lien fait partir les deux événements : le second trouve l'adresse déjà traitée.
  const suivre = () => { if (location.href !== etat.href) router(); };
  window.addEventListener("hashchange", suivre);
  window.addEventListener("popstate", suivre);
  // Les liens « #… » partent de la racine (<base>), pour se copier proprement ; un clic simple reste dans la page.
  document.addEventListener("click", (ev) => {
    const a = ev.target.closest && ev.target.closest('a[href^="#"]');
    if (!a || ev.defaultPrevented || ev.button || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey || a.target) return;
    ev.preventDefault();
    location.hash = a.getAttribute("href");
  });
}
