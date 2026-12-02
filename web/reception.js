// Réception d'un colis : un fournisseur, un bon de livraison, un magasin par défaut et autant de lignes
// (article, quantité, lot, péremption, prix, magasin, emplacement) que de références dans le colis.
// Chaque ligne peut arriver dans un autre magasin que celui par défaut (produits frigo, économat…).
// Tout est enregistré d'un coup (POST /api/reception) : si une ligne est refusée, rien n'est reçu.
"use strict";

async function pageReception() {
  etat.modifie = false;
  const r = (etat.reception ??= { magasin: "", fournisseur: "" });
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Réception d'un colis</h1>
      <span class="compte">Plusieurs références d'un même bon de livraison, enregistrées ensemble</span></div>
    <form id="rc-form" class="rc" novalidate autocomplete="off">
      <div class="ligne-champs rc-tete">
        <label class="filtre"><span title="Magasin proposé pour chaque ligne ; une ligne peut arriver ailleurs (frigo…)">Magasin par défaut *</span>${await comboHtml("magasin_destination_id", "magasin", r.magasin, { placeholder: "PUI, économat…" })}</label>
        <label class="filtre"><span>Fournisseur</span>${await comboHtml("fournisseur_id", "fournisseur", r.fournisseur, { placeholder: "Proposé par le premier article" })}</label>
        <label class="filtre"><span>Bon de livraison</span><input type="text" name="document" placeholder="N° du BL"></label>
      </div>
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
  for (const div of $$(".rc-tete .combo", form)) {
    activerCombo(div, () => ({ actif: "true" }), (id) => {
      r[div.dataset.col === "magasin_destination_id" ? "magasin" : "fournisseur"] = id;
      // Les lignes dont le magasin n'a pas été choisi à part suivent le magasin par défaut.
      if (div.dataset.col === "magasin_destination_id") {
        for (const tr of $$("tr", corps)) if (!tr.dataset.magasinChoisi) placerLigneReception(form, tr);
      }
    });
  }
  form.addEventListener("input", () => { etat.modifie = lignesReception(form).length > 0; totalReception(form); });
  $("#rc-ajouter").addEventListener("click", () => ajouterLigneReception(form).then((tr) => $(".combo-texte", tr).focus()));
  $("#rc-vider").addEventListener("click", () => {
    if (lignesReception(form).length && !confirm("Effacer toutes les lignes du colis ?")) return;
    corps.innerHTML = ""; etat.modifie = false; ajouterLigneReception(form); totalReception(form);
  });
  form.addEventListener("submit", (ev) => { ev.preventDefault(); enregistrerReception(form); });
  activerScanReception(form);
  await ajouterLigneReception(form);
  $(".scan-barre input").focus();
}

/** Ligne vide ? (ni article ni quantité) */
const ligneVide = (tr) => !$("input[name=article_id]", tr).value && !$("[name=quantite]", tr).value;
const lignesReception = (form) => $$("tbody tr", form).filter((tr) => !ligneVide(tr));

