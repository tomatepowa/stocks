// Plan de la structure : comment les choses s'emboîtent, dessiné à partir des fiches.
// Quatre vues : les notions, le groupe (par PUI ou par entité juridique), un établissement
// (soins et magasins), le circuit d'approvisionnement d'une PUI (du fournisseur aux UF).
"use strict";

const VUES_PLAN = [["notions", "Les notions"], ["groupe", "Le groupe"], ["etablissement", "Un établissement"], ["circuit", "Circuit d'une PUI"]];

const REGLAGES_PLAN = { vue: "notions", par: "pui", etab: "", pui: "" };
const noterPlan = () => noterReglages("plan", etat.plan, REGLAGES_PLAN);

async function pagePlan() {
  const p = lireReglages("plan", (etat.plan ??= { ...REGLAGES_PLAN }), REGLAGES_PLAN);
  if (!VUES_PLAN.some(([k]) => k === p.vue)) p.vue = "notions";
  noterPlan();
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Plan de la structure</h1>
      <nav class="plan-vues">${VUES_PLAN.map(([k, l]) => `<button type="button" data-vue="${k}" class="${p.vue === k ? "actif" : ""}">${esc(l)}</button>`).join("")}</nav></div>
    <div id="plan"></div>`;
  for (const b of $$(".plan-vues button")) {
    b.addEventListener("click", () => { p.vue = b.dataset.vue; noterPlan(); pagePlan(); });
  }
  const vue = { notions: planNotions, groupe: planGroupe, etablissement: planEtablissement, circuit: planCircuit }[p.vue];
  try { await vue($("#plan")); } catch (err) { $("#plan").innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; }
}

// ------------------------------------------------------------------ Outils de dessin

const fichier = (nom) => etat.entites[nom] || { nom, libelle: nom };

/** Boîte d'une notion ou d'une fiche, à la teinte de son fichier ; `dedans` s'emboîte à l'intérieur. */
function boite(nom, titre, { lien = `#${nom}`, sous = "", dedans = "", classe = "", puces = "" } = {}) {
  return `<div class="plan-boite ${classe}" style="--teinte: ${teinte(fichier(nom))}">
    <div class="plan-titre">${pastille(fichier(nom))}<a href="${lien}">${titre}</a>${puces}</div>
    ${sous ? `<div class="plan-sous">${sous}</div>` : ""}
    ${dedans ? `<div class="plan-dedans">${dedans}</div>` : ""}</div>`;
}

const puce = (texte, classe = "") => `<span class="plan-puce ${classe}">${texte}</span>`;
const nomEtab = (e) => esc(e.nom_usuel || e.raison_sociale);
const choixLibelle = (entite, col, v) => {
  const c = etat.entites[entite].champs.find((x) => x.col === col);
  return ((c && c.extra.find(([k]) => k === v)) || [v, v])[1];
};
const grouper = (liste, cle) => liste.reduce((m, x) => m.set(x[cle], [...(m.get(x[cle]) || []), x]), new Map());

// ------------------------------------------------------------------ Les notions

