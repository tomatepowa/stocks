// Bons où l'on compte (#preparer?type=retour_service ou inventaire) : pour chaque article, les lots attendus (délivrés au
// service, ou en stock dans le magasin) et la quantité rendue ou comptée. Un lot qui n'y est pas s'ajoute à la main.
"use strict";

const COMPTAGES = {
  retour_service: { titre: "Retour d'un service", verbe: "Reprendre", attendu: "Délivré", saisi: "Rendu",
    champs: [["uf_id", "uf", "Service (UF) *"], ["magasin_destination_id", "magasin", "Ranger dans *"], PROPRIETAIRE, ["sejour", "", "Séjour ou IPP"], ["motif", "", "Motif"]] },
  inventaire: { titre: "Inventaire", verbe: "Enregistrer les écarts", attendu: "En stock", saisi: "Compté",
    champs: [["magasin_destination_id", "magasin", "Magasin compté *"], PROPRIETAIRE, ["motif", "", "Motif *"]] },
};

async function pageCompter(type, p) {
  const t = COMPTAGES[type], l = etat.lieu, bon = await bonACompleter(p), copie = await documentACopier(p, "bon");
  const valeurs = { magasin_destination_id: l.id, motif: type === "inventaire" ? "Inventaire" : "", ...Object.fromEntries(p), ...(await valeursSejour(p)),
    ...(copie ? valeursBonCopie(copie.doc, copie.lignes) : {}), ...(bon ? bon.valeurs : {}) };
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>${t.titre}</h1><span class="compte">${bon ? `À ajouter au bon ${codeHtml(bon.code)}` : copie ? `Mêmes articles que ${codeHtml(copie.doc.code)} : comptez de nouveau` : "plusieurs articles, un seul bon"}</span></div>
    <form id="pb-form" class="pb" novalidate autocomplete="off">
      <div class="ligne-champs ac-tete">${await champsBon(t, valeurs)}</div>
      <div class="scan-barre"><label for="pb-scan">Scanner</label><input type="text" id="pb-scan" placeholder="Code-barres ou DataMatrix — Entrée" autocomplete="off"><span class="scan-message"></span></div>
      <div class="tableau"><table class="rc-lignes ct-lignes"><thead><tr><th>Article</th><th>Lot</th><th>Péremption</th><th>N° de série</th><th class="num">${t.attendu}</th><th>${t.saisi}</th><th></th></tr></thead>
        <tfoot><tr><td colspan="7">${await comboHtml("ajout_id", "article", "", { placeholder: "+ Ajouter un article…" })}</td></tr></tfoot></table></div>
      <div class="actions"><button type="submit" class="principal" id="pb-valider">${t.verbe}</button><span id="pb-message"></span></div>
    </form><div id="pb-resultat"></div>`;
  const form = $("#pb-form");
  Object.assign(form, { _type: type, _bon: bon });
  const magasin = () => form.elements.magasin_destination_id.value;
  const contexte = { uf: () => ({ actif: "true", ...(magasin() ? { _admis_magasin: magasin() } : {}) }), magasin: () => ({ actif: "true" }),
    etablissement: () => ({ actif: "true", _admis_magasin: magasin() }) };
  for (const div of $$(".ac-tete .combo", form)) {
    activerCombo(div, contexte[div.dataset.cible], async () => {
      if (div.dataset.col === "magasin_destination_id") await suivreProprietaire(form);
      for (const g of groupesComptes(form)) await chargerAttendus(form, g);  // ce qui est attendu dépend du magasin ou du service
    }, { creer: true });
  }
  activerCombo($("tfoot .combo", form), () => ({ actif: "true", ...(magasin() ? { _utilisable_magasin: magasin() } : {}) }), async (id) => {
    if (!id) return;
    remplirCombo("ajout_id", "", "", form);
    const g = await ajouterArticleCompte(form, id);
    $(".ct-qte", g).focus();
  });
  form.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.matches("input")) ev.preventDefault(); });
  form.addEventListener("input", (ev) => { if (ev.target.closest(".ct-lignes tbody")) etat.modifie = true; });
  form.addEventListener("submit", (ev) => { ev.preventDefault(); enregistrerCompte(form); });
  figerDestinataire(form);
  scanCompte(form);
  await suivreProprietaire(form);
  await activerSejour(form, magasin, async () => { for (const g of groupesComptes(form)) await chargerAttendus(form, g); });
  if (p.get("article")) await ajouterArticleCompte(form, p.get("article"));
  // Refaire un retour ou un inventaire : les mêmes articles, à compter de nouveau (les quantités d'hier ne disent rien d'aujourd'hui).
  if (copie) for (const x of articlesDuBon(copie.lignes)) await ajouterArticleCompte(form, x.article_id);
  const vide = $$(".ac-tete .filtre", form).find((x) => !x.hidden && $("span", x).textContent.includes("*") && !$("input[name]", x).value);
  $("input", vide || $(".ct-lignes", form)).focus();
}

const groupesComptes = (form) => $$(".ct-lignes tbody", form);

async function ajouterArticleCompte(form, id) {
  const article = await api(`/api/e/article/${encodeURIComponent(id)}`);
  const deja = groupesComptes(form).find((g) => g._article.id === article.id);
  if (deja) return deja;
  const [conds, lots, produits] = await Promise.all(["conditionnement", "lot", "reference"].map((f) => api(`/api/e/${f}?article_id=${article.id}&limit=1000`)));
  const g = document.createElement("tbody");
  Object.assign(g, { _article: article, _lots: lots, _conds: conds, _produits: produits });
  $(".ct-lignes", form).insertBefore(g, $(".ct-lignes tfoot", form));
  await chargerAttendus(form, g);
  return g;
}

/** Lots attendus d'un article : le stock du magasin compté, ou ce que le service a reçu et pas encore rendu. */
async function chargerAttendus(form, g) {
  const a = g._article, magasin = form.elements.magasin_destination_id.value;
  let attendus = [];
  if (form._type === "inventaire") {
    attendus = magasin ? (await api(`/api/e/stock?article_id=${a.id}&magasin_id=${magasin}&limit=1000`)).filter((s) => Number(s.quantite) > 0) : [];
    attendus.sort((x, y) => (x.regime !== "propre") - (y.regime !== "propre") || (x.peremption || "9999").localeCompare(y.peremption || "9999"));
  } else if (form.elements.uf_id.value) {
    const parLot = new Map();
    for (const m of await api(`/api/e/mouvement?article_id=${a.id}&uf_id=${form.elements.uf_id.value}&limit=1000`)) {
      const k = [m.lot, m.numero_serie, m.peremption, m.gtin].join("|"), sens = m.type === "sortie" ? 1 : -1;
      if (!parLot.has(k)) parLot.set(k, { lot: m.lot, numero_serie: m.numero_serie, peremption: m.peremption, gtin: m.gtin, quantite: 0 });
      parLot.get(k).quantite += sens * Number(m.quantite);
    }
    attendus = [...parLot.values()].filter((x) => x.quantite > 0).slice(0, 5);  // les derniers délivrés
  }
  g.innerHTML = `<tr class="ct-article"><td colspan="5"><a href="#article/${a.id}" data-tunnel="1">${codeHtml(a.code)} ${esc(a.designation)}</a> <span class="pb-manque ct-froid"></span></td>
    <td><select class="ct-unite" title="Unité des quantités saisies"><option value="" data-q="1">${esc(a.unite_stock)}</option>${unitesProposees(g._conds).map((k) => `<option value="${k.id}" data-q="${k.quantite}">${esc(k.libelle)}</option>`).join("")}</select></td>
    <td><button type="button" class="discret icone" title="Retirer cet article">✕</button></td></tr>
    <tr class="ct-autre"><td></td><td colspan="6"><button type="button" class="petit discret">+ Autre lot</button></td></tr>`;
  for (const x of attendus) ajouterLotCompte(g, x);
  if (!attendus.length) ajouterLotCompte(g);
  $(".ct-article button", g).addEventListener("click", () => g.remove());
  $(".ct-autre button", g).addEventListener("click", () => $("input", ajouterLotCompte(g)).focus());
  $(".ct-froid", g).textContent = form._type === "retour_service" ? await alerteConservation(a, magasin) : "";
}

/** Une ligne par lot : attendu (`x`), ou à décrire. */
function ajouterLotCompte(g, x = null) {
  const tr = document.createElement("tr");
  tr._attendu = x;
  const produit = x && produitHtml(g._produits, produitDuLot(g._lots, x));
  tr.innerHTML = `<td>${x && x.emplacement_id ? `<span class="discret">${avecCodes(x._l_emplacement_id)}</span>` : ""}</td>${x
    ? `<td>${x.regime && x.regime !== "propre" ? `${regimeHtml(x.regime)} ` : ""}${esc(x.lot || "sans lot")}${produit ? `<div class="pb-produit">${produit}</div>` : ""}</td><td class="${classePeremption(x.peremption)}">${dateFr(x.peremption)}</td><td>${esc(x.numero_serie || "")}</td><td class="num">${nf.format(Number(x.quantite))}</td>`
    : `<td><input type="text" class="ct-lot" placeholder="Lot" list="ct-lots-${g._article.id}"><datalist id="ct-lots-${g._article.id}">${g._lots.map((l) => `<option value="${esc(l.lot)}">`).join("")}</datalist></td>
      <td><input type="date" class="ct-per"></td><td><input type="text" class="ct-serie" placeholder="N° de série"></td><td></td>`}
    <td><input type="text" inputmode="decimal" class="ct-qte" aria-label="Quantité"></td><td></td>`;
  g.insertBefore(tr, $(".ct-autre", g));
  if (!x) $(".ct-lot", tr).addEventListener("input", (ev) => {
    // Lot connu chez un seul fabricant : sa péremption est reprise.
    const memes = g._lots.filter((l) => l.lot === ev.target.value.trim());
    if (memes.length === 1 && memes[0].peremption) $(".ct-per", tr).value = memes[0].peremption;
  });
  return tr;
}

function scanCompte(form) {
  const barre = $(".scan-barre", form);
  ecouterScan(barre, async (lu, dire) => {
    const magasin = form.elements.magasin_destination_id.value;
    const a = await articleScanne(barre, lu, dire, { magasin, stock: magasin && { magasin_id: magasin }, deja: new Set(groupesComptes(form).map((g) => g._article.id)) });
    if (!a) return;
    const g = await ajouterArticleCompte(form, a.id), lignes = $$("tr", g).filter((tr) => $(".ct-qte", tr));
    const lot = (tr) => (tr._attendu ? tr._attendu.lot : $(".ct-lot", tr).value.trim()) || "";
    const serie = (tr) => (tr._attendu ? tr._attendu.numero_serie : $(".ct-serie", tr).value.trim()) || "";
    // Sans lot dans le code-barres, on ne devine pas lequel des lots attendus c'est.
    let tr = lu.lot || lu.serie ? lignes.find((x) => lot(x) === (lu.lot || "") && serie(x) === (lu.serie || "")) : lignes.length === 1 ? lignes[0] : null;
    if (!tr && !lu.lot && !lu.serie) { dire(`${a.code} : indiquez la quantité en face du bon lot.`, "erreur"); return; }
    if (!tr) {
      tr = lignes.find((x) => !x._attendu && !lot(x) && !serie(x) && !$(".ct-qte", x).value) || ajouterLotCompte(g);
      $(".ct-lot", tr).value = lu.lot || "";
      $(".ct-serie", tr).value = lu.serie || "";
      $(".ct-per", tr).value = lu.peremption || "";
      tr._gtin = lu.gtin;
      tr._produit = a.reference_id;
    }
    if (lu.gs1) tr._iud = lu.gs1;
    const n = !lu.serie && a.conditionnement ? Number(a.conditionnement.quantite) : 1, el = $(".ct-qte", tr), k = $(".ct-unite", g);
    const total = +((nombreSaisi(el.value) || 0) + n / contenuUnite(k)).toFixed(4);
    el.value = String(total).replace(".", ",");
    etat.modifie = true;
    dire(`${a.code} – ${a.designation}${lu.lot ? ` · lot ${lu.lot}` : ""} · ${enUnites(total * contenuUnite(k), g._article.unite_stock)}`, "ok");
  });
}

async function enregistrerCompte(form) {
  const t = COMPTAGES[form._type], zone = $("#pb-message"), inventaire = form._type === "inventaire", lignes = [], de = [], recap = [];
  const dire = (m) => { zone.innerHTML = `<span class="message erreur">${esc(m)}</span>`; };
  if ($(".scan-choix", form)) return dire("Choisissez d'abord l'article scanné");
  for (const tr of $$(".rc-erreur", form)) tr.classList.remove("rc-erreur");
  for (const [col, , lib] of t.champs) if (lib.endsWith("*") && !form.elements[col].value.trim()) return dire(`À remplir : ${lib.replace(" *", "").toLowerCase()}`);
  const magasin = Number(form.elements.magasin_destination_id.value);
  let saisies = 0;
  for (const g of groupesComptes(form)) {
    const k = $(".ct-unite", g), rangement = (await api(`/api/e/article_magasin?article_id=${g._article.id}&magasin_id=${magasin}&limit=1`))[0];
    for (const tr of $$("tr", g)) {
      const el = $(".ct-qte", tr), x = tr._attendu;
      if (!el || el.value.trim() === "") continue;  // pas compté
      const n = nombreSaisi(el.value);
      if (n === null || !(n >= 0)) { tr.classList.add("rc-erreur"); return dire(`${g._article.designation} : quantité illisible`); }
      saisies++;
      const q = +(n * contenuUnite(k)).toFixed(4), ecart = +(inventaire && x ? q - Number(x.quantite) : q).toFixed(4);
      if (!ecart) continue;
      const l = { article_id: g._article.id, iud: tr._iud, ...(x ? { lot: x.lot, gtin: x.gtin, numero_serie: x.numero_serie, peremption: x.peremption }
        : { lot: $(".ct-lot", tr).value, gtin: tr._gtin, numero_serie: $(".ct-serie", tr).value, peremption: $(".ct-per", tr).value }) };
      if (inventaire && x) {
        const cote = ecart > 0 ? "destination" : "source";
        Object.assign(l, { [`magasin_${cote}_id`]: magasin, [`emplacement_${cote}_id`]: x.emplacement_id, [ecart > 0 ? "proprietaire_destination_id" : "proprietaire_id"]: x.proprietaire_id, regime: x.regime, deposant_id: x.deposant_id, pret_id: x.pret_id });
      } else if (rangement) l.emplacement_destination_id = rangement.emplacement_principal_id;
      if (inventaire) l.type = ecart > 0 ? "inventaire_plus" : "inventaire_moins";
      // La boîte est celle du produit de ce lot, pas d'un autre produit de l'article.
      const produit = produitDuLot(g._lots, { lot: (l.lot || "").trim(), gtin: l.gtin }) || tr._produit, boite = !inventaire && conditionnementDuLot(g._conds, k.value, produit);
      if (boite) Object.assign(l, { conditionnement_id: boite.id, nombre: n });
      else l.quantite = Math.abs(ecart);
      lignes.push(l);
      de.push(tr);
      const u = g._article.unite_stock;
      recap.push({ article: `${codeHtml(g._article.code)} ${esc(g._article.designation)}`, lot: [lotRecap(l), produitHtml(g._produits, produit)].filter(Boolean).join("<br>"), lieu: avecCodes(texteCombo("magasin_destination_id", form)),
        quantite: !inventaire ? esc(enUnites(q, u))
          : `<span class="${ecart > 0 ? "recap-plus" : "recap-moins"}">${ecart > 0 ? "+" : "−"}${esc(enUnites(Math.abs(ecart), u))}</span>${x ? `<div class="discret">compté ${esc(enUnites(q, u))} au lieu de ${esc(enUnites(x.quantite, u))}</div>` : ""}` });
    }
  }
  if (!saisies) return dire("Indiquez au moins une quantité.");
  if (!lignes.length) {
    if (!inventaire) return dire("Indiquez au moins une quantité.");
    etat.modifie = false;
    zone.innerHTML = `<span class="message ok">Aucun écart : le stock est juste, rien à enregistrer.</span>`;
    return undefined;
  }
  return envoyerBon(form, t, lignes, de, recap, () => { for (const g of groupesComptes(form)) g.remove(); });
}
