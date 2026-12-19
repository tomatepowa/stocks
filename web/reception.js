// Réception d'un colis : un fournisseur, un bon de livraison, un magasin par défaut et autant de lignes
// (article, quantité, lot, péremption, prix, magasin, emplacement) que de références dans le colis.
// Chaque ligne peut arriver dans un autre magasin que celui par défaut (produits frigo, économat…).
// Tout est enregistré d'un coup (POST /api/reception) : si une ligne est refusée, rien n'est reçu.
// Une commande attendue remplit le colis (#receptionner/CDE000022, un clic, ou le premier scan) : il reste à confirmer les
// quantités. Une ligne sans quantité n'est pas reçue et reste à livrer, sauf si on indique qu'elle n'arrivera pas.
// Chaque ligne dit son produit (PRD…) : on ne choisit que parmi ses conditionnements. Un produit que le fournisseur du colis ne vend
// pas se signale sur la ligne ; le fournisseur du colis ne change que si on le demande.
// Deux circuits, choisis en tête de page : l'achat (prix, commande, PUMP) ; le dépôt et prêt (rien n'est payé). Le dépôt est
// proposé d'office quand les produits sont sous une convention du fournisseur. Un prêt se reçoit à l'avance, pour une intervention,
// et attend sa pose ; la pose se saisit ici aussi, sur une pièce en attente ou jamais reçue.
// Le fournisseur n'est jamais repris du colis précédent : on ne reçoit pas chez le mauvais par habitude.
"use strict";