function planNotions(zone) {
  const fleche = (texte) => `<div class="plan-relation">${texte}</div>`;
  zone.innerHTML = `
    <p class="texte-aide">Chaque boîte est un fichier (cliquez pour l'ouvrir) ; une boîte dans une autre lui appartient.
      Les flèches disent les liens qui traversent les boîtes.</p>
    <div class="plan-notions">
      <div class="plan-colonne-notion">
        <h3>Juridique et organisation</h3>
        ${boite("entite_juridique", "Entité juridique", { sous: "La société : comptabilité, facturation des cessions.", dedans:
          boite("etablissement", "Établissement", { sous: "Site géographique (FINESS) : clinique, SMR, HAD.", dedans:
            boite("pole", "Pôle", { sous: "Facultatif : regroupe des services.", dedans:
              boite("service", "Service", { sous: "Soins, médico-technique, logistique…", dedans:
                boite("uf", "Unité fonctionnelle", { sous: "Maille des consommations et de l'activité." }) }) })
            + boite("magasin", "Magasin", { sous: "Lieu de stock de l'établissement.", dedans:
                boite("emplacement", "Emplacement", { sous: "Case de rangement (facultatif) ; spécial : frigo, congélateur, coffre des stupéfiants, réserve des DMI." }) })
            + boite("etablissement_referentiel", "Référentiels utilisés", { sous: "Un catalogue par nature d'article." }) }) })}
      </div>
      <div class="plan-colonne-notion">
        <h3>Pharmacie</h3>
        ${boite("pui", "PUI", { sous: "Pharmacie à usage intérieur : un pharmacien gérant, un siège, un niveau de contrôle des stupéfiants." })}
        ${fleche("dessert un ou plusieurs <b>établissements</b> (PUI propre ou centrale)")}
        ${fleche("est responsable de leurs <b>magasins de pharmacie</b> et <b>armoires de service</b>")}
        ${boite("magasin", "Rôles des magasins", { sous: "Le rôle (réserve, dépôt, armoire, économat…) dit le type.", dedans:
          `<div class="plan-ligne">${boite("magasin", "PUI", { sous: "réserve, dépôt ; frigo et coffre en emplacements", classe: "mini" })}
            ${boite("magasin", "Armoire de service", { sous: "dessert une UF", classe: "mini" })}
            ${boite("magasin", "Économat", { sous: "hors PUI", classe: "mini" })}</div>` })}
        ${fleche("un magasin est <b>approvisionné par</b> un autre (même PUI, ou l'économat du site)")}
        ${boite("dotation", "Dotation de service", { sous: "Service dont le stock n'est pas suivi : ce que son armoire contient." })}
        ${boite("magasin_partage", "Magasin partagé", { sous: "Un autre établissement y garde son propre stock." })}
      </div>
      <div class="plan-colonne-notion">
        <h3>Articles et stock</h3>
        ${boite("referentiel", "Référentiel", { sous: "Catalogue partagé ou propre à un site.", dedans:
          boite("famille", "Famille", { sous: "Classement, compte comptable." })
          + boite("article", "Article", { sous: "La fiche produit.", dedans:
            boite("article_site", "Article-site", { sous: "Livret, code et libellé locaux.", classe: "mini" })
            + boite("article_magasin", "Seuils de stock", { sous: "Mini, maxi et point de commande par magasin.", classe: "mini" })
            + boite("article_fournisseur", "Prix fournisseur", { classe: "mini" })
            + boite("lot", "Lot", { sous: "Une péremption par lot.", classe: "mini" }) }) })}
        ${boite("mouvement", "Mouvement", { sous: "Seul moyen de faire bouger le stock ; ne se modifie pas." })}
        ${fleche("crée ou consomme du")}
        ${boite("stock", "Stock", { sous: "article × magasin × <b>propriétaire</b> × lot × péremption", dedans:
          boite("valorisation", "PUMP", { sous: "Prix moyen par propriétaire.", classe: "mini" }) })}
      </div>
    </div>`;
}

// ------------------------------------------------------------------ Le groupe

