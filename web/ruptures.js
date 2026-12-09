// Articles en rupture (#ruptures) : pour le pharmacien, les articles d'un magasin touchés par une rupture, une tension
// ou un arrêt de commercialisation publiés par l'ANSM (fichier de disponibilité de la BDPM). Pour chacun : la fiche de
// l'ANSM, ses produits touchés ou non, le stock et les jours qu'il tient au rythme de la consommation, ce qui est
// commandé, et les articles du livret que la BDPM dit équivalents. Les plus urgents en tête ; imprimable.
"use strict";

async function pageRuptures() {
  const requete = new URLSearchParams(etat.hash.split("?")[1] || "");
  const r = (etat.ruptures ??= { magasin: "", vue: "tout", sansStock: false, tous: false });
  const possibles = await api("/api/e/magasin?_livrable=oui&actif=true");
  const voulu = requete.get("magasin_id") || r.magasin || (etat.lieu || {}).id;
  r.magasin = (possibles.find((m) => String(m.id) === String(voulu)) || possibles[0] || { id: "" }).id;
  if (requete.get("vue")) r.vue = requete.get("vue");
  if (requete.has("sans_stock")) r.sansStock = requete.get("sans_stock") === "oui";
  if (requete.has("tous")) r.tous = requete.get("tous") === "oui";
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Articles en rupture</h1><span class="compte" id="ru-source"></span><span class="espace"></span>
      <a class="bouton sans-impression" href="#achats">Réapprovisionnement</a>
      <button type="button" class="sans-impression" id="ru-imprimer">Imprimer</button></div>
    <div class="ligne-champs ac-tete sans-impression">
      <div class="filtre"><span>Magasin</span>${await comboHtml("ru-magasin", "magasin", r.magasin, { placeholder: "Pharmacie, économat…" })}</div>
      <div class="filtre ac-vue"><span>Fiches de l'ANSM</span><div class="segments">
        <button type="button" data-vue="manque" title="Ruptures de stock et arrêts de commercialisation">Ruptures et arrêts</button>
        <button type="button" data-vue="tout" title="Avec les tensions d'approvisionnement">Avec les tensions</button></div></div>
      <label class="filtre ac-court" title="Articles suivis ici (seuil ou consommation) dont il ne reste rien, même sans fiche de l'ANSM"><span>Sans stock ici</span>
        <input type="checkbox" id="ru-sans-stock" ${r.sansStock ? "checked" : ""}></label>
      <label class="filtre ac-court" title="Tout le livret de l'établissement, pas seulement les articles gérés dans ce magasin"><span>Tout le livret</span>
        <input type="checkbox" id="ru-tous" ${r.tous ? "checked" : ""}></label>
    </div>
    <div id="message"></div>
    <div id="ru-liste"></div>`;
  activerCombo($(".combo[data-col=ru-magasin]"), () => ({ actif: "true", _livrable: "oui", ...(etat.lieu ? { _d_abord: [...etat.lieu.magasins].join(",") } : {}) }),
    (id) => { if (id) { r.magasin = id; chargerRuptures(); } }, { enTete: () => (etat.lieu ? `Magasins de ${etat.lieu.nom}` : "") });
  for (const b of $$("[data-vue]")) b.addEventListener("click", () => { r.vue = b.dataset.vue; chargerRuptures(); });
  $("#ru-sans-stock").addEventListener("change", (ev) => { r.sansStock = ev.target.checked; chargerRuptures(); });
  $("#ru-tous").addEventListener("change", (ev) => { r.tous = ev.target.checked; chargerRuptures(); });
  $("#ru-imprimer").addEventListener("click", () => window.print());
  await chargerRuptures();
}

async function chargerRuptures() {
  const r = etat.ruptures, zone = $("#ru-liste");
  noterReglages("ruptures", { magasin_id: r.magasin, vue: r.vue, sans_stock: r.sansStock ? "oui" : "", tous: r.tous ? "oui" : "" },
    { magasin_id: (etat.lieu || {}).id || "", vue: "tout", sans_stock: "", tous: "" });
  for (const b of $$("[data-vue]")) b.classList.toggle("actif", b.dataset.vue === r.vue);
  if (!r.magasin) { zone.innerHTML = `<p class="vide">Aucun magasin ne reçoit de fournisseurs.</p>`; return; }
  const m = await api(`/api/e/magasin/${r.magasin}`);
  const p = new URLSearchParams({ magasin_id: r.magasin, etablissement_id: m.etablissement_id });
  if (r.sansStock) p.set("sans_stock", "oui");
  if (r.tous) p.set("tous", "oui");
  const demande = (r.demande = p.toString());
  let d;
  try { d = await api(`/api/ruptures?${p}`); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (r.demande !== demande || !zone.isConnected) return;
  const imp = (d.imports || {}).ref_disponibilite;
  $("#ru-source").innerHTML = imp ? `Fiches de l'ANSM (BDPM) importées le ${esc(afficher({ genre: "date" }, imp.le.slice(0, 10)))} · consommation sur ${d.regle.periode} jours`
    : `<span class="badge petit attention">Fichier de disponibilité de la BDPM non importé</span>`;
  const lignes = d.lignes.filter((l) => r.vue === "tout" || l.manque || !l.disponibilite || [1, 3].includes(l.disponibilite.statut));
  if (!lignes.length) {
    zone.innerHTML = `<p class="vide">${r.vue === "manque" ? "Aucun article de ce magasin en rupture ou arrêté d'après l'ANSM." : "Aucun article de ce magasin n'a de fiche de l'ANSM en cours."}${r.tous ? "" : " « Tout le livret » regarde aussi les articles qui ne sont pas gérés ici."}</p>`;
    return;
  }
  const compte = (f) => lignes.filter(f).length;
  const bilan = [[compte((l) => l.manque), "sans produit disponible", "alerte"],
    [compte((l) => l.disponibilite && l.disponibilite.statut === 1 && !l.manque), "en rupture, un autre produit disponible", "attention"],
    [compte((l) => l.disponibilite && l.disponibilite.statut === 2), "en tension", "attention"],
    [compte((l) => !l.disponibilite), "sans stock ici", "gris"]].filter(([n]) => n);
  zone.innerHTML = `<p class="ru-bilan">${bilan.map(([n, t, c]) => `<span class="badge ${c}">${nf.format(n)} ${t}</span>`).join(" ")}</p>
    <div class="tableau principal"><table class="ru-lignes"><thead><tr><th>Article</th><th>Fiche de l'ANSM</th><th class="num">Stock</th>
      <th title="Jours que tient le stock au rythme de la consommation (avec ce qui est commandé)">Tient</th><th>Équivalents du livret</th><th class="sans-impression"></th></tr></thead>
    <tbody>${lignes.map(ligneRupture).join("")}</tbody></table></div>`;
}

