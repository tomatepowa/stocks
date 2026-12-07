// Évolution du stock : minigraphe à côté des quantités (et de la valeur dans la vue du stock). La durée est la même
// partout et retenue sur ce poste ; un clic agrandit la courbe. Les minigraphes ne se chargent qu'une fois visibles.
"use strict";

const DUREES_EVOLUTION = [[7, "1 semaine"], [30, "1 mois"], [91, "3 mois"], [182, "6 mois"], [365, "1 an"], [730, "2 ans"], [1826, "5 ans"]];
const dureeEvolution = () => { const d = prefs.lire("evolution", 91); return DUREES_EVOLUTION.some(([j]) => j === d) ? d : 91; };
const libelleDuree = () => DUREES_EVOLUTION.find(([j]) => j === dureeEvolution())[1];

/** Choix de la durée, à poser dans l'en-tête d'une vue : il règle tous les minigraphes. */
const choixDuree = () => `<select class="ev-duree" aria-label="Durée des courbes de stock" title="Durée des courbes de stock">${
  DUREES_EVOLUTION.map(([j, l]) => `<option value="${j}" ${j === dureeEvolution() ? "selected" : ""}>${l}</option>`).join("")}</select>`;

/** Emplacement d'un minigraphe. `serie` : { article_id, magasin_id | lieu_id | etablissement_id }, ou
 *  { valeur: { filtres, ou } } pour la valeur des magasins qui correspondent à `ou`, ou
 *  { pump: { article_id, etablissement_id } } pour le PUMP d'un propriétaire (unité « €/… »). */
const minigraphe = (serie, titre, unite = "", classe = "") => `<button type="button" class="ev-mini ${classe}" data-serie="${esc(JSON.stringify(serie))}" data-titre="${esc(titre)}" data-unite="${esc(unite || "")}" aria-label="Évolution : ${esc(titre)}"></button>`;

// ------------------------------------------------------------------ Données

const jourIso = (au, recul) => new Date(Date.parse(au) - recul * 864e5).toISOString().slice(0, 10);
const arrondi = (n) => Math.round(n * 1000) / 1000;

/** Stock en fin de journée, du plus ancien au plus récent : { jour, q, e (entrées), s (sorties) }. */
function pointsQuantite(r, au, jours) {
  const parJour = new Map(r.jours.map(([j, e, s]) => [j, [Number(e), Number(s)]]));
  const points = [];
  let q = Number(r.stock);
  for (let i = 0; i <= jours; i++) {
    const jour = jourIso(au, i), [e, s] = parJour.get(jour) || [0, 0];
    points.push({ jour, q: arrondi(q), e, s });
    q -= e - s;
  }
  return points.reverse();
}

/** PUMP en fin de journée : celui d'avant la période, puis le dernier de chaque journée où il a changé. */
function pointsPump(x, au, jours) {
  const parJour = new Map(x.jours.map(([j, p]) => [j, Number(p)])), connu = (v) => v !== null && v !== undefined;
  let p = connu(x.avant) ? Number(x.avant) : x.jours.length ? Number(x.jours[0][1]) : Number(x.actuel || 0);
  const points = [];
  for (let i = jours; i >= 0; i--) {
    const jour = jourIso(au, i);
    if (parJour.has(jour)) p = parJour.get(jour);
    points.push({ jour, q: p });
  }
  return points;
}

function pointsValeur(r, ou, jours) {
  const choisis = r.magasins.filter((m) => Object.entries(ou).every(([k, v]) => m[k] === v)), variations = new Map();
  let q = choisis.reduce((n, m) => n + Number(m.valeur), 0);
  for (const m of choisis) for (const [t, v] of m.variations) variations.set(t, (variations.get(t) || 0) + Number(v));
  const points = [];
  for (let t = 0; t * r.pas <= jours; t++) {
    points.push({ jour: jourIso(r.au, t * r.pas), q: Math.max(0, arrondi(q)) });
    q -= variations.get(t) || 0;
  }
  return points.reverse();
}

