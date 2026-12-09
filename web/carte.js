// Carte des référentiels : d'où viennent les codes (référentiels officiels, catalogues des centrales), quels
// référentiels articles s'en servent (combien de leurs produits chaque source reconnaît), et quels établissements
// utilisent chaque référentiel articles. Dessinée à partir de `/api/officiel/carte`.
"use strict";

/** Sources officielles, dans l'ordre de la carte : nom court et ce qu'elles apportent. L'arborescence de la LPP
 *  accompagne la LPP (elle ne désigne aucun produit). */
const SOURCES_OFFICIELLES = [
  ["ref_cip", "CIP", "Présentations des médicaments (boîtes)"],
  ["ref_ucd", "UCD", "Unités communes de dispensation, liste en sus"],
  ["ref_generique", "Génériques", "Répertoire des génériques (équivalences)"],
  ["ref_composition", "Composition", "Substances et dosages (équivalences)"],
  ["ref_cpd", "Délivrance", "Conditions de prescription et de délivrance : listes, stupéfiants, réserve hospitalière"],
  ["ref_disponibilite", "Ruptures", "Ruptures, tensions et arrêts publiés par l'ANSM (produits concernés)"],
  ["ref_avis_has", "Avis HAS", "Service médical rendu (SMR) et son amélioration (ASMR)"],
  ["ref_mitm", "MITM", "Médicaments d'intérêt thérapeutique majeur"],
  ["ref_atc", "ATC", "Classification des médicaments"],
  ["ref_lpp", "LPP", "Liste des produits et prestations, liste en sus"],
  ["ref_eudamed", "EUDAMED", "Dispositifs médicaux européens (IUD)"],
];

const dateCourte = (d) => (d ? new Date(d).toLocaleDateString("fr-FR") : "");

