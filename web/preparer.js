// Préparer un bon depuis le stock (#preparer?type=…) : sortie vers un service, transfert, retour fournisseur, destruction.
// Une ligne par article : les lots qui périment en premier sont pris d'office, on les change si on en sert d'autres. Tout
// est enregistré d'un coup sous un seul numéro (POST /api/bon).
"use strict";

/** Ce que demande chaque type de bon : titre, bouton, en-tête (* : obligatoire). */
const PREPARATIONS = {
  sortie: { titre: "Sortie vers un service", verbe: "Délivrer", champs: [["uf_id", "uf", "Service (UF) *"], ["sejour", "", "Séjour ou IPP"], ["prescripteur", "", "Prescripteur"], ["motif", "", "Motif"]] },
  transfert: { titre: "Transfert entre magasins", verbe: "Transférer", champs: [["magasin_destination_id", "magasin", "Vers *"], ["motif", "", "Motif"]] },
  retour_fournisseur: { titre: "Retour au fournisseur", verbe: "Renvoyer", champs: [["fournisseur_id", "fournisseur", "Fournisseur *"], ["motif", "", "Motif"]] },
  destruction: { titre: "Destruction", verbe: "Détruire", champs: [["motif", "", "Motif *"]] },
};

async function pagePreparer() {
  etat.modifie = false;
  const p = new URLSearchParams(etat.hash.split("?")[1] || ""), type = PREPARATIONS[p.get("type")] ? p.get("type") : "sortie", t = PREPARATIONS[type], l = etat.lieu;
  marquerMenu("preparer", BONS[type][0]);
  if (!l) { $("#page").innerHTML = `<p class="vide">Aucun magasin : créez d'abord la <a href="#plan">structure</a>.</p>`; return; }
  let champs = "";
  for (const [col, cible, lib] of t.champs) {
    champs += `<label class="filtre"><span>${lib}</span>${cible ? await comboHtml(col, cible, p.get(col) || "", { placeholder: "Choisir…" }) : `<input type="text" name="${col}" autocomplete="off">`}</label>`;
  }
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>${t.titre}</h1><span class="compte">${esc(l.nom)} · plusieurs articles, un seul bon</span></div>
    <form id="pb-form" class="pb" novalidate autocomplete="off">
      <div class="ligne-champs ac-tete"><label class="filtre"><span title="Vide : tous les magasins de ce lieu (réserve, frigo, coffre…)">Depuis</span>${await comboHtml("depuis", "magasin", p.get("depuis") || "", { placeholder: "Tous les magasins du lieu" })}</label>${champs}</div>
      <div id="pb-propositions" class="rc-commandes" hidden></div>
      <div class="scan-barre"><label for="pb-scan">Scanner</label><input type="text" id="pb-scan" placeholder="Code-barres ou DataMatrix — Entrée ; le lot scanné est celui qui sort" autocomplete="off"><span class="scan-message"></span></div>
      <div class="tableau"><table class="rc-lignes pb-lignes"><thead><tr><th>Article</th><th>Disponible</th><th>Quantité</th><th>Lots pris</th><th></th></tr></thead><tbody></tbody>
        <tfoot><tr><td colspan="5"><button type="button" id="pb-ajouter">+ Ajouter un article</button></td></tr></tfoot></table></div>
      <div class="actions"><button type="submit" class="principal" id="pb-valider">${t.verbe}</button><span id="pb-message"></span></div>
    </form><div id="pb-resultat"></div>`;
  const form = $("#pb-form");
  form._type = type;
  form._perimes = p.get("perimes") === "oui";
  const contexte = { uf: () => ({ actif: "true", _admis_magasin: l.id }), magasin: () => ({ actif: "true" }), fournisseur: () => ({ actif: "true" }) };
  for (const div of $$(".ac-tete .combo", form)) {
    activerCombo(div, contexte[div.dataset.cible], async () => {
      await suivreDestinataire(form);
      for (const tr of $$("tbody tr", form)) if (tr._p) await chargerStockBon(form, tr);
      majBon(form);
      dessinerPropositions(form);
    });
  }
  $("#pb-ajouter").addEventListener("click", () => ajouterLigneBon(form).then((tr) => $(".combo-texte", tr).focus()));
  form.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.matches("input")) ev.preventDefault(); });
  form.addEventListener("submit", (ev) => { ev.preventDefault(); enregistrerBon(form); });
  activerScanBon(form);
  await suivreDestinataire(form);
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
  form._etab = el ? (await api(`/api/e/${el.name === "uf_id" ? "uf" : "magasin"}/${el.value}`)).etablissement_id : null;
}

// ------------------------------------------------------------------ Propositions : armoires à remplir, lots périmés

async function dessinerPropositions(form) {
  const zone = $("#pb-propositions");
  let boutons = [];
  if (form._type === "transfert") {
    const lignes = await api(`/api/e/article_magasin?${new URLSearchParams({ _a_remplir: etat.lieu.id })}`);
    const armoires = new Map();
    for (const l of lignes) armoires.set(l.magasin_id, [...(armoires.get(l.magasin_id) || []), l]);
    boutons = [...armoires].map(([id, ls]) => ({ actif: form.elements.magasin_destination_id.value === String(id), titre: `<b>${esc(decouper(ls[0]._l_magasin_id)[1])}</b> · ${pluriel(ls.length, "article")}`, faire: () => remplirArmoire(form, id, ls) }));
  } else if (form._type === "destruction") {
    const lots = await api(`/api/e/stock?${parametresListe({ _lieu: etat.lieu.id, _peremption: "perime" })}`);
    if (lots.length) boutons = [{ titre: `${pluriel(lots.length, "lot")} périmé${lots.length > 1 ? "s" : ""}`, faire: () => chargerPerimes(form, lots) }];
    if (form._perimes) { form._perimes = false; if (lots.length) await chargerPerimes(form, lots); }
  }
  if (!zone.isConnected) return;
  zone.hidden = !boutons.length;
  zone.innerHTML = `<span>${form._type === "transfert" ? "À remplir" : "À retirer"}</span>${boutons.map((b, i) => `<button type="button" class="petit${b.actif ? " actif" : ""}" data-i="${i}">${b.titre}</button>`).join("")}`;
  for (const b of $$("[data-i]", zone)) b.addEventListener("click", async () => { b.disabled = true; await boutons[b.dataset.i].faire(); b.disabled = false; });
}

const lignesSaisies = (form) => $$("tbody tr", form).filter((tr) => tr._p && nombreSaisi($(".pb-qte", tr).value) > 0);
const viderBon = (form) => { $("tbody", form).innerHTML = ""; };

/** Articles d'une armoire sous leur seuil : de quoi la ramener à son maximum. */
async function remplirArmoire(form, magasin, lignes) {
  if (lignesSaisies(form).length && !confirm("Remplacer les lignes déjà saisies ?")) return;
  remplirCombo("magasin_destination_id", magasin, await etiquette("magasin", magasin), form);
  await suivreDestinataire(form);
  const stock = await api(`/api/e/stock?magasin_id=${magasin}`), jour = aujourdhuiIso();
  viderBon(form);
  for (const l of lignes) {
    const reste = stock.filter((s) => s.article_id === l.article_id && (!s.peremption || s.peremption >= jour)).reduce((n, s) => n + Number(s.quantite), 0);
    await ajouterLigneBon(form, { article: await api(`/api/e/article/${l.article_id}`), quantite: Math.max(0, Number(l.stock_maxi ?? l.point_commande ?? l.stock_mini) - reste) || "", note: `${nf.format(reste)} dans l'armoire` });
  }
  dessinerPropositions(form);
}