async function planGroupe(zone) {
  const p = etat.plan;
  const [etabs, ejs, puis, refsEtab, refs, services, ufs, magasins] = await Promise.all(
    ["etablissement", "entite_juridique", "pui", "etablissement_referentiel", "referentiel", "service", "uf", "magasin"]
      .map((n) => api(`/api/e/${n}?limit=5000`)));
  const compte = (liste, e) => liste.filter((x) => x.etablissement_id === e.id).length;
  const ref = new Map(refs.map((r) => [r.id, r]));
  const siege = new Set(puis.map((x) => x.etablissement_siege_id));
  const ejDe = new Map(ejs.map((j) => [j.id, j]));
  const puiDe = new Map(puis.map((x) => [x.id, x]));
  const NATURE = Object.fromEntries((etat.natures || []).map((n) => [n.code, n.sigle || n.libelle]));
  const carte = (e) => {
    const r = refsEtab.filter((x) => x.etablissement_id === e.id)
      .map((x) => puce(`${NATURE[x.nature]} ${esc((ref.get(x.referentiel_id) || {}).abrege || "")}`, "ref")).join("");
    const tag = p.par === "pui"
      ? puce(esc((ejDe.get(e.entite_juridique_id) || {}).raison_sociale || ""), "ej")
      : puce(e.pui_id ? esc(puiDe.get(e.pui_id).code) : "sans PUI", "pui");
    return boite("etablissement", `${codeHtml(e.code)} ${nomEtab(e)}`, {
      lien: `#etablissement/${e.id}`, classe: "carte-etab",
      puces: siege.has(e.id) ? puce("siège de la PUI", "siege") : "",
      sous: `${tag}<div class="plan-chiffres"><span><b>${compte(services, e)}</b> service${compte(services, e) > 1 ? "s" : ""}</span><span><b>${compte(ufs, e)}</b> UF</span>
        <span><b>${compte(magasins, e)}</b> magasin${compte(magasins, e) > 1 ? "s" : ""}</span></div><div class="plan-refs">${r}</div>`,
    });
  };
  let html = `<div class="ligne-champs"><span class="texte-aide">Regrouper les établissements par</span>
    <div class="segments"><button type="button" data-par="pui" class="${p.par === "pui" ? "actif" : ""}">PUI qui les dessert</button>
      <button type="button" data-par="ej" class="${p.par === "ej" ? "actif" : ""}">Entité juridique</button></div></div>`;
  if (p.par === "pui") {
    for (const x of puis) {
      const servis = etabs.filter((e) => e.pui_id === x.id);
      html += boite("pui", `${codeHtml(x.code)} ${esc(x.libelle)}`, {
        lien: `#pui/${x.id}`, classe: "cadre-groupe",
        puces: puce(esc(choixLibelle("pui", "cadre", x.cadre))) + puce(`contrôle ${esc(x.controle_stupefiants)}`, x.controle_stupefiants === "souple" ? "alerte" : "")
          + (servis.length > 1 ? puce(`centrale · ${servis.length} établissements`, "fort") : ""),
        sous: x.pharmacien_gerant ? `Pharmacien gérant : ${esc(x.pharmacien_gerant)}` : "",
        dedans: `<div class="plan-grille">${servis.map(carte).join("") || `<p class="vide">Aucun établissement desservi.</p>`}</div>`,
      });
    }
    const sans = etabs.filter((e) => !e.pui_id);
    if (sans.length) html += `<div class="cadre-groupe sans"><h3>Sans PUI</h3><div class="plan-grille">${sans.map(carte).join("")}</div></div>`;
  } else {
    for (const j of ejs) {
      const siens = etabs.filter((e) => e.entite_juridique_id === j.id);
      html += boite("entite_juridique", `${codeHtml(j.code)} ${esc(j.raison_sociale)}`, {
        lien: `#entite_juridique/${j.id}`, classe: "cadre-groupe",
        sous: [j.siren ? `SIREN ${esc(j.siren)}` : "", j.finess_ej ? `FINESS EJ ${esc(j.finess_ej)}` : ""].filter(Boolean).join(" · "),
        dedans: `<div class="plan-grille">${siens.map(carte).join("") || `<p class="vide">Aucun établissement.</p>`}</div>`,
      });
    }
  }
  zone.innerHTML = html;
  for (const b of $$("[data-par]", zone)) b.addEventListener("click", () => { p.par = b.dataset.par; noterPlan(); planGroupe(zone); });
}

// ------------------------------------------------------------------ Un établissement