/** Ajoute une ligne au colis ; `init` : { article, libelle, quantite, unite, lot, peremption, serie, gtin, iud }. */
async function ajouterLigneReception(form, init = {}) {
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td class="rc-article">${await comboHtml("article_id", "article", init.article, { placeholder: "Article…" })}</td>
    <td class="rc-qte"><input type="number" name="quantite" placeholder="Qté" min="0" step="any" value="${esc(init.quantite ?? "")}">
      <select name="unite" title="Unité de la quantité et du prix"><option value="stock">unité</option></select></td>
    <td><input type="text" name="lot" placeholder="Lot" value="${esc(init.lot || "")}"><datalist></datalist></td>
    <td><input type="date" name="peremption" title="Péremption" value="${esc(init.peremption || "")}"></td>
    <td><input type="text" name="numero_serie" placeholder="N° de série" value="${esc(init.serie || "")}"></td>
    <td><input type="number" name="prix" min="0" step="any" placeholder="Prix HT €"></td>
    <td class="rc-emplacement"><div class="rc-magasin">${await comboHtml("ligne_magasin_id", "magasin", form.elements.magasin_destination_id.value, { placeholder: "Magasin…" })}</div>
      ${await comboHtml("emplacement_destination_id", "emplacement", "", { placeholder: "Emplacement…" })}</td>
    <td class="num rc-montant"></td>
    <td><button type="button" class="discret icone" title="Retirer cette ligne">✕</button></td>`;
  tr.dataset.gtin = init.gtin || "";
  tr.dataset.iud = init.iud || "";
  $("tbody", form).appendChild(tr);
  const magasin = () => form.elements.magasin_destination_id.value;
  const article = () => $("input[name=article_id]", tr).value;
  activerCombo($(".rc-article .combo", tr), () => (magasin() ? { actif: "true", _utilisable_magasin: magasin() } : { actif: "true" }),
    () => { tr.dataset.gtin = ""; tr.dataset.iud = ""; preparerLigneReception(form, tr); });
  // Magasin de la ligne : seuls ceux qui peuvent recevoir l'article sont proposés.
  activerCombo($(".rc-magasin .combo", tr), () => (article() ? { actif: "true", _reception: article() } : { actif: "true" }), async (id) => {
    if (!id) await placerLigneReception(form, tr);
    tr.dataset.magasinChoisi = $("input[name=ligne_magasin_id]", tr).value !== magasin() ? "1" : "";
    remplirCombo("emplacement_destination_id", "", "", tr);
    preparerLigneReception(form, tr, $("[name=unite]", tr).value, true);
  });
  activerCombo($(".rc-emplacement > .combo", tr), () => (magasinLigne(form, tr) ? { magasin_id: magasinLigne(form, tr), actif: "true" } : { actif: "true" }));
  $("button", tr.lastElementChild).addEventListener("click", () => {
    tr.remove();
    if (!$$("tbody tr", form).length) ajouterLigneReception(form);
    form.dispatchEvent(new Event("input"));
  });
  // Lot connu de l'article : sa péremption est reprise.
  const lot = $("[name=lot]", tr), per = $("[name=peremption]", tr);
  lot.addEventListener("input", () => {
    const memes = (tr._lots || []).filter((l) => l.lot === lot.value.trim());
    const l = memes.length === 1 ? memes[0] : null;
    per.readOnly = !!(l && l.peremption);
    per.title = per.readOnly ? "Lot déjà connu : sa péremption est reprise" : "";
    if (per.readOnly) per.value = l.peremption;
  });
  // Changer de conditionnement convertit le prix déjà saisi (prix par conditionnement ↔ par unité).
  const unite = $("[name=unite]", tr), prix = $("[name=prix]", tr);
  unite.addEventListener("change", () => {
    const avant = Number(tr.dataset.coef || 1), apres = contenuUnite(unite);
    if (prix.value) prix.value = +(Number(prix.value) / avant * apres).toFixed(4);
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
  return tr;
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

/** Choisit le magasin d'arrivée d'une ligne dont le magasin n'a pas été fixé à la main, parmi les
 *  magasins du même établissement qui peuvent recevoir l'article :
 *  1. un magasin où l'article est géré (fiche article-magasin), le magasin par défaut en premier ;
 *  2. un magasin dédié : coffre pour un stupéfiant, magasin dont le rôle porte le nom de la nature
 *     de l'article (réserve des DMI pour un DMI), frigo pour un produit réfrigéré ou congelé ;
 *  3. le magasin par défaut s'il peut le recevoir ; sinon le seul possible (économat…) ;
 *  sinon le magasin par défaut, et l'enregistrement dira pourquoi il refuse. */
async function placerLigneReception(form, tr) {
  const defaut = form.elements.magasin_destination_id.value;
  const article = $("input[name=article_id]", tr).value;
  let choix = defaut;
  if (article && defaut) {
    const etab = (await api(`/api/e/magasin/${defaut}`)).etablissement_id;
    const [a, possibles, geres] = await Promise.all([
      api(`/api/e/article/${article}`),
      api(`/api/e/magasin?actif=true&_reception=${article}&etablissement_id=${etab}&limit=100`),
      api(`/api/e/article_magasin?article_id=${article}&actif=true&limit=200`),
    ]);
    const ids = possibles.map((m) => String(m.id));
    const gere = geres.map((g) => String(g.magasin_id)).filter((id) => ids.includes(id));
    const stup = ["stupefiant", "assimile_stupefiant"].includes(a.liste);
    const froid = ["refrigere", "congele"].includes(a.conservation);
    const dedies = possibles.filter((m) => stup ? m.securise_stupefiants : (a.nature && roleMagasin(m.role)?.nature === a.nature) || (froid && roleMagasin(m.role)?.refrigere))
      .map((m) => String(m.id));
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

/** Article choisi : unités, lots connus, prix du fournisseur, magasin d'arrivée et emplacement habituel.
 *  `magasinFixe` : le magasin vient d'être choisi à la main, il n'est pas recalculé. */
async function preparerLigneReception(form, tr, uniteVoulue, magasinFixe = false) {
  const article = $("input[name=article_id]", tr).value;
  const unite = $("[name=unite]", tr), prix = $("[name=prix]", tr);
  tr._lots = [];
  if (magasinFixe) marquerMagasinLigne(form, tr);
  if (!article) { unite.innerHTML = `<option value="stock">unité</option>`; return; }
  const magasin = magasinFixe || tr.dataset.magasinChoisi ? magasinLigne(form, tr) : await placerLigneReception(form, tr);
  const etab = magasin ? (await api(`/api/e/magasin/${magasin}`)).etablissement_id : null;
  // Conditionnements de l'article : communs, ou propres au fournisseur du colis.
  const fournisseur = form.elements.fournisseur_id.value;
  const [a, lots, conds, tarifs] = await Promise.all([articleDuSite(article, etab), api(`/api/e/lot?article_id=${article}&limit=500`),
    api(`/api/e/conditionnement?article_id=${article}&actif=true&limit=50`),
    api(`/api/e/article_fournisseur?article_id=${article}&actif=true&limit=50${fournisseur ? `&fournisseur_id=${fournisseur}` : "&rang=1"}`)]);
  // Prix : celui du fournisseur du colis, sinon du fournisseur principal (qui devient celui du colis).
  const t = tarifs.find((x) => x.etablissement_id === etab) || tarifs.find((x) => !x.etablissement_id) || tarifs[0];
  const four = fournisseur || (t ? String(t.fournisseur_id) : "");
  const us = a.unite_stock || "unité";
  const utiles = conds.filter((k) => !k.fournisseur_id || String(k.fournisseur_id) === four).sort((x, y) => Number(y.quantite) - Number(x.quantite));
  // Unité de stock à part, en tête ; puis les conditionnements.
  unite.innerHTML = `<optgroup label="Unité de stock"><option value="stock" data-q="1">${esc(us)}</option></optgroup>`
    + (utiles.length ? `<optgroup label="Conditionnements">${utiles.map((k) => `<option value="${k.id}" data-q="${k.quantite}">${esc(k.libelle)} (× ${nf.format(Number(k.quantite))} ${esc(us)})</option>`).join("")}</optgroup>` : "");
  const possible = (v) => v && [...unite.options].some((o) => o.value === String(v));
  const defaut = [uniteVoulue, t && t.conditionnement_id, a.conditionnement_achat_id].find(possible);
  unite.value = defaut ? String(defaut) : "stock";
  const coef = contenuUnite(unite);
  tr.dataset.coef = coef;
  unite.title = unite.value === "stock" ? `Quantité et prix en ${us}` : `Quantité et prix par ${unite.selectedOptions[0].text}`;
  tr._lots = lots;
  const dl = $("datalist", tr);
  dl.id = dl.id || `rc-lots-${Math.random().toString(36).slice(2)}`;
  $("[name=lot]", tr).setAttribute("list", dl.id);
  dl.innerHTML = lots.map((l) => `<option value="${esc(l.lot)}">${l.peremption ? `périme le ${afficher({ genre: "date" }, l.peremption)}` : ""}</option>`).join("");
  $("[name=lot]", tr).dispatchEvent(new Event("input"));

  if (t && !fournisseur) {
    remplirCombo("fournisseur_id", t.fournisseur_id, t._l_fournisseur_id, form);
    etat.reception.fournisseur = t.fournisseur_id;
  }
  if (t && t.prix_unitaire_ht !== null && !prix.value) {
    prix.value = +(Number(t.prix_unitaire_ht) * coef).toFixed(4);
  }
  if (magasin && !$("input[name=emplacement_destination_id]", tr).value) {
    const am = (await api(`/api/e/article_magasin?article_id=${article}&magasin_id=${magasin}&limit=1`))[0];
    if (am && am.emplacement_principal_id) remplirCombo("emplacement_destination_id", am.emplacement_principal_id, await etiquette("emplacement", am.emplacement_principal_id), tr);
  }
  totalReception(form);
}

function totalReception(form) {
  let total = 0, n = 0;
  for (const tr of $$("tbody tr", form)) {
    const q = Number($("[name=quantite]", tr).value || 0), p = Number($("[name=prix]", tr).value || 0);
    $(".rc-montant", tr).textContent = q && p ? `${nf.format(+(q * p).toFixed(2))} €` : "";
    total += q * p;
    if (!ligneVide(tr)) n++;
  }
  $("#rc-total").innerHTML = n ? `<strong>${nf.format(+total.toFixed(2))} €</strong><br><span class="discret">${n} ligne${n > 1 ? "s" : ""}</span>` : "";
  $("#rc-enregistrer").textContent = n > 1 ? `Réceptionner les ${n} lignes` : "Réceptionner le colis";
}

async function enregistrerReception(form) {
  const zone = $("#rc-message");
  const lignes = lignesReception(form).map((tr) => {
    const v = (n) => { const el = $(`[name=${n}]`, tr); return el ? el.value.trim() : ""; };
    const cond = v("unite") !== "stock" ? Number(v("unite")) || null : null;
    return {
      article_id: Number(v("article_id")) || null,
      conditionnement_id: cond,
      [cond ? "nombre" : "quantite"]: v("quantite") || null,
      [cond ? "prix_achat" : "prix_unitaire"]: v("prix") || null,
      lot: v("lot"), peremption: v("peremption"), numero_serie: v("numero_serie"),
      gtin: tr.dataset.gtin, iud: tr.dataset.iud,
      magasin_destination_id: Number(v("ligne_magasin_id")) || null,
      emplacement_destination_id: Number(v("emplacement_destination_id")) || null,
    };
  });
  for (const tr of $$("tbody tr", form)) tr.classList.remove("rc-erreur");
  if (!lignes.length) { zone.innerHTML = `<span class="message erreur">Le colis ne contient aucune ligne.</span>`; return; }
  const corps = {
    magasin_destination_id: Number(form.elements.magasin_destination_id.value) || null,
    fournisseur_id: Number(form.elements.fournisseur_id.value) || null,
    document: form.elements.document.value,
    lignes,
  };
  zone.innerHTML = `<span class="discret">Enregistrement…</span>`;
  try {
    const faits = await api("/api/reception", { method: "POST", body: JSON.stringify(corps) });
    const total = faits.reduce((s, m) => s + Number(m.quantite) * Number(m.prix_unitaire || 0), 0);
    $("#rc-resultat").innerHTML = `<div class="prix-connus"><div class="prix-connus-tete"><strong>Colis réceptionné${corps.document ? ` : BL ${esc(corps.document)}` : ""}</strong>
      <span class="compte">${faits.length} mouvement${faits.length > 1 ? "s" : ""}, ${nf.format(+total.toFixed(2))} € HT</span></div>
      <table><thead><tr><th>Mouvement</th><th>Article</th><th>Magasin</th><th>Lot</th><th>Péremption</th><th class="num">Quantité</th><th class="num">Prix unitaire HT</th></tr></thead><tbody>
      ${faits.map((m) => `<tr><td><a href="#mouvement/${m.id}">n° ${m.id}</a></td><td>${esc(m._article)}</td><td>${esc(m._magasin || "")}</td><td>${esc(m.lot || "")}</td>
        <td>${m.peremption ? afficher({ genre: "date" }, m.peremption) : ""}</td><td class="num">${nf.format(Number(m.quantite))}</td>
        <td class="num">${m.prix_unitaire !== null ? nf.format(Number(m.prix_unitaire)) : ""}</td></tr>`).join("")}</tbody></table></div>`;
    zone.innerHTML = "";
    // Colis suivant : même magasin et même fournisseur, nouveau BL.
    $("tbody", form).innerHTML = "";
    form.elements.document.value = "";
    etat.modifie = false;
    await ajouterLigneReception(form);
    totalReception(form);
    $(".scan-barre input").focus();
  } catch (err) {
    // « Ligne 3 (…) : … » : la ligne en cause est signalée.
    const n = Number((/^Ligne (\d+)/.exec(err.message) || [])[1]);
    if (n) { const tr = lignesReception(form)[n - 1]; if (tr) { tr.classList.add("rc-erreur"); tr.scrollIntoView({ block: "center" }); } }
    zone.innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
  }
}

/** Scan dans le colis : un code déjà lu (même article, même lot) ajoute sa quantité à la ligne ;
 *  sinon une nouvelle ligne (ou la ligne vide en bas). */
function activerScanReception(form) {
  form.insertAdjacentHTML("beforebegin", `<div class="scan-barre"><label for="rc-scan">Scanner</label>
    <input type="text" id="rc-scan" placeholder="Code-barres, EAN, CIP ou DataMatrix — Entrée ; chaque boîte scannée s'ajoute au colis" autocomplete="off">
    <span class="scan-message"></span></div>`);
  const entree = $("#rc-scan"), msg = $(".scan-message", entree.parentElement);
  const dire = (t, genre = "") => { msg.className = `scan-message ${genre}`; msg.textContent = t; };
  entree.addEventListener("keydown", async (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    dire("");
    const lu = lireCodeScanne(entree.value);
    if (!lu.code) return;
    const magasin = form.elements.magasin_destination_id.value;
    let articles = await api(`/api/codes/trouver?code=${encodeURIComponent(lu.code)}${magasin ? `&magasin_id=${magasin}` : ""}`);
    if (!articles.length && magasin) articles = await api(`/api/codes/trouver?code=${encodeURIComponent(lu.code)}`);
    if (!articles.length) { dire(`Code ${lu.code} : aucun article ne le porte. Ajoutez-le sur la fiche article (section Codes-barres).`, "erreur"); entree.select(); return; }
    let a = articles[0];
    if (articles.length > 1) {
      const choix = prompt(`Ce code est porté par plusieurs articles :\n${articles.map((x, i) => `${i + 1}. ${x.etiquette} (${x.referentiel})`).join("\n")}\nNuméro de l'article :`, "1");
      a = articles[Number(choix) - 1];
      if (!a) return;
    }
    // Code d'un conditionnement (boîte, carton) : la ligne compte des conditionnements ; sinon des unités.
    const uniteLue = !lu.serie && a.conditionnement ? String(a.conditionnement.id) : "stock";
    const q = 1;
    const meme = !lu.serie && $$("tbody tr", form).find((tr) => $("input[name=article_id]", tr).value === String(a.id)
      && $("[name=lot]", tr).value.trim() === (lu.lot || "") && !$("[name=numero_serie]", tr).value && $("[name=unite]", tr).value === uniteLue);
    let tr;
    if (meme) {
      tr = meme;
      const el = $("[name=quantite]", tr);
      el.value = +(Number(el.value || 0) + q).toFixed(3);
    } else {
      const init = { article: a.id, quantite: q, unite: uniteLue, lot: lu.lot, peremption: lu.peremption, serie: lu.serie, gtin: lu.gtin, iud: lu.gs1 };
      const vides = $$("tbody tr", form).filter(ligneVide);
      tr = await ajouterLigneReception(form, init);
      for (const v of vides) v.remove();
      if (lu.peremption) $("[name=peremption]", tr).value = lu.peremption;
    }
    tr.classList.remove("rc-flash"); void tr.offsetWidth; tr.classList.add("rc-flash");
    dire(`${a.code} – ${a.designation}${lu.lot ? ` · lot ${lu.lot}` : ""}${lu.peremption ? ` · périme le ${afficher({ genre: "date" }, lu.peremption)}` : ""}${meme ? ` · ${$("[name=quantite]", tr).value} au total` : ""}`, "ok");
    form.dispatchEvent(new Event("input"));
    entree.value = "";
  });
}
