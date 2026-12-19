// Le filtre de dates, commun à toutes les pages : un bouton « ‹ Décembre 2026 › », ses flèches (période d'avant, d'après), ses
// raccourcis et son calendrier. Une période s'écrit :
// - par un code relatif (« mois », « 7j »…), gardé tel quel dans l'adresse : un lien enregistré suit le temps qui passe ;
// - ou par ses bornes, comme dans la case d'une colonne (« >=2026-12-01 <2027-01-01 ») ; vide : toutes les dates.
// Sur une liste, c'est le filtre de la colonne elle-même (« :le ») : le bouton et la case de l'en-tête disent la même chose.
"use strict";

/** Dates que règle le bouton d'une liste, la première d'office ; « > » : une date à venir (péremption, livraison). */
const DATES_LISTES = {
  mouvement: ["le"], reception: ["le"], bon: ["le"], commande: ["cree_le", ">livraison_prevue"], commande_ligne: [">livraison_prevue"], prix_modifie: ["le"],
  stock: [">peremption"], lot: [">peremption", "cree_le"],
};

const CALENDAIRES = { jour: "Aujourd'hui", hier: "Hier", demain: "Demain", semaine: "Cette semaine", mois: "Ce mois-ci", trimestre: "Ce trimestre", annee: "Cette année" };
const GLISSANTES = { "7j": "7 derniers jours", "30j": "30 derniers jours", "3m": "3 derniers mois", "12m": "12 derniers mois" };
const GLISSANTES_A_VENIR = { "7j_a_venir": "7 prochains jours", "30j_a_venir": "30 prochains jours", "3m_a_venir": "3 prochains mois", "12m_a_venir": "12 prochains mois" };

// ------------------------------------------------------------------ Calcul

const decalerJours = (iso, n) => { const [a, m, j] = iso.split("-").map(Number); return jourUtc(a, m, j + n); };

/** Même jour `n` mois plus loin ; le dernier du mois s'il n'existe pas (31 mars − 1 mois = 28 février). */
function decalerMois(iso, n) {
  const [a, m, j] = iso.split("-").map(Number);
  return jourUtc(a, m + n, Math.min(j, Number(jourUtc(a, m + n + 1, 0).slice(8))));
}

/** « Aujourd'hui » d'une date : les péremptions se jugent à la date de référence. */
const jourDePeriode = (col = "") => (/peremption$/.test(col) ? dateReference() : aujourdhuiIso());

/** Bornes d'un code : [premier jour, lendemain du dernier], "" : sans borne ; null : ce n'est pas un code. */
function bornesCode(code, jour) {
  const [a, m] = jour.split("-").map(Number), lundi = decalerJours(jour, -((new Date(jour).getUTCDay() + 6) % 7)), t = m - ((m - 1) % 3), demain = decalerJours(jour, 1);
  switch (code) {
    case "jour": return [jour, demain];
    case "hier": return [decalerJours(jour, -1), jour];
    case "demain": return [demain, decalerJours(jour, 2)];
    case "semaine": return [lundi, decalerJours(lundi, 7)];
    case "mois": return [jourUtc(a, m, 1), jourUtc(a, m + 1, 1)];
    case "trimestre": return [jourUtc(a, t, 1), jourUtc(a, t + 3, 1)];
    case "annee": return [jourUtc(a, 1, 1), jourUtc(a + 1, 1, 1)];
    case "depasse": return ["", jour];
    case "proche": return [jour, limitePeremption()];
  }
  const [, n, unite, avenir] = String(code).match(/^(\d+)([jm])(_a_venir)?$/) || [];
  if (!n) return null;
  if (avenir) return [jour, unite === "j" ? decalerJours(jour, Number(n)) : decalerJours(decalerMois(jour, Number(n)), 1)];
  return [unite === "j" ? decalerJours(demain, -n) : decalerMois(demain, -n), demain];
}