async function pageReception() {
  etat.modifie = false;
  const r = (etat.reception ??= { magasin: (etat.lieu || {}).id || "" });
  // Depuis la fiche d'un article (#receptionner?article=MED000005) : sa commande attendue, sinon une ligne à son nom.
  const p = new URLSearchParams(etat.hash.split("?")[1] || ""), demande = p.get("article");
  const article = demande && (await api(`/api/e/article/${encodeURIComponent(demande)}`).catch(() => null));
  // Réceptionner la même chose (#receptionner?copie=REC000012) : même fournisseur, mêmes magasins et quantités.
  const copie = await documentACopier(p, "reception");
  if (copie) r.magasin = copie.doc.magasin_id;
  else if (p.get("magasin_id")) r.magasin = p.get("magasin_id");  // convention de dépôt : le magasin qui garde le dépôt
  // Le circuit du colis : celui de l'adresse, de la réception copiée, sinon l'achat. L'économat n'achète que.
  const circuits = (etat.natures || []).some((n) => n.depot_pret) && (etat.lieu || {}).type !== "economat";
  const regimeInitial = MODES_RECEPTION[p.get("regime")] ? p.get("regime") : copie && MODES_RECEPTION[copie.doc.regime] ? copie.doc.regime : "propre";
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Réception d'un colis</h1>
      <span class="compte">${copie ? `Comme ${codeHtml(copie.doc.code)} : relisez les quantités, saisissez lots, péremptions et BL`
        : "Plusieurs produits d'un même bon de livraison, enregistrées ensemble"}</span></div>
    ${circuits ? circuitsReceptionHtml() : ""}
    <div id="rc-attente" class="rc-attente" hidden></div>
    <form id="rc-form" class="rc" novalidate autocomplete="off">
      <div class="ligne-champs rc-tete">
        <label class="filtre"><span title="Magasin proposé pour chaque ligne ; une ligne peut arriver ailleurs (frigo…)">Magasin par défaut *</span>${await comboHtml("magasin_destination_id", "magasin", r.magasin, { placeholder: "PUI, économat…" })}</label>
        <label class="filtre"><span>Fournisseur</span>${await comboHtml("fournisseur_id", "fournisseur", "", { placeholder: "Proposé par le premier article" })}</label>
        <button type="button" id="rc-selection" title="Commandes attendues, entières ou seulement certaines lignes">Sélection…</button>
        <button type="button" id="rc-catalogue" title="Ses commandes attendues, puis ses autres articles avec une quantité proposée d'après les seuils de stock" hidden>Charger tous ses articles</button>
        <label class="filtre"><span>Bon de livraison</span><input type="text" name="document" placeholder="N° du BL"></label>
        <input type="hidden" name="regime" value="propre">
      </div>
      <div class="ligne-champs rc-pret ac-tete" hidden>
        <label class="filtre ac-court" title="Passée cette date, la pièce qui n'est pas posée est signalée : à rendre au fournisseur"><span>Intervention le *</span><input type="date" name="intervention_le"></label>
        <label class="filtre rc-commentaire"><span>Commentaire</span><input type="text" name="commentaire" maxlength="200" placeholder="Chirurgien, intervention (jamais le nom du patient)"></label>
      </div>
      <div class="ligne-champs rc-pose ac-tete" hidden>
        <label class="filtre"><span>UF de la pose *</span>${await comboHtml("uf_id", "uf", "", { placeholder: "Bloc, service…" })}</label>
        <label class="filtre"><span>Séjour</span><input type="text" name="sejour" placeholder="N° de séjour ou IPP"></label>
        <label class="filtre"><span>Prescripteur</span><input type="text" name="prescripteur" placeholder="Chirurgien"></label>
        <label class="filtre ac-court" title="Le jour de la pose : aujourd'hui, ou un jour passé si elle est saisie après coup"><span>Posé le *</span><input type="date" name="le"></label>
      </div>
      <div id="rc-convention" class="rc-convention" hidden></div>
      <div id="rc-commandes" class="rc-commandes" hidden></div>
      <div class="tableau"><table class="rc-lignes"><thead><tr><th>Article</th><th>Quantité</th><th>Lot</th><th>Péremption</th>
        <th>N° de série</th><th>Prix HT</th><th>Magasin · emplacement</th><th class="num">Montant HT</th><th></th></tr></thead>
        <tbody></tbody>
        <tfoot><tr><td colspan="7"><button type="button" id="rc-ajouter">+ Ajouter une ligne</button>
          <span class="discret">Entrée dans la dernière case ajoute aussi une ligne.</span></td>
          <td class="num" id="rc-total"></td><td></td></tr></tfoot></table></div>
      <div class="actions"><button type="submit" class="principal" id="rc-enregistrer">Réceptionner le colis</button>
        <button type="button" id="rc-vider">Vider</button><span id="rc-message"></span></div>
    </form>
    <div id="rc-resultat"></div>`;
  const form = $("#rc-form");
  const corps = $("tbody", form);
  form._poses = new Map();  // pièces de prêts en attente à poser : ligne de stock → quantité
  form._conventions = new Map();
  {
    const pose = $(".rc-pose", form);
    // UF de l'établissement du magasin.
    const etabDuMagasin = () => {
      const id = Number(form.elements.magasin_destination_id.value);
      const l = (etat.lieux || []).find((x) => x.magasins.has(id)) || etat.lieu;
      return l ? { etablissement_id: l.etablissement_id } : {};
    };
    activerCombo($(".combo", pose), () => ({ actif: "true", ...etabDuMagasin() }), () => { if (form._sejour) form.elements.sejour.dispatchEvent(new Event("change")); });
    form._type = "sortie";
    let sejourActif = false;
    for (const b of $$(".circuits-choix [data-mode]")) b.addEventListener("click", () => {
      form._regimeChoisi = true;
      changerRegime(form, b.dataset.mode);
      suivreConvention(form);
    });
    form.elements.regime.addEventListener("change", async () => {
      const r = form.elements.regime.value, mode = MODES_RECEPTION[r];
      marquerMenu("receptionner");
      marquerCircuit(mode.circuit);
      for (const b of $$(".circuits-choix [data-mode]")) b.setAttribute("aria-checked", String(b.dataset.mode === r));
      form.classList.toggle("rc-sans-prix", r !== "propre" || !peut("PrixLire"));
      form.classList.toggle("rc-mode-pose", r === "pose");
      pose.hidden = r !== "pose";
      $(".rc-pret", form).hidden = r !== "pret";
      $("#page h1").textContent = circuits ? mode.titre : "Réception d'un colis";
      if (!copie) $("#page .tete-liste .compte").textContent = mode.aide;
      dessinerAttendues(form);
      dessinerPretsEnAttente(form);
      if (r === "pose") {
        form.elements.le.max = aujourdhuiIso();
        if (!form.elements.le.value) form.elements.le.value = aujourdhuiIso();
        if (!sejourActif) { sejourActif = true; await activerSejour(form, () => form.elements.magasin_destination_id.value, async () => {}); }
      }
      totalReception(form);
    });
  }
  form._solder = new Set();  // lignes de commande dont le reste n'arrivera pas
  $("#rc-selection").addEventListener("click", async () => {
    const choix = await ouvrirSelection([sourceAttendue(() => commandesPossibles(form))], "Réception : sélection");
    if (!choix) return;
    for (const { document: doc, lignes } of choix.documents) await chargerCommande(form, doc.commande, new Set(lignes.map((l) => l.id)));
    dessinerAttendues(form);
    $(".scan-barre input").focus();
  });
  for (const div of $$(".rc-tete .combo", form)) {
    // Magasin du colis : ceux du lieu de travail en tête.
    const tete = () => (div.dataset.col === "magasin_destination_id" && etat.lieu ? { _d_abord: [...etat.lieu.magasins].join(",") } : {});
    activerCombo(div, () => ({ actif: "true", ...tete() }), (id) => {
      if (div.dataset.col === "magasin_destination_id") { r.magasin = id; form._prets = null; dessinerPretsEnAttente(form); }
      else form._fournisseurAuto = false;
      // Les lignes dont le magasin n'a pas été choisi à part suivent le magasin par défaut.
      if (div.dataset.col === "magasin_destination_id") {
        for (const tr of $$("tr", corps)) if (!tr.dataset.magasinChoisi) placerLigneReception(form, tr);
        dessinerAttendues(form);
      } else suivreFournisseur(form, id);
    }, { enTete: etat.lieu ? `Magasins de ${etat.lieu.nom}` : "", creer: true });
  }
  form.addEventListener("input", () => { totalReception(form); suivreConvention(form); etat.modifie = lignesReception(form).length + aSolder(form).length + form._poses.size > 0; });
  form.addEventListener("change", (ev) => { totalReception(form); if (ev.target.name !== "regime") suivreConvention(form); });
  $("#rc-catalogue").addEventListener("click", () => chargerArticlesFournisseur(form));
  $("#rc-ajouter").addEventListener("click", () => ajouterLigneReception(form).then((tr) => $(".combo-texte", tr).focus()));
  $("#rc-vider").addEventListener("click", async () => {
    if (lignesReception(form).length && !(await demander("Effacer toutes les lignes du colis ?", "Effacer"))) return;
    await nouveauColis(form);
  });
  form.addEventListener("submit", (ev) => { ev.preventDefault(); enregistrerReception(form); });
  activerScanReception(form);
  form._attendues = await lireAttendues();
  const voulue = codeAdresse() && (await api(`/api/e/commande/${encodeURIComponent(codeAdresse())}`).catch(() => null));
  const commande = voulue ? form._attendues.find((c) => c.id === voulue.id)
    : article && commandesPossibles(form).find((c) => c.lignes.some((l) => l.article_id === article.id && Number(l.reste) > 0));
  if (copie) await copierReception(form, copie);
  else if (commande) await chargerCommande(form, commande); else await ajouterLigneReception(form, article ? { article: article.id } : {});
  dessinerAttendues(form);
  const fournisseur = p.get("fournisseur_id") && (await api(`/api/e/fournisseur/${encodeURIComponent(p.get("fournisseur_id"))}`).catch(() => null));
  if (fournisseur && !form.elements.fournisseur_id.value) { remplirCombo("fournisseur_id", fournisseur.id, fournisseur._etiquette, form); form._fournisseurAuto = false; }
  // Pièce d'un prêt en attente désignée par l'adresse (fiche de la ligne de stock) : déjà cochée.
  if (p.get("stock")) form._poses.set(Number(p.get("stock")), 1);
  form._regimeChoisi = !!p.get("regime");
  changerRegime(form, circuits ? regimeInitial : "propre");
  suivreConvention(form);
  const ligne = article && $$("tbody tr", form).find((tr) => $("[name=article_id]", tr).value === String(article.id));
  (ligne ? $("[name=quantite]", ligne) : $(".scan-barre input")).focus();
}

/** Colis refait d'après une réception : fournisseur, puis chaque ligne avec son magasin, son emplacement et sa quantité,
 *  dans le même conditionnement s'il existe encore. Lot, péremption, n° de série et BL sont ceux du nouveau colis. */
async function copierReception(form, { doc, lignes }) {
  remplirCombo("fournisseur_id", doc.fournisseur_id, await etiquette("fournisseur", doc.fournisseur_id), form);
  form._fournisseurAuto = false;
  for (const m of lignes) {
    const tr = await ajouterLigneReception(form, { article: m.article_id, produit: m.reference_id, unite: m.conditionnement_id || "stock" });
    if (m.magasin_destination_id && String(m.magasin_destination_id) !== form.elements.magasin_destination_id.value) {
      remplirCombo("ligne_magasin_id", m.magasin_destination_id, await etiquette("magasin", m.magasin_destination_id), tr);
      tr.dataset.magasinChoisi = "1";
      await preparerLigneReception(form, tr, m.conditionnement_id || "stock", true);
    }
    if (m.emplacement_destination_id) remplirCombo("emplacement_destination_id", m.emplacement_destination_id, await etiquette("emplacement", m.emplacement_destination_id), tr);
    const unite = $("[name=unite]", tr);
    $("[name=quantite]", tr).value = unite.value === String(m.conditionnement_id || "stock") ? Number(m.nombre || m.quantite) : +(Number(m.quantite) / contenuUnite(unite)).toFixed(3);
  }
  if (!lignes.length) await ajouterLigneReception(form);
  form.dispatchEvent(new Event("input"));
}

// ------------------------------------------------------------------ Commandes attendues

const commandesChargees = (form) => new Set($$("tbody tr", form).filter((tr) => tr._cde).map((tr) => tr._cde.id));

/** Commandes à recevoir ; aucune pour qui ne voit pas les commandes (magasinier). */
const lireAttendues = async () => (peut("CommandesLire") ? api("/api/commandes/attendues") : []);

/** Commande qui arrive dans ce lieu, ou qu'il a passée : prévue à la pharmacie, elle peut arriver quand même au bloc. */
const arriveIci = (c, lieu) => !lieu || lieu.magasins.has(c.livraison_id) || lieu.magasins.has(c.magasin_id);

/** Magasin à qui va une commande reçue pour lui ailleurs. */
const destinationHtml = (c) => (pourAutreMagasin(c) ? ` <span class="badge petit attention" title="Commandé pour ce magasin : à lui transférer après la réception">pour ${esc(decouper(c.magasin)[1])}</span>` : "");

/** Commandes qui peuvent rejoindre ce colis : du même fournisseur, pour le même établissement et le lieu où l'on reçoit. */
function commandesPossibles(form) {
  const f = form.elements.fournisseur_id.value, deja = $$("tbody tr", form).find((tr) => tr._cde);
  const lieu = lieuDuMagasin(form.elements.magasin_destination_id.value);
  return (form._attendues || []).filter((c) => (!f || String(c.fournisseur_id) === f) && (!deja || deja._cde.etablissement_id === c.etablissement_id)
    && (arriveIci(c, lieu) || (deja && deja._cde.id === c.id)));
}

/** Commandes du colis, avec ce qu'on peut en faire, puis celles qui peuvent le rejoindre. */
function dessinerAttendues(form) {
  const zone = $("#rc-commandes", form), possibles = commandesPossibles(form), chargees = commandesChargees(form);
  const ici = (form._attendues || []).filter((c) => chargees.has(c.id)), autres = possibles.filter((c) => !chargees.has(c.id));
  const n = (c) => pluriel(resteALivrer(c), "article");
  zone.hidden = !ici.length && (!autres.length || regimeReception(form) !== "propre");  // une commande est un achat
  zone.innerHTML = ici.map((c) => `<div class="rc-commande" data-commande="${c.id}"><a href="#commande/${c.code}" data-tunnel="1" title="Voir la commande">${codeHtml(c.code)}</a>${destinationHtml(c)}
      <span>${esc(c.fournisseur.raison_sociale)} · ${n(c)} à livrer${c.livraison_prevue ? `, prévu${resteALivrer(c) > 1 ? "s" : ""} le ${dateFr(c.livraison_prevue)}` : ""}</span><span class="espace"></span>
      <button type="button" class="petit" data-faire="tout" title="Quantités commandées reprises sur les lignes encore vides ; corrigez ensuite les écarts">Tout est conforme</button>
      <button type="button" class="petit" data-faire="solder" title="Ce qui manque ne sera plus attendu sur cette commande, une fois le colis enregistré">Le reste n'arrivera pas</button>
      <button type="button" class="petit discret" data-faire="retirer">Retirer du colis</button></div>`).join("")
    + (autres.length ? `<span>${ici.length ? "Ajouter au colis" : "Commandes attendues"}</span>${autres.slice(0, 12).map((c) => `<button type="button" class="petit" data-ajouter="${c.id}" title="Ajouter au colis · ${esc(c.magasin)}">
      ${codeHtml(c.code)}${destinationHtml(c)} ${form.elements.fournisseur_id.value ? "" : esc(c.fournisseur.raison_sociale)} · ${n(c)}${c.livraison_prevue ? ` · ${dateFr(c.livraison_prevue)}` : ""}</button>`).join("")}${
      autres.length > 12 ? `<span class="discret">et ${autres.length - 12} autres dans « Sélection… »</span>` : ""}` : "");
  for (const b of $$("[data-ajouter]", zone)) {
    b.addEventListener("click", async () => { b.disabled = true; await chargerCommande(form, autres.find((c) => String(c.id) === b.dataset.ajouter)); dessinerAttendues(form); });
  }
  for (const b of $$("[data-faire]", zone)) {
    b.addEventListener("click", async () => {
      const lignes = $$("tbody tr", form).filter((tr) => tr._cde && String(tr._cde.id) === b.closest("[data-commande]").dataset.commande);
      if (b.dataset.faire === "retirer") {
        if (lignes.some((tr) => $("[name=quantite]", tr).value) && !(await demander("Retirer cette commande du colis ?\nLes quantités déjà saisies sont perdues.", "Retirer"))) return;
        for (const tr of lignes) { form._solder.delete(tr._ligne.id); tr.remove(); }
        if (!$$("tbody tr", form).length) {
          if (form._fournisseurAuto) remplirCombo("fournisseur_id", "", "", form);
          await ajouterLigneReception(form);
        }
        dessinerAttendues(form);
      } else if (b.dataset.faire === "solder") for (const tr of lignes) form._solder.add(tr._ligne.id);
      else for (const tr of lignes) if (!$("[name=quantite]", tr).value && !form._solder.has(tr._ligne.id)) toutRecu(form, tr);
      form.dispatchEvent(new Event("input"));
      const manque = b.dataset.faire === "tout" && $(".rc-manque", form);
      if (manque) { manque.focus(); manque.scrollIntoView({ block: "center" }); }
    });
  }
}

/** Fournisseur déduit d'une commande ou du premier article. */
function poserFournisseur(form, id, libelle) {
  remplirCombo("fournisseur_id", id, libelle, form);
  form._fournisseurAuto = true;
}

/** Colis suivant : tout est à choisir de nouveau, sauf le magasin. */
async function nouveauColis(form) {
  $("tbody", form).innerHTML = "";
  form.elements.document.value = "";
  remplirCombo("fournisseur_id", "", "", form);
  // L'achat est proposé à chaque colis ; dans le circuit dépôt et prêt, on y reste : les mêmes gestes s'enchaînent.
  for (const n of ["sejour", "prescripteur", "le", "intervention_le", "commentaire"]) form.elements[n].value = "";
  remplirCombo("uf_id", "", "", form);
  form._sejour = null;
  const identite = $(".sj-identite", form);
  if (identite) identite.hidden = true;
  form._poses.clear();
  form._prets = null;
  form._conventions.clear();
  if (regimeReception(form) === "propre") form._regimeChoisi = false;
  changerRegime(form, form._regimeChoisi ? regimeReception(form) : "propre");
  form._solder.clear();
  etat.modifie = false;
  await ajouterLigneReception(form);
  totalReception(form);
  dessinerAttendues(form);
}

/** Lignes de commande du colis dont le reste n'arrivera pas. */
const aSolder = (form) => [...new Set($$("tbody tr", form).filter((tr) => tr._ligne && form._solder.has(tr._ligne.id)
  && compteLigne(form, tr._ligne.id) < Number(tr._ligne.reste) - 1e-6).map((tr) => tr._ligne.id))];

/** Article ajouté à la main alors qu'une commande l'attend : { c, l }. Sans lien, la commande resterait à livrer. */
function commandeDeLigne(form, tr) {
  const article = Number($("input[name=article_id]", tr).value);
  if (tr._ligne || !article) return null;
  for (const c of commandesPossibles(form)) {
    const l = c.lignes.find((x) => x.article_id === article && Number(x.reste) > 0);
    if (l) return { c, l };
  }
  return null;
}

/** Passe sur la commande ce qui a été saisi à la main. */
async function rattacherLigne(form, tr) {
  const { c, l } = commandeDeLigne(form, tr), v = (n) => $(`[name=${n}]`, tr).value;
  const init = { cde: c, ligne: l, quantite: v("quantite"), unite: v("unite"), lot: v("lot"), peremption: v("peremption"), serie: v("numero_serie"), gtin: tr.dataset.gtin, iud: tr.dataset.iud,
    produit: tr.dataset.produitLu || tr.dataset.produitChoisi ? tr.dataset.produit : "", produitLu: tr.dataset.produitLu };
  const prix = prixAuto(tr) ? null : v("prix");
  if (!commandesChargees(form).has(c.id)) await chargerCommande(form, c);
  const lignes = $$("tbody tr", form).filter((x) => x._ligne && x._ligne.id === l.id), vide = lignes.find((x) => !$("[name=quantite]", x).value);
  const n = await ajouterLigneReception(form, { ...init, apres: lignes[lignes.length - 1] });
  if (prix !== null) $("[name=prix]", n).value = prix;
  if (vide) vide.remove();
  tr.remove();
  form.dispatchEvent(new Event("input"));
  dessinerAttendues(form);
}

/** Met dans le colis ce qui reste à livrer d'une commande ; `voulues` : seulement ces lignes (identifiants). */
async function chargerCommande(form, c, voulues = null) {
  const premiere = !commandesChargees(form).size;
  if (String(form.elements.fournisseur_id.value) !== String(c.fournisseur_id)) {
    poserFournisseur(form, c.fournisseur_id, await etiquette("fournisseur", c.fournisseur_id));
  }
  // Là où elle est livrée ; déjà au magasin qui l'a passée : elle y est arrivée, on y reste.
  if (premiere && ![c.livraison_id, c.magasin_id].map(String).includes(String(form.elements.magasin_destination_id.value))) {
    remplirCombo("magasin_destination_id", c.livraison_id, c.livraison, form);
    etat.reception.magasin = c.livraison_id;
  }
  for (const tr of $$("tbody tr", form)) if (ligneLibre(tr) || (ligneProposee(tr) && c.lignes.some((l) => l.article_id === tr._charge.id))) tr.remove();
  const deja = new Set($$("tbody tr", form).filter((tr) => tr._ligne).map((tr) => tr._ligne.id));
  for (const l of c.lignes.filter((x) => Number(x.reste) > 0 && !deja.has(x.id) && (!voulues || voulues.has(x.id)))) await ajouterLigneReception(form, { cde: c, ligne: l });
  totalReception(form);
}

/** Met dans le colis tout ce que vend le fournisseur : d'abord ses commandes attendues, puis ses autres articles,
 *  avec la quantité qui ramène le stock à son niveau (seuils). Une ligne laissée sans quantité n'est pas reçue. */
async function chargerArticlesFournisseur(form) {
  const bouton = $("#rc-catalogue"), message = $("#rc-message");
  bouton.disabled = true;
  message.innerHTML = `<span class="discret">Chargement des articles…</span>`;
  try {
    for (const c of form._attendues) if (commandesPossibles(form).includes(c) && !commandesChargees(form).has(c.id)) await chargerCommande(form, c);
    const lignes = () => $$("tbody tr", form), magasin = form.elements.magasin_destination_id.value, cde = lignes().find((tr) => tr._cde);
    const etab = cde ? cde._cde.etablissement_id : (await api(`/api/e/magasin/${magasin}`)).etablissement_id;
    const r = await api(`/api/achats?${new URLSearchParams({ magasin_id: magasin, etablissement_id: etab, fournisseur_id: form.elements.fournisseur_id.value, catalogue: "oui" })}`);
    const deja = new Set(lignes().map((tr) => $("input[name=article_id]", tr).value));
    const articles = r.lignes.filter((a) => !deja.has(String(a.id)));
    if (articles.length) for (const tr of lignes()) if (ligneLibre(tr)) tr.remove();
    // Par paquets, préparés ensemble ; puis remis dans l'ordre.
    for (let i = 0; i < articles.length && form.isConnected; i += 10) {
      const faites = await Promise.all(articles.slice(i, i + 10).map((a) => ajouterLigneReception(form, { charge: a, article: a.id })));
      $("tbody", form).append(...faites);
    }
    if (!form.isConnected) return;
    const n = articles.filter((a) => Number(a.besoin) > 0).length;
    message.innerHTML = `<span class="discret">${articles.length ? `${pluriel(articles.length, "article")} ajouté${articles.length > 1 ? "s" : ""}, ${n ? `${nf.format(n)} à compléter d'après les seuils` : "aucun sous son seuil"}. Les lignes sans quantité ne seront pas reçues.`
      : "Tous les articles de ce fournisseur sont déjà dans le colis."}${r.total > r.lignes.length ? ` Seuls les ${nf.format(r.lignes.length)} premiers sur ${nf.format(r.total)} sont chargés.` : ""}</span>`;
    form.dispatchEvent(new Event("input"));
    dessinerAttendues(form);
  } catch (err) { message.innerHTML = `<span class="message erreur">${esc(err.message)}</span>`; }
  bouton.disabled = false;
}

/** Le colis vient d'un autre fournisseur : ses commandes n'ont plus rien à y faire, les autres lignes prennent ses produits et ses prix. */
function suivreFournisseur(form, id) {
  const lignes = () => $$("tbody tr", form);
  for (const tr of lignes()) if ((tr._cde && String(tr._cde.fournisseur_id) !== String(id)) || ligneProposee(tr)) tr.remove();
  if (!lignes().length) ajouterLigneReception(form);
  for (const tr of lignes()) if (!tr._cde && $("input[name=article_id]", tr).value) changerFournisseurLigne(form, tr);
  totalReception(form);
  dessinerAttendues(form);
}

/** Autre fournisseur pour le colis : son produit (sauf s'il vient d'un scan, ou s'il ne vend pas l'article), ses conditionnements et
 *  son prix ; la quantité et un prix saisis à la main suivent. */
async function changerFournisseurLigne(form, tr) {
  const f = form.elements.fournisseur_id.value, tarifs = tr._tarifs || [];
  const t = tarifReception(tarifs, "", f);
  if (t && !tr.dataset.produitLu && !tarifReception(tarifs, tr.dataset.produit, f)) Object.assign(tr.dataset, { produit: String(t.reference_id), produitChoisi: "" });
  const avant = uniteLigne(tr), q = $("[name=quantite]", tr), prix = $("[name=prix]", tr), main = !prixAuto(tr);
  await preparerLigneReception(form, tr, q.value ? $("[name=unite]", tr).value : undefined);
  const apres = uniteLigne(tr);
  if (apres !== avant) {
    if (q.value) q.value = +(Number(q.value) * avant / apres).toFixed(3);
    if (main) prix.value = +(Number(prix.value) / avant * apres).toFixed(4);
  }
  totalReception(form);
}

/** Tarif d'un produit chez un fournisseur (vides : n'importe lequel) : propre à l'établissement, puis du conditionnement reçu, puis par rang. */
function tarifReception(tarifs, produit, fournisseur, conditionnement = "") {
  const du = (t) => String(t.conditionnement_id) === String(conditionnement);
  return tarifs.filter((t) => (!produit || String(t.reference_id) === String(produit)) && (!fournisseur || String(t.fournisseur_id) === String(fournisseur)))
    .sort((x, y) => !x.etablissement_id - !y.etablissement_id || du(y) - du(x) || x.rang - y.rang || x.id - y.id)[0];
}

/** Produit d'une ligne : celui voulu (scan, commande, choix), sinon celui que vend le fournisseur du colis, sinon le mieux placé. */
function produitReception(produits, tarifs, fournisseur, voulu) {
  if (produits.some((p) => String(p.id) === String(voulu))) return String(voulu);
  const t = tarifReception(tarifs, "", fournisseur) || tarifReception(tarifs, "", "");
  return String(t ? t.reference_id : (produits[0] || { id: "" }).id);
}

/** Conditionnement d'un produit qui correspond à celui voulu : le même, sinon celui du même niveau chez ce produit. */
function conditionnementDuProduit(conds, produit, voulu) {
  const k = conds.find((x) => String(x.id) === String(voulu));
  if (!k || String(k.reference_id) === String(produit)) return voulu;
  return (conds.find((x) => x.actif && String(x.reference_id) === String(produit) && x.niveau === k.niveau) || {}).id;
}

/** Fournisseurs qui vendent un produit, par rang : [{ id, nom }]. */
function vendeursProduit(tarifs, produit) {
  const vus = new Map();
  for (const t of [...tarifs].sort((x, y) => x.rang - y.rang || x.id - y.id)) {
    if (String(t.reference_id) === String(produit) && !vus.has(t.fournisseur_id)) vus.set(t.fournisseur_id, { id: t.fournisseur_id, nom: t._l_fournisseur_id.replace(/^\S+ – /, "") });
  }
  return [...vus.values()];
}

/** Nom d'un produit parmi ceux de l'article : son laboratoire, avec le CIP si deux produits ont le même. */
function nomProduit(p, produits) {
  const nom = (x) => x.laboratoire || x.designation || "";
  return [nom(p), produits.filter((x) => nom(x) === nom(p)).length > 1 && p.cip13 ? `CIP ${p.cip13}` : ""].filter(Boolean).join(" · ");
}

/** Sous l'article : le produit reçu, à choisir s'il y en a plusieurs (ceux du fournisseur du colis d'abord), et ce qui ne va pas avec le
 *  fournisseur ou la commande. Le fournisseur du colis ne change jamais tout seul : un bouton le propose. */
function dessinerProduit(form, tr) {
  const zone = $(".rc-produit", tr), produits = tr._produits || [], tarifs = tr._tarifs || [], l = tr._ligne;
  const id = tr.dataset.produit, p = produits.find((x) => String(x.id) === id), f = form.elements.fournisseur_id.value;
  tr._ecartFournisseur = "";
  zone.innerHTML = "";
  if (!p) return;
  const vendu = (x) => !!tarifReception(tarifs, x.id, f), noms = (x) => vendeursProduit(tarifs, x.id).map((v) => v.nom).join(", ");
  const fournisseur = texteCombo("fournisseur_id", form).replace(/^\S+ – /, "");
  if (produits.length > 1) {
    const groupe = (titre, ps, suite) => (ps.length ? `<optgroup label="${esc(titre)}">${ps.map((x) => `<option value="${x.id}"${x === p ? " selected" : ""}>${esc([x.code, nomProduit(x, produits)].filter(Boolean).join(" · "))}${esc(suite(x))}</option>`).join("")}</optgroup>` : "");
    zone.innerHTML = `<select name="produit" title="${tr.dataset.produitLu ? "Produit lu sur le code-barres" : "Produit reçu"}"${tr.dataset.produitLu ? " disabled" : ""}>${
      groupe(`Vendus par ${fournisseur}`, f ? produits.filter(vendu) : [], () => "")}${
      groupe(f ? "Vendus par d'autres" : "Produits", f ? produits.filter((x) => !vendu(x)) : produits, (x) => (noms(x) ? ` (vendu par ${noms(x)})` : " (aucun tarif)"))}</select>`;
    $("select", zone).addEventListener("change", (ev) => choisirProduitLigne(form, tr, ev.target.value));
  } else if (!l && !tr._charge && p.laboratoire) zone.innerHTML = `${codeHtml(p.code)} ${esc(p.laboratoire)}`;
  if (l && l.reference_id && String(l.reference_id) !== id) {
    tr._ecartFournisseur = `Autre produit que celui commandé${l.produit ? ` (${l.produit})` : ""}`;
    zone.insertAdjacentHTML("beforeend", `<div class="rc-autre-fournisseur">${esc(tr._ecartFournisseur)}</div>`);
  } else if (!l && f && tarifs.length && !vendu(p)) {
    const vendeurs = vendeursProduit(tarifs, id), cde = commandesChargees(form).size;
    tr._ecartFournisseur = `${fournisseur} n'a pas de tarif pour ce produit${vendeurs.length ? `, vendu par ${noms(p)}` : ""}`;
    zone.insertAdjacentHTML("beforeend", `<div class="rc-autre-fournisseur">${esc(tr._ecartFournisseur)}${!vendeurs.length ? "" : cde ? " : à recevoir dans un colis à part" : ""}
      ${cde ? "" : vendeurs.slice(0, 3).map((v) => `<button type="button" class="petit" data-fournisseur="${v.id}" title="Changer le fournisseur de tout le colis">Passer le colis chez ${esc(v.nom)}</button>`).join(" ")}</div>`);
    for (const b of $$("[data-fournisseur]", zone)) b.addEventListener("click", () => changerFournisseurColis(form, tr, b.dataset.fournisseur));
  }
}

