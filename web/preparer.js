// Préparer un bon depuis le stock (#preparer?type=…) : sortie vers un service, transfert, changement d'emplacement, retour
// fournisseur, destruction (retour de service et inventaire : compter.js). `&bon=SOR000003` : ajouter à ce bon du jour.
// Une ligne par article : les lots qui périment en premier sont pris d'office, on les change si on en sert d'autres. Tout
// est enregistré d'un coup sous un seul numéro (POST /api/bon).
// Retour fournisseur : une réception ou une commande entière (#preparer?type=retour_fournisseur&reception=REC000012, ou
// &commande=CDE000022) remplit le bon avec ce qui en reste en stock ; chaque ligne désigne alors celle qu'elle renvoie.
// « Sélection… » (selection.js) remplit le bon d'après des réceptions, des commandes reçues ou des dotations, entières ou en
// partie. Transfert : choisir l'établissement propose son magasin par défaut ; une armoire ou un dépôt se complète à son maximum.
"use strict";

/** Demandé seulement si le magasin d'arrivée garde le stock de plusieurs établissements. */
const PROPRIETAIRE = ["proprietaire_destination_id", "etablissement", "Pour le compte de"];

/** Ce que demande chaque type de bon : titre, bouton, en-tête (* : obligatoire). */
const PREPARATIONS = {
  sortie: { titre: "Sortie vers un service", verbe: "Délivrer", champs: [["uf_id", "uf", "Service (UF) *"], ["sejour", "", "Séjour ou IPP"], ["prescripteur", "", "Prescripteur"], ["motif", "", "Motif"], ["etat_administration", "", "État d'administration (dotation)"]] },
  transfert: { titre: "Transfert entre magasins", verbe: "Transférer", champs: [["site", "etablissement", "Établissement"], ["magasin_destination_id", "magasin", "Vers *"], PROPRIETAIRE, ["motif", "", "Motif"]] },
  deplacement: { titre: "Changement d'emplacement", verbe: "Déplacer", champs: [["emplacement_destination_id", "emplacement", "Vers l'emplacement *"], ["motif", "", "Motif"]] },
  retour_fournisseur: { titre: "Retour au fournisseur", verbe: "Renvoyer", champs: [["fournisseur_id", "fournisseur", "Fournisseur *"], ["motif", "", "Motif"]] },
  destruction: { titre: "Destruction", verbe: "Détruire", champs: [["motif", "", "Motif *"]] },
};

/** Bon du jour à compléter : son numéro et ce qu'il impose (relu ici : un n° de séjour n'a rien à faire dans l'adresse). */
async function bonACompleter(p) {
  if (!p.get("bon")) return null;
  const b = await api(`/api/e/bon/${encodeURIComponent(p.get("bon"))}`);
  const derniere = (await api(`/api/e/mouvement?bon_id=${b.id}&limit=1`))[0] || {};
  return { id: b.id, code: b.code, valeurs: { depuis: b.magasin_id, uf_id: b.uf_id, sejour: b.sejour, fournisseur_id: b.fournisseur_id,
    magasin_destination_id: b.magasin_destination_id || b.magasin_id, prescripteur: derniere.prescripteur, motif: derniere.motif } };
}

/** Bon préparé depuis la fiche d'un séjour (`sejour_id`) : son n° et son UF. */
async function valeursSejour(p) {
  if (!p.get("sejour_id")) return {};
  const s = await api(`/api/e/sejour/${encodeURIComponent(p.get("sejour_id"))}`);
  return { sejour: s.numero, uf_id: s.uf_id };
}

/** En-tête d'un bon : ses champs, avec leurs valeurs de départ. */
async function champsBon(t, valeurs) {
  let html = "";
  for (const [col, cible, lib] of t.champs) {
    html += `<label class="filtre"${col === PROPRIETAIRE[0] ? " hidden" : ""}><span>${lib}</span>${cible ? await comboHtml(col, cible, valeurs[col] || "", { placeholder: col === PROPRIETAIRE[0] ? "Établissement habituel" : "Choisir…" })
      : `<input type="text" name="${col}" autocomplete="off" value="${esc(valeurs[col] || "")}">`}</label>`;
  }
  return html;
}

/** Bon à compléter : son destinataire ne change pas. */
function figerDestinataire(form) {
  if (!form._bon) return;
  for (const col of ["uf_id", "sejour", "fournisseur_id", ...(form._type === "transfert" ? ["site", "magasin_destination_id"] : [])]) {
    const el = form.elements[col];
    if (el) (el.type === "hidden" ? $(".combo-texte", el.parentElement) : el).disabled = true;
  }
}

/** Transfert : établissement choisi → son magasin par défaut (pharmacie ou économat, comme le lieu de travail). Dans son
 *  propre site, l'arrivée (armoire, dépôt…) reste à choisir. */
async function choisirSite(form, id) {
  const actuel = form.elements.magasin_destination_id.value;
  if (!id || (actuel && String((await api(`/api/e/magasin/${actuel}`)).etablissement_id) === String(id))) return;
  const [m] = await api(`/api/e/magasin?${new URLSearchParams({ etablissement_id: id, actif: "true", _defaut_site: etat.lieu.type })}`);
  if (m && !etat.lieu.magasins.has(m.id)) remplirCombo("magasin_destination_id", m.id, m._etiquette, form);
  else {
    remplirCombo("magasin_destination_id", "", "", form);
    $('.combo[data-col="magasin_destination_id"] .combo-texte', form).focus();
  }
}

/** Le site affiché est toujours celui du magasin d'arrivée. */
async function suivreSite(form, magasin) {
  const site = form.elements.site;
  if (site && magasin && String(magasin.etablissement_id) !== site.value) remplirCombo("site", magasin.etablissement_id, await etiquette("etablissement", magasin.etablissement_id), form);
}

async function suivreProprietaire(form) {
  const el = form.elements[PROPRIETAIRE[0]], magasin = form.elements.magasin_destination_id && form.elements.magasin_destination_id.value;
  if (!el) return;
  const admis = magasin ? await api(`/api/e/etablissement?actif=true&_admis_magasin=${magasin}`) : [];
  el.closest(".filtre").hidden = admis.length < 2;
  if (!admis.some((e) => String(e.id) === el.value)) remplirCombo(PROPRIETAIRE[0], "", "", form);
}

/** Article à garder au froid rangé ailleurs qu'au frigo (ou au congélateur), ou l'inverse : simple alerte, la saisie
 *  reste possible. Le froid est une propriété de l'emplacement d'arrivée (emplacement spécial frigo, congélateur). */
async function alerteConservation(a, magasin, emplacement) {
  if (!magasin || parametre("alerte_conservation", "oui") !== "oui") return "";
  const m = await api(`/api/e/magasin/${magasin}`);
  if (m.type !== "pui") return "";
  const x = emplacement ? await api(`/api/e/emplacement/${emplacement}`) : null;
  const froid = !!(typeEmplacement(x && x.type) || {}).conservation;
  const garde = { refrigere: "au réfrigérateur", congele: "congelé" }[a.conservation];
  const ou = x ? x.code : m.code;
  return garde && !froid ? `À garder ${garde} : ${ou} n'est pas un frigo` : !garde && froid ? `À température ambiante : ${ou} est un frigo` : "";
}

const RETOURS = { propre: ["Retour d'achat", "un avoir est attendu"], depot: ["Dépôt", "rendu, sans avoir"], pret: ["Prêt non posé", "rendu, sans avoir"] };

function circuitsRetourHtml(regime) {
  const lien = (r) => `<a class="bouton" href="#preparer?type=retour_fournisseur${r === "propre" ? "" : `&regime=${r}`}" aria-current="${r === regime}"><b>${RETOURS[r][0]}</b><small>${RETOURS[r][1]}</small></a>`;
  return `<div class="circuits-choix"><div class="cc-bloc cc-achats"><span>Circuit achats</span>${lien("propre")}</div>
    <div class="cc-bloc circuit-teinte-depot"><span>Circuit dépôt et prêt</span>${lien("depot")}${lien("pret")}</div></div>`;
}

