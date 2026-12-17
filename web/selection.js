// Sélection : remplir un bon ou un colis d'après des documents existants (réceptions, commandes, dotations), comme les
// volets de sélection d'un ERP. À gauche les documents, à droite les lignes de celui qu'on regarde : on coche un document
// entier, plusieurs, ou seulement certaines de leurs lignes. Rien n'est enregistré : la saisie est remplie, à relire.
"use strict";

/** Ouvre le volet. `sources` : [{ cle, titre, chercher(q) → documents, lignes(document) → lignes, refus(documents) }] où
 *  document = { id, code, html, detail, … } et ligne = { id, html, quantite, ferme (motif : ne se coche pas), … }.
 *  `refus` dit pourquoi ces documents ne vont pas ensemble (vide : ils vont). Une seule source à la fois.
 *  Rend { source, documents: [{ document, lignes }] }, ou null si on ferme. */
function ouvrirSelection(sources, titre = "Sélection") {
  for (const x of $$("dialog.question")) x.close("");
  const d = document.createElement("dialog");
  d.className = "question sel-fenetre";
  d.innerHTML = `<div class="sel-cadre"><div class="sel-outils"><h2>${esc(titre)}</h2>
      <nav class="onglets-circuit">${sources.map((s, i) => `<button type="button" data-source="${i}">${esc(s.titre)}</button>`).join("")}</nav>
      <input type="search" placeholder="N°, fournisseur, service…" aria-label="Chercher un document" autocomplete="off"></div>
    <div class="sel-corps"><div class="sel-docs"></div><div class="sel-lignes"></div></div>
    <div class="actions"><span class="sel-compte"></span><span class="espace"></span>
      <button type="button" data-fermer>Retour</button><button type="button" class="principal" data-prendre disabled>Reprendre</button></div></div>`;
  document.body.append(d);
  const zoneDocs = $(".sel-docs", d), zoneLignes = $(".sel-lignes", d), q = $("input[type=search]", d), prendre = $("[data-prendre]", d);
  let source, docs = [], ouvert = null, coches = new Map(), tour = 0, minuterie;  // coches : id du document → { document, ids }
  const lues = new Map();  // lignes déjà lues, par source et document
  const lire = (doc) => {
    const cle = `${source.cle}/${doc.id}`;
    if (!lues.has(cle)) lues.set(cle, Promise.resolve(source.lignes(doc)));
    return lues.get(cle);
  };
  const choisis = () => [...coches.values()].filter((c) => c.ids.size);
  const compter = () => {
    const c = choisis(), n = c.reduce((s, x) => s + x.ids.size, 0);
    const refus = c.length > 1 && source.refus ? source.refus(c.map((x) => x.document)) : "";
    $(".sel-compte", d).innerHTML = refus ? `<span class="message erreur">${esc(refus)}</span>` : n ? `${c.map((x) => codeHtml(x.document.code)).join(" ")} · ${pluriel(n, "ligne")}` : "";
    prendre.disabled = !n || !!refus;
  };
  const dessinerDocs = () => {
    zoneDocs.innerHTML = docs.map((x) => {
      const c = coches.get(x.id);
      return `<div class="sel-doc${ouvert && ouvert.id === x.id ? " ici" : ""}" data-id="${x.id}"><input type="checkbox" ${c && c.ids.size ? "checked" : ""} aria-label="Prendre ${esc(x.code)}">
        <button type="button">${codeHtml(x.code)} ${x.html}<small>${x.detail || ""}</small></button></div>`;
    }).join("") || `<p class="vide">Aucun document.</p>`;
    for (const div of $$(".sel-doc", zoneDocs)) {
      const doc = docs.find((x) => String(x.id) === div.dataset.id), caseDoc = $("input", div), c = coches.get(doc.id);
      caseDoc.indeterminate = !!c && c.ids.size > 0 && c.ids.size < c.total;
      $("button", div).addEventListener("click", () => ouvrir(doc));
      caseDoc.addEventListener("change", async () => {
        const voulu = caseDoc.checked, lignes = (await lire(doc)).filter((l) => !l.ferme);
        if (voulu) coches.set(doc.id, { document: doc, ids: new Set(lignes.map((l) => l.id)), total: lignes.length });
        else coches.delete(doc.id);
        await ouvrir(doc);
      });
    }
    compter();
  };
  const ouvrir = async (doc) => {
    ouvert = doc;
    dessinerDocs();
    const lignes = await lire(doc);
    if (ouvert !== doc) return;
    const c = coches.get(doc.id) || { document: doc, ids: new Set(), total: lignes.filter((l) => !l.ferme).length };
    zoneLignes.innerHTML = `<table><thead><tr><th></th><th>${codeHtml(doc.code)}</th><th class="num">Quantité</th></tr></thead><tbody>${lignes.map((l) => `<tr${l.ferme ? ` class="sel-ferme"` : ""}>
      <td><input type="checkbox" data-ligne="${l.id}" ${c.ids.has(l.id) ? "checked" : ""} ${l.ferme ? "disabled" : ""}></td><td>${l.html}${l.ferme ? `<div class="discret">${esc(l.ferme)}</div>` : ""}</td><td class="num">${l.quantite}</td></tr>`).join("")}</tbody></table>`;
    for (const tr of $$("tbody tr", zoneLignes)) {
      const x = $("input", tr), id = Number(x.dataset.ligne);
      tr.addEventListener("click", (ev) => { if (ev.target !== x && !x.disabled) x.click(); });
      x.addEventListener("change", () => {
        if (x.checked) c.ids.add(id); else c.ids.delete(id);
        coches.set(doc.id, c);
        dessinerDocs();
      });
    }
  };
  const chercher = async () => {
    const n = ++tour, r = await source.chercher(q.value.trim()).catch((err) => { zoneDocs.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return null; });
    if (!r || n !== tour) return;
    // Un document coché reste affiché, même hors de la recherche.
    docs = [...choisis().map((c) => c.document).filter((x) => !r.some((y) => y.id === x.id)), ...r];
    if (ouvert && docs.some((x) => x.id === ouvert.id)) dessinerDocs();
    else if (docs.length) await ouvrir(docs[0]);
    else { ouvert = null; zoneLignes.innerHTML = ""; dessinerDocs(); }
  };
  const changer = (i) => {
    source = sources[i]; coches = new Map(); ouvert = null; docs = [];
    for (const b of $$("[data-source]", d)) b.classList.toggle("actif", Number(b.dataset.source) === i);
    chercher();
  };
  for (const b of $$("[data-source]", d)) b.addEventListener("click", () => changer(Number(b.dataset.source)));
  q.addEventListener("input", () => { clearTimeout(minuterie); minuterie = setTimeout(chercher, 200); });
  d.addEventListener("keydown", (ev) => ev.stopPropagation());
  $("[data-fermer]", d).addEventListener("click", () => d.close(""));
  return new Promise((rendre) => {
    let resultat = null;
    prendre.addEventListener("click", async () => {
      resultat = { source: source.cle, documents: await Promise.all(choisis().map(async (c) => ({ document: c.document, lignes: (await lire(c.document)).filter((l) => c.ids.has(l.id)) }))) };
      d.close("oui");
    });
    d.addEventListener("close", () => { d.remove(); rendre(resultat); });
    d.showModal();
    changer(0);
    q.focus();
  });
}