/** Autre produit du même article sur la ligne : ses conditionnements (même niveau) et son prix ; le nombre saisi ne change pas. */
async function choisirProduitLigne(form, tr, id) {
  Object.assign(tr.dataset, { produit: String(id), produitChoisi: "1", gtin: "", iud: "" });
  await preparerLigneReception(form, tr, $("[name=unite]", tr).value, true);
}

/** Le colis vient en fait du fournisseur de cette ligne : tout le colis change, après accord s'il porte d'autres lignes. */
async function changerFournisseurColis(form, tr, id) {
  const autres = lignesReception(form).filter((x) => x !== tr).length, nom = await etiquette("fournisseur", id);
  if (autres && !(await demander(`Passer tout le colis chez ${nom} ?\n${autres > 1 ? `Les ${autres} autres lignes passent` : "L'autre ligne passe"} aussi à ce fournisseur, à ses prix.`, "Changer le fournisseur"))) return;
  remplirCombo("fournisseur_id", id, nom, form);
  form._fournisseurAuto = false;
  suivreFournisseur(form, id);
}

// Prix connu d'une ligne (tr._prix : { valeur par unité de stock, quoi }) : repris tant qu'on n'en saisit pas un autre.
const prixAuto = (tr) => ["", tr.dataset.prix].includes($("[name=prix]", tr).value);
function poserPrix(tr) {
  tr.dataset.prix = tr._prix ? String(+(tr._prix.valeur * uniteLigne(tr)).toFixed(4)) : "";
  $("[name=prix]", tr).value = tr.dataset.prix;
}

/** Prix connu : celui de la commande, sinon le tarif du produit chez le fournisseur du colis, pour l'unité choisie. */
function prixConnuLigne(form, tr) {
  if (tr._ligne && tr._ligne.prix_unitaire !== null) return { valeur: Number(tr._ligne.prix_unitaire), quoi: "Commandé à" };
  const t = tarifReception(tr._tarifs || [], tr.dataset.produit, form.elements.fournisseur_id.value, $("[name=unite]", tr).value);
  return t && t.prix_unitaire_ht !== null ? { valeur: Number(t.prix_unitaire_ht), quoi: "Tarif du fournisseur" } : null;
}

const uniteLigne = (tr) => contenuUnite($("[name=unite]", tr));
/** Déjà compté dans le colis pour une ligne de commande, en unités de stock. */
const compteLigne = (form, id) => $$("tbody tr", form).filter((tr) => tr._ligne && tr._ligne.id === id)
  .reduce((n, tr) => n + Number($("[name=quantite]", tr).value || 0) * uniteLigne(tr), 0);

/** Reprend sur la ligne du colis ce qui manque encore à la ligne de commande. */
function toutRecu(form, tr) {
  if (tr._ligne.serie === "obligatoire") return;  // un n° de série par unité : à scanner une à une
  const q = $("[name=quantite]", tr), manque = Number(tr._ligne.reste) - compteLigne(form, tr._ligne.id);
  if (manque > 0) q.value = +(Number(q.value || 0) + manque / uniteLigne(tr)).toFixed(3);
}

/** Sous chaque article commandé : ce qui est attendu, compté, en trop ; et ce qui manque pour enregistrer. */
function suivreAttendus(form) {
  const vues = new Set();
  for (const tr of $$("tbody tr", form)) {
    const lien = $(".rc-lier", tr);
    if (lien) {
      const x = commandeDeLigne(form, tr);
      lien.hidden = !x;
      if (x) lien.textContent = `Attendu sur ${x.c.code} : rattacher`;
    }
    const l = tr._ligne, q = Number($("[name=quantite]", tr).value || 0), suivi = l || tr._charge;
    if (!suivi) continue;
    for (const [champ, col] of [["lot", "lot"], ["peremption", "peremption"], ["serie", "numero_serie"]]) {
      const el = $(`[name=${col}]`, tr);
      el.classList.toggle("rc-manque", q > 0 && suivi[champ] === "obligatoire" && !el.value);
    }
    // Type « lot ou série » (DMI) : l'un des deux au moins.
    const lot = $("[name=lot]", tr), serie = $("[name=numero_serie]", tr);
    if (q > 0 && suivi.lot_ou_serie && !lot.value && !serie.value) for (const el of [lot, serie]) el.classList.add("rc-manque");
    if (!l) continue;
    const coef = uniteLigne(tr), solde = form._solder.has(l.id), compte = compteLigne(form, l.id), reste = Number(l.reste);
    const suite = vues.has(l.id);
    vues.add(l.id);
    const n = (x) => nf.format(+(x / coef).toFixed(2));
    const soit = coef === 1 ? "" : ` (${enUnites(reste, l.unite)})`;
    const etatLigne = compte > reste + 1e-6 ? "trop" : compte >= reste - 1e-6 ? "complet" : solde ? "solde" : compte > 0 ? "partiel" : "";
    $(".rc-etat", tr).className = `rc-etat ${etatLigne}`;
    $(".rc-etat", tr).textContent = suite ? "autre lot" : { trop: `${n(compte - reste)} de trop (attendu ${n(reste)})`, complet: `✓ ${n(reste)} attendu${reste / coef > 1 ? "s" : ""}${soit}`,
      solde: `${n(reste - compte)} n'arrivera pas`, partiel: `${n(compte)} sur ${n(reste)} attendus${soit}` }[etatLigne] || `${n(reste)} attendu${reste / coef > 1 ? "s" : ""}${soit}`;
    $(".rc-recu", tr).hidden = suite || solde || compte >= reste - 1e-6 || l.serie === "obligatoire";
    $(".rc-solder", tr).hidden = suite || compte >= reste - 1e-6;
    $(".rc-solder", tr).textContent = solde ? "Attendre quand même" : compte ? "Le reste n'arrivera pas" : "N'arrivera pas";
    $(".rc-lot", tr).hidden = !q;
  }
}