/** Régime de ce que rend un retour au fournisseur : celui de l'adresse, ou de la réception renvoyée. */
function poserRegimeRetour(form, regime) {
  if (form._type !== "retour_fournisseur") return;
  form._regime = regime;
  marquerCircuit(regime === "propre" ? "achats" : "depot");
  for (const a of $$(".circuits-choix a")) a.setAttribute("aria-current", String((a.getAttribute("href").split("regime=")[1] || "propre") === regime));
  if ($("h1")) $("#page h1").textContent = regime === "depot" ? "Rendre un dépôt" : regime === "pret" ? "Rendre un prêt" : PREPARATIONS.retour_fournisseur.titre;
}

async function pagePreparer() {
  etat.modifie = false;
  const p = new URLSearchParams(etat.hash.split("?")[1] || ""), l = etat.lieu;
  const type = PREPARATIONS[p.get("type")] || COMPTAGES[p.get("type")] ? p.get("type") : "sortie", t = PREPARATIONS[type];
  marquerMenu("preparer", BONS[type][0]);
  if (l && COMPTAGES[type]) { await pageCompter(type, p); return; }
  if (!l) { $("#page").innerHTML = `<p class="vide">Aucun magasin : créez d'abord la <a href="#plan">structure</a>.</p>`; return; }
  // Refaire un bon (#preparer?type=sortie&copie=SOR000003) : même destinataire, mêmes articles et quantités.
  const copie = await documentACopier(p, "bon");
  const bon = await bonACompleter(p), valeurs = { depuis: l.id, ...Object.fromEntries(p),
    ...(await valeursSejour(p)), ...(copie ? valeursBonCopie(copie.doc, copie.lignes) : {}), ...(bon ? bon.valeurs : {}) };
  const champs = await champsBon(t, valeurs);
  // Rendre au fournisseur : ce qu'on lui a acheté (avoir), ou ce qui est encore à lui (dépôt, prêt) ; jamais mêlés.
  const regime = ["depot", "pret"].includes(p.get("regime")) ? p.get("regime") : "propre", renvoi = type === "retour_fournisseur";
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>${t.titre}</h1><span class="compte">${bon ? `À ajouter au bon ${codeHtml(bon.code)}` : copie ? `Comme ${codeHtml(copie.doc.code)} : relisez les quantités, les lots sont repris au premier périmé`
      : `${esc(l.nom)} · plusieurs articles, un seul bon`}</span></div>
    ${renvoi && !bon && l.type !== "economat" && (etat.natures || []).some((n) => n.depot_pret) ? circuitsRetourHtml(regime) : ""}
    <form id="pb-form" class="pb" novalidate autocomplete="off">
      <div class="ligne-champs ac-tete"><label class="filtre"><span title="Le magasin du lieu de travail, d'office ; vide : tous les magasins de ce lieu">Depuis</span>${await comboHtml("depuis", "magasin", valeurs.depuis || "", { placeholder: "Tous les magasins du lieu" })}</label>${champs}${SELECTIONS[type] ? `
        <button type="button" id="pb-selection" title="Remplir d'après des réceptions, des commandes ou des dotations, entières ou en partie">Sélection…</button>` : ""}</div>
      <div id="pb-propositions" class="rc-commandes" hidden></div>
      <div class="scan-barre"><label for="pb-scan">Scanner</label><input type="text" id="pb-scan" placeholder="Code-barres ou DataMatrix — Entrée ; le lot scanné est celui qui sort" autocomplete="off"><span class="scan-message"></span></div>
      <div class="tableau"><table class="rc-lignes pb-lignes"><thead><tr><th>Article</th><th>Disponible</th><th>Quantité</th><th>Lots pris</th><th></th></tr></thead><tbody></tbody>
        <tfoot><tr><td colspan="5"><button type="button" id="pb-ajouter">+ Ajouter un article</button></td></tr></tfoot></table></div>
      <div class="actions"><button type="submit" class="principal" id="pb-valider">${t.verbe}</button><span id="pb-message"></span></div>
    </form><div id="pb-resultat"></div>`;
  const form = $("#pb-form");
  Object.assign(form, { _type: type, _bon: bon });
  poserRegimeRetour(form, regime);
  form._perimes = p.get("perimes") === "oui";
  // Destinataire changé : le stock de chaque ligne, la dotation et les propositions se relisent.
  const relireDestinataire = async () => {
    await suivreDestinataire(form);
    for (const tr of $$("tbody tr", form)) if (tr._p) await chargerStockBon(form, tr);
    majBon(form);
    dessinerPropositions(form);
  };
  const contexte = { uf: () => ({ actif: "true", _admis_magasin: l.id }),
    magasin: () => ({ actif: "true", ...(form.elements.site && form.elements.site.value ? { etablissement_id: form.elements.site.value } : {}) }), fournisseur: () => ({ actif: "true" }),
    etablissement: () => ({ actif: "true", _admis_magasin: form.elements.magasin_destination_id.value }),
    emplacement: () => ({ actif: "true", ...(form.elements.depuis.value ? { magasin_id: form.elements.depuis.value } : {}) }) };
  // Cas où la liste ne suit pas la règle de son fichier.
  const parChamp = { depuis: () => ({ actif: "true", _lieu: l.id }), site: () => ({ actif: "true" }) };
  for (const div of $$(".ac-tete .combo", form)) {
    activerCombo(div, parChamp[div.dataset.col] || contexte[div.dataset.cible], async (id) => {
      if (div.dataset.col === "site") await choisirSite(form, id);
      // Autre fournisseur : on ne lui renvoie pas ce qu'un autre a livré.
      if (div.dataset.col === "fournisseur_id" && form._origine && String(form._origine.fournisseur_id) !== id) await retirerOrigine(form);
      // Un emplacement n'a de sens que dans son magasin.
      if (type === "deplacement" && div.dataset.col === "depuis") remplirCombo("emplacement_destination_id", "", "", form);
      if (div.dataset.col === "emplacement_destination_id" && id) {
        const m = (await api(`/api/e/emplacement/${id}`)).magasin_id;
        remplirCombo("depuis", m, await etiquette("magasin", m), form);
      }
      await relireDestinataire();
    }, { creer: true });
  }
  if (SELECTIONS[type]) $("#pb-selection").addEventListener("click", () => selectionnerBon(form));
  $("#pb-ajouter").addEventListener("click", () => ajouterLigneBon(form).then((tr) => $(".combo-texte", tr).focus()));
  form.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.matches("input")) ev.preventDefault(); });
  form.addEventListener("submit", (ev) => { ev.preventDefault(); enregistrerBon(form); });
  activerScanBon(form);
  figerDestinataire(form);
  if (valeurs.site && !valeurs.magasin_destination_id) await choisirSite(form, valeurs.site);
  await suivreDestinataire(form);
  await activerSejour(form, () => l.id, relireDestinataire);
  for (const cible of ["reception", "commande"]) if (SELECTIONS[type] && p.get(cible)) { await chargerDocument(form, cible, p.get(cible)); return; }
  if (copie) {
    for (const x of articlesDuBon(copie.lignes)) {
      const n = await ajouterLigneBon(form, { article: await api(`/api/e/article/${x.article_id}`), quantite: x.quantite });
      const unite = $(".pb-unite", n);
      const choix = uniteProposee(n._p.conds, x.conditionnement_id);
      if (choix) {
        unite.value = String(choix.id);
        $(".pb-qte", n).value = String(x.nombre).replace(".", ",");
        unite.dispatchEvent(new Event("change"));
      }
    }
    etat.modifie = true;
    await dessinerPropositions(form);
    $(".pb-qte", form).focus();
    return;
  }
  const article = p.get("article") && (await api(`/api/e/article/${encodeURIComponent(p.get("article"))}`).catch(() => null));
  const tr = await ajouterLigneBon(form, article ? { article } : {});
  await dessinerPropositions(form);
  const vide = $$(".ac-tete .filtre", form).find((x) => $("span", x).textContent.includes("*") && !$("input[name]", x).value);
  // Des propositions à cliquer : pas de liste ouverte par-dessus.
  if (!$("#pb-propositions").hidden) return;
  if (vide) $("input", vide).focus(); else $(article ? ".pb-qte" : ".combo-texte", tr).focus();
}

/** À qui ira la marchandise : son propre stock est pris en premier (PUI qui garde celui de plusieurs établissements). */
async function suivreDestinataire(form) {
  const el = ["uf_id", "magasin_destination_id"].map((k) => form.elements[k]).find((x) => x && x.value);
  await suivreProprietaire(form);
  const dest = el ? await api(`/api/e/${el.name === "uf_id" ? "uf" : "magasin"}/${el.value}`) : null;
  form._etab = dest ? dest.etablissement_id : null;
  if (form._type === "transfert") await suivreSite(form, dest);
  // Médicaments à risque du service servi (l'armoire d'un service l'est par son UF).
  const uf = !dest || el.name === "uf_id" ? dest : dest.type === "service" && dest.uf_id ? await api(`/api/e/uf/${dest.uf_id}`) : null;
  form._risques = await risquesDuService(uf && uf.service_id);
  // Dotation de l'UF servie : le champ de l'état d'administration ne se montre que pour la renouveler.
  if (form._type !== "sortie") return;
  const lignes = form.elements.uf_id.value ? await api(`/api/e/dotation?uf_id=${form.elements.uf_id.value}&_servie_par=${etat.lieu.id}&limit=1000`) : [];
  form._dotation = new Map(lignes.map((d) => [d.article_id, Number(d.quantite)]));
  const etatAdm = form.elements.etat_administration;
  etatAdm.closest(".filtre").hidden = !lignes.length;
  etatAdm.placeholder = "N° ou date";
  if (!lignes.length) etatAdm.value = "";
}

// ------------------------------------------------------------------ Sélection : réceptions, commandes, dotations

/** D'après quoi se remplit chaque type de bon. Un retour ne mélange pas les fournisseurs, ni une sortie les services. */
const SELECTIONS = {
  transfert: (form) => [sourceRecue("reception"), sourceDotation(() => valeursNonVides({ etablissement_id: form.elements.site.value })), sourceRecue("commande")],
  retour_fournisseur: (form) => ["reception", ...(peut("CommandesLire") ? ["commande"] : [])].map((cible) =>
    sourceRecue(cible, () => valeursNonVides({ fournisseur_id: form.elements.fournisseur_id.value }), memeFournisseur)),
  sortie: (form) => [...(form._bon ? [] : [sourceDotation(() => ({ _admis_magasin: etat.lieu.id }), (docs) => (docs.length > 1 ? "Un bon sert un seul service" : ""))]), sourceRecue("reception")],
};
const valeursNonVides = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v));

async function selectionnerBon(form) {
  const choix = await ouvrirSelection(SELECTIONS[form._type](form), `${PREPARATIONS[form._type].titre} : sélection`);
  if (!choix) return;
  if (lignesSaisies(form).length && !(await demander("Remplacer les lignes déjà saisies ?", "Remplacer"))) return;
  if (choix.source === "dotation") await chargerDotations(form, choix.documents);
  else await chargerRecues(form, choix.source, choix.documents.map((x) => x.document), choix.documents.flatMap((x) => x.lignes.map((l) => l.mouvement)));
}

/** Réception ou commande entière, demandée par un lien. */
async function chargerDocument(form, cible, id) {
  const o = await api(`/api/e/${cible}/${encodeURIComponent(id)}`);
  const lignes = (await api(`/api/e/mouvement?type=reception&${cible}_id=${o.id}&limit=1000`)).sort((a, b) => a.id - b.id);
  await chargerRecues(form, cible, [{ id: o.id, code: o.code, fournisseur_id: o.fournisseur_id }], lignes);
}

/** Remplit le bon avec ces lignes reçues (mouvements) : ce qui n'en a pas été renvoyé et se trouve encore en stock.
 *  Un lot périmé se renvoie au fournisseur, mais ne se transfère ni ne se délivre d'office. */
async function chargerRecues(form, cible, docs, lignes) {
  const renvoi = form._type === "retour_fournisseur", f = docs[0].fournisseur_id;
  if (renvoi) remplirCombo("fournisseur_id", f, await etiquette("fournisseur", f), form);
  form._origine = { cible, docs, fournisseur_id: f, lignes, absents: [] };
  if (lignes.length) poserRegimeRetour(form, lignes[0].regime || "propre");
  motifAuto(form, "");
  viderBon(form);
  for (const a of new Set(lignes.map((m) => m.article_id))) {
    const tr = await ajouterLigneBon(form, { article: await api(`/api/e/article/${a}`) });
    const prendre = tr._p.stock.filter((l) => renvoi || !perime(l));
    if (prendre.length) tr._p.lots = new Map(prendre.map((l) => [l.id, Number(l.quantite)]));
    else { form._origine.absents.push(tr._p.article.designation); tr.remove(); }
  }
  if (!$("tbody tr", form)) await ajouterLigneBon(form);
  majBon(form);
  dessinerOrigine(form);
}

/** Dotations cochées : une ligne par article, quantités cumulées si plusieurs UF l'ont. Un transfert sans arrivée choisie
 *  part vers le magasin par défaut de leur établissement ; une sortie va à l'UF. */
async function chargerDotations(form, documents) {
  const sites = new Set(documents.map((x) => x.document.etablissement_id)), [premiere] = documents, parArticle = new Map();
  for (const l of documents.flatMap((x) => x.lignes)) parArticle.set(l.article_id, (parArticle.get(l.article_id) || 0) + l.nombre);
  form._origine = null;
  if (form._type === "sortie") {
    remplirCombo("uf_id", premiere.document.id, await etiquette("uf", premiere.document.id), form);
    await suivreDestinataire(form);
  } else if (!form.elements.magasin_destination_id.value && sites.size === 1) {
    const [site] = sites;
    await choisirSite(form, site);
    remplirCombo("site", site, await etiquette("etablissement", site), form);
    await suivreDestinataire(form);
  }
  motifAuto(form, `Dotation ${documents.map((x) => x.document.code).join(", ")}`);
  viderBon(form);
  for (const [id, quantite] of parArticle) await ajouterLigneBon(form, { article: await api(`/api/e/article/${id}`), quantite });
  majBon(form);
  await dessinerPropositions(form);
}

/** Motif proposé par une sélection : il suit la suivante, mais un motif tapé reste. */
function motifAuto(form, texte) {
  const el = form.elements.motif;
  if (!el.value || el.value === form._motifAuto) el.value = form._motifAuto = texte;
}

async function retirerOrigine(form) {
  form._origine = null;
  viderBon(form);
  await ajouterLigneBon(form);
  majBon(form);
  await dessinerPropositions(form);
}

function dessinerOrigine(form) {
  const zone = $("#pb-propositions"), o = form._origine, renvoi = form._type === "retour_fournisseur", lie = renvoi && o.lignes.some((m) => m.commande_ligne_id);
  const lieu = lieuDuMagasin(o.lignes.length && o.lignes[0].magasin_destination_id);
  if (lieu) $(".tete-liste .compte").textContent = `${lieu.nom} · plusieurs articles, un seul bon`;
  zone.hidden = false;
  const verbe = { retour_fournisseur: "renvoyer", transfert: "transférer" }[form._type] || "délivrer";
  zone.innerHTML = `<span>D'après ${o.docs.map((x) => `<a href="#${o.cible}/${x.code}" data-tunnel="1">${codeHtml(x.code)}</a>`).join(", ")} : retirez ou réduisez ce que vous gardez.</span>
    <button type="button" class="petit discret" data-retirer>Tout retirer</button>
    ${lie ? `<label class="pb-remplacement"><input type="checkbox" name="remplacement"> Le fournisseur doit remplacer ces produits : la commande les attend de nouveau</label>` : ""}
    ${o.absents.length ? `<span class="pb-manque">Plus rien à ${verbe} ici (déjà sorti${renvoi ? " ou renvoyé" : ", renvoyé ou périmé"}) : ${esc(o.absents.join(", "))}</span>` : ""}`;
  $("[data-retirer]", zone).addEventListener("click", () => retirerOrigine(form));
}

/** Même produit que la ligne reçue : même lot (ou même péremption, sans lot), même n° de série, même propriétaire. */
const cleRecue = (x, proprietaire) => [proprietaire, x.lot || `/${x.peremption || ""}`, x.numero_serie || "", x.regime || "", x.deposant_id || ""].join("|");
const resteRecu = (m) => Number(m.quantite) - Number(m.renvoye);

/** Stock limité à ce qui a été reçu et pas encore renvoyé, dans les lieux où c'est arrivé. */
function limiterAuRecu(recues, stock) {
  const lieux = new Set(recues.map((m) => lieuDuMagasin(m.magasin_destination_id))), restes = new Map();
  for (const m of recues) { const k = cleRecue(m, m.proprietaire_destination_id); restes.set(k, (restes.get(k) || 0) + resteRecu(m)); }
  return stock.filter((l) => lieux.has(lieuDuMagasin(l.magasin_id))).map((l) => {
    const k = cleRecue(l, l.proprietaire_id), q = Math.min(Number(l.quantite), restes.get(k) || 0);
    restes.set(k, (restes.get(k) || 0) - q);
    return { ...l, quantite: q };
  }).filter((l) => l.quantite > 0);
}

/** Partage les lots pris entre les lignes reçues qu'ils renvoient : [{ l, q, recue }]. */
function partagerRecu(recues, prises) {
  const restes = new Map(recues.map((m) => [m, resteRecu(m)])), parts = [];
  for (const { l, q } of prises) {
    let reste = q;
    for (const m of recues) {
      const n = Math.min(reste, restes.get(m));
      if (n < 1e-9 || cleRecue(m, m.proprietaire_destination_id) !== cleRecue(l, l.proprietaire_id)) continue;
      parts.push({ l, q: n, recue: m });
      restes.set(m, restes.get(m) - n);
      reste = +(reste - n).toFixed(4);
    }
  }
  return parts;
}

// ------------------------------------------------------------------ Propositions : armoires à remplir, lots périmés

async function dessinerPropositions(form) {
  const zone = $("#pb-propositions");
  if (form._origine) { dessinerOrigine(form); return; }
  let boutons = [];
  if (form._type === "transfert") {
    const lignes = await api(`/api/e/article_magasin?${new URLSearchParams({ _a_remplir: etat.lieu.id })}`);
    const armoires = new Map();
    for (const l of lignes) armoires.set(l.magasin_id, [...(armoires.get(l.magasin_id) || []), l]);
    boutons = [...armoires].map(([id, ls]) => ({ actif: form.elements.magasin_destination_id.value === String(id), titre: `<b>${avecCodes(ls[0]._l_magasin_id)}</b> · ${pluriel(ls.length, "article")}`, faire: () => remplirArmoire(form, id, ls) }));
    // Arrivée choisie : tout ce qu'elle suit, pas seulement ce qui est passé sous son seuil.
    const vers = form.elements.magasin_destination_id.value;
    const suivis = vers ? (await api(`/api/e/article_magasin?magasin_id=${vers}&actif=true`)).filter((l) => l.stock_maxi !== null) : [];
    if (suivis.length) boutons.unshift({ titre: `Compléter <b>${avecCodes(suivis[0]._l_magasin_id)}</b> au maximum`, aide: `Dotation entière : ${pluriel(suivis.length, "article suivi", "articles suivis")}, chacun ramené à son stock maxi`, faire: () => remplirArmoire(form, vers, suivis) });
  } else if (form._type === "sortie" && form._dotation.size && !form._bon) {
    boutons = [{ titre: `<b>Plein-vide</b> · ${pluriel(form._dotation.size, "article")}`, aide: "Une ligne par article de la dotation : saisissez les vides rendus ou les quantités du relevé", faire: () => chargerDotation(form, false) },
      { titre: "Dotation complète", aide: "Première mise en place : toute la dotation", faire: () => chargerDotation(form, true) }];
  } else if (form._type === "destruction") {
    const lots = await api(`/api/e/stock?${parametresListe({ _lieu: etat.lieu.id, ":peremption": "depasse" })}`);
    if (lots.length) boutons = [{ titre: `${pluriel(lots.length, "lot")} périmé${lots.length > 1 ? "s" : ""}`, faire: () => chargerPerimes(form, lots) }];
    if (form._perimes) { form._perimes = false; if (lots.length) await chargerPerimes(form, lots); }
  }
  else if (form._type === "retour_fournisseur" && form._regime !== "propre") boutons = await aRendre(form);
  if (!zone.isConnected) return;
  zone.hidden = !boutons.length;
  zone.innerHTML = `<span>${{ transfert: "À remplir", sortie: "Dotation", retour_fournisseur: "À rendre" }[form._type] || "À retirer"}</span>${boutons.map((b, i) => `<button type="button" class="petit${b.actif ? " actif" : ""}" data-i="${i}" title="${esc(b.aide || "")}">${b.titre}</button>`).join("")}`;
  for (const b of $$("[data-i]", zone)) b.addEventListener("click", async () => { b.disabled = true; await boutons[b.dataset.i].faire(); b.disabled = false; });
}

const lignesSaisies = (form) => $$("tbody tr", form).filter((tr) => tr._p && nombreSaisi($(".pb-qte", tr).value) > 0);
const viderBon = (form) => { $("tbody", form).innerHTML = ""; };

/** Ce qui est encore au fournisseur, à lui rendre d'un clic : tout son dépôt, ou ce qui n'a pas été posé d'un prêt. */
async function aRendre(form) {
  const f = form.elements.fournisseur_id.value, pret = form._regime === "pret";
  const lots = (await api(`/api/e/stock?${new URLSearchParams({ regime: form._regime, _lieu: etat.lieu.id, limit: "1000", _cols: "pret_id", ...(f ? { deposant_id: f } : {}) })}`)).filter((x) => Number(x.quantite) > 0);
  const groupes = Map.groupBy(lots, (x) => (pret ? x.pret_id : x.deposant_id)), jour = aujourdhuiIso();
  return [...groupes.values()].sort((a, b) => (a[0].intervention_le || "").localeCompare(b[0].intervention_le || "")).slice(0, 12).map((ls) => {
    const x = ls[0], passee = pret && x.intervention_le < jour;
    return { titre: `${pret ? codeHtml(decouper(x._l_pret_id)[0]) : ""} ${esc(decouper(x._l_deposant_id)[1])} · ${pluriel(ls.length, "ligne")}${pret ? ` · intervention ${passee ? "passée " : ""}le ${dateFr(x.intervention_le)}` : ""}`,
      aide: [x.commentaire, pret ? "Ce qui n'a pas été posé" : "Tout ce qui est en dépôt ; retirez ensuite ce que vous gardez"].filter(Boolean).join(" · "),
      faire: async () => {
        if (lignesSaisies(form).length && !(await demander("Remplacer les lignes déjà saisies ?", "Remplacer"))) return;
        remplirCombo("fournisseur_id", x.deposant_id, x._l_deposant_id, form);
        viderBon(form);
        for (const id of new Set(ls.map((l) => l.article_id))) {
          await ajouterLigneBon(form, { article: await api(`/api/e/article/${id}`), lots: new Map(ls.filter((l) => l.article_id === id).map((l) => [l.id, Number(l.quantite)])) });
        }
        motifAuto(form, pret ? "Prêt non posé" : "Fin de dépôt");
        majBon(form);
      } };
  });
}

/** Ce qui manque à chaque article suivi pour revenir à son maximum ; un périmé ne compte pas, un article complet est omis. */
function aCompleter(lignes, stock) {
  const jour = aujourdhuiIso();
  return lignes.map((l) => {
    const reste = stock.filter((s) => s.article_id === l.article_id && (!s.peremption || s.peremption >= jour)).reduce((n, s) => n + Number(s.quantite), 0);
    return { article_id: l.article_id, reste, quantite: +(Number(l.stock_maxi ?? l.point_commande ?? l.stock_mini) - reste).toFixed(4) };
  }).filter((x) => x.quantite > 0);
}

/** Articles d'un magasin (sous leur seuil, ou tous) : de quoi les ramener à leur maximum. */
async function remplirArmoire(form, magasin, lignes) {
  if (lignesSaisies(form).length && !(await demander("Remplacer les lignes déjà saisies ?", "Remplacer"))) return;
  remplirCombo("magasin_destination_id", magasin, await etiquette("magasin", magasin), form);
  await suivreDestinataire(form);
  const manquants = aCompleter(lignes, await api(`/api/e/stock?magasin_id=${magasin}`));
  form._origine = null;
  viderBon(form);
  for (const x of manquants) await ajouterLigneBon(form, { article: await api(`/api/e/article/${x.article_id}`), quantite: x.quantite, note: `${nf.format(x.reste)} à l'arrivée` });
  if (!manquants.length) await ajouterLigneBon(form);
  $("#pb-message").innerHTML = manquants.length ? "" : `<span class="message">Tout y est déjà au maximum.</span>`;
  majBon(form);
  dessinerPropositions(form);
}