/** Une série par demande, dans le même ordre : { points, mini, point, unite }. */
async function chargerEvolutions(series, jours) {
  const quantites = series.filter((s) => !s.valeur && !s.pump), pumps = series.filter((s) => s.pump), valeurs = new Map();
  for (const s of series) if (s.valeur) valeurs.set(new URLSearchParams({ jours, ...s.valeur.filtres }).toString(), null);
  const [r, rp] = await Promise.all([
    quantites.length ? api("/api/evolution", { method: "POST", body: JSON.stringify({ jours, series: quantites }) }) : null,
    pumps.length ? api("/api/evolution/pump", { method: "POST", body: JSON.stringify({ jours, series: pumps.map((s) => s.pump) }) }) : null,
    ...[...valeurs.keys()].map(async (k) => valeurs.set(k, await api(`/api/evolution/valeur?${k}`))),
  ]);
  let i = 0, k = 0;
  return series.map((s) => {
    if (s.valeur) return { points: pointsValeur(valeurs.get(new URLSearchParams({ jours, ...s.valeur.filtres }).toString()), s.valeur.ou, jours) };
    if (s.pump) { const x = rp.series[k++]; return { points: pointsPump(x, rp.au, jours), relatif: true, unite: `€/${x.unite || "unité"}` }; }
    const x = r.series[i++];
    return { points: pointsQuantite(x, r.au, jours), mini: x.mini, point: x.point, unite: x.unite };
  });
}

// ------------------------------------------------------------------ Minigraphes

/** Tracé en escalier : le stock ne change qu'aux mouvements. */
function escalier(points, x, y) {
  let d = `M${x(0).toFixed(1)},${y(points[0].q).toFixed(1)}`;
  points.forEach((p, i) => { if (i && p.q !== points[i - 1].q) d += `H${x(i).toFixed(1)}V${y(p.q).toFixed(1)}`; });
  return `${d}H${x(points.length - 1).toFixed(1)}`;
}

const quantiteEvolution = (n, unite) => (unite === "€" ? euros(n) : String(unite).startsWith("€/") ? `${prixFin(n)} / ${unite.slice(2)}` : enUnites(n, unite));

/** Bornes verticales : de 0 au plus haut ; pour un prix (`relatif`), du plus bas au plus haut, pour voir ses variations. */
function bornes(points, relatif) {
  const qs = points.map((p) => p.q), haut = Math.max(...qs), bas = relatif ? Math.min(...qs) : 0;
  if (!relatif || haut > bas) return [bas, haut];
  return [Math.max(0, haut * 0.9), haut * 1.1 || 1];
}

function dessinerMinigraphe(b, { points, unite, relatif }) {
  const l = 72, h = 20, [bas, haut] = bornes(points, relatif), fin = points.at(-1);
  const x = (i) => 1 + (i / (points.length - 1)) * (l - 6), y = (q) => h - 3 - (haut > bas ? (q - bas) / (haut - bas) : 0) * (h - 6);
  const d = escalier(points, x, y), fixe = points.every((p) => p.q === fin.q);
  b.classList.toggle("fixe", fixe);
  b.innerHTML = `<svg viewBox="0 0 ${l} ${h}" width="${l}" height="${h}" aria-hidden="true"><path class="ev-aire" d="${d}V${h - 2}H${x(0)}Z"/><path class="ev-trait" d="${d}"/><circle cx="${x(points.length - 1)}" cy="${y(fin.q)}" r="2"/></svg>`;
  const u = unite || b.dataset.unite;
  b.title = `${b.dataset.titre}\nSur ${libelleDuree()} : ${fixe ? (relatif ? "inchangé" : "stock inchangé") : `de ${quantiteEvolution(points[0].q, u)} à ${quantiteEvolution(fin.q, u)}`}\nCliquer pour agrandir`;
}

let attenteEvolution = [];
const vueEvolution = new IntersectionObserver((vus) => {
  for (const v of vus) {
    if (!v.isIntersecting) continue;
    vueEvolution.unobserve(v.target);
    if (!attenteEvolution.length) setTimeout(remplirMinigraphes, 30);
    attenteEvolution.push(v.target);
  }
}, { rootMargin: "120px" });

async function remplirMinigraphes() {
  const lot = attenteEvolution.filter((b) => b.isConnected), jours = dureeEvolution();
  attenteEvolution = [];
  for (let i = 0; i < lot.length; i += 200) {
    const partie = lot.slice(i, i + 200);
    let r;
    try { r = await chargerEvolutions(partie.map((b) => JSON.parse(b.dataset.serie)), jours); } catch { continue; }  // sans courbe, le chiffre reste lisible
    if (jours !== dureeEvolution()) return;  // durée changée entre-temps : tout est déjà redemandé
    partie.forEach((b, k) => dessinerMinigraphe(b, r[k]));
  }
}

function changerDureeEvolution(jours) {
  prefs.ecrire("evolution", Number(jours));
  for (const s of $$("select.ev-duree")) s.value = jours;
  for (const b of $$(".ev-mini")) { vueEvolution.unobserve(b); vueEvolution.observe(b); }
}

