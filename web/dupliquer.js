// Dupliquer : partout, refaire « la même chose », à relire et modifier avant d'enregistrer.
// - Toute fiche (article, fournisseur, UF, magasin, prix…) : #fichier/nouveau?copie=ID ouvre une nouvelle fiche remplie
//   comme celle d'origine ; ses fiches liées (conditionnements, prix, sites, magasins d'un article…) se reprennent au choix.
// - Commande : #achats?copie=CDE… remplit le panier avec les mêmes articles et quantités, au tarif du jour.
// - Réception : #receptionner?copie=REC… prépare le même colis (articles, quantités, magasins), sans lot ni BL.
// - Bon : #preparer?type=…&copie=SOR… prépare le même bon (destinataire, articles, quantités), lots repris au premier périmé.
// `&ligne=ID` (réception ou bon) : seulement cette ligne.
"use strict";

/** Champs propres à la fiche d'origine, jamais recopiés : identifiants officiels d'une présentation précise. */
const NON_COPIES = { article: ["statut", "remplace_par_id"], reference: ["cip13", "cip7", "ucd13", "ucd7", "cis"] };
/** Fiches de lien : on les duplique pour changer une seule chose, qui reste à choisir (sinon : doublon). */
const CHAMP_A_CHANGER = { article_fournisseur: ["fournisseur_id", "l'autre fournisseur"], article_site: ["etablissement_id", "l'autre établissement"],
  article_magasin: ["magasin_id", "l'autre magasin"], risque_service: ["service_id", "l'autre service"], dotation: ["uf_id", "l'autre UF"], magasin_partage: ["etablissement_id", "l'autre établissement"],
  etablissement_referentiel: ["etablissement_id", "l'autre établissement"], code_barre: ["valeur", "l'autre code-barres"], article_code_externe: ["code_externe", "l'autre code"] };
/** Fiches liées qui ne se recopient pas : identifiants d'un produit précis, documents, historique, calculs. */
const LIES_NON_COPIES = new Set(["code_barre", "article_code_externe", "article_provenance", "catalogue_produit", "achat", "commande", "commande_ligne",
  "reception", "bon", "mouvement", "journal", "import_catalogue", "compteur"]);
/** Fiches liées cochées d'office : celles sans lesquelles la copie ne sert pas (un article sans prix ni conditionnement…). */
const LIES_COCHES = { article: ["conditionnement", "article_fournisseur", "article_site", "article_magasin", "risque_service"] };
/** Au-delà, la reprise des fiches liées serait trop longue : à faire autrement (« Référencer des articles »…). */
const LIES_MAXI = 300;

/** Fichiers dont une fiche dépend de `nom` (lien obligatoire ou non vers lui). */
const fichiersEnfants = (nom) => etat.ordre.map((n) => etat.entites[n])
  .filter((x) => x.nom !== nom && x.champs.some((c) => c.genre === "ref" && c.extra === nom && !c.derive && !c.calcule));

/** Champ recopiable : saisi (ni code, ni calcul, ni lien déduit), pas propre à la fiche d'origine. */
const copiable = (e, c) => c.col !== "code" && !c.calcule && !c.derive && c.genre !== "horodatage" && !(NON_COPIES[e.nom] || []).includes(c.col);

/** Bouton « Dupliquer » de l'en-tête d'une fiche (rien pour un document : il a ses propres boutons). */
function boutonDupliquer(e, ligne) {
  if (!ligne || e.mode !== "normal" || e.nom === "commande") return "";
  return `<a class="bouton" href="#${e.nom}/nouveau?copie=${ligne.id}" title="Nouvelle fiche remplie comme celle-ci, à modifier avant d'enregistrer">Dupliquer</a>`;
}