/** Articles de la dotation de l'UF : quantités à saisir (vides rendus, relevé), ou dotation entière à mettre en place. */
async function chargerDotation(form, complete) {
  if (lignesSaisies(form).length && !(await demander("Remplacer les lignes déjà saisies ?", "Remplacer"))) return;
  viderBon(form);
  if (!form.elements.motif.value) form.elements.motif.value = complete ? "Mise en place de la dotation" : "Renouvellement de dotation";
  for (const [id, quantite] of form._dotation) await ajouterLigneBon(form, { article: await api(`/api/e/article/${id}`), quantite: complete ? quantite : "" });
  $(".pb-qte", form).focus();
}

/** Ce que la dotation de l'UF dit d'une ligne : [rappel, dépassement]. Une sortie nominative n'y est pas tenue. */
function dotationLigne(form, article, quantite) {
  const d = form._type === "sortie" && form._dotation ? form._dotation.get(article.id) : undefined;
  if (d === undefined) return ["", ""];
  return [`dotation : ${enUnites(d, article.unite_stock)}`, quantite > d && !form.elements.sejour.value.trim() ? `Plus que la dotation (${enUnites(d, article.unite_stock)})` : ""];
}

async function chargerPerimes(form, lots) {
  if (lignesSaisies(form).length && !(await demander("Remplacer les lignes déjà saisies ?", "Remplacer"))) return;
  viderBon(form);
  if (!form.elements.motif.value) form.elements.motif.value = "Périmé";
  for (const id of new Set(lots.map((l) => l.article_id))) {
    await ajouterLigneBon(form, { article: await api(`/api/e/article/${id}`), lots: new Map(lots.filter((l) => l.article_id === id).map((l) => [l.id, Number(l.quantite)])) });
  }
}