async function chargerPerimes(form, lots) {
  if (lignesSaisies(form).length && !confirm("Remplacer les lignes déjà saisies ?")) return;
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
  const combo = $(".combo", tr);
  if (combo) activerCombo(combo, () => (form.elements.depuis.value ? { actif: "true", _en_stock: form.elements.depuis.value } : { actif: "true", _en_stock_lieu: etat.lieu.id }),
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

async function poserArticleBon(form, tr, { article, quantite = "", lots = null, note = "" }) {
  const conds = await api(`/api/e/conditionnement?article_id=${article.id}&actif=true`);
  tr._p = { article, lots, note, stock: [] };
  $(".rc-article", tr).innerHTML = `<a href="#article/${article.id}" target="_blank"><b class="cell-code">${esc(article.code)}</b> ${esc(article.designation)}</a>${
    ["stupefiant", "assimile_stupefiant"].includes(article.liste) ? ` <span class="badge petit alerte">stup.</span>` : ""}`;
  $(".pb-unite", tr).innerHTML = `<option value="" data-q="1">${esc(article.unite_stock)}</option>${conds.filter((k) => !k.fournisseur_id && Number(k.quantite) > 1).map((k) => `<option value="${k.id}" data-q="${k.quantite}">${esc(k.libelle)}</option>`).join("")}`;
  $(".pb-qte", tr).value = String(quantite).replace(".", ",");
  await chargerStockBon(form, tr);
  majBon(form);
}

/** Lots disponibles, dans l'ordre où les prendre : stock du destinataire d'abord, puis le premier à périmer. */
async function chargerStockBon(form, tr) {
  const depuis = form.elements.depuis.value, vers = form.elements.magasin_destination_id && form.elements.magasin_destination_id.value;
  const lignes = await api(`/api/e/stock?${new URLSearchParams({ article_id: tr._p.article.id, ...(depuis ? { magasin_id: depuis } : { _lieu: etat.lieu.id }) })}`);
  const autre = (l) => (form._etab && l.proprietaire_id !== form._etab ? 1 : 0);
  tr._p.stock = lignes.filter((l) => Number(l.quantite) > 0 && String(l.magasin_id) !== vers)
    .sort((a, b) => autre(a) - autre(b) || (a.peremption || "9999").localeCompare(b.peremption || "9999") || a.id - b.id);
}

const perime = (l) => !!l.peremption && l.peremption < aujourdhuiIso();
const quantiteBon = (tr) => (nombreSaisi($(".pb-qte", tr).value) || 0) * contenuUnite($(".pb-unite", tr));

/** Lots pris pour la quantité demandée. Un n° de série, ou un lot périmé qu'on ne détruit pas, ne se prend pas d'office. */
function repartirBon(form, tr) {
  const { lots, stock } = tr._p;
  if (lots) return { prises: stock.filter((l) => lots.get(l.id) > 0).map((l) => ({ l, q: lots.get(l.id) })), manque: 0 };
  let reste = quantiteBon(tr);
  const prises = [];
  for (const l of stock) {
    if (reste < 1e-9) break;
    if (l.numero_serie || (perime(l) && form._type !== "destruction")) continue;
    const q = Math.min(reste, Number(l.quantite));
    prises.push({ l, q });
    reste = +(reste - q).toFixed(4);
  }
  return { prises, manque: reste };
}

const nomLot = (l) => `${l.numero_serie ? `n° ${esc(l.numero_serie)} · ` : ""}${esc(l.lot || "sans lot")}${l.peremption ? ` · <span class="${classePeremption(l.peremption)}">${dateFr(l.peremption)}</span>` : ""} · ${esc(decouper(l._l_magasin_id)[1])}`;

function majBon(form) {
  let n = 0;
  for (const tr of $$("tbody tr", form)) {
    if (!tr._p) continue;
    const { stock, article, lots, note } = tr._p, utiles = stock.filter((l) => form._type === "destruction" || !perime(l));
    const total = utiles.reduce((s, l) => s + Number(l.quantite), 0);
    $(".pb-dispo", tr).innerHTML = `<b class="${total ? "" : "ac-bas"}">${nf.format(total)}</b> ${esc(article.unite_stock)}${note ? `<div class="discret">${esc(note)}</div>` : ""}`;
    if (lots) { $(".pb-unite", tr).value = ""; $(".pb-qte", tr).value = String(+[...lots.values()].reduce((s, q) => s + q, 0).toFixed(4) || "").replace(".", ","); }
    const { prises, manque } = repartirBon(form, tr), q = quantiteBon(tr);
    if (prises.length) n++;
    $(".soit", tr).textContent = q && contenuUnite($(".pb-unite", tr)) > 1 ? `= ${enUnites(q, article.unite_stock)}` : "";
    if (tr._p.ouvert) {
      // En train de saisir lot par lot : les cases restent en place.
      if (!$(".pb-lot", tr)) {
        $(".pb-lots", tr).innerHTML = stock.map((l) => `<label class="pb-lot"><input type="text" inputmode="decimal" data-id="${l.id}" value="${String((prises.find((x) => x.l === l) || {}).q || "").replace(".", ",")}"> / ${nf.format(Number(l.quantite))} · ${nomLot(l)}</label>`).join("")
          + `<button type="button" class="petit">Terminé</button>`;
        for (const el of $$("input", tr.children[3])) el.addEventListener("input", () => {
          tr._p.lots = new Map($$(".pb-lot input", tr).map((x) => [Number(x.dataset.id), nombreSaisi(x.value) || 0]));
          majBon(form);
        });
        $(".pb-lots button", tr).addEventListener("click", () => { tr._p.ouvert = false; majBon(form); });
      }
    } else {
      const serie = stock.some((l) => l.numero_serie);
      $(".pb-lots", tr).innerHTML = prises.map((x) => `<div>${prises.length > 1 ? `<b>${nf.format(x.q)}</b> × ` : ""}${nomLot(x.l)}</div>`).join("")
        + (manque > 0 ? `<div class="pb-manque">${serie ? "Choisissez les n° de série" : `Il manque ${enUnites(manque, esc(article.unite_stock))}`}</div>` : "")
        + (stock.length > 1 || serie || (stock.length && manque > 0) ? `<button type="button" class="petit discret">Choisir les lots</button>` : "");
      const b = $(".pb-lots button", tr);
      if (b) b.addEventListener("click", () => { tr._p.ouvert = true; majBon(form); $(".pb-lots input", tr).focus(); });
    }
    tr.classList.toggle("rc-erreur", manque > 0);
  }
  etat.modifie = n > 0;
  $("#pb-valider").textContent = `${PREPARATIONS[form._type].verbe}${n > 1 ? ` les ${n} articles` : ""}`;
}

function activerScanBon(form) {
  const entree = $("#pb-scan"), msg = $(".scan-message", form);
  const dire = (t, genre = "") => { msg.className = `scan-message ${genre}`; msg.textContent = t; };
  entree.addEventListener("keydown", async (ev) => {
    if (ev.key !== "Enter") return;
    const lu = lireCodeScanne(entree.value);
    if (!lu.code) return;
    entree.select();
    const articles = await api(`/api/codes/trouver?code=${encodeURIComponent(lu.code)}&magasin_id=${etat.lieu.id}`);
    if (articles.length !== 1) { dire(articles.length ? "Code porté par plusieurs articles : choisissez l'article dans la liste." : `Code ${lu.code} : aucun article ne le porte.`, "erreur"); return; }
    const a = articles[0];
    let tr = $$("tbody tr", form).find((x) => x._p && x._p.article.id === a.id);
    if (!tr) {
      for (const x of $$("tbody tr", form)) if (!x._p) x.remove();
      tr = await ajouterLigneBon(form, { article: await api(`/api/e/article/${a.id}`) });
    }
    const n = !lu.serie && a.conditionnement ? Number(a.conditionnement.quantite) : 1;
    // Lot lu : c'est lui qui sort, pas celui qu'on aurait proposé.
    const l = (lu.lot || lu.serie) && tr._p.stock.find((s) => (!lu.lot || s.lot === lu.lot) && (!s.numero_serie || s.numero_serie === lu.serie));
    if ((lu.lot || lu.serie) && !l) { dire(`${a.code} : le lot ${lu.lot || lu.serie} n'est pas en stock ici.`, "erreur"); majBon(form); return; }
    if (l) {
      const lots = new Map(repartirBon(form, tr).prises.map((x) => [x.l.id, x.q])), q = (lots.get(l.id) || 0) + n;
      if (q > Number(l.quantite)) { dire(`${a.code} : il n'y a que ${nf.format(Number(l.quantite))} du lot ${l.lot || l.numero_serie}.`, "erreur"); return; }
      tr._p.lots = lots.set(l.id, q);
    } else {
      const avant = quantiteBon(tr);
      tr._p.lots = null;
      $(".pb-unite", tr).value = "";
      $(".pb-qte", tr).value = String(avant + n).replace(".", ",");
    }
    tr._p.ouvert = false;
    majBon(form);
    dire(`${a.code} – ${a.designation}${lu.lot ? ` · lot ${lu.lot}` : ""} · ${enUnites(quantiteBon(tr), tr._p.article.unite_stock)}`, "ok");
    entree.value = "";
  });
}

async function enregistrerBon(form) {
  const zone = $("#pb-message"), t = PREPARATIONS[form._type], lignes = [], de = [];
  const dire = (m) => { zone.innerHTML = `<span class="message erreur">${esc(m)}</span>`; };
  for (const [col, , lib] of t.champs) if (lib.endsWith("*") && !form.elements[col].value.trim()) return dire(`À remplir : ${lib.replace(" *", "").toLowerCase()}`);
  for (const tr of $$("tbody tr", form)) {
    if (!tr._p) continue;
    const { prises, manque } = repartirBon(form, tr), k = $(".pb-unite", tr), coef = contenuUnite(k);
    if (manque > 0) { tr.scrollIntoView({ block: "center" }); return dire(`${tr._p.article.designation} : quantité non couverte par le stock`); }
    for (const { l, q } of prises) {
      lignes.push({ article_id: l.article_id, magasin_source_id: l.magasin_id, emplacement_source_id: l.emplacement_id, proprietaire_id: l.proprietaire_id,
        lot: l.lot, numero_serie: l.numero_serie, peremption: l.peremption,
        ...(k.value && Number.isInteger(+(q / coef).toFixed(6)) ? { conditionnement_id: Number(k.value), nombre: Math.round(q / coef) } : { quantite: q }) });
      de.push(tr);
    }
  }
  if (!lignes.length) return dire("Indiquez au moins un article et sa quantité.");
  if (form._type === "destruction" && !confirm(`Détruire ${pluriel(lignes.length, "lot")} ? Le stock est retiré définitivement.`)) return undefined;
  const corps = { type: form._type, lignes };
  for (const [col, cible] of t.champs) corps[col] = cible ? Number(form.elements[col].value) : form.elements[col].value;
  $("#pb-valider").disabled = true;
  try {
    const faits = await api("/api/bon", { method: "POST", body: JSON.stringify(corps) }), bon = faits[0]._bon;
    etat.nav.cle = null;
    zone.innerHTML = "";
    $("#pb-resultat").innerHTML = `<div class="prix-connus"><div class="prix-connus-tete"><strong>Bon <a href="#bon/${esc(bon)}">${esc(bon)}</a> enregistré</strong><span class="compte">${pluriel(faits.length, "ligne")}</span></div></div>`;
    viderBon(form);
    // Bon suivant : le séjour et le prescripteur ne se reportent pas d'un patient à l'autre.
    for (const c of ["sejour", "prescripteur"]) if (form.elements[c]) form.elements[c].value = "";
    await ajouterLigneBon(form);
    majBon(form);
    await dessinerPropositions(form);
  } catch (err) {
    const n = Number((/^Ligne (\d+)/.exec(err.message) || [])[1]);
    if (n && de[n - 1]) { de[n - 1].classList.add("rc-erreur"); de[n - 1].scrollIntoView({ block: "center" }); }
    dire(err.message);
  }
  $("#pb-valider").disabled = false;
  return undefined;
}
