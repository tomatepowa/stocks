// Documents de stock : fiche d'une réception (REC…) et d'un bon (sortie SOR…, transfert TRF…, retour fournisseur RTF…).
// Chaque ligne est un mouvement de stock : elle n'a pas de page à elle, son détail se déplie dans le document.
"use strict";

/** Étape du menu où se range un bon. */
const BONS = { sortie: ["Distribuer"], retour_service: ["Distribuer"], transfert: ["Stocker"], deplacement: ["Stocker"],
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
  return `<table><thead><tr><th>Article</th><th>Lot</th><th>Péremption</th><th>${titreLieu}</th><th class="num">Quantité</th>${prix ? `<th class="num">Prix HT</th>` : ""}<th class="num">Montant HT</th><th></th></tr></thead><tbody>
    ${lignes.sort((a, b) => a.id - b.id).map((m) => {
      const [code, lib] = decouper(m._l_article_id);
      return `<tr><td><a href="#article/${m.article_id}">${codeHtml(code)} ${esc(lib)}</a>${m.hors_regle ? ` <span class="badge petit alerte">Hors règle</span>` : ""}</td>
        <td>${esc(m.lot || "")}${m.numero_serie ? ` n° ${esc(m.numero_serie)}` : ""}</td><td class="${classePeremption(m.peremption)}">${dateFr(m.peremption)}</td>
        <td>${avecCodes(lieu(m) || "")}</td><td class="num">${m.type === "inventaire_moins" ? "−" : ""}${esc(enUnites(m.quantite, m.unite_stock))}${m.saisi_en ? `<div class="discret">${esc(m.saisi_en)}</div>` : ""}${Number(m.renvoye) ? `<div class="ac-bas">renvoyé : ${nf.format(Number(m.renvoye))}</div>` : ""}</td>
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
    ...(ch.achats || []).map((a) => noeud("achat", a, "Achat groupé", `${jour(a.le)} · ${pluriel(a.commandes, "commande")}`)),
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
  const prix = await prixReception(lignes, commandes);
  if (!zone || !zone.isConnected) return;
  const restent = commandes.filter(commandeAttendue);
  // Où en est chaque commande servie par ce colis.
  const frises = commandes.map((c) => `${commandes.length > 1 ? `<div class="frise-titre">Commande <a href="#commande/${c.id}">${codeHtml(c.code)}</a></div>` : ""}${friseCommande(c, r.id)}`).join("");
  // Close : tout est renvoyé, ou plus rien n'est attendu des commandes qu'elle sert.
  const toutRenvoye = !lignes.some((m) => Number(m.renvoye) < Number(m.quantite));
  marquerClos(zone, toutRenvoye || (!!r.commandes && !restent.length));
  zone.innerHTML = `${frises}<div class="prix-connus-tete cd-tete"><strong>${pluriel(lignes.length, "ligne")} · ${euros(r.montant)} HT</strong>
      ${fil ? "" : r.commandes ? `<span>Commande${r.commandes.includes(",") ? "s" : ""} : ${r.commandes.split(", ").map((c) => `<a href="#commande/${c}">${codeHtml(c)}</a>`).join(", ")}</span>` : `<span class="discret">Réception directe, sans commande</span>`}<span class="espace"></span>
      <a class="bouton" href="#receptionner?copie=${r.code}" title="Nouveau colis avec le même fournisseur, les mêmes articles et quantités, à modifier avant d'enregistrer">Réceptionner la même chose</a>
      ${!toutRenvoye ? `<a class="bouton" href="#preparer?type=retour_fournisseur&amp;reception=${r.code}" title="Reprend tout ce qui a été reçu et se trouve encore en stock">Renvoyer au fournisseur</a>` : `<span class="badge petit gris">Entièrement renvoyée</span>`}</div>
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
  const [lignes, fil] = await Promise.all([api(`/api/e/mouvement?bon_id=${b.id}&limit=1000`), b.type === "retour_fournisseur" ? filDocuments("bon", b.id) : ""]);
  if (!zone || !zone.isConnected) return;
  const duJour = new Date(b.le).toDateString() === new Date().toDateString();
  const valeur = lignes.reduce((n, m) => n + (m.type === "inventaire_moins" ? -1 : 1) * m.quantite * (m.valeur_unitaire || 0), 0);
  zone.innerHTML = `<div class="prix-connus-tete cd-tete"><strong>${pluriel(lignes.length, "ligne")} · ${euros(valeur)} HT</strong><span class="espace"></span>
      ${duJour ? `<a class="bouton" href="#preparer?type=${b.type}&amp;bon=${b.code}">＋ Ajouter des lignes</a>` : ""}
      <a class="bouton" href="#preparer?type=${b.type}&amp;copie=${b.code}" title="Nouveau bon avec le même destinataire, les mêmes articles et quantités, à modifier avant d'enregistrer">Refaire ce bon</a></div>
    ${fil}${lignesDocument(lignes, "Magasin", (m) => m._l_magasin_source_id || m._l_magasin_destination_id, (m) => m.valeur_unitaire)}`;
  lierLignesDocument(zone, lignes);
}