// ------------------------------------------------------------------ Lignes

/** `init` : { article (fiche), quantite (unités de stock), lots (ligne de stock → quantité), note }. */
async function ajouterLigneBon(form, init = {}) {
  const tr = document.createElement("tr");
  tr.innerHTML = `<td class="rc-article">${init.article ? "" : await comboHtml("article_id", "article", "", { placeholder: "Article en stock…" })}</td>
    <td class="pb-dispo"></td><td class="rc-qte"><input type="text" inputmode="decimal" class="pb-qte" placeholder="Qté" aria-label="Quantité"><select class="pb-unite" title="Unité de la quantité"></select><div class="soit"></div></td>
    <td class="pb-lots"></td><td><button type="button" class="discret icone" title="Retirer cette ligne">✕</button></td>`;
  $("tbody", form).append(tr);
  const combo = $(".combo", tr), permis = form._type === "sortie" ? { _permet: "delivrable" } : {};
  if (combo) activerCombo(combo, () => (form.elements.depuis.value ? { actif: "true", _en_stock: form.elements.depuis.value, ...permis } : { actif: "true", _en_stock_lieu: etat.lieu.id, ...permis }),
    async (id) => { if (id) { await poserArticleBon(form, tr, { article: await api(`/api/e/article/${id}`) }); $(".pb-qte", tr).focus(); } });
  // Quantité changée : les lots se répartissent de nouveau d'office.
  const repartir = () => { if (tr._p) Object.assign(tr._p, { lots: null, ouvert: false }); majBon(form); };
  $(".pb-qte", tr).addEventListener("input", repartir);
  $(".pb-unite", tr).addEventListener("change", repartir);
  // Entrée sur la quantité : article suivant.
  $(".pb-qte", tr).addEventListener("keydown", async (ev) => {
    if (ev.key !== "Enter") return;
    const suivant = tr.nextElementSibling || (await ajouterLigneBon(form));
    $(suivant._p ? ".pb-qte" : ".combo-texte", suivant).focus();
  });
  $("button.icone", tr).addEventListener("click", async () => { tr.remove(); if (!$("tbody tr", form)) await ajouterLigneBon(form); majBon(form); });
  if (init.article) await poserArticleBon(form, tr, init);
  return tr;
}