const ecrireBornes = ([du, avant]) => [du && `>=${du}`, avant && `<${avant}`].filter(Boolean).join(" ");

/** Période → bornes du serveur ; ce qui n'est pas un code (bornes, « vide ») passe tel quel. */
function resoudrePeriode(v, jour) {
  const b = v && bornesCode(v, jour);
  return b ? ecrireBornes(b) : v || "";
}

/** Période → [premier jour, lendemain du dernier] ; null : toutes les dates, « vide », « rempli ». */
function lireBornesPeriode(v, jour) {
  const t = resoudrePeriode(v, jour), du = (t.match(/>=(\S+)/) || [])[1] || "", avant = (t.match(/<(\S+)/) || [])[1] || "";
  return du || avant ? [du, avant] : null;
}

/** Premier et dernier jour, pour les pages qui lisent « du… au… ». */
function joursPeriode(v, jour = aujourdhuiIso()) {
  const [du, avant] = lireBornesPeriode(v, jour) || ["", ""];
  return { du, au: avant && decalerJours(avant, -1) };
}

/** Période dans un nom de fichier : « 2026-12 » pour un mois entier, « 2026-12-01_2026-12-15 », « toutes-dates ». */
function nomPeriode(v) {
  const { du, au } = joursPeriode(v);
  if (!du && !au) return "toutes-dates";
  return du && du.endsWith("-01") && decalerJours(au || du, 1) === decalerMois(du, 1) ? du.slice(0, 7) : [du, au].filter(Boolean).join("_");
}

/** Période d'avant (`n` = -1) ou d'après (1), de même durée, sans trou ni recouvrement ; null s'il n'y en a pas. Une suite
 *  de mois entiers avance par mois. Arrivé sur une période du calendrier en cours, son code revient. */
function decalerPeriode(v, n, jour, avenir = false) {
  const b = lireBornesPeriode(v, jour);
  if (!b || !b[0] || !b[1]) return null;
  const [du, avant] = b, [a1, m1, j1] = du.split("-").map(Number), [a2, m2, j2] = avant.split("-").map(Number);
  const mois = j1 === j2 && j1 <= 28 ? (a2 - a1) * 12 + m2 - m1 : 0, duree = Math.round((Date.parse(avant) - Date.parse(du)) / 864e5);
  const r = mois ? [decalerMois(du, n * mois), decalerMois(avant, n * mois)] : [decalerJours(du, n * duree), decalerJours(avant, n * duree)];
  if (n > 0 && !avenir && r[0] > jour) return null;  // rien ne s'est encore passé
  const bornes = ecrireBornes(r), codes = [...Object.keys(CALENDAIRES), ...Object.keys(avenir ? GLISSANTES_A_VENIR : GLISSANTES)];
  return codes.find((c) => resoudrePeriode(c, jour) === bornes) || bornes;
}

// ------------------------------------------------------------------ Libellés

/** Nom d'un raccourci ; ce qui est passé ou proche se dit selon la date. */
function nomCode(code, col = "") {
  const peremption = /peremption$/.test(col);
  if (code === "depasse") return peremption ? "Périmés" : "Date passée";
  if (code === "proche") return `Bientôt périmés (${moisAlerte()} mois)`;
  return CALENDAIRES[code] || GLISSANTES[code] || GLISSANTES_A_VENIR[code];
}

