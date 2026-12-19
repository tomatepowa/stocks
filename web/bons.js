// Documents de stock : fiche d'une réception (REC…) et d'un bon (sortie SOR…, transfert TRF…, retour fournisseur RTF…).
// Chaque ligne est un mouvement de stock : elle n'a pas de page à elle, son détail se déplie dans le document.
"use strict";

/** Étape du menu où se range un bon. */
const BONS = { sortie: ["Distribuer"], retour_service: ["Distribuer"], transfert: ["Distribuer"], deplacement: ["Stocker"],
  destruction: ["Stocker"], inventaire: ["Stocker"], retour_fournisseur: ["Recevoir"] };

/** Ligne de l'historique, du registre, d'un rappel… : ouvre son document, sur cette ligne. */
async function ouvrirLigneStock(cle) {
  const adresse = etat.hash;
  if (cle === "nouveau") { router("#mouvement"); return; }
  let m;
  try { m = await api(`/api/e/mouvement/${encodeURIComponent(cle)}`); }
  catch (err) { $("#page").innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (etat.hash !== adresse) return;
  etat.ligneVisee = m.id;
  router(m.bon_id ? `#bon/${m.bon_id}` : `#reception/${m.reception_id}`);
}

/** Déjà lisible dans le tableau, ou sans intérêt pour qui lit le document. */
const DEJA_LU = new Set(["numero", "code", "circuit", "article_id", "quantite", "nombre", "conditionnement_id", "contenance", "unite_stock", "saisi_en",
  "lot", "numero_serie", "peremption", "bon_id", "reception_id", "renvoye", "etablissement_id", "type", "hors_regle", "document", "commande_ligne_id"]);

async function detailLigne(m) {
  const morceaux = [];
  // Refaire seulement cette ligne : même article, même quantité, même destinataire.
  const type = m.type.startsWith("inventaire") ? "inventaire" : m.type;
  morceaux.push(`<a class="bouton petit" href="${m.reception_id ? `#receptionner?copie=${m.reception_id}&amp;ligne=${m.id}`
    : `#preparer?type=${type}&amp;copie=${m.bon_id}&amp;ligne=${m.id}`}">${m.reception_id ? "Réceptionner" : "Refaire"} cette ligne</a>`);
  for (const c of etat.entites.mouvement.champs) {
    const v = m[c.col];
    if (DEJA_LU.has(c.col) || v === null || v === undefined || v === "" || v === false) continue;
    const texte = c.genre === "ref" ? `<a href="#${c.extra}/${v}">${avecCodes(await etiquette(c.extra, v))}</a>` : avecCodes(afficher(c, v));
    morceaux.push(`<span><em>${esc(c.libelle.replace(/^Ou p/, "P"))} :</em> ${texte}</span>`);
  }
  return morceaux.join("");
}

/** « Détail » déplie une ligne ; celle qu'on cherchait est dépliée et surlignée d'office. */
function lierLignesDocument(zone, lignes) {
  activerTableau($(".lignes-document", zone));
  for (const b of $$("[data-detail]", zone)) {
    b.addEventListener("click", async () => {
      const tr = b.closest("tr"), suite = tr.nextElementSibling;
      if (suite && suite.classList.contains("ligne-detail")) { suite.remove(); return; }
      const html = await detailLigne(lignes.find((m) => String(m.id) === b.dataset.detail));
      tr.insertAdjacentHTML("afterend", `<tr class="ligne-detail"><td colspan="${tr.children.length}">${html}</td></tr>`);
    });
  }
  const visee = etat.ligneVisee && $(`[data-detail="${etat.ligneVisee}"]`, zone);
  etat.ligneVisee = null;
  if (!visee) return;
  visee.closest("tr").classList.add("ligne-visee");
  visee.click();
  if (lignes.length > 5) visee.closest("tr").scrollIntoView({ block: "center" });
}

/** Tableau des lignes d'un document ; `prix(m)`, s'il est donné, remplit une colonne « Prix HT ». */
function lignesDocument(lignes, titreLieu, lieu, valeur, prix = null) {
  // Une information par colonne ; celles qui ne servent à aucune ligne de ce document n'y sont pas.
  const serie = lignes.some((m) => m.numero_serie), saisi = lignes.some((m) => m.saisi_en), renvoye = lignes.some((m) => Number(m.renvoye));
  return `<table class="lignes-document"><thead><tr><th>Article</th><th>Désignation</th><th>Lot</th>${serie ? "<th>N° de série</th>" : ""}<th>Péremption</th><th>${titreLieu}</th><th class="num">Quantité</th>${
    saisi ? "<th>Saisi en</th>" : ""}${renvoye ? `<th class="num">Renvoyé</th>` : ""}${prix ? `<th class="num">Prix HT</th>` : ""}<th class="num">Montant HT</th><th data-fixe></th></tr></thead><tbody>
    ${lignes.sort((a, b) => a.id - b.id).map((m) => {
      const a = lireArticle(m._l_article_id), [code, lib] = a ? [a.code, a.lib] : decouper(m._l_article_id);
      return `<tr><td><a href="#article/${m.article_id}">${codeHtml(code)}</a></td><td><a href="#article/${m.article_id}">${esc(lib)}</a>${m.hors_regle ? ` <span class="badge petit alerte">Hors règle</span>` : ""}</td>
        <td>${esc(m.lot || "")}</td>${serie ? `<td>${esc(m.numero_serie || "")}</td>` : ""}<td class="${classePeremption(m.peremption)}" data-v="${m.peremption || ""}">${dateFr(m.peremption)}</td>
        <td class="texte">${avecCodes(lieu(m) || "")}</td><td class="num">${m.type === "inventaire_moins" ? "−" : ""}${esc(enUnites(m.quantite, m.unite_stock))}</td>${
        saisi ? `<td class="texte">${esc(m.saisi_en || "")}</td>` : ""}${renvoye ? `<td class="num ac-bas">${Number(m.renvoye) ? nf.format(Number(m.renvoye)) : ""}</td>` : ""}
        ${prix ? `<td class="num">${prix(m)}</td>` : ""}<td class="num">${valeur(m) === null ? "" : euros(m.quantite * valeur(m))}</td><td><button type="button" class="petit discret" data-detail="${m.id}">Détail</button></td></tr>`;
    }).join("")}</tbody></table>`;
}

/** Fil des documents liés : commande → réception → retour au fournisseur → réception de remplacement.
 *  Celui qu'on regarde est marqué ; rien quand le document est seul. */
async function filDocuments(document, id) {
  const ch = await api(`/api/chaine/${document}/${id}`).catch(() => null);
  if (!ch) return "";
  const jour = (v) => new Date(v).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit" });
  const noeud = (doc, d, quoi, detail) => {
    const ici = doc === document && d.id === id;
    return `<a class="fd-doc${ici ? " ici" : ""}" href="#${doc}/${d.code}" style="--c:${IDENTITE[doc][0]}"${ici ? ` aria-current="page"` : ""}>
      <small>${quoi}</small>${codeHtml(d.code)}<span>${detail}</span></a>`;
  };
  const suite = [...ch.receptions.map((r) => ({ ...r, doc: "reception" })), ...ch.retours.map((b) => ({ ...b, doc: "bon" }))]
    .sort((a, b) => new Date(a.le) - new Date(b.le) || a.id - b.id);
  const noeuds = [
    ...ch.commandes.map((k) => noeud("commande", k, "Commande", `${k.le ? `${jour(k.le)} · ` : ""}${esc(choixLibelle("commande", "statut", k.statut))}`)),
    ...suite.map((d) => d.doc === "reception"
      ? noeud("reception", d, d.remplacement ? "Remplacement" : "Réception", `${jour(d.le)} · ${pluriel(d.articles, "article")}${d.document ? ` · BL ${esc(d.document)}` : ""}`)
      : noeud("bon", d, "Retour fournisseur", `${jour(d.le)}${d.renvoie.length ? ` · renvoie ${d.renvoie.map(esc).join(", ")}` : ""}${d.attend ? " · remplacement attendu" : ""}`)),
  ];
  if (noeuds.length < 2) return "";
  return `<nav class="fil-docs" aria-label="Documents liés">${noeuds.join(`<span class="fd-fleche" aria-hidden="true">→</span>`)}</nav>`;
}

/** Prix de chaque ligne reçue, au conditionnement (« 28,08 € / boîte », le prix au comprimé dessous) : celui de la saisie,
 *  sinon celui de la ligne de commande (reçu à l'unité, commandé en boîtes) ; à l'unité de stock s'il n'y en a pas. */
async function prixReception(lignes, commandes) {
  const parLigne = new Map(commandes.flatMap((c) => c.lignes.map((l) => [l.id, l])));
  const ids = [...new Set(lignes.map((m) => m.conditionnement_id).filter(Boolean))];
  const [conds, formes] = await Promise.all([Promise.all(ids.map((id) => api(`/api/e/conditionnement/${id}`).catch(() => null))), formesConditionnement()]);
  const parCond = new Map(conds.filter(Boolean).map((k) => {
    const f = formes.get(k.forme_id) || {};
    return [k.id, { conditionnement_id: k.id, conditionnement: k.libelle, niveau: k.niveau, forme: f.libelle, formes: f.pluriel || f.libelle, contenance: k.quantite }];
  }));
  return (m) => {
    if (m.prix_unitaire === null || m.prix_unitaire === undefined) return "";
    const x = (m.conditionnement_id && parCond.get(m.conditionnement_id)) || parLigne.get(m.commande_ligne_id) || {};
    const contenance = m.conditionnement_id ? m.contenance || x.contenance : x.contenance;
    return prixParForme(m.prix_unitaire, x.conditionnement_id ? contenance : 1, x, m.unite_stock);
  };
}

/** Fiche d'une réception : ses lignes (lots, péremptions, rangement) et les commandes qu'elle sert. */
async function dessinerReception(r) {
  const zone = $("#bloc-reception");
  const codes = r.commandes ? r.commandes.split(", ") : [];
  const [lignes, commandes, fil] = await Promise.all([api(`/api/e/mouvement?reception_id=${r.id}&limit=1000`),
    Promise.all(codes.map(async (code) => api(`/api/commandes/${(await api(`/api/e/commande/${encodeURIComponent(code)}`)).id}`))),
    filDocuments("reception", r.id)]);
  const prix = await prixReception(lignes, commandes), achat = !r.regime || r.regime === "propre";
  if (!zone || !zone.isConnected) return;
  const restent = commandes.filter(commandeAttendue);
  // Où en est chaque commande servie par ce colis.
  const frises = commandes.map((c) => `${commandes.length > 1 ? `<div class="frise-titre">Commande <a href="#commande/${c.id}">${codeHtml(c.code)}</a></div>` : ""}${friseCommande(c, r.id)}`).join("");
  // Close : tout est renvoyé, ou plus rien n'est attendu des commandes qu'elle sert.
  const toutRenvoye = !lignes.some((m) => Number(m.renvoye) < Number(m.quantite));
  marquerClos(zone, toutRenvoye || (!!r.commandes && !restent.length));
  zone.innerHTML = `${frises}<div class="prix-connus-tete cd-tete"><strong>${pluriel(lignes.length, "ligne")}${achat ? ` · ${euros(r.montant)} HT` : ""}</strong>${achat ? "" : regimeHtml(r.regime)}${r.regime === "pret" ? `<span>Intervention le <b>${dateFr(r.intervention_le)}</b>${r.commentaire ? ` · ${esc(r.commentaire)}` : ""}</span>` : ""}
      ${fil ? "" : r.commandes ? `<span>Commande${r.commandes.includes(",") ? "s" : ""} : ${r.commandes.split(", ").map((c) => `<a href="#commande/${c}">${codeHtml(c)}</a>`).join(", ")}</span>` : `<span class="discret">Réception directe, sans commande</span>`}<span class="espace"></span>
      <a class="bouton" href="#receptionner?copie=${r.code}" title="Nouveau colis avec le même fournisseur, les mêmes articles et quantités, à modifier avant d'enregistrer">Réceptionner la même chose</a>
      ${!toutRenvoye ? `<a class="bouton" href="#preparer?type=retour_fournisseur&amp;reception=${r.code}" title="Reprend tout ce qui a été reçu et se trouve encore en stock">${achat ? "Renvoyer" : "Rendre"} au fournisseur</a>
        ${r.regime === "pret" ? `<a class="bouton" href="#receptionner?regime=pose">Poser une pièce</a>` : ""}
        ${commandes.filter((c) => pourAutreMagasin(c) && c.magasin_id !== r.magasin_id).map(lienDestination).join("")}
        <a class="bouton" href="#preparer?type=transfert&amp;reception=${r.code}" title="Envoyer tout ce colis vers un autre magasin ou un autre site">Transférer</a>` : `<span class="badge petit gris">Entièrement renvoyée</span>`}</div>
    ${fil}${restent.map((c) => `<div class="rc-commande" data-commande="${c.id}"><span>${codeHtml(c.code)} : il reste ${pluriel(resteALivrer(c), "article")} à livrer</span><span class="espace"></span>
      <a class="bouton petit" href="#receptionner/${c.code}">Réceptionner le reste</a><button type="button" class="petit">Le reste n'arrivera pas</button></div>`).join("")}
    ${lignesDocument(lignes, "Rangé à", (m) => m._l_magasin_destination_id, (m) => m.prix_unitaire, prix)}`;
  lierLignesDocument(zone, lignes);
  for (const b of $$(".rc-commande button", zone)) {
    b.addEventListener("click", async () => {
      const c = restent.find((x) => String(x.id) === b.parentElement.dataset.commande);
      try { if (await nePlusAttendre(c)) dessinerReception(r); } catch (err) { message(err.message, "erreur"); }
    });
  }
}

/** Fiche d'un bon : ses lignes ; le jour même, on peut en ajouter pour le même destinataire. */
async function dessinerBon(b) {
  marquerMenu("bon", BONS[b.type][0]);
  const zone = $("#bloc-bon");
  const [lignes, fil, patient] = await Promise.all([api(`/api/e/mouvement?bon_id=${b.id}&limit=1000`), b.type === "retour_fournisseur" ? filDocuments("bon", b.id) : "", patientDuBon(b)]);
  if (!zone || !zone.isConnected) return;
  // Bon tout entier en dépôt ou en prêt : il se lit dans son circuit.
  if (lignes.length && lignes.every((m) => m.regime !== "propre")) marquerCircuit("depot");
  const duJour = new Date(b.le).toDateString() === new Date().toDateString();
  const valeur = lignes.reduce((n, m) => n + (m.type === "inventaire_moins" ? -1 : 1) * m.quantite * (m.valeur_unitaire || 0), 0);
  zone.innerHTML = `<div class="prix-connus-tete cd-tete"><strong>${pluriel(lignes.length, "ligne")} · ${euros(valeur)} HT</strong>${patient ? `<span>Patient : ${patient}</span>` : ""}<span class="espace"></span>
      ${duJour ? `<a class="bouton" href="#preparer?type=${b.type}&amp;bon=${b.code}">＋ Ajouter des lignes</a>` : ""}
      <a class="bouton" href="#imprimer_bon/${b.code}" title="Bon à joindre à la marchandise et à faire signer">Imprimer</a>
      <a class="bouton" href="#preparer?type=${b.type}&amp;copie=${b.code}" title="Nouveau bon avec le même destinataire, les mêmes articles et quantités, à modifier avant d'enregistrer">Refaire ce bon</a></div>
    ${fil}${lignesDocument(lignes, "Magasin", (m) => m._l_magasin_source_id || m._l_magasin_destination_id, (m) => m.valeur_unitaire)}`;
  lierLignesDocument(zone, lignes);
}

// ------------------------------------------------------------------ Bon à imprimer (#imprimer_bon/SOR000003)

/** Par type de bon : son titre, les deux parties (« De », « À ») et qui signe. */
const BONS_IMPRIMES = {
  sortie: ["Bon de délivrance", "Délivré par", "Délivré à", ["Préparé par", "Reçu dans le service par"]],
  transfert: ["Bon de transfert", "Départ", "Arrivée", ["Préparé par", "Reçu par"]],
  deplacement: ["Changement d'emplacement", "Magasin", "Rangé à", ["Rangé par"]],
  retour_service: ["Retour de service", "Repris par", "Rendu par", ["Rendu par", "Repris par"]],
  retour_fournisseur: ["Bon de retour au fournisseur", "Expéditeur", "Fournisseur", ["Préparé par", "Enlevé par (transporteur)"]],
  destruction: ["Bon de destruction", "Magasin", "", ["Détruit par", "Témoin"]],
  inventaire: ["Écarts d'inventaire", "Magasin", "", ["Compté par", "Validé par"]],
};

/** Médicaments à risque d'un service, en plus de la liste de la PUI : article → motif. */
async function risquesDuService(service) {
  return new Map(service ? (await api(`/api/e/risque_service?service_id=${service}&limit=1000`)).map((r) => [r.article_id, r.motif || ""]) : []);
}

/** Pourquoi un médicament est à risque ici : liste de la PUI, du service, ou les deux (vide : il ne l'est pas). */
function motifRisque(article, risques) {
  const duService = risques.has(article.id), motif = risques.get(article.id);
  const listes = [article.a_risque && "liste de la PUI", duService && `liste du service${motif ? ` : ${motif}` : ""}`].filter(Boolean);
  return listes.join(" · ");
}

async function bonImprimeHtml(b, lignes) {
  const [titre, de, a, signatures] = BONS_IMPRIMES[b.type], lire = (nom, id) => (id ? api(`/api/e/${nom}/${id}`) : null);
  const [etab, magasin, vers, uf, f] = await Promise.all([lire("etablissement", b.etablissement_id), lire("magasin", b.magasin_id),
    lire("magasin", b.magasin_destination_id), lire("uf", b.uf_id), lire("fournisseur", b.fournisseur_id)]);
  const [pui, service, siteVers] = await Promise.all([lire("pui", magasin.pui_id), lire("service", uf && uf.service_id),
    lire("etablissement", (uf || vers || {}).etablissement_id)]);
  const articles = new Map((await Promise.all([...new Set(lignes.map((m) => m.article_id))].map((id) => api(`/api/e/article/${id}`)))).map((x) => [x.id, x]));
  const risques = await risquesDuService(uf && uf.service_id);
  const adresse = (x) => [x.adresse, [x.code_postal, x.commune].filter(Boolean).join(" ")].filter(Boolean).map(esc).join("<br>");
  const site = (x) => esc(x.nom_usuel || x.raison_sociale), lieu = (m) => `<strong>${codeHtml(m.code)} ${esc(m.libelle)}</strong>`;
  const range = b.type === "retour_service" ? "destination" : "source", idRayon = (m) => m[`emplacement_${range}_id`];
  const rayons = new Map(await Promise.all([...new Set(lignes.flatMap((m) => [idRayon(m), m.emplacement_destination_id]).filter(Boolean))].map(async (id) => [id, await etiquette("emplacement", id)])));
  const arrivee = uf ? `${`<strong>${codeHtml(uf.code)} ${esc(uf.libelle)}</strong>`}<br>${service ? `${esc(service.libelle)}<br>` : ""}${site(siteVers)}`
    : vers && b.type !== "deplacement" ? `${lieu(vers)}<br>${site(siteVers)}`
      : f ? `<strong>${esc(f.raison_sociale)}</strong><br>${adresse(f)}`
        : b.type === "deplacement" ? avecCodes([...new Set(lignes.map((m) => rayons.get(m.emplacement_destination_id)).filter(Boolean))].join(", ")) : "";
  const prescripteurs = [...new Set(lignes.map((m) => m.prescripteur).filter(Boolean))], motifs = [...new Set(lignes.map((m) => m.motif).filter(Boolean))];
  const etats = [...new Set(lignes.map((m) => m.etat_administration).filter(Boolean))];
  const patient = await patientDuBon(b);
  const details = [b.sejour && `Séjour ou IPP : <b>${esc(b.sejour)}</b>`, patient && `Patient : ${patient}`, prescripteurs.length && `Prescripteur : <b>${esc(prescripteurs.join(", "))}</b>`,
    etats.length && `Renouvellement de dotation, état d'administration : <b>${esc(etats.join(", "))}</b>`,
    motifs.length && `Motif : ${esc(motifs.join(" ; "))}`, lignes.some((m) => m.cession) && "Cession entre établissements, au PUMP de celui qui cède"].filter(Boolean);
  const montants = b.type === "retour_fournisseur" || lignes.some((m) => m.cession);
  const signe = (m) => (m.type === "inventaire_moins" ? "−" : m.type === "inventaire_plus" ? "+" : "");
  const ligne = (m, stup) => {
    const x = articles.get(m.article_id), risque = motifRisque(x, risques);
    return `<tr><td>${codeHtml(x.code)}</td><td>${esc(x.designation)}${risque ? `<div class="bon-risque">⚠ Médicament à risque (${esc(risque)})</div>` : ""}${m.indication ? `<div class="soit">Indication ${esc(m.indication)}</div>` : ""}${m.hors_regle ? `<div class="bon-risque">Hors règle</div>` : ""}</td>
      <td>${esc(m.lot || "")}${m.numero_serie ? `<div>n° ${esc(m.numero_serie)}</div>` : ""}</td><td>${dateFr(m.peremption)}</td><td>${avecCodes((rayons.get(idRayon(m)) || "").split(" · ")[0])}</td>
      <td class="num"><b>${signe(m)}${esc(enUnites(m.quantite, x.unite_stock))}</b>${m.saisi_en ? `<div class="soit">${esc(m.saisi_en)}</div>` : ""}${stup && nombreEnLettres(Number(m.quantite)) ? `<div class="bon-lettres">${nombreEnLettres(Number(m.quantite))}</div>` : ""}</td>
      ${montants ? `<td class="num">${euros(m.quantite * (m.valeur_unitaire || 0))}</td>` : ""}</tr>`;
  };
  const tableau = (ls, stup) => `<table${stup ? ` class="bon-stups"` : ""}><thead><tr><th>Code</th><th>Désignation</th><th>Lot</th><th>Péremption</th><th>Emplacement</th><th class="num">Quantité</th>${montants ? `<th class="num">Montant HT</th>` : ""}</tr></thead>
    <tbody>${ls.map((m) => ligne(m, stup)).join("")}</tbody>${montants ? `<tfoot><tr><td colspan="6">Total HT</td><td class="num">${euros(ls.reduce((n, m) => n + m.quantite * (m.valeur_unitaire || 0), 0))}</td></tr></tfoot>` : ""}</table>`;
  const stupefiant = (m) => ["stupefiant", "assimile_stupefiant"].includes(articles.get(m.article_id).liste);
  const stups = lignes.filter(stupefiant), autres = lignes.filter((m) => !stupefiant(m));
  return `<article class="bon bon-stock">
    <header><div><strong>${esc(etab.raison_sociale)}</strong><br>${adresse(etab)}${etab.finess_geographique ? `<br>FINESS ${esc(etab.finess_geographique)}` : ""}${pui ? `<br>${esc(pui.libelle)}` : ""}</div>
      <div class="bon-titre"><h2>${titre}</h2>${codeHtml(b.code)}<br>${new Date(b.le).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" })}</div></header>
    <div class="bon-parties"><div><span>${de}</span>${lieu(magasin)}<br>${site(etab)}</div>${arrivee ? `<div><span>${a}</span>${arrivee}</div>` : ""}</div>
    ${details.length ? `<p class="bon-details">${details.join(" · ")}</p>` : ""}
    ${autres.length ? tableau(autres, false) : ""}
    ${stups.length ? `<h3 class="bon-section bon-stups">Stupéfiants et assimilés</h3>${tableau(stups, true)}` : ""}
    <div class="bon-signatures">${signatures.map((x) => `<div class="bon-signature"><span>${x}<br>Nom, date et signature :</span></div>`).join("")}</div>
  </article>`;
}

async function pageImprimerBon() {
  const b = await api(`/api/e/bon/${encodeURIComponent(codeAdresse())}`);
  poserAdresse(`#imprimer_bon/${b.code}`);
  marquerMenu("bon", BONS[b.type][0]);
  const lignes = (await api(`/api/e/mouvement?bon_id=${b.id}&limit=1000`)).sort((x, y) => x.id - y.id);
  $("#page").innerHTML = `<div class="tete-liste sans-impression"><h1>Bon ${codeHtml(b.code)}</h1><span class="espace"></span>
      <a class="bouton" href="#bon/${b.code}">Retour au bon</a><button type="button" class="principal" id="bon-imprimer">Imprimer ou PDF</button></div>
    ${await bonImprimeHtml(b, lignes)}`;
  $("#bon-imprimer").addEventListener("click", () => window.print());
}