// Article à plusieurs produits : le lot pris dit lequel sort. Les conditionnements de même nom et de même contenu ne font
// qu'un choix ; à l'enregistrement, chaque lot reçoit celui de son produit (sinon la quantité part en unités de stock).

/** Produit entré sous ce lot ; null s'il est inconnu, ou si deux produits ont le même n° de lot. */
function produitDuLot(connus, { lot, gtin }) {
  const ids = new Set(connus.filter((x) => lot && x.lot === lot && x.reference_id && (!gtin || x.gtin === gtin)).map((x) => x.reference_id));
  return ids.size === 1 ? [...ids][0] : null;
}

const memeConditionnement = (a, b) => a.libelle === b.libelle && Number(a.quantite) === Number(b.quantite);

/** Conditionnements à proposer, sans doublon d'un produit à l'autre. */
function unitesProposees(conds) {
  const utiles = conds.filter((k) => Number(k.quantite) > 1);
  return utiles.filter((k, i) => utiles.findIndex((x) => memeConditionnement(x, k)) === i);
}

/** Choix de la liste qui vaut ce conditionnement. */
function uniteProposee(conds, id) {
  const k = conds.find((x) => String(x.id) === String(id));
  return k && unitesProposees(conds).find((x) => memeConditionnement(x, k));
}

/** Conditionnement choisi, chez le produit du lot ; null si ce produit ne l'a pas, ou si l'on ne sait pas duquel il s'agit. */
function conditionnementDuLot(conds, choisi, produit) {
  const k = conds.find((x) => String(x.id) === String(choisi));
  if (!k) return null;
  const memes = conds.filter((x) => memeConditionnement(x, k));
  return (produit ? memes.find((x) => x.reference_id === produit) : memes.length === 1 ? k : null) || null;
}