/** « Décembre 2026 », « 4e trimestre 2026 », « 14 – 20 déc. 2026 », « 7 derniers jours », « Toutes les dates ». */
function libellePeriode(v, jour, col = "") {
  if (!v) return "Toutes les dates";
  if (v === "vide") return "Sans date";
  if (v === "rempli") return "Avec une date";
  if (["jour", "hier", "demain", "depasse", "proche"].includes(v) || GLISSANTES[v] || GLISSANTES_A_VENIR[v]) return nomCode(v, col);
  const b = lireBornesPeriode(v, jour);
  if (!b) return v;
  const dire = (iso, o) => new Date(iso).toLocaleDateString("fr-FR", { timeZone: "UTC", ...o }), court = { day: "numeric", month: "short", year: "numeric" };
  const [du, avant] = b, au = avant && decalerJours(avant, -1);
  if (!avant) return `Depuis le ${dire(du, court)}`;
  if (!du) return `Jusqu'au ${dire(au, court)}`;
  if (du === au) return dire(du, { weekday: "short", ...court });
  if (du.endsWith("-01") && avant.endsWith("-01")) {
    const [a, m] = du.split("-").map(Number);
    if (avant === jourUtc(a, m + 1, 1)) { const t = dire(du, { month: "long", year: "numeric" }); return t[0].toUpperCase() + t.slice(1); }
    if (m % 3 === 1 && avant === jourUtc(a, m + 3, 1)) return `${(m + 2) / 3}${m === 1 ? "er" : "e"} trimestre ${a}`;
    if (m === 1 && avant === jourUtc(a + 1, 1, 1)) return String(a);
  }
  const debut = du.slice(0, 7) === au.slice(0, 7) ? { day: "numeric" } : du.slice(0, 4) === au.slice(0, 4) ? { day: "numeric", month: "short" } : court;
  return `${dire(du, debut)} – ${dire(au, court)}`;
}

// ------------------------------------------------------------------ Bouton

/** Dates d'une liste : [{ col, avenir, libelle }]. */
const datesListe = (e) => (DATES_LISTES[e.nom] || []).map((n) => ({ col: n.replace(">", ""), avenir: n[0] === ">" }))
  .map((d) => ({ ...d, champ: champDe(e, d.col) })).filter((d) => d.champ).map((d) => ({ ...d, libelle: d.champ.libelle }));

/** Date que montre le bouton d'une liste : celle qui filtre, sinon celle choisie, sinon la première (commandes à livrer : la livraison). */
function dateListe(e, m) {
  const dates = datesListe(e);
  return dates.find((d) => m.filtres[`:${d.col}`]) || dates.find((d) => d.col === (m.date || (m.filtres._attendue ? "livraison_prevue" : ""))) || dates[0];
}

/** Dessine le bouton dans `zone` et le branche.
 *  `o.lire()` : { valeur, col, avenir } de l'instant ; `o.choisir(valeur, col)` : une période est choisie ;
 *  `o.dates` : plusieurs dates au choix ; `o.tout` (faux : une période est obligatoire) ; `o.vide` : « vide » se comprend (listes).
 *  Rend { accorder } : à appeler quand la période change ailleurs. */