async function pageCarteReferentiels() {
  $("#page").innerHTML = `<div class="tete-liste"><h1>Carte des référentiels</h1>
    <span class="compte">D'où viennent les codes, quels référentiels articles s'en servent, quels établissements les utilisent</span></div>
    <div id="carte"><p class="vide">Chargement…</p></div>`;
  const zone = $("#carte");
  let d;
  try { d = await api("/api/officiel/carte"); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }

  const imports = new Map(d.officiels.map((o) => [o.source, o]));
  const liens = d.liens.map((l) => ({ ...l, de: l.source.startsWith("centrale:") ? `c${l.source.slice(9)}` : l.source, vers: `r${l.referentiel_id}` }));
  const parRef = (id) => liens.filter((l) => l.referentiel_id === id);
  const max = Math.max(1, ...liens.map((l) => l.n));
  const nomSource = (cle) => (cle.startsWith("centrale:")
    ? (d.centrales.find((c) => String(c.id) === cle.slice(9)) || {}).libelle || cle
    : (SOURCES_OFFICIELLES.find(([k]) => k === cle) || [cle, cle])[1]);
  const noeud = (id, lien, contenu, classe = "", style = "") =>
    `<a class="cref-noeud ${classe}" data-noeud="${id}" href="${lien}" style="${style}">${contenu}</a>`;

  // Colonne 1 : les sources.
  const officiel = ([cle, court, role]) => {
    const i = imports.get(cle), arbo = cle === "ref_lpp" && imports.get("ref_lpp_arbo");
    const sert = liens.some((l) => l.source === cle);
    return noeud(cle, "#codes", `<span class="cref-titre"><b>${esc(court)}</b>
        <span class="cref-chiffre" title="${i ? `Importé le ${dateCourte(i.importe_le)}` : ""}">${i ? `${nf.format(i.lignes)} lignes · ${dateCourte(i.importe_le)}` : "non importé"}</span></span>
      <small class="cref-role" title="${esc(i ? `${i.libelle}\n${i.version || ""}` : "")}">${esc(role)}${arbo ? " ; arborescence" : ""}</small>`,
      `${i ? "" : "absent"}${i && !sert ? " inutile" : ""}`);
  };
  const centrale = (c) => noeud(`c${c.id}`, `#source_externe/${c.id}`, `<span class="cref-titre">${codeHtml(c.code)}<b>${esc(c.libelle)}</b></span>
      <small>${c.lignes ? `${nf.format(c.lignes)} produits au catalogue${c.importe_le ? `, importé le ${dateCourte(c.importe_le)}` : ""}` : "catalogue pas encore importé"}</small>`,
    c.actif ? "centrale" : "centrale absent");

  // Colonne 2 : les référentiels articles, avec ce que chaque source y reconnaît.
  const referentiel = (r) => {
    const l = parRef(r.id).sort((a, b) => b.n - a.n);
    return noeud(`r${r.id}`, `#referentiel/${r.id}`, `<span class="cref-titre">${codeHtml(r.code)}<b>${esc(r.libelle)}</b></span>
      <small>${nf.format(r.articles)} article${r.articles > 1 ? "s" : ""}, ${nf.format(r.produits)} produit${r.produits > 1 ? "s" : ""}${r.produits
        ? r.sans_officiel ? ` · <span class="cref-sans" title="Produits sans CIP, UCD, LPP ni code EUDAMED reconnu (normal pour l'économat)">${nf.format(r.sans_officiel)} sans code officiel</span>` : " · tous reconnus" : ""}</small>
      ${l.length ? `<span class="cref-puces">${l.map((x) => `<span class="cref-puce" data-source="${esc(x.de)}" title="${nf.format(x.n)} produit${x.n > 1 ? "s" : ""} reconnu${x.n > 1 ? "s" : ""} par ${esc(nomSource(x.source))}">${esc(nomSource(x.source))} <b>${nf.format(x.n)}</b></span>`).join("")}</span>` : ""}`,
    r.actif ? "" : "absent");
  };

  // Colonne 3 : les établissements, reliés aux référentiels qu'ils utilisent (couleur du type de produit).
  const etablissement = (e) => noeud(`e${e.id}`, `#etablissement/${e.id}`, `<span class="cref-titre">${codeHtml(e.code)}<b>${esc(e.nom)}</b></span>
      <span class="cref-types">${[...new Set(e.utilise.map((u) => u.nature))].map(typeProduitHtml).join("")}</span>`, e.actif ? "" : "absent");
  const usages = d.etablissements.flatMap((e) => e.utilise.map((u) => ({ de: `r${u.referentiel_id}`, vers: `e${e.id}`, nature: u.nature })));

  const officielsHtml = SOURCES_OFFICIELLES.map(officiel).join("");
  zone.innerHTML = `
    <p class="texte-aide">Un trait relie une source au référentiel articles dont elle reconnaît des produits (plus il est épais, plus elle en reconnaît),
      puis le référentiel aux établissements qui l'utilisent, à la couleur du type de produit. Survolez une boîte pour éclairer ses liens ; cliquez pour l'ouvrir.</p>
    <div class="cref-cadre"><div class="cref">
      <svg class="cref-liens" aria-hidden="true"></svg>
      <div class="cref-colonne"><h4>Référentiels officiels</h4>${officielsHtml}
        <h4>Catalogues des centrales</h4>${d.centrales.map(centrale).join("") || `<p class="vide">Aucune centrale : <a href="#source_externe/nouveau">en déclarer une</a>.</p>`}</div>
      <div class="cref-colonne"><h4>Référentiels articles</h4>${d.referentiels.map(referentiel).join("") || `<p class="vide">Aucun référentiel articles.</p>`}</div>
      <div class="cref-colonne"><h4>Établissements</h4>${d.etablissements.map(etablissement).join("")}</div>
    </div></div>
    <details class="cref-maj"><summary>Mettre à jour les référentiels officiels</summary>
      <p>Télécharger les nouvelles versions (BDPM de l'ANSM, nomenclatures UCD et LPP de l'Assurance Maladie, listes en sus et
        référentiels UCD/CIP de l'ATIH, Open Medic pour l'ATC, EUDAMED) dans un dossier, puis <code>python -I outils/import_officiel.py DOSSIER</code>.
        Les catalogues des centrales se chargent par <a href="#import">l'import de catalogues</a>.</p>
      ${d.officiels.length ? `<ul>${d.officiels.map((o) => `<li><b>${esc(o.libelle)}</b> : ${esc(o.version || "")}</li>`).join("")}</ul>` : ""}</details>`;

  const carte = $(".cref", zone);
  const tous = [...liens.map((l) => ({ ...l, genre: "source" })), ...usages.map((u) => ({ ...u, genre: `usage type-${couleurNature(u.nature) || "neutre"}` }))];
  const tracer = () => {
    if (!carte.isConnected) { window.removeEventListener("resize", tracer); return; }
    const base = carte.getBoundingClientRect();
    const svg = $(".cref-liens", carte);
    svg.setAttribute("width", carte.scrollWidth);
    svg.setAttribute("height", carte.scrollHeight);
    svg.innerHTML = tous.map((l) => {
      const ea = $(`[data-noeud="${l.de}"]`, carte), eb = $(`[data-noeud="${l.vers}"]`, carte);
      if (!ea || !eb) return "";
      const ra = ea.getBoundingClientRect(), rb = eb.getBoundingClientRect();
      const x1 = ra.right - base.left, y1 = ra.top + ra.height / 2 - base.top;
      const x2 = rb.left - base.left, y2 = rb.top + rb.height / 2 - base.top;
      const mx = (x1 + x2) / 2;
      const epaisseur = l.n ? 1.2 + 4 * Math.sqrt(l.n / max) : 1.6;
      return `<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" class="${l.genre}" style="stroke-width: ${epaisseur.toFixed(1)}px"
        data-de="${esc(l.de)}" data-vers="${esc(l.vers)}"/>`;
    }).join("");
  };
  tracer();
  window.addEventListener("resize", tracer);
  // Survol : les liens de la boîte s'éclairent, les autres s'effacent ; une source éclaire aussi ses chiffres.
  carte.addEventListener("mouseover", (ev) => {
    const n = ev.target.closest("[data-noeud]");
    const id = n && n.dataset.noeud;
    carte.classList.toggle("survol", !!n);
    for (const x of $$("path[data-de]", carte)) x.classList.toggle("eclaire", !!n && (x.dataset.de === id || x.dataset.vers === id));
    for (const x of $$(".cref-noeud", carte)) {
      const voisin = !!n && tous.some((l) => (l.de === id && l.vers === x.dataset.noeud) || (l.vers === id && l.de === x.dataset.noeud));
      x.classList.toggle("voisin", voisin || x === n);
    }
    for (const x of $$(".cref-puce", carte)) x.classList.toggle("eclaire", !!n && x.dataset.source === id);
  });
  carte.addEventListener("mouseleave", () => {
    carte.classList.remove("survol");
    for (const x of $$(".eclaire, .voisin", carte)) x.classList.remove("eclaire", "voisin");
  });
}