/** Nom du produit à montrer à côté d'un lot ; vide si l'article n'en a qu'un. */
function produitHtml(produits, id) {
  const p = produits.length > 1 && produits.find((x) => x.id === id);
  return p ? `${codeHtml(p.code)} ${esc(nomProduit(p, produits))}` : "";
}
const produitLigne = (tr, l) => produitDuLot(tr._p.connus, l);

async function poserArticleBon(form, tr, { article, quantite = "", lots = null, note = "" }) {
  const [conds, connus, produits] = await Promise.all(["conditionnement", "lot", "reference"].map((f) => api(`/api/e/${f}?article_id=${article.id}&limit=1000`)));
  const recues = form._origine ? form._origine.lignes.filter((m) => m.article_id === article.id) : [];
  tr._p = { article, conds, connus, produits, lots, note, stock: [], recues: recues.length ? recues : null };
  $(".rc-article", tr).innerHTML = `<a href="#article/${article.id}" data-tunnel="1">${codeHtml(article.code)} ${esc(article.designation)}</a>${
    ["stupefiant", "assimile_stupefiant"].includes(article.liste) ? ` <span class="badge petit alerte">stup.</span>` : ""}${statutHtml(article)}<div class="pb-risque"></div><div class="pb-indication"></div>`;
  $(".pb-unite", tr).innerHTML = `<option value="" data-q="1">${esc(article.unite_stock)}</option>${unitesProposees(conds).map((k) => `<option value="${k.id}" data-q="${k.quantite}">${esc(k.libelle)}</option>`).join("")}`;
  $(".pb-qte", tr).value = String(quantite).replace(".", ",");
  await chargerStockBon(form, tr);
  majBon(form);
}

/** Lots disponibles, dans l'ordre où les prendre : stock du destinataire d'abord, puis l'ordre de la convention entre achat et dépôt
 *  (`rang_sortie`, donné par la base), puis le premier à périmer. */
async function chargerStockBon(form, tr) {
  const depuis = form.elements.depuis.value, vers = form.elements.magasin_destination_id && form.elements.magasin_destination_id.value;
  const { recues } = tr._p;
  let lignes = await api(`/api/e/stock?${new URLSearchParams({ article_id: tr._p.article.id, limit: "1000", ...(depuis ? { magasin_id: depuis } : recues ? {} : { _lieu: etat.lieu.id }) })}`);
  if (recues) lignes = limiterAuRecu(recues, lignes);
  // On rend au fournisseur ce qui vient de ce circuit, et à lui seul ; on ne détruit que ce qui est à nous.
  if (form._type === "retour_fournisseur") {
    const f = form.elements.fournisseur_id.value;
    lignes = lignes.filter((l) => l.regime === form._regime && (form._regime === "propre" || !f || String(l.deposant_id) === f));
  } else if (form._type === "destruction") lignes = lignes.filter((l) => l.regime === "propre");
  tr._p.hybride = new Set(lignes.map((l) => l.regime)).size > 1;
  const autre = (l) => (form._etab && l.proprietaire_id !== form._etab ? 1 : 0);
  const rayon = form.elements.emplacement_destination_id && form.elements.emplacement_destination_id.value;
  tr._p.froid = ["transfert", "deplacement"].includes(form._type) ? await alerteConservation(tr._p.article, vers || depuis, rayon) : "";
  // Article que le site d'arrivée n'utilise pas (référentiel) : la base le refuserait, autant le voir tout de suite.
  tr._p.refus = form._type === "transfert" && vers && !(await api(`/api/e/article?${new URLSearchParams({ code: tr._p.article.code, _utilisable_magasin: vers })}`)).length
    ? "Le site d'arrivée n'utilise pas cet article : retirez la ligne" : "";
  await chargerIndications(form, tr);
  tr._p.stock = lignes.filter((l) => Number(l.quantite) > 0 && (form._type !== "transfert" || String(l.magasin_id) !== vers) && (!rayon || String(l.emplacement_id) !== rayon))
    .sort((a, b) => autre(a) - autre(b) || a.rang_sortie - b.rang_sortie || (a.peremption || "9999").localeCompare(b.peremption || "9999") || a.id - b.id);
}

/** Sortie d'un médicament en sus : ses indications, selon l'activité de l'UF servie (rien à demander sinon). */
async function chargerIndications(form, tr) {
  const uf = form._type === "sortie" && form.elements.uf_id && form.elements.uf_id.value, zone = $(".pb-indication", tr);
  const choisie = uf && $("select", zone) ? $("select", zone).value : "";
  const d = uf ? await api(`/api/indications?article_id=${tr._p.article.id}&uf_id=${uf}`) : null;
  tr._p.enSus = d && (d.demander || d.couteux || d.dmi) ? d : null;
  const badge = d && (d.en_sus ? "en sus" : d.dmi ? "DMI en sus" : d.couteux ? "coûteux HAD" : ""), garde = d && [...d.indications, ...d.derogatoires].some((i) => i.code === choisie) ? choisie : "";
  zone.innerHTML = tr._p.enSus ? `${badge ? `<span class="badge petit attention">${badge}</span> ` : ""}${d.demander ? choixIndication(d, garde) : ""}` : "";
}
const indicationLigne = (tr) => ($(".pb-indication select", tr) || { value: "" }).value;

/** Délivrance d'un médicament à risque (liste de la PUI, ou du service servi) : pourquoi il l'est ; vide sinon. */
const risqueLigne = (form, article) => (["sortie", "transfert"].includes(form._type) ? motifRisque(article, form._risques || new Map()) : "");

const perime = (l) => !!l.peremption && l.peremption < aujourdhuiIso();
const quantiteBon = (tr) => (nombreSaisi($(".pb-qte", tr).value) || 0) * contenuUnite($(".pb-unite", tr));

/** Un n° de série, une pièce prêtée (pour une intervention précise), ou un lot périmé qu'on ne détruit pas, ne se prend pas d'office. */
const prisDOffice = (form, tr, l) => !l.numero_serie && (l.regime !== "pret" || form._type === "retour_fournisseur") && (!perime(l) || form._type === "destruction" || (!!tr._p.recues && form._type === "retour_fournisseur"));

/** Lots pris pour la quantité demandée ; ceux du produit scanné (`produitLu`) d'abord. */
function repartirBon(form, tr) {
  const { lots, stock, produitLu } = tr._p;
  if (lots) return { prises: stock.filter((l) => lots.get(l.id) > 0).map((l) => ({ l, q: lots.get(l.id) })), manque: 0 };
  let reste = quantiteBon(tr);
  const prises = [];
  const lu = (l) => (produitLigne(tr, l) === produitLu ? 1 : 0);
  for (const l of produitLu ? [...stock].sort((a, b) => lu(b) - lu(a)) : stock) {
    if (reste < 1e-9) break;
    if (!prisDOffice(form, tr, l)) continue;
    const q = Math.min(reste, Number(l.quantite));
    prises.push({ l, q });
    reste = +(reste - q).toFixed(4);
  }
  return { prises, manque: reste };
}

const nomLot = (l) => `${l.numero_serie ? `n° ${esc(l.numero_serie)} · ` : ""}${esc(l.lot || "sans lot")}${l.peremption ? ` · <span class="${classePeremption(l.peremption)}">${dateFr(l.peremption)}</span>` : ""} · ${esc(decouper(l._l_magasin_id)[1])}`;

/** Boîte scannée sans son lot : ajoute `n` unités prises sur les lots de ce produit, pas d'un autre (lots au produit inconnu en
 *  dernier). Rend ce qui manque ; rien n'est ajouté s'il manque quelque chose. */