async function planEtablissement(zone) {
  const p = etat.plan;
  const etabs = await api("/api/e/etablissement?limit=500");
  if (!etabs.length) { zone.innerHTML = `<p class="vide">Aucun établissement.</p>`; return; }
  const e = etabs.find((x) => String(x.id) === String(p.etab)) || etabs[0];
  p.etab = e.id;
  const [poles, services, ufs, magasins, emplacements, partages] = await Promise.all([
    api(`/api/e/pole?etablissement_id=${e.id}&limit=2000`), api(`/api/e/service?etablissement_id=${e.id}&limit=2000`),
    api(`/api/e/uf?etablissement_id=${e.id}&limit=2000`), api(`/api/e/magasin?etablissement_id=${e.id}&limit=2000`),
    api(`/api/e/emplacement?etablissement_id=${e.id}&limit=5000`), api(`/api/e/magasin_partage?limit=2000`)]);
  // Magasins d'autres sites qui gardent du stock pour celui-ci : ceux de sa PUI (centrale) et les partagés.
  const ailleurs = e.pui_id ? (await api(`/api/e/magasin?pui_id=${e.pui_id}&type=pui&limit=2000`)).filter((m) => m.etablissement_id !== e.id) : [];

  const ufBoite = (u) => `<a class="plan-uf" href="#uf/${u.id}" title="${esc(u.libelle)}">${codeHtml(u.code)} ${esc(u.libelle)}
    <span class="plan-activite">${esc(u.activite)}</span></a>`;
  const serviceBoite = (s) => boite("service", `${codeHtml(s.code)} ${esc(s.libelle)}`, {
    lien: `#service/${s.id}`, classe: "mini", puces: puce(esc(choixLibelle("service", "type", s.type))),
    dedans: `<div class="plan-ufs">${ufs.filter((u) => u.service_id === s.id).map(ufBoite).join("") || `<span class="vide">aucune UF</span>`}</div>` });
  const sansPole = services.filter((s) => !s.pole_id);
  const soins = poles.map((po) => boite("pole", `${codeHtml(po.code)} ${esc(po.libelle)}`, {
    lien: `#pole/${po.id}`, dedans: `<div class="plan-grille etroite">${services.filter((s) => s.pole_id === po.id).map(serviceBoite).join("")}</div>` })).join("")
    + (sansPole.length ? `<div class="plan-grille etroite">${sansPole.map(serviceBoite).join("")}</div>` : "");

  const emplDe = grouper(emplacements, "magasin_id");
  const magBoite = (m) => {
    const emps = emplDe.get(m.id) || [];
    const partage = partages.filter((x) => x.magasin_id === m.id);
    return boite("magasin", `${codeHtml(m.code)} ${esc(m.libelle)}`, {
      lien: `#magasin/${m.id}`, classe: `mini type-${m.type}`,
      puces: (m.role ? puce(esc(choixLibelle("magasin", "role", m.role))) : ""),
      sous: [m.magasin_source_id ? `← approvisionné par <a href="#magasin/${m.magasin_source_id}">${codeHtml(decouper(m._l_magasin_source_id)[0])}</a>` : "",
        m.uf_id ? `→ dessert <a href="#uf/${m.uf_id}">${avecCodes(m._l_uf_id)}</a>` : "",
        partage.length ? `partagé avec ${partage.map((x) => codeHtml(decouper(x._l_etablissement_id)[0])).join(", ")}` : ""].filter(Boolean).join("<br>"),
      // Emplacements spéciaux (frigo, coffre…) d'abord : ce sont eux qui guident le rangement.
      dedans: emps.length ? `<div class="plan-emps">${[...emps].sort((a, b) => !a.type - !b.type).slice(0, 12).map((x) => boite("emplacement",
        `${codeHtml(x.code)} ${esc(x.libelle || "")}${x.type ? ` ${puce(esc(choixLibelle("emplacement", "type", x.type)), typeEmplacement(x.type)?.securise_stupefiants ? "alerte" : "")}` : ""}`,
        { lien: `#emplacement/${x.id}`, classe: "puce-boite" })).join("")}
        ${emps.length > 12 ? `<a class="plan-puce" href="#magasin/${m.id}">+ ${emps.length - 12}</a>` : ""}</div>` : "",
    });
  };
  const parType = (t, titre) => {
    const liste = magasins.filter((m) => m.type === t);
    return liste.length ? `<h4>${titre} <span class="compte">${liste.length}</span></h4><div class="plan-grille etroite">${liste.map(magBoite).join("")}</div>` : "";
  };
  zone.innerHTML = `
    <div class="ligne-champs"><label class="filtre"><span>Établissement</span><select id="plan-etab">
      ${etabs.map((x) => `<option value="${x.id}" ${x.id === e.id ? "selected" : ""}>${esc(x._etiquette)}</option>`).join("")}</select></label>
      <span class="texte-aide">${e._l_entite_juridique_id ? `Entité juridique : ${avecCodes(e._l_entite_juridique_id)}` : ""}${e.pui_id ? ` · desservi par ${avecCodes(e._l_pui_id)}` : " · sans PUI"}</span></div>
    ${boite("etablissement", `${codeHtml(e.code)} ${nomEtab(e)}`, { lien: `#etablissement/${e.id}`, classe: "cadre-groupe", dedans: `
      <div class="plan-deux">
        <section><h3>Organisation des soins</h3>${soins || `<p class="vide">Aucun service.</p>`}</section>
        <section><h3>Magasins et emplacements</h3>
          ${parType("pui", "Pharmacie")}${parType("service", "Armoires de service")}${parType("economat", "Économat")}
          ${ailleurs.length ? `<h4>Gardent aussi son stock (PUI ${esc(e._l_pui_id ? decouper(e._l_pui_id)[0] : "")})</h4>
            <div class="plan-ailleurs">${ailleurs.map((m) => `<a class="plan-puce" href="#magasin/${m.id}">${esc(m.code)}</a>`).join("")}</div>` : ""}
        </section>
      </div>` })}`;
  $("#plan-etab").addEventListener("change", (ev) => { p.etab = ev.target.value; noterPlan(); planEtablissement(zone); });
}

// ------------------------------------------------------------------ Circuit d'une PUI

/** Une bande par établissement, une colonne par étape : fournisseurs → magasins de tête (réception)
 *  → dépôts → armoires (avec l'UF desservie) ; les flèches suivent « approvisionné par ». */
async function planCircuit(zone) {
  const p = etat.plan;
  const puis = await api("/api/e/pui?limit=500");
  if (!puis.length) { zone.innerHTML = `<p class="vide">Aucune PUI.</p>`; return; }
  const pui = puis.find((x) => String(x.id) === String(p.pui)) || puis[0];
  p.pui = pui.id;
  const magasins = (await api(`/api/e/magasin?pui_id=${pui.id}&limit=5000`)).filter((m) => m.actif !== false);
  const ici = new Map(magasins.map((m) => [m.id, m]));
  const profondeur = new Map();
  const prof = (m, vus = new Set()) => {
    if (profondeur.has(m.id)) return profondeur.get(m.id);
    const s = ici.get(m.magasin_source_id);
    const d = s && !vus.has(s.id) ? prof(s, new Set([...vus, m.id])) + 1 : 0;
    profondeur.set(m.id, d);
    return d;
  };
  magasins.forEach((m) => prof(m));
  // Colonnes : magasins de pharmacie par niveau (tête de chaîne, dépôts…), puis toutes les armoires.
  const pharma = magasins.filter((m) => m.type !== "service");
  const max = Math.max(0, ...pharma.map((m) => profondeur.get(m.id)));
  const colonne = (m) => (m.type === "service" ? max + 1 : profondeur.get(m.id));
  const avecArmoires = magasins.some((m) => m.type === "service");
  // Une bande par établissement (le siège d'abord), une colonne par étape du circuit.
  const etabs = [...new Set(magasins.map((m) => m.etablissement_id))]
    .sort((a, b) => (b === pui.etablissement_siege_id) - (a === pui.etablissement_siege_id) || a - b);
  const couleurEtab = (id) => `hsl(${(etabs.indexOf(id) * 67 + 200) % 360} 45% 40%)`;
  const noeud = (id, contenu, lien, style = "") => `<a class="plan-noeud" data-noeud="${id}" href="${lien}" style="${style}">${contenu}</a>`;
  const magNoeud = (m) => noeud(`m${m.id}`, `${codeHtml(m.code)}
    <span class="plan-noeud-libelle" title="${esc(m.libelle)}">${esc(m.type === "service" || !m.role ? m.libelle.replace(/^Armoire\s+/i, "") : choixLibelle("magasin", "role", m.role))}</span>
    ${m.speciaux ? `<span class="plan-cadenas" title="Emplacements spéciaux : ${esc(m.speciaux)}">${esc(m.speciaux.toLowerCase())}</span>` : ""}
    ${m.approvisionnement === "les_deux" ? `<span class="plan-direct" title="Reçoit aussi directement des fournisseurs">+ fournisseurs</span>` : ""}
    ${m.uf_id ? `<span class="plan-vers-uf" title="${esc(m._l_uf_id)}">→ ${codeHtml(decouper(m._l_uf_id)[0] || m._l_uf_id)}</span>` : ""}`,
    `#magasin/${m.id}`, `--teinte: ${m.type === "service" ? teinte(fichier("uf")) : teinte(fichier("magasin"))}`);
  const liens = [];
  for (const m of magasins) {
    liens.push(profondeur.get(m.id) === 0 ? ["frn", `m${m.id}`] : [`m${m.magasin_source_id}`, `m${m.id}`]);
    if (profondeur.get(m.id) > 0 && m.approvisionnement === "les_deux") liens.push(["frn", `m${m.id}`, "direct"]);
  }
  const titres = ["Fournisseurs"];
  for (let d = 0; d <= max; d++) titres.push(d === 0 ? "Réception (tête de chaîne)" : d === 1 ? "Dépôts" : `Dépôts, niveau ${d}`);
  if (avecArmoires) titres.push("Armoires de service → UF desservie");
  const colonnes = `--colonnes: 100px repeat(${max + 1}, 165px)${avecArmoires ? " 420px" : ""}`;
  const bandes = etabs.map((id, i) => {
    const siens = magasins.filter((m) => m.etablissement_id === id);
    const nom = decouper(siens[0]._l_etablissement_id);
    const cellules = [i === 0 ? noeud("frn", `<span class="plan-noeud-libelle">Laboratoires, grossistes, centrales</span>`, "#fournisseur",
      `--teinte: ${teinte(fichier("fournisseur"))}`) : ""];
    for (let d = 0; d <= max + (avecArmoires ? 1 : 0); d++) {
      cellules.push(siens.filter((m) => colonne(m) === d).sort((a, b) => a.code.localeCompare(b.code)).map(magNoeud).join(""));
    }
    return `<div class="plan-bande" style="--site: ${couleurEtab(id)}">
      <div class="plan-bande-nom"><a href="#etablissement/${id}">${esc(nom[1])}</a><span>${codeHtml(nom[0])}${id === pui.etablissement_siege_id ? " · siège" : ""}</span></div>
      <div class="plan-bande-cols" style="${colonnes}">${cellules.map((c, k) => `<div class="plan-cellule${avecArmoires && k === cellules.length - 1 ? " armoires" : ""}">${c}</div>`).join("")}</div></div>`;
  }).join("");
  zone.innerHTML = `
    <div class="ligne-champs"><label class="filtre"><span>PUI</span><select id="plan-pui">
      ${puis.map((x) => `<option value="${x.id}" ${x.id === pui.id ? "selected" : ""}>${esc(x._etiquette)}</option>`).join("")}</select></label>
      <span class="texte-aide">Une bande par établissement desservi. Chaque flèche suit « approvisionné par » ; en pointillé, une réception directe en plus (approvisionnement hybride) ; une armoire indique l'UF qu'elle dessert (→).
        Survolez un magasin pour éclairer ses liens.</span></div>
    <div class="plan-circuit-cadre"><div class="plan-circuit">
      <svg class="plan-liens" aria-hidden="true"></svg>
      <div class="plan-bande entete"><div class="plan-bande-nom"></div>
        <div class="plan-bande-cols" style="${colonnes}">${titres.map((t) => `<h4>${esc(t)}</h4>`).join("")}</div></div>
      ${bandes}
    </div></div>`;
  $("#plan-pui").addEventListener("change", (ev) => { p.pui = ev.target.value; noterPlan(); planCircuit(zone); });
  const circuit = $(".plan-circuit", zone);
  const tracer = () => {
    if (!circuit.isConnected) { window.removeEventListener("resize", tracer); return; }
    const base = circuit.getBoundingClientRect();
    const svg = $(".plan-liens", circuit);
    svg.setAttribute("width", circuit.scrollWidth);
    svg.setAttribute("height", circuit.scrollHeight);
    svg.innerHTML = liens.map(([a, b, genre]) => {
      const ea = $(`[data-noeud="${a}"]`, circuit), eb = $(`[data-noeud="${b}"]`, circuit);
      if (!ea || !eb) return "";
      const ra = ea.getBoundingClientRect(), rb = eb.getBoundingClientRect();
      const x1 = ra.right - base.left, y1 = ra.top + ra.height / 2 - base.top;
      const x2 = rb.left - base.left, y2 = rb.top + rb.height / 2 - base.top;
      const mx = (x1 + x2) / 2;
      return `<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 4},${y2}" data-de="${a}" data-vers="${b}"${genre ? ` class="${genre}"` : ""}/>`;
    }).join("") + `<defs><marker id="pointe" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
      <path d="M0,0 L8,4 L0,8 z"/></marker></defs>`;
  };
  tracer();
  window.addEventListener("resize", tracer);
  // Survol d'un magasin : son chemin s'éclaire.
  circuit.addEventListener("mouseover", (ev) => {
    const n = ev.target.closest("[data-noeud]");
    for (const x of $$("path[data-de]", circuit)) x.classList.toggle("eclaire", !!n && (x.dataset.de === n.dataset.noeud || x.dataset.vers === n.dataset.noeud));
  });
}