/** Ligne vide ? Ni article ni quantité ; ou article commandé ou chargé pas (encore) reçu. */
const ligneVide = (tr) => !$("[name=quantite]", tr).value && (!!tr._cde || !!tr._charge || !$("input[name=article_id]", tr).value);
/** Ligne d'attente, sans article. */
const ligneLibre = (tr) => !$("input[name=article_id]", tr).value && !$("[name=quantite]", tr).value;
/** Ligne chargée avec les articles du fournisseur, telle que proposée. */
const ligneProposee = (tr) => !!tr._charge && $("[name=quantite]", tr).value === (tr.dataset.qte || "") && !$("[name=lot]", tr).value && !$("[name=numero_serie]", tr).value;
const lignesReception = (form) => $$("tbody tr", form).filter((tr) => !ligneVide(tr));

/** Ajoute une ligne au colis ; `init` : { article, produit, produitLu, quantite, unite, lot, peremption, serie, gtin, iud } ;
 *  `cde` et `ligne` : commande et ligne de commande servies ; `charge` : article du fournisseur (`/api/achats`) ; `apres` : ligne du colis à suivre. */
async function ajouterLigneReception(form, init = {}) {
  const tr = document.createElement("tr"), l = init.ligne, f = init.charge;
  if (l) {
    init = { unite: l.conditionnement_id || "stock", ...init, article: l.article_id, produit: init.produit || l.reference_id };
    tr._cde = init.cde;
    tr._ligne = l;
  }
  if (f) tr._charge = f;
  tr.innerHTML = `
    <td class="rc-article">${l ? `<input type="hidden" name="article_id" value="${l.article_id}">${codeHtml(l.code)} ${esc(l.designation)}
      <div class="rc-attendu"><span class="rc-etat"></span><button type="button" class="petit rc-recu" title="Reprendre la quantité attendue">✓ Tout reçu</button>
        <button type="button" class="petit discret rc-lot" title="Le reste est d'un autre lot">+ autre lot</button>
        <button type="button" class="petit rc-solder" title="Ce qui manque ne sera plus attendu sur la commande, une fois le colis enregistré"></button></div>`
      : f ? `<input type="hidden" name="article_id" value="${f.id}">${codeHtml(f.code)} ${esc(f.designation)}
      <div class="discret">${[`stock ${nf.format(Number(f.stock))}`, f.mini !== null ? `mini ${nf.format(Number(f.mini))}` : "", f.maxi !== null ? `maxi ${nf.format(Number(f.maxi))}` : ""].filter(Boolean).join(" · ")} ${esc(f.unite)}</div>`
      : `${await comboHtml("article_id", "article", init.article, { placeholder: "Article…" })}<button type="button" class="petit rc-lier" title="Sinon la commande restera à livrer" hidden></button>`}<div class="rc-produit"></div></td>
    <td class="rc-qte"><input type="number" name="quantite" placeholder="Qté" min="0" step="any" value="${esc(init.quantite ?? "")}">
      <select name="unite" title="Unité de la quantité et du prix"><option value="stock">unité</option></select><div class="soit"></div></td>
    <td class="rc-lot-case"><input type="text" name="lot" placeholder="Lot" autocomplete="off" value="${esc(init.lot || "")}"><div class="combo-liste rc-lots" hidden></div></td>
    <td><input type="date" name="peremption" title="Péremption" value="${esc(init.peremption || "")}"></td>
    <td><input type="text" name="numero_serie" placeholder="N° de série" value="${esc(init.serie || "")}"></td>
    <td class="rc-prix"><span class="rc-saisie"><input type="number" name="prix" min="0" step="any" placeholder="Prix HT €"><span class="rc-par"></span></span><div class="rc-delta"></div></td>
    <td class="rc-emplacement"><div class="rc-magasin">${await comboHtml("ligne_magasin_id", "magasin", form.elements.magasin_destination_id.value, { placeholder: "Magasin…" })}</div>
      ${await comboHtml("emplacement_destination_id", "emplacement", "", { placeholder: "Emplacement…" })}</td>
    <td class="num rc-montant"></td>
    <td><button type="button" class="discret icone" title="Retirer cette ligne">✕</button></td>`;
  tr.dataset.gtin = init.gtin || "";
  tr.dataset.iud = init.iud || "";
  tr.dataset.produit = init.produit || "";
  tr.dataset.produitLu = init.produit && init.produitLu ? "1" : "";
  if (init.apres) init.apres.after(tr); else $("tbody", form).appendChild(tr);
  const magasin = () => form.elements.magasin_destination_id.value;
  const article = () => $("input[name=article_id]", tr).value;
  if (l) {
    $(".rc-recu", tr).addEventListener("click", () => {
      toutRecu(form, tr);
      form.dispatchEvent(new Event("input"));
      if ($(".rc-manque", tr)) $(".rc-manque", tr).focus();
    });
    $(".rc-lot", tr).addEventListener("click", async () => {
      const n = await ajouterLigneReception(form, { cde: tr._cde, ligne: l, apres: tr });
      totalReception(form);
      $("[name=lot]", n).focus();
    });
    $(".rc-solder", tr).addEventListener("click", () => {
      if (!form._solder.delete(l.id)) form._solder.add(l.id);
      form.dispatchEvent(new Event("input"));
    });
  } else if (!f) $(".rc-lier", tr).addEventListener("click", (ev) => { ev.currentTarget.disabled = true; rattacherLigne(form, tr); });
  if (!l && !f) activerCombo($(".rc-article .combo", tr), () => (magasin() ? { actif: "true", _permet: "receptionnable", _utilisable_magasin: magasin() } : { actif: "true", _permet: "receptionnable" }),
    () => { Object.assign(tr.dataset, { gtin: "", iud: "", produit: "", produitLu: "", produitChoisi: "" }); preparerLigneReception(form, tr); });
  // Magasin de la ligne : seuls ceux qui peuvent recevoir l'article sont proposés, ceux où il a un seuil ou du stock d'abord.
  activerCombo($(".rc-magasin .combo", tr), () => (article() ? { actif: "true", _reception: article(), _d_abord_article: article() } : { actif: "true" }), async (id) => {
    if (!id) await placerLigneReception(form, tr);
    tr.dataset.magasinChoisi = $("input[name=ligne_magasin_id]", tr).value !== magasin() ? "1" : "";
    remplirCombo("emplacement_destination_id", "", "", tr);
    preparerLigneReception(form, tr, $("[name=unite]", tr).value, true);
  }, { enTete: "Magasins de cet article" });
  activerCombo($(".rc-emplacement > .combo", tr), () => (magasinLigne(form, tr) ? { magasin_id: magasinLigne(form, tr), actif: "true" } : { actif: "true" }), null, { creer: true });
  $("button", tr.lastElementChild).addEventListener("click", () => {
    tr.remove();
    if (!$$("tbody tr", form).length) ajouterLigneReception(form);
    form.dispatchEvent(new Event("input"));
  });
  // Lot connu de l'article : sa péremption est reprise.
  const lot = $("[name=lot]", tr), per = $("[name=peremption]", tr);
  listeLotsConnus(form, tr);
  lot.addEventListener("input", () => {
    const memes = (tr._lots || []).filter((l) => l.lot === lot.value.trim());
    const l = memes.length === 1 ? memes[0] : null;
    per.readOnly = !!(l && l.peremption);
    per.title = per.readOnly ? "Lot déjà connu : sa péremption est reprise" : "";
    if (per.readOnly) per.value = l.peremption;
  });
  // Lot déjà reçu d'un autre produit de l'article : c'est lui qui arrive.
  lot.addEventListener("change", () => {
    const memes = (tr._lots || []).filter((l) => l.lot === lot.value.trim()), p = memes.length === 1 && (tr._produits || []).find((x) => x.code === memes[0].produit);
    if (p && !tr._ligne && !tr.dataset.produitLu && String(p.id) !== tr.dataset.produit) choisirProduitLigne(form, tr, p.id);
  });
  // Changer de conditionnement convertit le prix déjà saisi (prix par conditionnement ↔ par unité).
  const unite = $("[name=unite]", tr), prix = $("[name=prix]", tr);
  unite.addEventListener("change", () => {
    const avant = Number(tr.dataset.coef || 1), apres = contenuUnite(unite);
    const auto = prix.value && prixAuto(tr);
    tr._prix = prixConnuLigne(form, tr);
    if (auto) poserPrix(tr);
    else if (prix.value) prix.value = +(Number(prix.value) / avant * apres).toFixed(4);
    tr.dataset.coef = apres;
    totalReception(form);
  });
  // Entrée dans l'emplacement (dernière case) : ligne suivante.
  $(".rc-emplacement > .combo .combo-texte", tr).addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && $(".rc-emplacement > .combo .combo-liste", tr).hidden) {
      ev.preventDefault();
      ajouterLigneReception(form).then((n) => $(".combo-texte", n).focus());
    }
  });
  for (const el of $$("input:not([type=hidden])", tr)) {
    el.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && !el.classList.contains("combo-texte")) ev.preventDefault(); });
  }
  if (init.article) await preparerLigneReception(form, tr, init.unite);
  // Quantité d'après les seuils (sauf n° de série : à scanner un à un).
  if (f && Number(f.besoin) > 0 && f.serie !== "obligatoire") {
    tr.dataset.qte = Math.ceil(Number(f.besoin) / uniteLigne(tr) - 1e-9);
    $("[name=quantite]", tr).value = tr.dataset.qte;
  }
  return tr;
}

/** Formes de conditionnement (boîte, carton…), lues une fois : leur nom accompagne le prix. */
let formesLues = null;
const formesConditionnement = async () => (formesLues ||= new Map((await api("/api/e/forme_conditionnement?limit=500")).map((f) => [f.id, f])));

/** Ce dont la ligne donne le prix : « boîte » (forme du conditionnement choisi), sinon l'unité de stock. */
function parQuoi(tr) {
  const o = $("[name=unite]", tr).selectedOptions[0];
  const mot = o && o.value !== "stock" ? o.dataset.forme || o.textContent : tr.dataset.us || "";
  return mot && mot.charAt(0).toLocaleLowerCase("fr") + mot.slice(1);
}

/** Unités de stock dans l'unité choisie d'une ligne (1 pour l'unité de stock). */
const contenuUnite = (select) => Number(select.selectedOptions[0] ? select.selectedOptions[0].dataset.q || 1 : 1);

/** Magasin d'arrivée de la ligne (celui par défaut si la ligne n'en précise pas). */
const magasinLigne = (form, tr) => $("input[name=ligne_magasin_id]", tr).value || form.elements.magasin_destination_id.value;

/** Signale une ligne qui n'arrive pas dans le magasin par défaut. */
function marquerMagasinLigne(form, tr) {
  const id = $("input[name=ligne_magasin_id]", tr).value, defaut = form.elements.magasin_destination_id.value;
  const autre = !!id && id !== defaut;
  $(".rc-magasin", tr).classList.toggle("rc-autre", autre);
  $(".rc-magasin", tr).title = autre ? "Cette ligne n'arrive pas dans le magasin par défaut" : "";
}

/** Choisit le magasin d'arrivée d'une ligne dont le magasin n'a pas été fixé à la main. Reçu à l'arsenal, ce qu'il peut recevoir y
 *  reste ; un colis de la pharmacie n'y part jamais d'office. Sinon, parmi les magasins du même établissement qui peuvent recevoir l'article :
 *  1. un magasin où l'article est géré (seuils de stock), le magasin par défaut en premier ;
 *  2. un magasin qui a un emplacement dédié : coffre pour un stupéfiant, réserve du type de l'article
 *     (réserve des DMI pour un DMI), frigo pour un produit réfrigéré, congélateur pour un congelé ;
 *  3. le magasin par défaut s'il peut le recevoir ; sinon le seul possible (économat…) ;
 *  sinon le magasin par défaut, et l'enregistrement dira pourquoi il refuse. */
async function placerLigneReception(form, tr) {
  const defaut = form.elements.magasin_destination_id.value;
  const article = $("input[name=article_id]", tr).value;
  let choix = defaut;
  if (article && defaut) {
    const etab = (await api(`/api/e/magasin/${defaut}`)).etablissement_id;
    const [a, possibles, geres, emps] = await Promise.all([
      api(`/api/e/article/${article}`),
      api(`/api/e/magasin?actif=true&_reception=${article}&etablissement_id=${etab}&limit=100`),
      api(`/api/e/article_magasin?article_id=${article}&actif=true&limit=200`),
      api(`/api/e/emplacement?actif=true&etablissement_id=${etab}&limit=2000`),
    ]);
    const auBloc = possibles.some((m) => m.type === "service" && String(m.id) === defaut);
    const ids = possibles.filter((m) => (auBloc ? String(m.id) === defaut : m.type !== "service")).map((m) => String(m.id));
    const gere = geres.map((g) => String(g.magasin_id)).filter((id) => ids.includes(id));
    const dedies = [...new Set(emps.filter((x) => emplacementDedie(a, [x])).map((x) => String(x.magasin_id)))].filter((id) => ids.includes(id));
    choix = (gere.includes(defaut) && defaut) || gere[0]
      || (dedies.includes(defaut) && defaut) || dedies[0]
      || (ids.includes(defaut) && defaut) || (ids.length === 1 && ids[0]) || defaut;
  }
  const avant = $("input[name=ligne_magasin_id]", tr).value;
  remplirCombo("ligne_magasin_id", choix, await etiquette("magasin", choix), tr);
  marquerMagasinLigne(form, tr);
  if (avant !== choix) remplirCombo("emplacement_destination_id", "", "", tr);
  return choix;
}