function ligneRupture(l) {
  const d = l.disponibilite;
  const date = (v) => afficher({ genre: "date" }, v);
  const fiche = d ? `${badgeDisponibilite(d)}${d.produits > 1 ? `<div class="discret">${d.touches} produit${d.touches > 1 ? "s" : ""} sur ${d.produits} touché${d.touches > 1 ? "s" : ""}</div>` : ""}
      ${d.remise_dispo ? `<div class="discret">remise à disposition prévue le ${esc(date(d.remise_dispo))}</div>` : ""}`
    : `<span class="badge petit gris" title="Aucune fiche de l'ANSM : il ne reste rien dans ce magasin">sans stock ici</span>`;
  // Produits de l'article : ceux qui restent disponibles, et qui les vend.
  const libres = (l.produits || []).filter((p) => !p.disponibilite || ![1, 3].includes(p.disponibilite.statut));
  const autres = d && d.produits > 1 && libres.length
    ? `<div class="ru-produits">Disponible : ${libres.map((p) => `${codeHtml(p.code)} ${esc(p.laboratoire || p.designation || "")}${p.fournisseurs.length ? ` <span class="discret">(${p.fournisseurs.map(esc).join(", ")})</span>` : ` <span class="discret">aucun prix</span>`}`).join(" · ")}</div>` : "";
  const jours = l.jours === null ? (Number(l.stock) > 0 ? `<span class="discret">pas de conso.</span>` : "")
    : `<span class="badge petit ${l.jours < 7 ? "alerte" : l.jours < 30 ? "attention" : "ok"}">${l.jours >= 365 ? "plus d'un an" : `${nf.format(l.jours)} j`}</span>
       <div class="discret">${l.jours < 365 ? `jusqu'au ${esc(date(l.jusqu_au))}` : ""}${Number(l.conso_jour) ? ` · ${nf.format(Number(l.conso_jour))} / j` : ""}</div>`;
  const equiv = (l.equivalents || []).slice(0, 4).map((e) => `<div><a href="#article/${e.id}" data-tunnel="1">${codeHtml(e.code)} ${esc(e.designation)}</a>
      <span class="${Number(e.stock) > 0 ? "" : "discret"}">${nf.format(Number(e.stock))} ${esc(e.unite)}</span>${e.disponibilite ? ` <span class="badge petit attention">${esc(e.disponibilite.libelle)}</span>` : ""}
      <span class="discret" title="Équivalence d'après la BDPM">${{ specialite: "même spécialité", groupe: "même groupe générique" }[e.niveau] || "mêmes substances et dosage"}</span></div>`).join("");
  return `<tr class="${l.manque ? "ru-manque" : ""}">
    <td><a href="#article/${l.id}" data-tunnel="1">${esc(l.designation)}</a>${l.mitm ? ` <span class="badge petit" title="Médicament d'intérêt thérapeutique majeur (ANSM)">MITM</span>` : ""}${l.stupefiant ? ` <span class="badge petit alerte">stup.</span>` : ""}
      <br><span class="discret">${codeHtml(l.code)}${l.dci ? ` · ${esc(l.dci)}` : ""}</span></td>
    <td>${fiche}${autres}</td>
    <td class="num"><b>${nf.format(Number(l.stock))}</b> ${esc(l.unite)}${Number(l.en_commande) ? `<div><span class="badge petit">+ ${nf.format(Number(l.en_commande))} en commande</span></div>${l.livraison ? `<div class="discret">attendu le ${esc(date(l.livraison))}</div>` : ""}` : ""}</td>
    <td class="nowrap">${jours}</td>
    <td class="ru-equiv">${equiv || (d ? `<span class="discret">aucun au livret</span>` : "")}${(l.equivalents || []).length > 4 ? `<div class="discret">et ${l.equivalents.length - 4} de plus</div>` : ""}</td>
    <td class="sans-impression"><a class="bouton petit" href="#achats?vue=catalogue&amp;q=${encodeURIComponent(l.code)}" title="Commander cet article, ou un autre de ses fournisseurs">Commander</a></td></tr>`;
}