function prendreProduit(form, tr, produit, n) {
  const lots = new Map(repartirBon(form, tr).prises.map((x) => [x.l.id, x.q]));
  let reste = n;
  for (const voulu of [produit, null]) {
    for (const l of tr._p.stock) {
      if (reste < 1e-9 || produitLigne(tr, l) !== voulu || !prisDOffice(form, tr, l)) continue;
      const q = Math.min(reste, Number(l.quantite) - (lots.get(l.id) || 0));
      if (q > 0) { lots.set(l.id, +((lots.get(l.id) || 0) + q).toFixed(4)); reste = +(reste - q).toFixed(4); }
    }
  }
  if (reste < 1e-9) tr._p.lots = lots;
  return reste;
}

/** Lot et, si l'article en a plusieurs, son produit. */
function lotBon(tr, l) {
  const p = produitHtml(tr._p.produits, produitLigne(tr, l));
  return (tr._p.hybride || l.regime !== "propre" ? `${regimeHtml(l.regime, true)} ` : "") + nomLot(l) + (p ? ` · <span class="pb-produit">${p}</span>` : "");
}

function majBon(form) {
  let n = 0;
  for (const tr of $$("tbody tr", form)) {
    if (!tr._p) continue;
    const { stock, article, lots, note, recues } = tr._p, utiles = stock.filter((l) => form._type === "destruction" || (recues && form._type === "retour_fournisseur") || !perime(l));
    const total = utiles.reduce((s, l) => s + Number(l.quantite), 0);
    $(".pb-dispo", tr).innerHTML = `<b class="${total ? "" : "ac-bas"}">${nf.format(total)}</b> ${esc(article.unite_stock)}${note ? `<div class="discret">${esc(note)}</div>` : recues ? `<div class="discret">sur ${nf.format(recues.reduce((s, m) => s + Number(m.quantite), 0))} reçus</div>` : ""}`;
    if (lots) { $(".pb-unite", tr).value = ""; $(".pb-qte", tr).value = String(+[...lots.values()].reduce((s, q) => s + q, 0).toFixed(4) || "").replace(".", ","); }
    const { prises, manque } = repartirBon(form, tr), q = quantiteBon(tr);
    if (prises.length) n++;
    const [dotation, depasse] = dotationLigne(form, article, q);
    if (dotation) $(".pb-dispo", tr).insertAdjacentHTML("beforeend", `<div class="${depasse ? "pb-manque" : "discret"}">${esc(depasse || dotation)}</div>`);
    const risque = risqueLigne(form, article);
    $(".pb-risque", tr).innerHTML = risque ? `<span class="badge petit alerte">⚠ À risque</span> <span>${esc(risque)}</span>` : "";
    $(".soit", tr).textContent = q && contenuUnite($(".pb-unite", tr)) > 1 ? `= ${enUnites(q, article.unite_stock)}` : "";
    if (tr._p.ouvert) {
      // En train de saisir lot par lot : les cases restent en place.
      if (!$(".pb-lot", tr)) {
        $(".pb-lots", tr).innerHTML = stock.map((l) => `<label class="pb-lot"><input type="text" inputmode="decimal" data-id="${l.id}" value="${String((prises.find((x) => x.l === l) || {}).q || "").replace(".", ",")}"> / ${nf.format(Number(l.quantite))} · ${lotBon(tr, l)}</label>`).join("")
          + `<button type="button" class="petit">Terminé</button>`;
        for (const el of $$("input", tr.children[3])) el.addEventListener("input", () => {
          tr._p.lots = new Map($$(".pb-lot input", tr).map((x) => [Number(x.dataset.id), nombreSaisi(x.value) || 0]));
          majBon(form);
        });
        $(".pb-lots button", tr).addEventListener("click", () => { tr._p.ouvert = false; majBon(form); });
      }
    } else {
      const serie = stock.some((l) => l.numero_serie);
      $(".pb-lots", tr).innerHTML = prises.map((x) => `<div>${prises.length > 1 ? `<b>${nf.format(x.q)}</b> × ` : ""}${lotBon(tr, x.l)}</div>`).join("")
        + (tr._p.refus ? `<div class="pb-manque">${esc(tr._p.refus)}</div>` : "")
        + (tr._p.froid ? `<div class="pb-manque">${esc(tr._p.froid)}</div>` : "")
        + (manque > 0 ? `<div class="pb-manque">${serie ? "Choisissez les n° de série" : `Il manque ${enUnites(manque, esc(article.unite_stock))}`}</div>` : "")
        + (stock.length > 1 || serie || (stock.length && manque > 0) ? `<button type="button" class="petit discret">Choisir les lots</button>` : "");
      const b = $(".pb-lots button", tr);
      if (b) b.addEventListener("click", () => { tr._p.ouvert = true; majBon(form); $(".pb-lots input", tr).focus(); });
    }
    tr.classList.toggle("rc-erreur", manque > 0);
  }
  etat.modifie = n > 0;
  $("#pb-valider").textContent = `${(form._regime || "propre") !== "propre" ? "Rendre" : PREPARATIONS[form._type].verbe}${n > 1 ? ` les ${n} articles` : ""}`;
}

function activerScanBon(form) {
  const barre = $(".scan-barre", form);
  ecouterScan(barre, async (lu, dire) => {
    const depuis = form.elements.depuis.value;
    const a = await articleScanne(barre, lu, dire, { magasin: etat.lieu.id, stock: depuis ? { magasin_id: depuis } : { _lieu: etat.lieu.id }, sortie: true,
      deja: new Set($$("tbody tr", form).filter((x) => x._p).map((x) => x._p.article.id)) });
    if (!a) return;
    let tr = $$("tbody tr", form).find((x) => x._p && x._p.article.id === a.id);
    if (!tr) {
      for (const x of $$("tbody tr", form)) if (!x._p) x.remove();
      tr = await ajouterLigneBon(form, { article: await api(`/api/e/article/${a.id}`) });
    }
    // Deux produits scannés sur la même ligne : plus de préférence si la quantité est retapée.
    const deja = quantiteBon(tr) > 0, produit = tr._p.produits.length > 1 && a.reference_id;
    const n = !lu.serie && a.conditionnement ? Number(a.conditionnement.quantite) : 1;
    // Lot lu : c'est lui qui sort, pas celui qu'on aurait proposé.
    const l = (lu.lot || lu.serie) && tr._p.stock.find((s) => (!lu.lot || s.lot === lu.lot) && (!s.numero_serie || s.numero_serie === lu.serie));
    if ((lu.lot || lu.serie) && !l) { dire(`${a.code} : le lot ${lu.lot || lu.serie} n'est pas en stock ici.`, "erreur"); majBon(form); return; }
    if (l) {
      const lots = new Map(repartirBon(form, tr).prises.map((x) => [x.l.id, x.q])), q = (lots.get(l.id) || 0) + n;
      if (q > Number(l.quantite)) { dire(`${a.code} : il n'y a que ${nf.format(Number(l.quantite))} du lot ${l.lot || l.numero_serie}.`, "erreur"); return; }
      tr._p.lots = lots.set(l.id, q);
      if (lu.gs1) (tr._p.iud ??= new Map()).set(l.id, lu.gs1);  // identifiant lu sur le dispositif, suivi jusqu'au patient
    } else if (produit) {
      const manque = prendreProduit(form, tr, produit, n);
      if (manque > 0) { dire(`${a.code} : il manque ${enUnites(manque, tr._p.article.unite_stock)} du produit scanné (${nomProduit(tr._p.produits.find((x) => x.id === produit), tr._p.produits)}) en stock ici.`, "erreur"); majBon(form); return; }
    } else {
      const avant = quantiteBon(tr);
      tr._p.lots = null;
      $(".pb-unite", tr).value = "";
      $(".pb-qte", tr).value = String(avant + n).replace(".", ",");
    }
    if (produit) tr._p.produitLu = deja && tr._p.produitLu !== produit ? null : produit;
    tr._p.ouvert = false;
    majBon(form);
    dire(`${a.code} – ${a.designation}${lu.lot ? ` · lot ${lu.lot}` : ""} · ${enUnites(quantiteBon(tr), tr._p.article.unite_stock)}`, "ok");
  });
}