/** Lots connus du produit de la ligne (et ceux dont on ignore le produit). */
function lotsDuProduit(tr) {
  const p = (tr._produits || []).find((x) => String(x.id) === tr.dataset.produit);
  return (tr._lots || []).filter((l) => !p || !l.produit || l.produit === p.code);
}

/** Liste des lots déjà connus de l'article (`tr._lots`, de `/api/reception/lots`), ouverte sous la case du lot :
 *  en stock dans le magasin d'abord, puis livrés par ce fournisseur, puis les derniers reçus. Un clic (ou Entrée)
 *  reprend lot et péremption ; ce qu'on tape filtre la liste, un lot nouveau se tape simplement. */
function listeLotsConnus(form, tr) {
  const lot = $("[name=lot]", tr), liste = $(".rc-lots", tr);
  let actif = -1, visibles = [];
  const jour = (d) => afficher({ genre: "date" }, d);
  const fermer = () => { liste.hidden = true; actif = -1; };
  const choisir = (l) => {
    lot.value = l.lot;
    const per = $("[name=peremption]", tr);
    if (l.peremption) per.value = l.peremption;
    fermer();
    lot.dispatchEvent(new Event("input"));
    form.dispatchEvent(new Event("input"));
    (per.readOnly ? $("[name=numero_serie]", tr) : per).focus();
  };
  const dessiner = () => {
    // Seulement sur la case où l'on est : un article choisi ou un scan ne l'ouvre pas, une seule liste à la fois.
    if (document.activeElement !== lot) { fermer(); return; }
    const t = plier(lot.value), us = tr.dataset.us || "";
    visibles = lotsDuProduit(tr).filter((l) => !t || plier(l.lot).includes(t));
    if (!visibles.length || (visibles.length === 1 && visibles[0].lot === lot.value.trim())) { fermer(); return; }
    actif = Math.min(actif, visibles.length - 1);
    const groupe = (l) => Number(l.ici) > 0 ? "En stock dans ce magasin" : l.du_fournisseur ? "Déjà livrés par ce fournisseur" : "Déjà reçus";
    let avant = "";
    liste.innerHTML = visibles.map((l, i) => {
      const g = groupe(l), titre = g !== avant ? `<div class="combo-groupe">${g}</div>` : "";
      avant = g;
      const infos = [l.peremption && `<span class="${classePeremption(l.peremption)}">périme le ${jour(l.peremption)}</span>`,
        Number(l.ici) > 0 && `<b>${esc(enUnites(Number(l.ici), us))} ici</b>`,
        Number(l.ailleurs) > 0 && `${esc(enUnites(Number(l.ailleurs), us))} ailleurs`,
        l.recu_le && `reçu le ${jour(l.recu_le)}`, l.produit && codeHtml(l.produit)].filter(Boolean).join(" · ");
      return `${titre}<div class="combo-option${i === actif ? " active" : ""}" data-i="${i}"><b>${esc(l.lot)}</b> <span class="discret">${infos}</span></div>`;
    }).join("");
    liste.hidden = false;
  };
  let quitte;
  lot.addEventListener("focus", () => { clearTimeout(quitte); dessiner(); });
  lot.addEventListener("input", () => { actif = -1; dessiner(); });
  lot.addEventListener("blur", () => { quitte = setTimeout(fermer, 150); });
  lot.addEventListener("keydown", (ev) => {
    if (liste.hidden) { if (ev.key === "ArrowDown") { dessiner(); ev.preventDefault(); } return; }
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      actif = (actif + (ev.key === "ArrowDown" ? 1 : -1) + visibles.length) % visibles.length;
      dessiner();
    } else if (ev.key === "Enter" && actif >= 0) { ev.preventDefault(); choisir(visibles[actif]); }
    else if (ev.key === "Escape") fermer();
  });
  liste.addEventListener("mousedown", (ev) => {
    const o = ev.target.closest(".combo-option");
    if (o) { ev.preventDefault(); choisir(visibles[Number(o.dataset.i)]); }
  });
}

/** Article choisi : produit, conditionnements, lots connus, prix du fournisseur, magasin d'arrivée et emplacement habituel.
 *  `magasinFixe` : le magasin vient d'être choisi à la main, il n'est pas recalculé. */
async function preparerLigneReception(form, tr, uniteVoulue, magasinFixe = false) {
  const article = $("input[name=article_id]", tr).value;
  const unite = $("[name=unite]", tr);
  tr._lots = [];
  if (!article) { tr._produits = []; tr._tarifs = []; dessinerProduit(form, tr); }
  if (magasinFixe) marquerMagasinLigne(form, tr);
  if (!article) { tr._prix = null; if (prixAuto(tr)) poserPrix(tr); unite.innerHTML = `<option value="stock">unité</option>`; return; }
  const magasin = magasinFixe || tr.dataset.magasinChoisi ? magasinLigne(form, tr) : await placerLigneReception(form, tr);
  const etab = magasin ? (await api(`/api/e/magasin/${magasin}`)).etablissement_id : null;
  const avant = form.elements.fournisseur_id.value;
  const [a, lots, conds, tarifs, produits, formes] = await Promise.all([articleDuSite(article, etab),
    api(`/api/reception/lots?article_id=${article}${magasin ? `&magasin_id=${magasin}` : ""}${avant ? `&fournisseur_id=${avant}` : ""}`),
    api(`/api/e/conditionnement?article_id=${article}&limit=200`),
    peut("PrixLire") ? api(`/api/e/article_fournisseur?article_id=${article}&actif=true&limit=200`) : [],
    api(`/api/e/reference?article_id=${article}&limit=100`), formesConditionnement()]);
  const jour = aujourdhuiIso();
  tr._tarifs = tarifs.filter((x) => (!etab || !x.etablissement_id || x.etablissement_id === etab) && (x.date_debut || "") <= jour && (x.date_fin || "9999") >= jour);
  tr._produits = produits.filter((p) => p.actif || String(p.id) === tr.dataset.produit).sort((x, y) => x.rang - y.rang || x.id - y.id);
  // Le produit d'abord. Sans fournisseur encore, celui qui vend ce produit (le principal de préférence) devient celui du colis.
  const voulue = conds.find((k) => String(k.id) === String(uniteVoulue));
  tr.dataset.produit = produitReception(tr._produits, tr._tarifs, form.elements.fournisseur_id.value, tr.dataset.produit || (voulue && voulue.reference_id));
  const produit = tr.dataset.produit;
  if (!form.elements.fournisseur_id.value) {
    const t = tarifReception(tr._tarifs, produit, "");
    if (t) {
      poserFournisseur(form, t.fournisseur_id, t._l_fournisseur_id);
      dessinerAttendues(form);
    }
  }
  const t = tarifReception(tr._tarifs, produit, form.elements.fournisseur_id.value) || tarifReception(tr._tarifs, produit, "");
  const us = a.unite_stock || "unité";
  const utiles = conds.filter((k) => String(k.reference_id) === produit && (k.actif || k === voulue)).sort((x, y) => Number(y.quantite) - Number(x.quantite));
  // Unité de stock à part, en tête ; puis les conditionnements du produit.
  unite.innerHTML = `<optgroup label="Unité de stock"><option value="stock" data-q="1">${esc(us)}</option></optgroup>`
    + (utiles.length ? `<optgroup label="Conditionnements">${utiles.map((k) => `<option value="${k.id}" data-q="${k.quantite}" data-forme="${esc((formes.get(k.forme_id) || {}).libelle || "")}">${esc(k.libelle)} (× ${nf.format(Number(k.quantite))} ${esc(us)})</option>`).join("")}</optgroup>` : "");
  const possible = (v) => v && [...unite.options].some((o) => o.value === String(v));
  const defaut = [conditionnementDuProduit(conds, produit, uniteVoulue), t && t.conditionnement_id, a.conditionnement_achat_id].find(possible);
  unite.value = defaut ? String(defaut) : "stock";
  const coef = contenuUnite(unite);
  tr.dataset.coef = coef;
  tr.dataset.us = us;
  unite.title = unite.value === "stock" ? `Quantité et prix en ${us}` : `Quantité et prix par ${unite.selectedOptions[0].text}`;
  tr._lots = lots;
  const connus = lotsDuProduit(tr).length;
  $("[name=lot]", tr).placeholder = connus ? `Lot (${connus} connu${connus > 1 ? "s" : ""})` : "Lot";
  $("[name=lot]", tr).dispatchEvent(new Event("input"));
  dessinerProduit(form, tr);
  // Prix de la commande plutôt que le tarif du jour.
  const auto = prixAuto(tr);
  tr._prix = prixConnuLigne(form, tr);
  if (auto) poserPrix(tr);
  // Emplacement : l'habituel de l'article dans ce magasin, sinon l'emplacement spécial qui lui convient (coffre, frigo…).
  if (magasin && !$("input[name=emplacement_destination_id]", tr).value) {
    const am = (await api(`/api/e/article_magasin?article_id=${article}&magasin_id=${magasin}&limit=1`))[0];
    const empl = am && am.emplacement_principal_id
      || (emplacementDedie(a, await api(`/api/e/emplacement?actif=true&magasin_id=${magasin}&limit=500`)) || {}).id;
    if (empl) remplirCombo("emplacement_destination_id", empl, await etiquette("emplacement", empl), tr);
  }
  totalReception(form);
}

function totalReception(form) {
  let total = 0, n = 0;
  $("#rc-catalogue").hidden = !peut("CommandesLire") || !form.elements.fournisseur_id.value || !form.elements.magasin_destination_id.value;
  for (const tr of $$("tbody tr", form)) {
    const q = Number($("[name=quantite]", tr).value || 0), p = Number($("[name=prix]", tr).value || 0);
    $(".rc-montant", tr).textContent = q && p ? `${nf.format(+(q * p).toFixed(2))} €` : "";
    total += q * p;
    $(".soit", tr).textContent = q && tr.dataset.us ? `= ${enUnites(q * uniteLigne(tr), tr.dataset.us)}` : "";
    // Écart avec le prix de la commande ou le tarif.
    const prix = $("[name=prix]", tr), coef = uniteLigne(tr);
    const ecart = ecartPrix(prix.value === "" ? null : Number(prix.value), tr._prix ? +(tr._prix.valeur * coef).toFixed(4) : null, coef, tr._prix ? tr._prix.quoi : "");
    // Prix au conditionnement : la forme à côté, et le prix à l'unité de stock rappelé dessous.
    const par = parQuoi(tr);
    $(".rc-par", tr).textContent = par ? `/ ${par}` : "";
    const aLUnite = coef > 1 && prix.value !== "" ? `<div class="soit">${prixFin(Number(prix.value) / coef)} / ${esc(tr.dataset.us)}</div>` : "";
    $(".rc-delta", tr).innerHTML = ecart || aLUnite;
    prix.classList.toggle("rc-ecart", !!ecart);
    if (!ligneVide(tr)) n++;
  }
  suivreAttendus(form);
  $("#rc-total").innerHTML = n ? `<strong>${nf.format(+total.toFixed(2))} €</strong><br><span class="discret">${n} ligne${n > 1 ? "s" : ""}</span>` : "";
  const soldes = aSolder(form).length;
  const regime = regimeReception(form);
  if (regime === "pose") n += form._poses.size;
  $("#rc-enregistrer").textContent = regime === "pose" ? (n > 1 ? `Enregistrer les ${n} poses` : "Enregistrer la pose")
    : regime !== "propre" ? `${regime === "depot" ? "Recevoir en dépôt" : "Recevoir le prêt"}${n > 1 ? ` (${n} lignes)` : ""}`
    : n > 1 ? `Réceptionner les ${n} lignes` : !n && soldes ? `Ne plus attendre ${pluriel(soldes, "article")}` : "Réceptionner le colis";
}