function activerEvolutions() {
  const suivre = () => { for (const b of $$(".ev-mini:not([data-suivi])")) { b.dataset.suivi = ""; vueEvolution.observe(b); } };
  new MutationObserver(suivre).observe(document.body, { childList: true, subtree: true });
  suivre();
  document.addEventListener("change", (ev) => { if (ev.target.matches("select.ev-duree")) changerDureeEvolution(ev.target.value); });
  // Avant la ligne, le lien ou le volet qui contient le minigraphe.
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest && ev.target.closest(".ev-mini");
    if (!b) return;
    ev.preventDefault();
    ev.stopPropagation();
    ouvrirEvolution(JSON.parse(b.dataset.serie), b.dataset.titre, b.dataset.unite);
  }, true);
}

// ------------------------------------------------------------------ Courbe agrandie

function ouvrirEvolution(serie, titre, unite) {
  const f = document.createElement("dialog");
  f.className = "question ev-fenetre";
  f.innerHTML = `<div class="fenetre-tete"><h2>${esc(titre)}</h2><span class="espace"></span><button type="button" class="discret icone fermer" title="Fermer">✕</button></div>
    <div class="ev-barre"><div class="segments">${DUREES_EVOLUTION.map(([j, l]) => `<button type="button" data-jours="${j}">${l}</button>`).join("")}</div>
      <span class="espace"></span>${serie.article_id ? `<a href="#mouvement?article_id=${serie.article_id}&amp;circuit=">Voir l'historique</a>`
        : serie.pump ? `<a href="#mouvement?article_id=${serie.pump.article_id}&amp;type=reception">Voir les réceptions</a>` : ""}</div>
    <div class="ev-bilan"></div><div class="ev-cadre"></div>`;
  document.body.appendChild(f);
  f.addEventListener("close", () => f.remove());
  f.addEventListener("click", (ev) => { if (ev.target === f || ev.target.closest(".fermer, a")) f.close(); });
  const dessiner = async () => {
    const jours = dureeEvolution(), cadre = $(".ev-cadre", f);
    for (const b of $$("[data-jours]", f)) b.classList.toggle("actif", Number(b.dataset.jours) === jours);
    cadre.classList.add("charge");
    try {
      const [r] = await chargerEvolutions([serie], jours);
      if (jours === dureeEvolution()) dessinerEvolution(f, r, r.unite || unite);
    } catch (err) { cadre.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; }
    cadre.classList.remove("charge");
  };
  for (const b of $$("[data-jours]", f)) b.addEventListener("click", () => { changerDureeEvolution(Number(b.dataset.jours)); dessiner(); });
  f.showModal();
  dessiner();
}

/** Graduations rondes du minimum (0 par défaut) au maximum. */
function graduations(maxi, entier, mini = 0) {
  const brut = (maxi - mini) / 4, p = 10 ** Math.floor(Math.log10(brut)), pas = Math.max(entier ? 1 : 0, [1, 2, 5, 10].find((k) => k * p >= brut) * p);
  const debut = Math.floor(mini / pas + 1e-9) * pas, net = (v) => Number(v.toPrecision(10));
  return Array.from({ length: Math.ceil((maxi - debut) / pas - 1e-9) + 1 }, (_, i) => net(debut + i * pas));
}

function dessinerEvolution(f, { points, mini, point, relatif }, unite) {
  const argent = unite === "€" || relatif, dire = (n) => quantiteEvolution(n, unite), n = points.length, jours = n - 1;
  const somme = (k) => points.slice(1).reduce((t, p) => t + p[k], 0), bas = points.reduce((a, p) => (p.q < a.q ? p : a)), haut = points.reduce((a, p) => (p.q > a.q ? p : a));
  const vides = points.filter((p) => p.q <= 0).length, chiffre = (lib, v, plus = "") => `<div><span>${lib}</span><b>${v}</b>${plus ? `<small>${plus}</small>` : ""}</div>`;
  const ecart = relatif && points[0].q ? ` (${points.at(-1).q >= points[0].q ? "+" : ""}${nf.format(+((points.at(-1).q / points[0].q - 1) * 100).toFixed(1))} %)` : "";
  $(".ev-bilan", f).innerHTML = chiffre("Aujourd'hui", dire(points.at(-1).q), `${dire(points[0].q)} au ${dateFr(points[0].jour)}${ecart}`)
    + (argent ? "" : chiffre("Entrées", dire(somme("e"))) + chiffre("Sorties", dire(somme("s")), `${nf.format(+(somme("s") / jours).toFixed(1))} par jour`))
    + chiffre("Plus haut", dire(haut.q), `le ${dateFr(haut.jour)}`) + chiffre("Plus bas", dire(bas.q), vides > 1 && !argent ? `${pluriel(vides, "jour")} sans stock` : `le ${dateFr(bas.jour)}`)
    + (relatif ? `<p class="discret">PUMP de l'établissement propriétaire, recalculé à chaque réception et à chaque cession reçue.</p>`
      : argent ? `<p class="discret">Quantités de chaque date au PUMP qu'avait alors leur propriétaire.</p>` : "");

  const l = 820, h = 250, g = 52, d = 12, t = 10, b = 24;
  const seuils = [[mini, "mini"], [point, "commander à"]].filter(([v]) => v !== null && v !== undefined).map(([v, lib]) => [Number(v), lib]);
  const [plancher, plafond] = bornes(points, relatif);
  const ticks = relatif ? graduations(plafond, false, plancher) : graduations(Math.max(haut.q, ...seuils.map(([v]) => v), 1), !argent);
  const sommet = ticks.at(-1), base = ticks[0];
  const x = (i) => g + (i / (n - 1)) * (l - g - d), y = (q) => h - b - ((q - base) / (sommet - base)) * (h - t - b);
  const trace = escalier(points, x, y), nbDates = Math.min(6, n - 1), long = (Date.parse(points.at(-1).jour) - Date.parse(points[0].jour)) / 864e5 > 200;
  const dateAxe = (j) => new Date(`${j}T12:00`).toLocaleDateString("fr-FR", long ? { month: "short", year: "numeric" } : { day: "numeric", month: "short" });
  const cadre = $(".ev-cadre", f);
  cadre.innerHTML = `<svg viewBox="0 0 ${l} ${h}" tabindex="0" role="img" aria-label="Évolution du stock ; flèches gauche et droite pour lire chaque date">
      ${ticks.map((v) => `<line class="ev-grille" x1="${g}" x2="${l - d}" y1="${y(v)}" y2="${y(v)}"/><text x="${g - 7}" y="${y(v) + 4}" text-anchor="end">${nf.format(v)}</text>`).join("")}
      ${Array.from({ length: nbDates + 1 }, (_, k) => { const i = Math.round((k / nbDates) * (n - 1)); return `<text x="${x(i)}" y="${h - 6}" text-anchor="${k === 0 ? "start" : k === nbDates ? "end" : "middle"}">${dateAxe(points[i].jour)}</text>`; }).join("")}
      <path class="ev-aire" d="${trace}V${y(base)}H${x(0)}Z"/>
      ${seuils.map(([v]) => `<line class="ev-seuil" x1="${g}" x2="${l - d}" y1="${y(v)}" y2="${y(v)}"/>`).join("")}
      <path class="ev-trait" d="${trace}"/>
      ${seuils.map(([v, lib], k) => `<text class="ev-seuil-nom" x="${l - d - 4}" y="${k === 0 && seuils.length > 1 ? y(v) + 13 : y(v) - 4}" text-anchor="end">${lib} ${nf.format(v)}</text>`).join("")}
      <g class="ev-viseur" hidden><line y1="${t}" y2="${h - b}"/><circle r="4.5"/></g></svg><div class="ev-bulle" hidden></div>`;

  const svg = $("svg", cadre), viseur = $(".ev-viseur", cadre), bulle = $(".ev-bulle", cadre);
  let i = n - 1;
  const viser = (k) => {
    i = Math.max(0, Math.min(n - 1, k));
    const p = points[i], echelle = svg.clientWidth / l;
    viseur.removeAttribute("hidden");
    $("line", viseur).setAttribute("x1", x(i)); $("line", viseur).setAttribute("x2", x(i));
    $("circle", viseur).setAttribute("cx", x(i)); $("circle", viseur).setAttribute("cy", y(p.q));
    bulle.hidden = false;
    bulle.innerHTML = `<b>${esc(dire(p.q))}</b><span>${dateFr(p.jour)}</span>${p.e ? `<span>+ ${nf.format(p.e)} entrés</span>` : ""}${p.s ? `<span>− ${nf.format(p.s)} sortis</span>` : ""}`;
    const droite = x(i) > l / 2;
    bulle.style.left = `${x(i) * echelle + (droite ? -10 : 10)}px`;
    bulle.style.transform = droite ? "translateX(-100%)" : "";
  };
  const cacher = () => { viseur.setAttribute("hidden", ""); bulle.hidden = true; };
  svg.addEventListener("pointermove", (ev) => {
    const r = svg.getBoundingClientRect();
    viser(Math.round((((ev.clientX - r.left) / r.width) * l - g) / (l - g - d) * (n - 1)));
  });
  svg.addEventListener("pointerleave", cacher);
  svg.addEventListener("blur", cacher);
  svg.addEventListener("keydown", (ev) => {
    const sens = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
    if (sens) { ev.preventDefault(); viser(bulle.hidden ? i : i + sens); }
  });
}
