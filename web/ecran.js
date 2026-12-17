// Adaptation à la largeur de l'écran. La mise en page suit des paliers dans style.css (« Écrans ») ; ici, les tableaux des
// fichiers déplient leurs informations cumulées (petite ligne grise sous une cellule) en vraies colonnes tant que la
// place le permet, d'après le contenu réel des lignes. Refait quand la fenêtre ou la liste latérale change de largeur.
"use strict";

/** Tableaux affichés : numéro → { e, lignes, sauf, tri, principal, signature }. Vidé à chaque changement de page. */
const tableauxAffiches = new Map();
let numeroTableau = 0;

/** Largeur offerte à un tableau : la page pour une liste, une colonne des fiches liées sinon. */
function largeursTableau(principal) {
  const page = $("#page"), s = getComputedStyle(page);
  const pleine = page.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
    - (document.documentElement.clientWidth === innerWidth ? 17 : 0);  // la barre de défilement viendra
  const lies = principal ? null : $("#lies");
  if (!lies || !lies.offsetParent) return { pleine, colonne: pleine };
  const pistes = getComputedStyle(lies).gridTemplateColumns.split(" ").map(parseFloat).filter((x) => x > 0);
  const total = lies.clientWidth || pleine;
  return { pleine: total, colonne: pistes.length > 1 ? pistes[0] : total };
}

const PX_CARACTERE = 7.2, PX_CELLULE = 26, PX_ETIQUETTE = 20;  // étiquette : cadre autour d'un code

/** Largeur souhaitée par une colonne : celle de ses valeurs les plus longues ; un texte accepte de passer à la ligne.
 *  0 : rien à montrer (vide, ou « Aucun » partout). */
function besoinColonne(c, lignes) {
  const nombre = c.genre === "decimal" || c.genre === "entier";
  const insecable = nombre || c.col === "code" || ["date", "horodatage"].includes(c.genre);
  let n = 0;
  for (const l of lignes.slice(0, 80)) if (!/^aucune?$/.test(l[c.col])) n = Math.max(n, String(afficher(c, l[c.col], l[`_l_${c.col}`]) ?? "").length);
  if (!n) return 0;
  const mot = Math.max(...c.libelle.split(" ").map((m) => m.length));
  return Math.max(insecable ? n : Math.min(n, 46), mot) * PX_CARACTERE + PX_CELLULE + (c.genre === "ref" || c.col === "code" ? PX_ETIQUETTE : 0);
}

/** Répartit les colonnes d'un tableau : `cols` affichées, `dessous` celles qui restent en petit sous une autre.
 *  `large` : trop de colonnes pour une demi-page, le tableau prend toute la largeur. */
function repartirColonnes(cols, dessous, lignes, titre, principal) {
  const { pleine, colonne } = largeursTableau(principal);
  const besoin = cols.reduce((t, c) => t + (besoinColonne(c, lignes) || 60) + (c.col === titre ? 50 : 0), 0);
  const large = colonne < pleine && besoin > colonne * 1.08;
  let reste = (large ? pleine : colonne) - besoin;
  const sorties = [], garde = new Map();
  for (const c of cols) {
    sorties.push(c);
    for (const x of dessous.get(c.col) || []) {
      const b = besoinColonne(x, lignes);
      if (b && b <= reste) { reste -= b; sorties.push(x); } else garde.set(c.col, [...(garde.get(c.col) || []), x]);
    }
  }
  return { cols: sorties, dessous: garde, large, signature: `${large}|${sorties.map((c) => c.col).join()}` };
}

/** Redessine les tableaux dont la répartition change : les lignes restent en place (avec leurs clics), seul leur contenu change. */
async function reajusterTableaux() {
  for (const el of $$(".tableau[data-tableau]")) {
    const t = tableauxAffiches.get(el.dataset.tableau);
    if (!t) continue;
    const modele = document.createElement("template");
    modele.innerHTML = await tableau(t.e, t.lignes, t.sauf, t.tri, t.principal);
    const neuf = modele.content.firstElementChild, u = tableauxAffiches.get(neuf.dataset.tableau);
    if (!el.isConnected || !u || u.signature === t.signature) continue;
    t.signature = u.signature;
    el.className = neuf.className;
    $("thead tr", el).innerHTML = $("thead tr", neuf).innerHTML;
    const nouvelles = $$("tbody tr", neuf);
    $$("tbody tr", el).forEach((tr, i) => { if (nouvelles[i]) tr.innerHTML = nouvelles[i].innerHTML; });
  }
}

function activerEcran() {
  let attente = 0, largeur = 0;
  new ResizeObserver(([x]) => {
    const l = Math.round(x.contentRect.width);
    if (l === largeur) return;
    largeur = l;
    clearTimeout(attente);
    attente = setTimeout(reajusterTableaux, 120);
  }).observe($("#page"));
}