/** Récapitulatif du colis avant enregistrement ; les prix qui s'écartent du connu y sont signalés sur leur ligne. */
function recapReception(form, solder) {
  let total = 0;
  const regime = regimeReception(form), paye = regime === "propre";
  const lignes = lignesReception(form).map((tr) => {
    const v = (n) => { const el = $(`[name=${n}]`, tr); return el ? el.value.trim() : ""; };
    const code = tr._ligne ? tr._ligne.code : tr._charge ? tr._charge.code : "", nom = tr._ligne ? tr._ligne.designation : tr._charge ? tr._charge.designation : "";
    const article = code ? `${codeHtml(code)} ${esc(nom)}` : avecCodes(texteCombo("article_id", tr));
    const produit = (tr._produits || []).find((x) => String(x.id) === tr.dataset.produit), nomP = produit && nomProduit(produit, tr._produits);
    const unite = $("[name=unite]", tr), q = Number(v("quantite") || 0), p = !paye || v("prix") === "" ? null : Number(v("prix"));
    const soit = $(".soit", tr).textContent.replace(/^= /, "");
    const libUnite = unite.value === "stock" ? "" : unite.selectedOptions[0].textContent;
    total += q * (p || 0);
    const connu = tr._prix ? +(tr._prix.valeur * uniteLigne(tr)).toFixed(4) : null;
    const alertePrix = connu !== null && prixSuspect(p, connu) ? `${esc(tr._prix.quoi)} : ${prixFin(connu)}, saisi ${prixFin(p)} (${enPct(ecartPct(p, connu))})` : "";
    return {
      article: article + (nomP ? `<div class="discret">${codeHtml(produit.code)} ${esc(nomP)}</div>` : ""),
      lot: [v("numero_serie") && `n° ${esc(v("numero_serie"))}`, v("lot") ? esc(v("lot")) : "", v("peremption") && `<span class="${classePeremption(v("peremption"))}">${dateFr(v("peremption"))}</span>`].filter(Boolean).join(" · "),
      lieu: avecCodes(texteCombo("ligne_magasin_id", tr) || texteCombo("magasin_destination_id", form)) + (texteCombo("emplacement_destination_id", tr) ? ` <span class="discret">· ${esc(texteCombo("emplacement_destination_id", tr))}</span>` : ""),
      quantite: libUnite ? `${nf.format(q)} × ${esc(libUnite)}${soit ? `<div class="discret">${esc(soit)}</div>` : ""}` : esc(soit || nf.format(q)),
      montant: !paye || !peut("PrixLire") ? "" : q && p !== null ? `${nf.format(+(q * p).toFixed(2))} €` : p === null ? `<span class="recap-motif">sans prix</span>` : "",
      alerte: [esc(tr._ecartFournisseur || ""), alertePrix].filter(Boolean).join("<br>"),
    };
  });
  const cdes = [...commandesChargees(form)].map((id) => (form._attendues.find((c) => c.id === id) || {}).code).filter(Boolean);
  if (regime === "pose") for (const s of pretsChoisis(form)) lignes.unshift({
    article: `${avecCodes(s._l_article_id)}<div class="discret">prêt ${codeHtml(decouper(s._l_pret_id)[0])}</div>`,
    lot: [s.numero_serie && `n° ${esc(s.numero_serie)}`, esc(s.lot || ""), s.peremption && `<span class="${classePeremption(s.peremption)}">${dateFr(s.peremption)}</span>`].filter(Boolean).join(" · "),
    lieu: avecCodes(s._l_magasin_id), quantite: nf.format(form._poses.get(s.id)), montant: "", alerte: "",
  });
  if (regime === "pose") return recapituler({
    titre: lignes.length > 1 ? `Enregistrer ces ${lignes.length} poses ?` : "Enregistrer cette pose ?",
    entete: [["Prêté par", avecCodes((pretsChoisis(form)[0] || {})._l_deposant_id || texteCombo("fournisseur_id", form))], ["Posé le", dateFr(form.elements.le.value)], ["UF", avecCodes(texteCombo("uf_id", form))],
      ["Séjour", esc(form.elements.sejour.value.trim())], ["Prescripteur", esc(form.elements.prescripteur.value.trim())], ["BL", esc(form.elements.document.value.trim())]],
    lignes, total: "",
    notes: ["Le DMI posé sort au séjour ; il est acheté au tarif du fournisseur, sans toucher au PUMP. Ce qui n'est pas posé reste en attente, à rendre."],
    oui: lignes.length > 1 ? `Enregistrer les ${lignes.length} poses` : "Enregistrer la pose",
  });
  return recapituler({
    titre: { propre: "Réceptionner ce colis ?", depot: "Recevoir ce colis en dépôt ?", pret: "Recevoir ce prêt ?" }[regime],
    entete: [["Fournisseur", avecCodes(texteCombo("fournisseur_id", form))], ["BL", esc(form.elements.document.value.trim())], ["Commande", cdes.map(codeHtml).join(" ")],
      ["Circuit", paye ? "" : regimeHtml(regime)], ["Intervention le", regime === "pret" ? dateFr(form.elements.intervention_le.value) : ""],
      ["Commentaire", regime === "pret" ? esc(form.elements.commentaire.value.trim()) : ""]],
    lignes, total: paye && peut("PrixLire") ? `${nf.format(+total.toFixed(2))} € HT` : "",
    notes: [solder.length ? `${pluriel(solder.length, "article")} ne ser${solder.length > 1 ? "ont" : "a"} plus attendu${solder.length > 1 ? "s" : ""}` : "",
      paye ? "Le stock et le PUMP changent à l'enregistrement ; la réception ne se modifie plus."
        : regime === "pret" ? "Le matériel prêté attend sa pose, sans valeur ni PUMP ; ce qui n'est pas posé sera rendu au fournisseur."
        : "Le stock du fournisseur entre, sans valeur ni PUMP ; chaque pose sera achetée à son tarif. La réception ne se modifie plus.",
      paye && form._sousConvention ? `Sous convention de dépôt, et acheté quand même : ${form._sousConvention}.` : ""].filter(Boolean),
    oui: regime === "depot" ? "Recevoir en dépôt" : regime === "pret" ? "Recevoir le prêt" : lignes.length > 1 ? `Réceptionner les ${lignes.length} lignes` : "Réceptionner",
  });
}

const regimeReception = (form) => form.elements.regime.value || "propre";

// ------------------------------------------------------------------ Les deux circuits : achat, dépôt et prêt

/** Ce qu'on saisit, et dans quel circuit. `pose` n'est pas un régime : c'est la sortie d'une pièce prêtée. */
const MODES_RECEPTION = {
  propre: { circuit: "achats", bouton: "Achat", detail: "payé, au PUMP", titre: "Réception d'un achat", aide: "Plusieurs produits d'un même bon de livraison, enregistrées ensemble" },
  depot: { circuit: "depot", bouton: "Dépôt", detail: "laissé ici, acheté à la pose", titre: "Réception d'un dépôt", aide: "Le matériel reste au fournisseur : ni prix ni valeur" },
  pret: { circuit: "depot", bouton: "Prêt", detail: "pour une intervention à venir", titre: "Réception d'un prêt", aide: "Pour une intervention : posé, ou rendu au fournisseur" },
  pose: { circuit: "depot", bouton: "Pose d'un prêt", detail: "au séjour, au tarif du fournisseur", titre: "Pose d'un DMI prêté", aide: "Cochez la pièce posée, ou scannez une pièce jamais reçue" },
};

function circuitsReceptionHtml() {
  const bouton = (m) => `<button type="button" role="radio" aria-checked="false" data-mode="${m}"><b>${MODES_RECEPTION[m].bouton}</b><small>${MODES_RECEPTION[m].detail}</small></button>`;
  return `<div class="circuits-choix" role="radiogroup" aria-label="Circuit du colis">
    <div class="cc-bloc cc-achats"><span>Circuit achats</span>${bouton("propre")}</div>
    <div class="cc-bloc circuit-teinte-depot"><span>Circuit dépôt et prêt</span>${["depot", "pret", "pose"].map(bouton).join("")}</div></div>`;
}

function changerRegime(form, regime) {
  form.elements.regime.value = regime;
  form.elements.regime.dispatchEvent(new Event("change"));
}

/** Convention de dépôt du fournisseur dans ce magasin : elle donne le régime tant qu'on n'a rien choisi (tout le colis est sous
 *  convention : dépôt) ; un achat choisi malgré elle se signale, sans l'empêcher. */
async function suivreConvention(form) {
  const zone = $("#rc-convention", form), magasin = form.elements.magasin_destination_id.value, fournisseur = form.elements.fournisseur_id.value;
  if (!$(".circuits-choix") || !zone) return;
  const cle = `${magasin}/${fournisseur}`;
  if (!magasin || !fournisseur) form._conventions.set(cle, []);
  else if (!form._conventions.has(cle)) form._conventions.set(cle, api(`/api/conventions?magasin_id=${magasin}&fournisseur_id=${fournisseur}`).catch(() => []));
  const conv = await form._conventions.get(cle);
  if (!zone.isConnected || cle !== `${form.elements.magasin_destination_id.value}/${form.elements.fournisseur_id.value}`) return;
  const regime = regimeReception(form);
  const toutes = $$(".rc-lignes tbody tr", form).filter((tr) => $("input[name=article_id]", tr).value);
  // Lignes proposées sans quantité : elles ne comptent que s'il n'y a rien d'autre.
  const remplies = toutes.filter((tr) => $("[name=quantite]", tr).value), lignes = remplies.length ? remplies : toutes;
  const sous = (tr) => conv.find((c) => String(c.article_id) === $("input[name=article_id]", tr).value && (tr.dataset.produit ? String(c.reference_id) === tr.dataset.produit : c.retenu));
  const couvertes = lignes.filter(sous), libres = lignes.filter((tr) => !sous(tr));
  const codes = (l) => [...new Set(l.map((tr) => texteCombo("article_id", tr).split(" – ")[0]))].map((c) => codeHtml(c)).join(" ");
  const enClair = [...new Map(couvertes.map((tr) => [sous(tr).reference_id, sous(tr)])).values()];
  form._sousConvention = enClair.map((c) => `${codeHtml(c.produit)} (${codeHtml(c.convention)})`).join(", ");
  if (!form._regimeChoisi && ["propre", "depot"].includes(regime)) {
    const voulu = couvertes.length && !libres.length && !lignes.some((tr) => tr._ligne) ? "depot" : "propre";
    if (voulu !== regime) { changerRegime(form, voulu); return suivreConvention(form); }
  }
  const niveaux = enClair.map((c) => `${codeHtml(c.produit)} : ${nf.format(Number(c.depot))} en dépôt sur ${nf.format(Number(c.convenu))} convenus`).join(" · ");
  const conventions = [...new Set(enClair.map((c) => c.convention))].map((c) => `<a href="#convention_depot/${esc(c)}" data-tunnel="1">${codeHtml(c)}</a>`).join(" ");
  let texte = "";
  if (couvertes.length && regime === "depot") {
    texte = `${form._regimeChoisi ? "Sous convention" : "<b>Reçu en dépôt d'office</b> : sous convention"} ${conventions}. ${niveaux}.${libres.length ? ` ${codes(libres)} : hors convention, à recevoir à part si c'est un achat.` : ""}`
      + (form._regimeChoisi ? "" : ` <button type="button" class="petit" data-mode-voulu="propre">C'est un achat</button>`);
  } else if (couvertes.length && regime === "propre") {
    texte = `<b>Acheté, alors que ce fournisseur le laisse en dépôt</b> (${conventions}). ${niveaux}. <button type="button" class="petit" data-mode-voulu="depot">Recevoir en dépôt</button>`
      + (libres.length ? ` <span class="discret">${codes(libres)} n'est pas sous convention : faites deux réceptions.</span>` : "");
  } else if (libres.length && regime === "depot" && fournisseur) {
    texte = `${codes(libres)} : aucune convention de dépôt avec ce fournisseur ici. Le dépôt reste possible ; <a href="#convention_depot/nouveau?fournisseur_id=${fournisseur}&magasin_id=${magasin}" data-tunnel="1">créer la convention</a>.`;
  }
  zone.hidden = !texte;
  zone.className = `rc-convention${regime === "propre" ? " alerte" : ""}`;
  if (zone.dataset.texte !== texte) { zone.innerHTML = texte; zone.dataset.texte = texte; }
  const b = $("[data-mode-voulu]", zone);
  if (b) b.onclick = () => { form._regimeChoisi = true; changerRegime(form, b.dataset.modeVoulu); suivreConvention(form); };
}

// ------------------------------------------------------------------ Pose : pièces des prêts en attente

/** Pièces cochées, à poser. */
const pretsChoisis = (form) => (form._prets || []).filter((s) => form._poses.has(s.id));

/** Pièces prêtées qui attendent leur pose dans cet établissement : on coche celle qui a été posée, tout le reste est repris de sa
 *  réception. Seul le séjour reste à saisir. */