// ------------------------------------------------------------------ Sources

const jourCourt = (v) => (v ? new Date(v).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" }) : "");
const memeFournisseur = (docs) => (new Set(docs.map((x) => x.fournisseur_id)).size > 1 ? "Un seul fournisseur à la fois" : "");

/** Ligne reçue (mouvement) : ce qui n'en a pas été renvoyé au fournisseur. */
const ligneRecue = (m) => ({ id: m.id, mouvement: m, html: `${avecCodes(m._l_article_id)}<div class="discret">${esc([m.lot && `lot ${m.lot}`, m.peremption && dateFr(m.peremption)].filter(Boolean).join(" · "))}</div>`,
  quantite: esc(enUnites(Number(m.quantite) - Number(m.renvoye), m.unite_stock)), ferme: Number(m.renvoye) >= Number(m.quantite) ? "Déjà renvoyée" : "" });

/** Réceptions du lieu, ou commandes dont quelque chose est arrivé ; `plus()` : autres filtres (fournisseur du bon). */
function sourceRecue(cible, plus = () => ({}), refus = null) {
  return { cle: cible, titre: cible === "reception" ? "Réceptions" : "Commandes reçues", refus,
    chercher: async (q) => (await api(`/api/e/${cible}?${new URLSearchParams({ _lieu: etat.lieu.id, limit: "60", ...(cible === "commande" ? { _recue: "oui" } : {}), ...(q ? { q } : {}), ...plus() })}`))
      .map((x) => ({ id: x.id, code: x.code, fournisseur_id: x.fournisseur_id, html: esc(decouper(x._l_fournisseur_id)[1]),
        detail: [jourCourt(x.le || x.validee_le), x.document && `BL ${esc(x.document)}`, x.montant !== null && `${euros(x.montant)} HT`].filter(Boolean).join(" · ") })),
    lignes: async (doc) => (await api(`/api/e/mouvement?type=reception&${cible}_id=${doc.id}&limit=1000`)).sort((a, b) => a.id - b.id).map(ligneRecue) };
}

/** Dotations que sert le lieu, une par UF ; `plus()` : autres filtres (établissement). */
function sourceDotation(plus = () => ({}), refus = null) {
  return { cle: "dotation", titre: "Dotations", refus,
    chercher: async (q) => (await api(`/api/e/uf?${new URLSearchParams({ actif: "true", _en_dotation: etat.lieu.id, limit: "60", ...(q ? { q } : {}), ...plus() })}`))
      .map((x) => ({ id: x.id, code: x.code, libelle: x.libelle, etablissement_id: x.etablissement_id, html: esc(x.libelle), detail: avecCodes(x._l_etablissement_id || "") })),
    lignes: async (doc) => (await api(`/api/e/dotation?uf_id=${doc.id}&_servie_par=${etat.lieu.id}&limit=1000`))
      .map((x) => ({ id: x.id, article_id: x.article_id, nombre: Number(x.quantite), html: avecCodes(x._l_article_id), quantite: nf.format(Number(x.quantite)) })) };
}

/** Commandes à livrer qui peuvent rejoindre le colis ; `possibles()` les donne à jour. */
function sourceAttendue(possibles) {
  return { cle: "attendue", titre: "Commandes attendues",
    refus: (docs) => memeFournisseur(docs) || (new Set(docs.map((x) => x.commande.etablissement_id)).size > 1 ? "Un seul établissement à la fois" : ""),
    chercher: async (q) => possibles().filter((c) => q.toLowerCase().split(/\s+/).every((mot) => `${c.code} ${c.fournisseur.raison_sociale} ${c.lignes.map((l) => l.designation).join(" ")}`.toLowerCase().includes(mot)))
      .map((c) => ({ id: c.id, code: c.code, commande: c, fournisseur_id: c.fournisseur_id, html: esc(c.fournisseur.raison_sociale),
        detail: `${pluriel(resteALivrer(c), "article")} à livrer${c.livraison_prevue ? ` · prévu le ${dateFr(c.livraison_prevue)}` : ""}` })),
    lignes: async (doc) => doc.commande.lignes.filter((l) => Number(l.reste) > 0).map((l) => ({ id: l.id, html: esc(l.designation), quantite: esc(enUnites(l.reste, l.unite)) })) };
}
