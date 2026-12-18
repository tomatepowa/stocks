// Vue du stock : PUI → établissement → magasin → emplacement → lignes, avec à chaque niveau le
// nombre d'articles, la valeur au PUMP du propriétaire et les péremptions à surveiller.
"use strict";

const NATURES_STOCK = () => [["", "Tous types"], ...(etat.natures || []).map((n) => [n.code, n.libelle])];

const REGLAGES_VUE_STOCK = { lieu: "", nature: "", proprietaire: "", texte: "", stup: false, perissables: false };

async function pageVueStock() {
  const v = lireReglages("vue_stock", (etat.vueStock ??= { ...REGLAGES_VUE_STOCK, lieu: (etat.lieu || {}).id || "", ouverts: null }), REGLAGES_VUE_STOCK);
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Vue du stock</h1><span class="compte">Par PUI, établissement, magasin et emplacement ; valeur au PUMP du propriétaire</span></div>
    <div class="ligne-champs vs-filtres">
      <label class="filtre"><span title="Une pharmacie avec ses armoires, ou un économat">Lieu</span><select id="vs-lieu"><option value="">Tous</option>${
        (etat.lieux || []).map((l) => `<option value="${l.id}" ${String(l.id) === String(v.lieu) ? "selected" : ""}>${esc(l.nom)}</option>`).join("")}</select></label>
      <label class="filtre"><span>Type de produit</span><select id="vs-nature">${NATURES_STOCK().map(([k, l]) => `<option value="${k}" ${v.nature === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="filtre"><span>Propriétaire</span><select id="vs-prop"><option value="">Tous</option></select></label>
      <label class="filtre"><span>Article ou lot</span><input type="search" id="vs-texte" value="${esc(v.texte)}" placeholder="Code, désignation, lot…"></label>
      <label class="case"><input type="checkbox" id="vs-stup" ${v.stup ? "checked" : ""}> Stupéfiants seulement</label>
      <label class="case"><input type="checkbox" id="vs-peri" ${v.perissables ? "checked" : ""}> Périmés ou à moins de ${moisAlerte()} mois</label>
      ${champDateReference()}
      <span class="espace"></span>
      <label class="filtre vs-duree"><span>Courbes sur</span>${choixDuree()}</label>
      <button type="button" id="vs-tout">Tout déplier</button><button type="button" id="vs-rien">Tout replier</button>
    </div>
    <div id="vs-resume" class="cartes-resume"></div>
    <div id="vs-arbre"></div>`;
  let lignes;
  try { lignes = await api("/api/vue_stock"); } catch (err) { $("#vs-arbre").innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  const props = [...new Map(lignes.map((l) => [l.proprietaire_id, `${l.proprietaire} – ${l.proprietaire_nom}`]))].sort((a, b) => a[1].localeCompare(b[1]));
  $("#vs-prop").innerHTML += props.map(([id, nom]) => `<option value="${id}" ${String(v.proprietaire) === String(id) ? "selected" : ""}>${esc(nom)}</option>`).join("");
  const redessiner = () => dessinerVueStock(lignes);
  $("#vs-lieu").addEventListener("change", (ev) => { v.lieu = ev.target.value; redessiner(); });
  $("#vs-nature").addEventListener("change", (ev) => { v.nature = ev.target.value; redessiner(); });
  $("#vs-prop").addEventListener("change", (ev) => { v.proprietaire = ev.target.value; redessiner(); });
  $("#vs-texte").addEventListener("input", (ev) => { v.texte = ev.target.value; redessiner(); });
  $("#vs-stup").addEventListener("change", (ev) => { v.stup = ev.target.checked; redessiner(); });
  $("#vs-peri").addEventListener("change", (ev) => { v.perissables = ev.target.checked; redessiner(); });
  const deplier = (ouvert) => { for (const d of $$("#vs-arbre details")) d.open = ouvert; memoriserOuverts(); };
  $("#vs-tout").addEventListener("click", () => deplier(true));
  $("#vs-rien").addEventListener("click", () => deplier(false));
  redessiner();
}

function memoriserOuverts() {
  etat.vueStock.ouverts = new Set($$("#vs-arbre details[open]").map((d) => d.dataset.cle));
}

function dessinerVueStock(toutes) {
  const v = etat.vueStock;
  noterReglages("vue_stock", v, REGLAGES_VUE_STOCK);
  const texte = plier(v.texte);
  const lieu = v.lieu && etat.lieux.find((l) => String(l.id) === String(v.lieu));
  const lignes = toutes.filter((l) => (!lieu || (lieu.type === "pui" ? l.pui_id === lieu.pui_id : l.type === "economat" && l.etablissement_id === lieu.etablissement_id))
    && (!v.nature || l.nature === v.nature)
    && (!v.proprietaire || String(l.proprietaire_id) === String(v.proprietaire))
    && (!v.stup || ["stupefiant", "assimile_stupefiant"].includes(l.liste))
    && (!v.perissables || etatPeremption(l.peremption))
    && (!texte || plier(`${l.article} ${l.designation} ${l.lot || ""} ${l.numero_serie || ""}`).includes(texte)));
  const eur = (n) => `${n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
  const bilan = (ls) => ({
    articles: new Set(ls.map((l) => l.article_id)).size,
    valeur: ls.reduce((n, l) => n + Number(l.quantite) * Number(l.pump || 0), 0),
    sansPump: ls.some((l) => l.pump === null),
    perimes: ls.filter((l) => etatPeremption(l.peremption) === "perime").length,
    proches: ls.filter((l) => etatPeremption(l.peremption) === "proche").length,
  });
  // Courbe de la valeur, sauf si la recherche ne retient qu'une partie du stock de chaque magasin.
  const ouLieu = !lieu ? {} : lieu.type === "pui" ? { pui_id: lieu.pui_id } : { type: "economat", etablissement_id: lieu.etablissement_id };
  const filtres = { ...(v.nature && { nature: v.nature }), ...(v.proprietaire && { proprietaire_id: v.proprietaire }), ...(v.stup && { stup: "oui" }) };
  const courbe = (ou, titre) => (texte || v.perissables || !ou ? "" : minigraphe({ valeur: { filtres, ou: { ...ouLieu, ...ou } } }, `Valeur du stock · ${titre}`, "€"));
  const chiffres = (ls, ou, nom) => {
    const b = bilan(ls);
    return `<span class="vs-chiffres">${courbe(ou, nom)}<span>${b.articles} article${b.articles > 1 ? "s" : ""}</span>
      <b title="${b.sansPump ? "Certaines lignes n'ont pas encore de PUMP" : "Valeur au PUMP du propriétaire"}">${eur(b.valeur)}${b.sansPump ? "*" : ""}</b>
      ${b.perimes ? `<span class="badge petit alerte">${b.perimes} périmé${b.perimes > 1 ? "s" : ""}</span>` : ""}
      ${b.proches ? `<span class="badge petit attention">${b.proches} à moins de ${moisAlerte()} mois</span>` : ""}</span>`;
  };

  const total = bilan(lignes);
  $("#vs-resume").innerHTML = `
    <div class="carte-chiffre"><strong>${eur(total.valeur)} ${courbe({}, lieu ? lieu.nom : "tous les lieux")}</strong><span>valeur du stock${total.sansPump ? " (hors lignes sans PUMP)" : ""}</span></div>
    <div class="carte-chiffre"><strong>${total.articles}</strong><span>articles en ${lignes.length} ligne${lignes.length > 1 ? "s" : ""}</span></div>
    <div class="carte-chiffre ${total.perimes ? "alerte" : ""}"><strong>${total.perimes}</strong><span>lignes périmées</span></div>
    <div class="carte-chiffre"><strong>${total.proches}</strong><span>lignes à moins de ${moisAlerte()} mois</span></div>`;
  if (!lignes.length) { $("#vs-arbre").innerHTML = `<p class="vide">Aucun stock pour ces critères.</p>`; return; }

  const ouverts = v.ouverts;
  // Par défaut : PUI et établissements dépliés ; un filtre déplie tout.
  const ouvert = (cle, niveau) => (ouverts ? ouverts.has(cle) : niveau < 2) || !!texte || v.perissables || v.stup;
  const grouper = (ls, cle) => [...ls.reduce((m, l) => m.set(cle(l), [...(m.get(cle(l)) || []), l]), new Map())];
  const lignesHtml = (ls) => `<table class="vs-lignes"><tbody>${ls.map((l, i) => {
    const p = etatPeremption(l.peremption);
    const autre = l.proprietaire_id !== l.etablissement_id;
    return `<tr><td><a href="#article/${l.article_id}">${codeHtml(l.article)} ${esc(l.designation)}</a>
        ${["stupefiant", "assimile_stupefiant"].includes(l.liste) ? `<span class="badge petit alerte">stup.</span>` : ""}
        ${autre ? `<span class="badge petit" title="Gardé ici pour ${esc(l.proprietaire_nom)}">à ${codeHtml(l.proprietaire)}</span>` : ""}
        ${l.regime === "propre" ? "" : `${regimeHtml(l.regime)} <span class="discret">${avecCodes(l.deposant || "")}</span>`}</td>
      <td class="court">${l.lot ? `lot ${esc(l.lot)}` : ""}${l.numero_serie ? ` n° ${esc(l.numero_serie)}` : ""}</td>
      <td class="court vs-per ${p}">${l.peremption ? afficher({ genre: "date" }, l.peremption) : ""}</td>
      <td class="num vs-courbe">${i && ls[i - 1].article_id === l.article_id ? "" : minigraphe({ article_id: l.article_id, magasin_id: l.magasin_id }, `${l.designation} · ${l.magasin_libelle}, tous lots`, l.unite)}</td>
      <td class="num">${nf.format(Number(l.quantite))} <span class="discret">${esc(l.unite)}</span></td>
      <td class="num">${l.regime !== "propre" ? `<span class="discret">non valorisé</span>` : l.pump === null ? `<span class="discret">sans PUMP</span>` : eur(Number(l.quantite) * Number(l.pump))}${l.pump === null || (i && ls[i - 1].article_id === l.article_id && ls[i - 1].proprietaire_id === l.proprietaire_id) ? ""
        : ` ${minigraphe({ pump: { article_id: l.article_id, etablissement_id: l.proprietaire_id } }, `PUMP · ${l.designation} · ${l.proprietaire_nom}`, `€/${l.unite}`)}`}</td></tr>`;
  }).join("")}</tbody></table>`;
  const noeud = (cle, niveau, titre, ls, dedans, ou, nom) => `<details class="vs-n${niveau}" data-cle="${cle}" ${ouvert(cle, niveau) ? "open" : ""}>
    <summary><span class="vs-titre">${titre}</span>${chiffres(ls, ou, nom)}</summary><div class="vs-dedans">${dedans}</div></details>`;

  const html = grouper(lignes, (l) => l.pui_id ? `pui${l.pui_id}` : "economat").map(([cp, lp]) => {
    const t = lp[0].pui_id ? `${pastille(fichier("pui"))} <a href="#pui/${lp[0].pui_id}">${codeHtml(lp[0].pui)}</a> ${esc(lp[0].pui_libelle)}`
      : `${pastille(fichier("magasin"))} Économat (hors PUI)`;
    return noeud(cp, 0, t, lp, grouper(lp, (l) => l.etablissement_id).map(([ce, le]) => {
      const te = `${pastille(fichier("etablissement"))} <a href="#etablissement/${ce}">${codeHtml(le[0].etablissement)}</a> ${esc(le[0].etablissement_nom)}`;
      return noeud(`${cp}-e${ce}`, 1, te, le, grouper(le, (l) => l.magasin_id).map(([cm, lm]) => {
        const m = lm[0];
        const tm = `${pastille(fichier("magasin"))} <a href="#magasin/${cm}">${codeHtml(m.magasin)}</a> ${esc(m.magasin_libelle)}
          <span class="discret">${esc(choixLibelle("magasin", "role", m.role))}</span>`;
        const parEmp = grouper(lm, (l) => l.emplacement_id || 0);
        const dedans = parEmp.length === 1 && !parEmp[0][0] ? lignesHtml(lm) : parEmp.map(([cx, lx]) => noeud(`${cp}-m${cm}-x${cx}`, 3,
          cx ? `${pastille(fichier("emplacement"))} <a href="#emplacement/${cx}">${codeHtml(lx[0].emplacement)}</a> ${esc(lx[0].emplacement_libelle || "")}${lx[0].emplacement_special ? ` <span class="badge petit">${esc(lx[0].emplacement_special)}</span>` : ""}`
            : `<span class="discret">Sans emplacement</span>`, lx, lignesHtml(lx))).join("");
        return noeud(`${cp}-m${cm}`, 2, tm, lm, dedans, { magasin_id: cm }, m.magasin_libelle);
      }).join(""), { pui_id: lp[0].pui_id, etablissement_id: ce }, le[0].etablissement_nom);
    }).join(""), { pui_id: lp[0].pui_id }, lp[0].pui_libelle || "Économat");
  }).join("");
  $("#vs-arbre").innerHTML = html;
  // Seuls les dépliages faits à la main sont retenus (pas ceux qu'impose un filtre).
  for (const s of $$("#vs-arbre summary")) s.addEventListener("click", () => setTimeout(memoriserOuverts));
}