async function dessinerPretsEnAttente(form) {
  const zone = $("#rc-attente");
  zone.hidden = regimeReception(form) !== "pose";
  if (zone.hidden) return;
  if (!form._prets) {
    const lieu = lieuDuMagasin(form.elements.magasin_destination_id.value) || etat.lieu;
    const lignes = await api(`/api/e/stock?${new URLSearchParams({ _pret: "attente", tri: "intervention_le", limit: "500", _cols: "pret_id", ...(lieu ? { etablissement_id: lieu.etablissement_id } : {}) })}`)
      .catch((err) => { zone.innerHTML = `<span class="message erreur">${esc(err.message)}</span>`; return null; });
    if (!lignes || !zone.isConnected) return;
    form._prets = lignes;
    for (const id of [...form._poses.keys()]) if (!lignes.some((s) => s.id === id)) form._poses.delete(id);
  }
  const q = plier(form._filtrePrets || "");
  const vues = form._prets.filter((s) => form._poses.has(s.id) || plier([s._l_article_id, s.lot, s.numero_serie, s.commentaire, s._l_deposant_id, s._l_pret_id].join(" ")).includes(q));
  zone.innerHTML = `<div class="rc-attente-tete"><strong>Prêts en attente</strong> <span class="compte">${pluriel(form._prets.length, "pièce")}</span>
      ${form._prets.length > 6 ? `<input type="search" placeholder="Chirurgien, article, lot, n° de série…" value="${esc(form._filtrePrets || "")}">` : ""}</div>
    ${form._prets.length ? `<div class="rc-attente-liste"><table><thead><tr><th></th><th>Intervention</th><th>Commentaire</th><th>Article</th><th>Lot</th><th>N° de série</th><th>Péremption</th><th>Prêté par</th><th>Réception</th><th class="num">Quantité</th></tr></thead><tbody>
      ${vues.map((s) => `<tr data-stock="${s.id}" class="${form._poses.has(s.id) ? "choisi" : ""}"><td><input type="checkbox" ${form._poses.has(s.id) ? "checked" : ""} aria-label="Posé"></td>
        <td>${s.intervention_le < aujourdhuiIso() ? `<span class="badge petit alerte" title="L'intervention est passée">${dateFr(s.intervention_le)}</span>` : dateFr(s.intervention_le)}</td><td>${esc(s.commentaire || "")}</td>
        <td>${avecCodes(s._l_article_id)}</td><td>${esc(s.lot || "")}</td><td>${esc(s.numero_serie || "")}</td><td>${s.peremption ? `<span class="${classePeremption(s.peremption)}">${dateFr(s.peremption)}</span>` : ""}</td>
        <td>${avecCodes(s._l_deposant_id)}</td><td>${codeHtml(decouper(s._l_pret_id)[0])}</td>
        <td class="num">${Number(s.quantite) === 1 ? "1" : `<input type="number" min="1" max="${Number(s.quantite)}" step="any" value="${form._poses.get(s.id) || 1}" ${form._poses.has(s.id) ? "" : "disabled"} title="Posé, sur ${nf.format(Number(s.quantite))}">`}</td></tr>`).join("")}
      </tbody></table></div>` : `<p class="vide">Aucun prêt en attente ici : saisissez ci-dessous la pièce posée.</p>`}
    <p class="rc-directe">Pièce jamais reçue : scannez-la ou saisissez-la ici, avec son fournisseur.</p>`;
  for (const tr of $$("[data-stock]", zone)) tr.addEventListener("click", (ev) => {
    if (ev.target.matches("[type=number]")) return;
    const id = Number(tr.dataset.stock);
    if (form._poses.has(id)) form._poses.delete(id); else form._poses.set(id, 1);
    dessinerPretsEnAttente(form);
    form.dispatchEvent(new Event("input"));
  });
  for (const el of $$("[type=number]", zone)) el.addEventListener("input", () => form._poses.set(Number(el.closest("tr").dataset.stock), Number(el.value) || 1));
  const filtre = $("[type=search]", zone);
  if (filtre) filtre.addEventListener("input", async () => { form._filtrePrets = filtre.value; await dessinerPretsEnAttente(form); const f = $("[type=search]", zone); f.focus(); f.setSelectionRange(f.value.length, f.value.length); });
  totalReception(form);
}

/** Pièce scannée pendant une pose : si elle attendait, elle se coche ; rend vrai. */
function cocherPretScanne(form, a, lu) {
  if (regimeReception(form) !== "pose" || !(lu.serie || lu.lot)) return false;
  const s = (form._prets || []).find((x) => x.article_id === a.id && !form._poses.has(x.id) && (lu.serie ? x.numero_serie === lu.serie : !x.numero_serie && x.lot === lu.lot));
  if (!s) return false;
  form._poses.set(s.id, 1);
  dessinerPretsEnAttente(form);
  form.dispatchEvent(new Event("input"));
  return true;
}

async function enregistrerReception(form) {
  const zone = $("#rc-message");
  if ($(".scan-choix")) { zone.innerHTML = `<span class="message erreur">Choisissez d'abord l'article scanné, en haut du colis.</span>`; return; }
  const lignes = lignesReception(form).map((tr) => {
    const v = (n) => { const el = $(`[name=${n}]`, tr); return el ? el.value.trim() : ""; };
    const cond = v("unite") !== "stock" ? Number(v("unite")) || null : null;
    return {
      article_id: Number(v("article_id")) || null,
      reference_id: Number(tr.dataset.produit) || null,
      conditionnement_id: cond,
      [cond ? "nombre" : "quantite"]: v("quantite") || null,
      [cond ? "prix_achat" : "prix_unitaire"]: regimeReception(form) === "propre" ? v("prix") || null : null,
      lot: v("lot"), peremption: v("peremption"), numero_serie: v("numero_serie"),
      gtin: tr.dataset.gtin, iud: tr.dataset.iud,
      magasin_destination_id: Number(v("ligne_magasin_id")) || null,
      emplacement_destination_id: Number(v("emplacement_destination_id")) || null,
      commande_ligne_id: tr._ligne ? tr._ligne.id : null,
      proprietaire_destination_id: tr._cde ? tr._cde.etablissement_id : null,
    };
  });
  for (const tr of $$("tbody tr", form)) tr.classList.remove("rc-erreur");
  const solder = aSolder(form);
  if (!lignes.length && solder.length) {
    // Rien d'arrivé : les commandes cessent seulement d'attendre ces articles.
    if (!(await demander(`Ne plus attendre ${pluriel(solder.length, "article")} ?\nAucun produit n'est reçu.`, "Ne plus attendre"))) return;
    try {
      for (const id of solder) await api(`/api/e/commande_ligne/${id}`, { method: "PUT", body: JSON.stringify({ soldee: true }) });
      form._attendues = await lireAttendues();
      await nouveauColis(form);
      zone.innerHTML = `<span class="message ok">${pluriel(solder.length, "article")} : plus attendu${solder.length > 1 ? "s" : ""}.</span>`;
    } catch (err) { zone.innerHTML = `<span class="message erreur">${esc(err.message)}</span>`; }
    return;
  }
  if (!lignes.length && !(regimeReception(form) === "pose" && form._poses.size)) { zone.innerHTML = `<span class="message erreur">${commandesChargees(form).size ? "Indiquez les quantités reçues." : regimeReception(form) === "pose" ? "Cochez la pièce posée, ou saisissez-la." : "Le colis ne contient aucune ligne."}</span>`; return; }
  const corps = {
    magasin_destination_id: Number(form.elements.magasin_destination_id.value) || null,
    fournisseur_id: Number(form.elements.fournisseur_id.value) || null,
    document: form.elements.document.value,
    regime: regimeReception(form),
    lignes, solder,
  };
  if (corps.regime === "pose") return enregistrerPose(form, corps);
  if (corps.regime === "pret") {
    if (!form.elements.intervention_le.value) { zone.innerHTML = `<span class="message erreur">Indiquez la date prévue de l'intervention.</span>`; form.elements.intervention_le.focus(); return; }
    Object.assign(corps, { intervention_le: form.elements.intervention_le.value, commentaire: form.elements.commentaire.value });
  }
  if (corps.regime !== "propre" && lignesReception(form).some((tr) => tr._ligne)) {
    zone.innerHTML = `<span class="message erreur">Une commande est un achat : retirez-la du colis, ou recevez-le dans le circuit achats.</span>`;
    return;
  }
  // Relecture avant d'entrer en stock : une réception ne se modifie plus, et le prix reçu entre dans le PUMP.
  if (!(await recapReception(form, solder))) { zone.innerHTML = ""; return; }
  zone.innerHTML = `<span class="discret">Enregistrement…</span>`;
  try {
    const faits = await api("/api/reception", { method: "POST", body: JSON.stringify(corps) });
    const servies = [...commandesChargees(form)].map((id) => form._attendues.find((c) => c.id === id)), recueA = Number(corps.magasin_destination_id);
    form._attendues = await lireAttendues();
    const suites = servies.map((c) => {
      const encore = form._attendues.find((x) => x.id === c.id);
      return `<span data-suite="${c.id}"><a href="#commande/${c.id}">${codeHtml(c.code)}</a> : ${encore ? `il reste ${pluriel(resteALivrer(encore), "article")} à livrer <button type="button" class="petit">Ne plus attendre</button>` : "plus rien à livrer"}</span>${pourAutreMagasin(c) && recueA !== c.magasin_id && peut("Transferer") ? lienDestination(c) : ""}`;
    }).join("");
    const total = faits.reduce((s, m) => s + Number(m.quantite) * Number(m.prix_unitaire || 0), 0);
    $("#rc-resultat").innerHTML = `<div class="prix-connus"><div class="prix-connus-tete"><strong>Réception <a href="#reception/${faits[0]._reception}">${esc(faits[0]._reception)}</a> enregistrée${corps.document ? ` : BL ${esc(corps.document)}` : ""}</strong>
      <span class="compte">${pluriel(faits.length, "ligne")}, ${corps.regime === "depot" ? "en dépôt du fournisseur, sans valeur" : corps.regime === "pret" ? `prêt en attente de pose, intervention le ${dateFr(corps.intervention_le)}`
        : peut("PrixLire") ? `${nf.format(+total.toFixed(2))} € HT` : "achat, au tarif du fournisseur"}</span>${suites}<span class="espace"></span>
      <a class="bouton petit" href="#receptionner?copie=${esc(faits[0]._reception)}" title="Nouveau colis avec les mêmes articles et quantités">Réceptionner la même chose</a></div>
      <table><thead><tr><th>Article</th><th>Magasin</th><th>Lot</th><th>Péremption</th><th class="num">Quantité</th><th class="num">Prix unitaire HT</th></tr></thead><tbody>
      ${faits.map((m) => `<tr><td>${avecCodes(m._article)}</td><td>${avecCodes(m._magasin || "")}</td><td>${esc(m.lot || "")}</td>
        <td>${m.peremption ? afficher({ genre: "date" }, m.peremption) : ""}</td><td class="num">${esc(enUnites(m.quantite, m._unite))}</td>
        <td class="num">${m.prix_unitaire !== null && peut("PrixLire") ? nf.format(Number(m.prix_unitaire)) : ""}</td></tr>`).join("")}</tbody></table>
      <div class="suite" id="rc-suite"></div></div>`;
    zone.innerHTML = "";
    for (const b of $$("[data-suite] button")) {
      b.addEventListener("click", async () => {
        const c = form._attendues.find((x) => String(x.id) === b.parentElement.dataset.suite);
        try { if (!c || !(await nePlusAttendre(c))) return; } catch (err) { zone.innerHTML = `<span class="message erreur">${esc(err.message)}</span>`; return; }
        form._attendues = form._attendues.filter((x) => x !== c);
        b.parentElement.innerHTML = `<a href="#commande/${c.id}">${codeHtml(c.code)}</a> : le reste n'est plus attendu`;
        for (const tr of $$("tbody tr", form)) if (tr._cde && tr._cde.id === c.id) tr.remove();
        if (!$$("tbody tr", form).length) await ajouterLigneReception(form);
        totalReception(form);
        dessinerAttendues(form);
      });
    }
    dessinerSuiteReception(form, servies);
    await nouveauColis(form);
    $(".scan-barre input").focus();
  } catch (err) {
    // « Ligne 3 (…) : … » : la ligne en cause est signalée.
    const n = Number((/^Ligne (\d+)/.exec(err.message) || [])[1]);
    if (n) { const tr = lignesReception(form)[n - 1]; if (tr) { tr.classList.add("rc-erreur"); tr.scrollIntoView({ block: "center" }); } }
    zone.innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
  }
}

/** Pose de DMI prêtés (POST /api/pose_pret) : pièces d'un prêt en attente, ou pièces jamais reçues, qui passent alors par le
 *  magasin ; elles sortent au séjour, achetées au tarif du fournisseur. */