function activerPeriode(zone, o) {
  zone.classList.add("periode");
  zone.setAttribute("role", "group");
  zone.setAttribute("aria-label", "Période");
  zone.innerHTML = `<button type="button" class="pr-fleche" data-pas="-1" aria-label="Période précédente" title="Période précédente">‹</button><button type="button" class="pr-nom" aria-haspopup="dialog" aria-expanded="false"></button><button type="button" class="pr-fleche" data-pas="1" aria-label="Période suivante" title="Période suivante">›</button>
    <div class="pr-boite" role="dialog" aria-label="Choisir une période" hidden></div>`;
  const nom = $(".pr-nom", zone), boite = $(".pr-boite", zone);
  let mois = "", ancre = "";  // mois affiché au calendrier ; premier jour cliqué, en attendant le second
  const ici = () => { const x = o.lire(); return { ...x, jour: jourDePeriode(x.col) }; };
  const deplacer = (n) => { const x = ici(); return decalerPeriode(x.valeur, n, x.jour, x.avenir); };

  const accorder = () => {
    const { valeur, col, jour } = ici(), date = (o.dates || []).find((d) => d.col === col && (d.avenir || o.dates.length > 1));
    const texte = libellePeriode(valeur, jour, col);
    nom.innerHTML = `${date ? `<span>${esc(date.libelle)} :</span> ` : ""}${esc(texte)}`;
    const b = lireBornesPeriode(valeur, jour), dire = (iso) => iso.split("-").reverse().join("/");
    nom.title = !b ? "Choisir une période" : b[0] && b[1] ? (decalerJours(b[0], 1) === b[1] ? dire(b[0]) : `Du ${dire(b[0])} au ${dire(decalerJours(b[1], -1))}`) : texte;
    zone.classList.toggle("pose", !!valeur);
    for (const f of $$(".pr-fleche", zone)) f.disabled = deplacer(Number(f.dataset.pas)) === null;
    if (!boite.hidden) dessiner();
  };
  const dehors = (ev) => { if (!zone.contains(ev.target)) fermer(); };
  const fermer = () => {
    boite.hidden = true;
    ancre = "";
    nom.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", dehors, true);
  };
  const choisir = (valeur, col = ici().col) => { o.choisir(valeur, col); accorder(); };
  const choisirEtFermer = (valeur) => { fermer(); choisir(valeur); if (nom.isConnected) nom.focus(); };

  const calendrierHtml = () => {
    const { valeur, jour, avenir } = ici(), [a, m] = mois.split("-").map(Number), b = lireBornesPeriode(valeur, jour);
    const lundi = decalerJours(mois, -((new Date(mois).getUTCDay() + 6) % 7)), titre = new Date(mois).toLocaleDateString("fr-FR", { timeZone: "UTC", month: "long", year: "numeric" });
    const jours = Array.from({ length: 42 }, (_, i) => decalerJours(lundi, i)).map((d) => {
      const pris = b && (!b[0] || d >= b[0]) && (!b[1] || d < b[1]);
      const classes = [d.slice(0, 7) !== mois.slice(0, 7) && "autre", d === jour && "jour", pris && "pris", d === ancre && "ancre"].filter(Boolean).join(" ");
      return `<button type="button" tabindex="-1" data-jour="${d}" class="${classes}"${!avenir && d > jour ? " disabled" : ""}${d === jour ? ` aria-current="date"` : ""}>${Number(d.slice(8))}</button>`;
    }).join("");
    const trop = (x) => (!avenir && x > jour ? " disabled" : "");
    return `<div class="pr-mois"><button type="button" data-mois="-12" aria-label="Un an avant" title="Un an avant">«</button><button type="button" data-mois="-1" aria-label="Mois précédent" title="Mois précédent">‹</button>
        <button type="button" class="pr-titre" data-valeur=">=${mois} <${jourUtc(a, m + 1, 1)}" title="Prendre tout le mois">${esc(titre)}</button>
        <button type="button" data-mois="1" aria-label="Mois suivant" title="Mois suivant"${trop(jourUtc(a, m + 1, 1))}>›</button><button type="button" data-mois="12" aria-label="Un an après" title="Un an après"${trop(jourUtc(a + 1, m, 1))}>»</button></div>
      <div class="pr-jours">${["L", "M", "M", "J", "V", "S", "D"].map((x) => `<i>${x}</i>`).join("")}${jours}</div>
      <div class="pr-pied"><button type="button" class="petit" data-valeur="jour">Aujourd'hui</button><span>${ancre ? "Cliquez le dernier jour de la période" : "Un jour, puis un second pour une période"}</span></div>`;
  };
  const dessiner = () => {
    const { valeur, col, jour, avenir } = ici(), peremption = /peremption$/.test(col);
    const bouton = (code) => `<button type="button" data-valeur="${code}"${(valeur || "") === code ? ` class="pose" aria-current="true"` : ""}>${esc(code ? nomCode(code, col) : "Toutes les dates")}</button>`;
    const groupe = (titre, codes) => `<div class="pr-groupe"><h4>${titre}</h4>${codes.map(bouton).join("")}</div>`;
    const calendaires = Object.keys(CALENDAIRES).filter((c) => c !== (avenir ? "hier" : "demain"));
    const saisie = $("input", boite) === document.activeElement;
    boite.innerHTML = `${(o.dates || []).length > 1 ? `<div class="pr-dates segments">${o.dates.map((d) => `<button type="button" data-col="${esc(d.col)}" class="${d.col === col ? "actif" : ""}">${esc(d.libelle)}</button>`).join("")}</div>` : ""}
      <div class="pr-corps">${groupe("Calendaire", calendaires)}
        <div>${groupe("Glissant", Object.keys(avenir ? GLISSANTES_A_VENIR : GLISSANTES))}
          ${avenir || o.tout !== false ? groupe("Et aussi", [...(avenir ? ["depasse"] : []), ...(peremption ? ["proche"] : []), ...(o.tout !== false ? [""] : [])]) : ""}</div>
        <div class="pr-calendrier">${calendrierHtml()}
          <input type="text" autocomplete="off" spellcheck="false" aria-label="Période tapée" placeholder="12/2026 · 01/12..15/12" title="${esc(AIDE_BORNES.date)}" value="${esc(texteBornes({ genre: "date" }, resoudrePeriode(valeur, jour)))}"></div></div>`;
    if (saisie) $("input", boite).focus();
  };
  const ouvrir = () => {
    const { valeur, jour, avenir } = ici(), b = lireBornesPeriode(valeur, jour) || [jour, ""];
    const dernier = b[1] ? decalerJours(b[1], -1) : jour, vu = avenir ? b[0] || jour : dernier > jour ? jour : dernier;
    mois = `${vu.slice(0, 7)}-01`;
    dessiner();
    boite.hidden = false;
    boite.style.left = "0";
    const trop = boite.getBoundingClientRect().right - document.documentElement.clientWidth + 12;
    if (trop > 0) boite.style.left = `${-trop}px`;
    nom.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", dehors, true);
  };

  nom.addEventListener("click", () => (boite.hidden ? ouvrir() : fermer()));
  for (const f of $$(".pr-fleche", zone)) f.addEventListener("click", () => { const v = deplacer(Number(f.dataset.pas)); if (v !== null) { fermer(); choisir(v); } });
  boite.addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    const d = b.dataset;
    if (d.valeur !== undefined) choisirEtFermer(d.valeur);
    else if (d.mois) { mois = decalerMois(mois, Number(d.mois)); dessiner(); }
    else if (d.col) { ancre = ""; if (d.col !== ici().col) choisir("", d.col); }
    else if (d.jour && ancre) {
      const [x, y] = [ancre, d.jour].sort();
      choisirEtFermer(ecrireBornes([x, decalerJours(y, 1)]));
    } else if (d.jour) { ancre = d.jour; choisir(ecrireBornes([d.jour, decalerJours(d.jour, 1)])); }
  });
  const taper = (champ) => {
    const v = lireBornes({ genre: "date" }, champ.value), refus = v === null || (!o.vide && /^(vide|rempli)$/.test(v)) || (!v && o.tout === false);
    champ.classList.toggle("refus", refus);
    if (!refus) choisirEtFermer(v);
  };
  boite.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.matches("input")) { ev.preventDefault(); taper(ev.target); } });
  // La page ne prend pas cette frappe pour un changement de ses propres champs.
  for (const type of ["input", "change"]) boite.addEventListener(type, (ev) => ev.stopPropagation());
  zone.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || boite.hidden) return;
    ev.preventDefault();
    ev.stopPropagation();
    fermer();
    nom.focus();
  });
  accorder();
  return { accorder };
}

/** Bouton d'une page outil : la période est dans ses réglages (`r.periode`), `dessiner` relit la page. */
const periodePage = (zone, r, dessiner, o = {}) => activerPeriode(zone, { ...o, lire: () => ({ valeur: r.periode, col: "", avenir: false }), choisir: (v) => { r.periode = v; dessiner(); } });