/** #fichier/nouveau?copie=ID : nouvelle fiche remplie comme l'originale, puis choix des fiches liées à reprendre. */
async function pageCopie(e, initiales) {
  const adresse = etat.hash;
  let source;
  try { source = await api(`/api/e/${e.nom}/${encodeURIComponent(initiales.copie)}`); }
  catch (err) { $("#page").innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (etat.hash !== adresse) return;
  const enfants = new Set(fichiersEnfants(e.nom).map((x) => x.nom));
  const valeurs = { _copie: true };
  // Lien vers une fiche liée de l'original (conditionnement d'achat d'un article…) : reposé une fois les liées recopiées.
  for (const c of e.champs) if (copiable(e, c) && !(c.genre === "ref" && enfants.has(c.extra))) valeurs[c.col] = source[c.col];
  const [aChanger, quoi] = CHAMP_A_CHANGER[e.nom] || [];
  if (aChanger) delete valeurs[aChanger];
  for (const [k, v] of Object.entries(initiales)) if (k !== "copie") valeurs[k] = v;
  await pageFiche(null, valeurs);
  if (etat.hash !== adresse || etat.fiche) return;
  $("#titre-texte").innerHTML = `Copie de ${avecCodes(source._etiquette || "")}`;
  $("#sous-titre").innerHTML = aChanger ? `Choisissez ${quoi}, puis enregistrez : rien n'est créé avant.` : "Relisez et modifiez, puis enregistrez : rien n'est créé avant.";
  $("#sous-titre").hidden = false;
  // Ce qui change d'une copie à l'autre : le champ à choisir d'une fiche de lien, sinon le nom.
  const nom = aChanger ? $(`#formulaire .champ[data-col="${aChanger}"] input:not([type=hidden])`)
    : $$("#formulaire input[type=text][name]").find((x) => !x.closest(".champ").hidden);
  if (nom) { document.activeElement.blur(); nom.focus(); nom.select(); }
  await proposerLies(e, source);
}

/** Fiches liées de l'original : nombre de chaque sorte, à cocher pour les recopier sur la nouvelle fiche. */
async function proposerLies(e, source) {
  const liens = [];
  for (const autre of fichiersEnfants(e.nom)) {
    if (autre.mode !== "normal" || LIES_NON_COPIES.has(autre.nom)) continue;
    for (const c of autre.champs) if (c.genre === "ref" && c.extra === e.nom && !c.derive && !c.calcule) liens.push({ autre, col: c.col });
  }
  const comptes = await Promise.all(liens.map((l) => apiListe(`/api/e/${l.autre.nom}?${l.col}=${source.id}&limit=1`).then((r) => r.total).catch(() => 0)));
  const utiles = liens.map((l, i) => ({ ...l, total: comptes[i] })).filter((l) => l.total > 0);
  if (!utiles.length || !$("#impacts") || etat.fiche) return;
  const zone = document.createElement("div");
  zone.id = "copie-zone";
  $("#impacts").after(zone);
  const precise = (l) => utiles.filter((x) => x.autre === l.autre).length > 1;
  const coche = (l) => (LIES_COCHES[e.nom] || []).includes(l.autre.nom);
  zone.innerHTML = `<div class="copie-lies" id="copie-lies"><strong>Reprendre aussi</strong>${utiles.map((l, i) => {
    const trop = l.total > LIES_MAXI;
    return `<label title="${trop ? `Plus de ${LIES_MAXI} : à reprendre autrement` : `Recopiées sur la nouvelle fiche, à l'enregistrement`}" style="--teinte: ${teinte(l.autre)}">
      <input type="checkbox" data-lie="${i}" ${coche(l) && !trop ? "checked" : ""} ${trop ? "disabled" : ""}>
      ${esc(l.autre.pluriel)}${precise(l) ? ` (${esc(l.autre.champs.find((c) => c.col === l.col).libelle.toLowerCase())})` : ""} <span class="lie-nombre">${nf.format(l.total)}</span></label>`;
  }).join("")}</div>`;
  zone._copie = { e, source, liens: utiles };
}

/** Après l'enregistrement de la copie : recopie les fiches liées cochées, puis repose les liens de la fiche vers elles.
 *  Renvoie les erreurs (une fiche liée refusée n'empêche pas les autres). */
async function recopierLies(nouvelle) {
  const zone = $("#copie-zone"), copie = zone && zone._copie;
  if (!copie) return [];
  const choisis = $$("#copie-lies input:checked").map((x) => copie.liens[Number(x.dataset.lie)]);
  const correspondances = new Map();  // fichier → (ancien id → nouvel id)
  const erreurs = [];
  // Les fiches liées qui en désignent d'autres (prix → conditionnement) passent après elles.
  const rang = (l) => choisis.filter((x) => x !== l && l.autre.champs.some((c) => c.genre === "ref" && c.extra === x.autre.nom)).length;
  for (const l of [...choisis].sort((a, b) => rang(a) - rang(b))) {
    let lignes = (await api(`/api/e/${l.autre.nom}?${l.col}=${copie.source.id}&limit=${LIES_MAXI}`));
    const vus = correspondances.get(l.autre.nom) || new Map();
    correspondances.set(l.autre.nom, vus);
    // Une fiche qui en désigne une autre du même fichier (conditionnement dans un conditionnement) attend qu'elle soit recopiée.
    for (let tour = 0; lignes.length && tour < 10; tour++) {
      const reste = [];
      for (const x of lignes) {
        const attend = l.autre.champs.some((c) => c.genre === "ref" && c.extra === l.autre.nom && x[c.col] && lignes.some((y) => y.id === x[c.col]) && !vus.has(x[c.col]));
        if (attend) { reste.push(x); continue; }
        const corps = {};
        for (const c of l.autre.champs) {
          if (!copiable(l.autre, c) || x[c.col] === undefined) continue;
          const v = x[c.col];
          // Produit de l'original non recopié : la base prend le produit retenu du nouvel article.
          if (c.genre === "ref" && c.extra === "reference" && v && !(correspondances.get("reference") || new Map()).has(v)) continue;
          corps[c.col] = c.col === l.col ? nouvelle.id : c.genre === "ref" && correspondances.has(c.extra) && correspondances.get(c.extra).has(v) ? correspondances.get(c.extra).get(v) : v;
        }
        try { vus.set(x.id, (await api(`/api/e/${l.autre.nom}`, { method: "POST", body: JSON.stringify(corps) })).id); }
        catch (err) { erreurs.push(`${l.autre.libelle} ${x._etiquette || ""} : ${err.message}`); }
      }
      if (reste.length === lignes.length) break;
      lignes = reste;
    }
  }
  // Liens de la fiche vers ses propres fiches liées (conditionnement d'achat…) : vers les copies.
  const liens = {};
  for (const c of copie.e.champs) {
    const v = copie.source[c.col];
    if (c.genre === "ref" && !c.derive && !c.calcule && v && correspondances.has(c.extra) && correspondances.get(c.extra).has(v)) liens[c.col] = correspondances.get(c.extra).get(v);
  }
  if (Object.keys(liens).length) {
    try { await api(`/api/e/${copie.e.nom}/${nouvelle.id}`, { method: "PUT", body: JSON.stringify(liens) }); }
    catch (err) { erreurs.push(err.message); }
  }
  return erreurs;
}

// ------------------------------------------------------------------ Documents : réception et bons

/** Document à refaire (#…?copie=CODE&ligne=ID) : sa tête et ses lignes ; null sans copie demandée. */
async function documentACopier(p, fichier) {
  if (!p.get("copie")) return null;
  const doc = await api(`/api/e/${fichier}/${encodeURIComponent(p.get("copie"))}`).catch(() => null);
  if (!doc) return null;
  let lignes = await api(`/api/e/mouvement?${fichier}_id=${doc.id}&limit=1000`);
  if (p.get("ligne")) lignes = lignes.filter((m) => String(m.id) === p.get("ligne"));
  return { doc, lignes: lignes.sort((a, b) => a.id - b.id) };
}

/** Lignes d'un bon regroupées par article : quantité totale, et conditionnement s'il est le même partout. */
function articlesDuBon(lignes) {
  const parArticle = new Map();
  for (const m of lignes) {
    const x = parArticle.get(m.article_id) || { article_id: m.article_id, quantite: 0, nombre: 0, conds: new Set() };
    x.quantite += Number(m.quantite);
    x.nombre += Number(m.nombre || m.quantite);
    x.conds.add(m.conditionnement_id || "");
    parArticle.set(m.article_id, x);
  }
  return [...parArticle.values()].map((x) => ({ ...x, conditionnement_id: x.conds.size === 1 ? [...x.conds][0] : "" }));
}

/** Tête d'un bon à refaire, avec le même destinataire. Le séjour et le prescripteur, propres à un patient, ne se reprennent pas. */
function valeursBonCopie(b, lignes) {
  const derniere = lignes[lignes.length - 1] || {};
  return { depuis: b.magasin_id, uf_id: b.uf_id, fournisseur_id: b.fournisseur_id, motif: derniere.motif,
    magasin_destination_id: b.magasin_destination_id || (b.type === "inventaire" || b.type === "retour_service" ? b.magasin_id : ""),
    emplacement_destination_id: derniere.emplacement_destination_id, proprietaire_destination_id: derniere.proprietaire_destination_id };
}