async function enregistrerBon(form) {
  const zone = $("#pb-message"), t = PREPARATIONS[form._type], lignes = [], de = [], recap = [];
  const remplacement = !!form._origine && !!form.elements.remplacement && form.elements.remplacement.checked;
  const dire = (m) => { zone.innerHTML = `<span class="message erreur">${esc(m)}</span>`; };
  if ($(".scan-choix", form)) return dire("Choisissez d'abord l'article scanné");
  for (const [col, , lib] of t.champs) if (lib.endsWith("*") && !form.elements[col].value.trim()) return dire(`À remplir : ${lib.replace(" *", "").toLowerCase()}`);
  for (const tr of $$("tbody tr", form)) {
    if (!tr._p) continue;
    const { prises, manque } = repartirBon(form, tr), k = $(".pb-unite", tr), coef = contenuUnite(k);
    if (prises.length && tr._p.enSus && tr._p.enSus.obligatoire && manqueEnSus(form.elements.sejour.value, indicationLigne(tr), tr._p.enSus)) {
      tr.scrollIntoView({ block: "center" });
      return dire(`${tr._p.article.designation} : produit en sus, ${manqueEnSus(form.elements.sejour.value, indicationLigne(tr), tr._p.enSus)} à indiquer`);
    }
    if (prises.length && tr._p.refus) { tr.scrollIntoView({ block: "center" }); return dire(`${tr._p.article.designation} : ${tr._p.refus.toLowerCase()}`); }
    if (manque > 0) { tr.scrollIntoView({ block: "center" }); return dire(`${tr._p.article.designation} : quantité non couverte par le stock`); }
    for (const { l, q, recue } of tr._p.recues && form._type === "retour_fournisseur" ? partagerRecu(tr._p.recues, prises) : prises) {
      const produit = (recue && recue.reference_id) || produitLigne(tr, l), boite = conditionnementDuLot(tr._p.conds, k.value, produit);
      lignes.push({ article_id: l.article_id, indication: indicationLigne(tr), magasin_source_id: l.magasin_id, emplacement_source_id: l.emplacement_id, proprietaire_id: l.proprietaire_id,
        regime: l.regime, deposant_id: l.deposant_id, pret_id: l.pret_id,
        lot: l.lot, numero_serie: l.numero_serie, peremption: l.peremption, iud: tr._p.iud && tr._p.iud.get(l.id),
        ...(form._type === "deplacement" ? { magasin_destination_id: l.magasin_id } : {}),
        ...(recue ? { retour_de_id: recue.id, commande_ligne_id: remplacement ? recue.commande_ligne_id : null } : {}),
        ...(boite && Number.isInteger(+(q / coef).toFixed(6)) ? { conditionnement_id: boite.id, nombre: Math.round(q / coef) } : { quantite: q }) });
      de.push(tr);
      const risque = risqueLigne(form, tr._p.article);
      const manque = tr._p.enSus && manqueEnSus(form.elements.sejour.value, indicationLigne(tr), tr._p.enSus);
      const depasse = dotationLigne(form, tr._p.article, quantiteBon(tr))[1];
      recap.push({ alerte: [manque && `En sus, ${manque} à indiquer pour la facturation`, esc(depasse)].filter(Boolean).join(" · "), risque: risque && tr._p.article.designation, article: `${codeHtml(tr._p.article.code)} ${esc(tr._p.article.designation)}${risque ? ` <span class="badge petit alerte" title="${esc(risque)}">⚠ À risque</span>` : ""}`, lot: [lotRecap(l), produitHtml(tr._p.produits, produit)].filter(Boolean).join("<br>"), lieu: avecCodes(l._l_magasin_id || ""),
        quantite: esc(enUnites(q, tr._p.article.unite_stock)) });
    }
  }
  if (!lignes.length) return dire("Indiquez au moins un article et sa quantité.");
  return envoyerBon(form, t, lignes, de, recap, async () => {
    if (form._origine) {
      form._origine = null;
      remplirCombo("fournisseur_id", "", "", form);
    }
    viderBon(form);
    await ajouterLigneBon(form);
    majBon(form);
    await dessinerPropositions(form);
  });
}

/** Lot, série et péremption d'une ligne de récapitulatif. */
const lotRecap = (l) => [l.numero_serie && `n° ${esc(l.numero_serie)}`, l.lot ? esc(l.lot) : "",
  l.peremption && `<span class="${classePeremption(l.peremption)}">${dateFr(l.peremption)}</span>`].filter(Boolean).join(" · ");

/** Enregistre un bon après relecture : `de` donne la ligne à l'écran de chaque ligne envoyée, `recap` ce qui s'en affiche,
 *  `vider` prépare le bon suivant. */
async function envoyerBon(form, t, lignes, de, recap, vider) {
  const zone = $("#pb-message"), corps = { type: form._type, lignes };
  if (form._bon) corps.bon_id = form._bon.id;
  for (const [col, cible] of t.champs) { const v = form.elements[col].value; corps[col] = cible && v ? Number(v) : v; }
  const entete = t.champs.map(([col, cible, lib]) => [lib.replace(" *", ""), cible ? avecCodes(texteCombo(col, form)) : esc(form.elements[col].value.trim()) + (col === "sejour" && form._sejour ? ` · <b>${esc(form._sejour.patient)}</b>` : "")]);
  const destruction = form._type === "destruction", aRisque = [...new Set(recap.map((x) => x.risque).filter(Boolean))];
  if (!(await recapituler({ titre: `${t.titre} : à relire avant d'enregistrer`, entete, lignes: recap, danger: destruction,
    notes: [...(form._ecartSejour ? [`⚠ ${esc(form._ecartSejour)}.`] : []), ...(aRisque.length ? [`⚠ Médicament${aRisque.length > 1 ? "s" : ""} à risque : vérifiez produit, dosage et quantité de ${esc(aRisque.join(", "))}.`] : []), destruction ? "Le stock est retiré définitivement." : "Le stock change à l'enregistrement ; le bon ne se modifie plus."],
    oui: recap.length > 1 ? `${t.verbe} (${recap.length} lignes)` : t.verbe }))) return;
  $("#pb-valider").disabled = true;
  try {
    const faits = await api("/api/bon", { method: "POST", body: JSON.stringify(corps) }), bon = faits[0]._bon;
    etat.nav.cle = null;
    etat.modifie = false;
    if (form._bon) { location.hash = `#bon/${bon}`; return; }
    zone.innerHTML = "";
    $("#pb-resultat").innerHTML = `<div class="prix-connus"><div class="prix-connus-tete"><strong>Bon <a href="#bon/${esc(bon)}">${esc(bon)}</a> enregistré</strong><span class="compte">${pluriel(faits.length, "ligne")}</span><span class="espace"></span>
      <a class="bouton petit" href="#imprimer_bon/${esc(bon)}">Imprimer</a>
      <a class="bouton petit" href="#preparer?type=${form._type}&amp;copie=${esc(bon)}" title="Nouveau bon avec le même destinataire, les mêmes articles et quantités">Refaire ce bon</a></div></div>`;
    // Bon suivant : le séjour et le prescripteur ne se reportent pas d'un patient à l'autre.
    for (const c of ["sejour", "prescripteur", "etat_administration"]) if (form.elements[c]) { form.elements[c].value = ""; form.elements[c].dispatchEvent(new Event("change", { bubbles: true })); }
    await vider();
  } catch (err) {
    const n = Number((/^Ligne (\d+)/.exec(err.message) || [])[1]);
    if (n && de[n - 1]) { de[n - 1].classList.add("rc-erreur"); de[n - 1].scrollIntoView({ block: "center" }); }
    zone.innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
  }
  $("#pb-valider").disabled = false;
}