async function enregistrerPose(form, corps) {
  const zone = $("#rc-message");
  if (corps.lignes.length && !corps.fournisseur_id) { zone.innerHTML = `<span class="message erreur">Choisissez le fournisseur qui a prêté le DMI.</span>`; return; }
  if (!form.elements.uf_id.value) { zone.innerHTML = `<span class="message erreur">Choisissez l'UF où le DMI a été posé.</span>`; return; }
  if (!(await recapReception(form, []))) { zone.innerHTML = ""; return; }
  const v = (n) => form.elements[n].value.trim() || null;
  const pose = {
    fournisseur_id: corps.fournisseur_id, magasin_id: corps.magasin_destination_id, document: corps.document || null,
    uf_id: Number(form.elements.uf_id.value), sejour: v("sejour"), prescripteur: v("prescripteur"), le: v("le"),
    lignes: [...pretsChoisis(form).map((s) => ({ stock_id: s.id, quantite: form._poses.get(s.id) })), ...corps.lignes.map((l) => ({ ...l, prix_unitaire: null, prix_achat: null }))],
  };
  zone.innerHTML = `<span class="discret">Enregistrement…</span>`;
  try {
    const r = await api("/api/pose_pret", { method: "POST", body: JSON.stringify(pose) });
    $("#rc-resultat").innerHTML = `<div class="prix-connus"><div class="prix-connus-tete"><strong>Pose enregistrée : bon <a href="#bon/${r.bon_id}">${esc(r.bon)}</a>${r.reception ? `, réception <a href="#reception/${esc(r.reception)}">${esc(r.reception)}</a>` : ""}</strong>
      <span class="compte">${pluriel(r.sorties.length, "DMI posé")}, acheté${r.sorties.length > 1 ? "s" : ""} au tarif du fournisseur</span></div>
      <table><thead><tr><th>Article</th><th>Lot</th><th>N° de série</th><th>Séjour</th><th class="num">Quantité</th><th class="num">Valeur unitaire HT</th></tr></thead><tbody>
      ${r.sorties.map((m) => `<tr><td>${avecCodes(m._article)}</td><td>${esc(m.lot || "")}</td><td>${esc(m.numero_serie || "")}</td><td>${esc(m.sejour || "")}</td>
        <td class="num">${esc(enUnites(m.quantite, m._unite))}</td><td class="num">${m.valeur_unitaire !== null ? nf.format(Number(m.valeur_unitaire)) : ""}</td></tr>`).join("")}</tbody></table></div>`;
    await nouveauColis(form);
    // Pose suivante : on reste en saisie de pose.
    form._regimeChoisi = true;
    changerRegime(form, "pose");
    zone.innerHTML = "";
  } catch (err) {
    const n = Number((/^Ligne (\d+)/.exec(err.message) || [])[1]) - pretsChoisis(form).length;
    if (n > 0) { const tr = lignesReception(form)[n - 1]; if (tr) tr.classList.add("rc-erreur"); }
    zone.innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
  }
}

/** Scan dans le colis : un code déjà lu (même article, même lot) ajoute sa quantité à la ligne ;
 *  sinon une nouvelle ligne (ou la ligne vide en bas). */
function activerScanReception(form) {
  form.insertAdjacentHTML("beforebegin", `<div class="scan-barre"><label for="rc-scan">Scanner</label>
    <input type="text" id="rc-scan" placeholder="Code-barres, EAN, CIP ou DataMatrix — Entrée ; chaque boîte scannée s'ajoute au colis" autocomplete="off">
    <span class="scan-message"></span></div>`);
  const barre = form.previousElementSibling;
  ecouterScan(barre, async (lu, dire) => {
    const magasin = form.elements.magasin_destination_id.value, lieu = lieuDuMagasin(magasin);
    const a = await articleScanne(barre, lu, dire, { magasin, stock: lieu && { _lieu: lieu.id }, attendus: articlesAttendus(form),
      deja: new Set(lignesReception(form).filter((tr) => !ligneProposee(tr)).map((tr) => Number($("input[name=article_id]", tr).value))) });
    if (!a) return;
    if (cocherPretScanne(form, a, lu)) { dire(`${a.code} – ${a.designation} · ${lu.serie ? `n° ${lu.serie}` : `lot ${lu.lot}`} : prêt en attente, coché`, "ok"); return; }
    const commande = regimeReception(form) === "propre" && await scannerCommande(form, a, lu, dire);
    if (commande) {
      const tr = commande.tr;
      if (tr) {
        tr.classList.remove("rc-flash"); void tr.offsetWidth; tr.classList.add("rc-flash");
        tr.scrollIntoView({ block: "nearest" });
        form.dispatchEvent(new Event("input"));
        dire(`${a.code} – ${a.designation}${lu.lot ? ` · lot ${lu.lot}` : ""} · ${$(".rc-etat", $$("tbody tr", form).find((t) => t._ligne && t._ligne.id === tr._ligne.id)).textContent}`, "ok");
      }
      return;
    }
    // Code d'un conditionnement (boîte, carton) : la ligne compte des conditionnements ; sinon des unités.
    const uniteLue = !lu.serie && a.conditionnement ? String(a.conditionnement.id) : "stock";
    const q = 1;
    const meme = !lu.serie && $$("tbody tr", form).find((tr) => !ligneProposee(tr) && memeProduit(tr, a) && $("input[name=article_id]", tr).value === String(a.id)
      && $("[name=lot]", tr).value.trim() === (lu.lot || "") && !$("[name=numero_serie]", tr).value && $("[name=unite]", tr).value === uniteLue);
    let tr;
    if (meme) {
      tr = meme;
      const el = $("[name=quantite]", tr);
      el.value = +(Number(el.value || 0) + q).toFixed(3);
    } else {
      const init = { article: a.id, produit: a.reference_id, produitLu: true, quantite: q, unite: uniteLue, lot: lu.lot, peremption: lu.peremption, serie: lu.serie, gtin: lu.gtin, iud: lu.gs1 };
      // La ligne vide, ou celle proposée pour cet article, laisse sa place à ce qui est vraiment là.
      const vides = $$("tbody tr", form).filter((t) => ligneLibre(t) || (ligneProposee(t) && t._charge.id === a.id));
      init.apres = vides.find((t) => t._charge);
      tr = await ajouterLigneReception(form, init);
      for (const v of vides) v.remove();
      if (lu.peremption) $("[name=peremption]", tr).value = lu.peremption;
    }
    tr.classList.remove("rc-flash"); void tr.offsetWidth; tr.classList.add("rc-flash");
    dire(`${a.code} – ${a.designation}${lu.lot ? ` · lot ${lu.lot}` : ""}${lu.peremption ? ` · périme le ${afficher({ genre: "date" }, lu.peremption)}` : ""}${meme ? ` · ${$("[name=quantite]", tr).value} au total` : ""}`, "ok");
    form.dispatchEvent(new Event("input"));
  });
}

/** La ligne porte-t-elle le produit scanné ? (Un code qui n'en désigne aucun convient à toutes.) */
const memeProduit = (tr, a) => !a.reference_id || tr.dataset.produit === String(a.reference_id);

/** Articles qu'il reste à recevoir : lignes de commande du colis pas encore complètes, et commandes qui peuvent le rejoindre. */
function articlesAttendus(form) {
  const chargees = new Set($$("tbody tr", form).filter((tr) => tr._ligne).map((tr) => tr._ligne.id));
  return new Set([
    ...$$("tbody tr", form).filter((tr) => tr._ligne && Number(tr._ligne.reste) - compteLigne(form, tr._ligne.id) > 1e-6).map((tr) => tr._ligne),
    ...commandesPossibles(form).flatMap((c) => c.lignes.filter((l) => Number(l.reste) > 0 && !chargees.has(l.id))),
  ].map((l) => l.article_id));
}

/** Article scanné attendu sur une commande : compté sur sa ligne (la commande rejoint le colis au besoin).
 *  Rend null s'il n'est pas attendu ; { tr } : ligne du colis servie, ou rien s'il faut d'abord un choix. */
async function scannerCommande(form, a, lu, dire) {
  const lignes = () => $$("tbody tr", form).filter((tr) => tr._ligne && tr._ligne.article_id === a.id);
  if (!lignes().length) {
    const chargees = commandesChargees(form);
    const attendent = commandesPossibles(form).filter((c) => c.lignes.some((l) => l.article_id === a.id && Number(l.reste) > 0));
    // Commande déjà dans le colis, mais en partie (« Sélection… ») : seule la ligne de l'article la rejoint.
    const partielle = attendent.find((c) => chargees.has(c.id)), candidates = partielle ? [partielle] : attendent;
    if (!candidates.length) return null;
    if (new Set(candidates.map((c) => `${c.fournisseur_id}/${c.etablissement_id}`)).size > 1) {
      dire(`${a.code} est attendu sur plusieurs commandes (${candidates.map((c) => `${c.code} ${c.fournisseur.raison_sociale}`).join(", ")}) : choisissez la bonne, puis scannez.`, "erreur");
      return {};
    }
    await chargerCommande(form, candidates[0], partielle ? new Set(partielle.lignes.filter((l) => l.article_id === a.id).map((l) => l.id)) : null);
    dessinerAttendues(form);
  }
  const manque = (tr) => Number(tr._ligne.reste) - compteLigne(form, tr._ligne.id);
  const toutes = lignes(), cible = toutes.find((tr) => manque(tr) > 0) || toutes[0];
  const nouvelle = (plus) => ajouterLigneReception(form, { cde: cible._cde, ligne: cible._ligne, quantite: 1, produit: a.reference_id, produitLu: !!a.reference_id, lot: lu.lot, peremption: lu.peremption, gtin: lu.gtin, iud: lu.gs1, apres: cible, ...plus });
  const champ = (tr, n) => $(`[name=${n}]`, tr);
  let tr;
  // N° de série suivi en stock seulement si l'article le demande : celui d'une boîte de médicament (sérialisation)
  // ne désigne pas une unité de stock.
  if (lu.serie && (cible._ligne.serie === "obligatoire" || (cible._ligne.serie === "facultatif" && Number(cible._ligne.contenance) === 1))) {
    // Une ligne par n° de série ; la première occupe la ligne encore vide.
    tr = await nouvelle({ unite: "stock", serie: lu.serie });
    if (manque(cible) <= 0 && !champ(cible, "quantite").value) cible.remove();
    return { tr };
  }
  // Même lot, ou ligne pas encore commencée ; de préférence sur une commande où il en manque.
  const convient = (t) => !champ(t, "numero_serie").value && (memeProduit(t, a) || !champ(t, "quantite").value) && (!lu.lot || champ(t, "lot").value.trim() === lu.lot || (!champ(t, "lot").value && !champ(t, "quantite").value));
  tr = toutes.find((t) => convient(t) && manque(t) > 0) || (manque(cible) > 0 ? null : toutes.find(convient));
  if (!tr) return { tr: await nouvelle({}) };
  // Le code dit quel produit est arrivé, même si un autre était commandé.
  if (a.reference_id) {
    const autre = !memeProduit(tr, a);
    Object.assign(tr.dataset, { produit: String(a.reference_id), produitLu: "1" });
    if (autre) await preparerLigneReception(form, tr, champ(tr, "unite").value, true); else dessinerProduit(form, tr);
  }
  // Code d'un conditionnement connu : son contenu ; sinon une fois ce qui est commandé (la boîte).
  const unites = a.conditionnement ? Number(a.conditionnement.quantite) : uniteLigne(tr);
  champ(tr, "quantite").value = +(Number(champ(tr, "quantite").value || 0) + unites / uniteLigne(tr)).toFixed(3);
  if (lu.lot && !champ(tr, "lot").value) {
    champ(tr, "lot").value = lu.lot;
    tr.dataset.gtin = lu.gtin || "";
    tr.dataset.iud = lu.gs1 || "";
    champ(tr, "lot").dispatchEvent(new Event("input"));
  }
  if (lu.peremption && !champ(tr, "peremption").value) champ(tr, "peremption").value = lu.peremption;
  return { tr };
}

/** Ce que la pharmacie a reçu pour un autre magasin (bloc) : le bon de transfert, déjà rempli. */
const lienDestination = (c) => `<a class="bouton petit principal" href="#preparer?type=transfert&amp;commande=${esc(c.code)}&amp;magasin_destination_id=${c.magasin_id}" title="Reçu ici pour ce magasin : bon de transfert déjà rempli">Transférer à ${esc(decouper(c.magasin)[1])}</a>`;

/** Après un colis : la livraison suivante du même lieu (la plus en retard d'abord) et les armoires à remplir. */
async function dessinerSuiteReception(form, servies) {
  const lieu = lieuDuMagasin(form.elements.magasin_destination_id.value), faites = new Set(servies.map((c) => c.id));
  const restent = form._attendues.filter((c) => !faites.has(c.id) && (!lieu || lieu.magasins.has(c.livraison_id)))
    .sort((a, b) => (a.livraison_prevue || "9999").localeCompare(b.livraison_prevue || "9999"));
  const suivante = restent[0], suite = $("#rc-suite");
  suite.innerHTML = suivante
    ? `<span>Ensuite :</span><button type="button" class="principal">Commande suivante : ${esc(suivante.code)}, ${esc(suivante.fournisseur.raison_sociale)}</button>
       ${restent.length > 1 ? `<span class="discret">${pluriel(restent.length, "commande")} en attente</span>` : ""}`
    : `<span>Plus d'autre commande à recevoir.</span><a class="bouton" href="#accueil">Retour à l'accueil</a>`;
  if (suivante) $("button", suite).addEventListener("click", async () => {
    if (lignesReception(form).length && !(await demander("Abandonner le colis en cours de saisie ?\nIl n'est pas enregistré.", "Abandonner"))) return;
    await nouveauColis(form);
    $("#rc-resultat").innerHTML = "";
    await chargerCommande(form, suivante);
    dessinerAttendues(form);
    window.scrollTo(0, 0);
    $(".scan-barre input").focus();
  });
  if (!lieu || lieu !== etat.lieu) return;
  const n = await compter(OUTILS.armoires[3], lieu).catch(() => 0);
  if (n && suite.isConnected) suite.insertAdjacentHTML("beforeend", `<a class="bouton" href="${esc(OUTILS.armoires[3])}">${pluriel(n, "article")} à remettre dans les services</a>`);
}
