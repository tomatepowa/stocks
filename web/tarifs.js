// Tarifs d'un fournisseur (#tarifs?fournisseur_id=…) : tous ses articles sur une page. On saisit les nouveaux prix, on relit
// ce qui change, on applique. C'est le seul endroit, avec la fiche d'un prix, où un tarif se modifie : le prix saisi sur une
// commande ou une réception ne vaut que pour elle, et revient ici comme « payé » s'il diffère (#tarifs?ecarts=oui).
"use strict";

/** Écart en % au-delà duquel un prix doit être confirmé (0 : jamais). */
const seuilPrix = () => Number(parametre("ecart_prix_alerte", 20)) || 0;
const ecartPct = (prix, connu) => (Number(connu) > 0 && prix !== null && prix !== undefined ? (prix - connu) / connu * 100 : 0);
const prixSuspect = (prix, connu) => seuilPrix() > 0 && connu !== null && Math.abs(ecartPct(prix, Number(connu))) > seuilPrix();
const enPct = (n) => `${n > 0 ? "+" : "−"}${nf.format(Math.round(Math.abs(n)))} %`;

/** Prix inhabituels d'une commande ou d'une réception : [{ nom, prix, connu }], à confirmer (bouton `oui`) avant d'enregistrer. */
async function confirmerPrix(lignes, quoi, oui) {
  const hors = lignes.filter((l) => prixSuspect(l.prix, l.connu));
  return !hors.length || demander(`${hors.length > 1 ? `${hors.length} prix s'écartent` : "Un prix s'écarte"} de plus de ${seuilPrix()} % du prix connu :\n\n${
    hors.slice(0, 10).map((l) => `• ${l.nom} : ${prixFin(l.prix)} au lieu de ${prixFin(l.connu)} (${enPct(ecartPct(l.prix, Number(l.connu)))})`).join("\n")}${
    hors.length > 10 ? `\n… et ${hors.length - 10} autres` : ""}\n\n${quoi}`, oui);
}

async function pageTarifs() {
  etat.modifie = false;
  const p = new URLSearchParams(etat.hash.split("?")[1] || "");
  const t = (etat.tarifs = { fournisseur: p.get("fournisseur_id") || "", ecarts: p.get("ecarts") === "oui", q: p.get("q") || "", lignes: [], nouveaux: new Map() });
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Tarifs des fournisseurs</h1><span class="compte">Saisir, relire, appliquer : rien ne change avant</span></div>
    <div class="ligne-champs ac-tete">
      <div class="filtre"><span>Fournisseur</span>${await comboHtml("ta-fournisseur", "fournisseur", t.fournisseur, { placeholder: "Choisir un fournisseur" })}</div>
      <div class="filtre ac-vue"><span>Tarifs</span><div class="segments"><button type="button" data-ecarts="">Tous</button><button type="button" data-ecarts="oui" title="Dernier prix payé différent du tarif">Payés à un autre prix</button></div></div>
      <label class="filtre"><span>Rechercher</span><input type="search" id="ta-q" value="${esc(t.q)}" placeholder="Nom, code, référence…" autocomplete="off"></label>
      <div class="filtre" id="ta-ajout" hidden><span>Ajouter un article</span>${await comboHtml("ta-article", "article", "", { placeholder: "Article vendu par ce fournisseur" })}</div>
      <form class="filtre ta-hausse" id="ta-hausse" hidden><span title="Sur les articles affichés ; à relire avant d'appliquer">Hausse générale</span><div><input type="text" inputmode="decimal" placeholder="0" aria-label="Hausse en %"> % <button>Calculer</button></div></form>
    </div>
    <div id="ta-message"></div><div id="ta-liste"></div><div class="ac-panier" id="ta-panier" hidden></div>`;
  const quitter = async () => !t.nouveaux.size || demander("Abandonner les nouveaux prix saisis ?\nIls ne sont pas appliqués.", "Abandonner");
  const four = $(".combo[data-col=ta-fournisseur]");
  activerCombo(four, () => ({ actif: "true" }), async (id) => {
    if (!(await quitter())) { remplirCombo("ta-fournisseur", t.fournisseur, await etiquette("fournisseur", t.fournisseur), four.parentElement); return; }
    t.fournisseur = id;
    if (id) t.ecarts = false;
    chargerTarifs();
  });
  for (const b of $$("[data-ecarts]")) b.addEventListener("click", async () => { if (await quitter()) { t.ecarts = !!b.dataset.ecarts; chargerTarifs(); } });
  $("#ta-q").addEventListener("input", (ev) => { t.q = ev.target.value.trim(); filtrerTarifs(); });
  activerCombo($(".combo[data-col=ta-article]"), () => ({ actif: "true" }), ajouterTarif);
  $("#ta-hausse").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const pct = nombreSaisi($("input", ev.target).value);
    if (!pct || !(pct > -100)) return;
    for (const tr of $$("#ta-liste tbody tr").filter((x) => !x.hidden)) {
      const l = t.lignes.find((x) => cleTarif(x) === tr.dataset.cle);
      if (l.prix !== null) poserTarif(tr, l, l.prix * l.contenance * (1 + pct / 100));
    }
    dessinerPanierTarifs();
  });
  await chargerTarifs();
}

const cleTarif = (l) => String(l.id ?? `a${l.article_id}`);
const prixPaquet = (l, unitaire) => (unitaire === null || unitaire === undefined ? null : +(Number(unitaire) * Number(l.contenance)).toFixed(4));

async function chargerTarifs() {
  const t = etat.tarifs, zone = $("#ta-liste");
  t.nouveaux.clear();
  t.relecture = false;
  etat.modifie = false;
  for (const b of $$("[data-ecarts]")) b.classList.toggle("actif", (b.dataset.ecarts === "oui") === t.ecarts);
  $("#ta-ajout").hidden = $("#ta-hausse").hidden = !t.fournisseur || t.ecarts;
  t.lignes = [];
  noterTarifs();
  dessinerPanierTarifs();
  if (!t.fournisseur && !t.ecarts) {
    zone.innerHTML = `<p class="vide">Choisissez un fournisseur pour voir et mettre à jour tous ses prix, ou regardez ce qui a été payé à un autre prix que le tarif.</p>`;
    return;
  }
  const p = new URLSearchParams();
  if (t.fournisseur) p.set("fournisseur_id", t.fournisseur);
  if (t.ecarts) { p.set("ecarts", "oui"); if (etat.lieu) p.set("magasin_id", etat.lieu.id); }
  const demande = (t.demande = p.toString());
  let lignes;
  try { lignes = await api(`/api/tarifs?${p}`); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (t.demande !== demande || !zone.isConnected) return;
  t.lignes = lignes;
  dessinerTarifs();
}

const noterTarifs = () => {
  const t = etat.tarifs;
  noterReglages("tarifs", { fournisseur_id: t.fournisseur, ecarts: t.ecarts, q: t.q }, { fournisseur_id: "", ecarts: false, q: "" });
};

function dessinerTarifs() {
  const t = etat.tarifs, zone = $("#ta-liste");
  if (!t.lignes.length) {
    zone.innerHTML = `<p class="vide">${t.ecarts ? "Tout a été payé au prix du tarif, ou a déjà été vérifié." : "Aucun article chez ce fournisseur : ajoutez le premier ci-dessus."}</p>`;
    return;
  }
  zone.innerHTML = `<div class="tableau principal"><table class="ac-lignes ta-lignes"><thead><tr><th>Article</th><th>Conditionnement</th><th class="num">Tarif HT</th>
      <th>${t.ecarts ? "Payé" : "Repères"}</th><th class="num">Nouveau prix HT</th></tr></thead><tbody>${t.lignes.map(ligneTarif).join("")}</tbody></table></div>
    <p class="vide" id="ta-aucun" hidden>Aucun article pour cette recherche.</p>`;
  for (const tr of $$("tbody tr", zone)) {
    const l = t.lignes.find((x) => cleTarif(x) === tr.dataset.cle), entree = $("input", tr);
    entree.addEventListener("input", () => { noterTarif(tr, l); dessinerPanierTarifs(); });
    entree.addEventListener("focus", () => entree.select());
    entree.addEventListener("keydown", (ev) => {
      const sens = { Enter: 1, ArrowDown: 1, ArrowUp: -1 }[ev.key];
      if (!sens) return;
      ev.preventDefault();
      const tous = $$("tbody tr", zone).filter((x) => !x.hidden).map((x) => $("input", x)), suivant = tous[tous.indexOf(entree) + sens];
      if (suivant) suivant.focus();
    });
    const reprendre = $(".ta-reprendre", tr), garder = $(".ta-garder", tr);
    if (reprendre) reprendre.addEventListener("click", () => { poserTarif(tr, l, prixPaquet(l, l.paye)); dessinerPanierTarifs(); });
    if (garder) garder.addEventListener("click", async () => {
      try { await api("/api/tarifs", { method: "POST", body: JSON.stringify({ lignes: [{ id: l.id, garder: true }] }) }); }
      catch (err) { direTarifs(err.message, "erreur"); return; }
      t.lignes = t.lignes.filter((x) => x !== l);
      t.nouveaux.delete(cleTarif(l));
      tr.remove();
      if (!t.lignes.length) dessinerTarifs();
      dessinerPanierTarifs();
    });
  }
  filtrerTarifs();
}

const direTarifs = (texte, genre) => { $("#ta-message").innerHTML = texte ? `<p class="message ${genre}">${esc(texte)}</p>` : ""; };

function ligneTarif(l) {
  const t = etat.tarifs, expire = l.date_fin && l.date_fin < aujourdhuiIso(), nouveau = t.nouveaux.get(cleTarif(l));
  const paye = l.paye === null || l.paye === undefined ? "" : `payé ${prixVendu(prixPaquet(l, l.paye), l.contenance)} le ${dateFr(l.paye_le)} ${ecartPrix(prixPaquet(l, l.paye), prixPaquet(l, l.prix), l.contenance, "Tarif")}`;
  const autre = l.autre && l.prix !== null && Number(l.autre.prix) < Number(l.prix) ? `moins cher chez ${esc(l.autre.fournisseur)} : ${prixVendu(prixPaquet(l, l.autre.prix), l.contenance)}` : "";
  return `<tr data-cle="${cleTarif(l)}">
    <td><a href="#article/${l.article_id}" data-tunnel="1" title="Ouvrir la fiche par-dessus (Ctrl+clic : dans un autre onglet)">${esc(l.designation)}</a><br>
      <span class="discret">${codeHtml(l.code)}${l.reference ? ` · réf. ${esc(l.reference)}` : ""}${t.fournisseur ? "" : ` · ${avecCodes(l.fournisseur)}`}</span></td>
    <td>${esc(l.conditionnement || l.unite)}<div class="discret">${l.pour ? `pour ${esc(l.pour)}` : "tout le groupe"}</div></td>
    <td class="num">${l.id ? `<a href="#article_fournisseur/${l.id}" data-tunnel="1" title="Référence, TVA, dates de validité…">${l.prix === null ? "à saisir" : prixVendu(prixPaquet(l, l.prix), l.contenance)}</a>` : `<span class="badge petit">ajouté</span>`}
      ${l.prix !== null && Number(l.contenance) > 1 ? `<div class="discret">${prixFin(l.prix)} / ${esc(l.unite)}</div>` : ""}${expire ? `<div><span class="badge petit alerte">expiré le ${dateFr(l.date_fin)}</span></div>` : ""}</td>
    <td class="ta-reperes">${[paye, autre].filter(Boolean).map((x) => `<div class="discret">${x}</div>`).join("")}
      ${paye ? `<div class="ta-choix"><button type="button" class="petit ta-reprendre" title="À relire avant d'appliquer">Reprendre ce prix</button><button type="button" class="petit discret ta-garder" title="Prix payé exceptionnel : le tarif ne change pas">Garder le tarif</button></div>` : ""}</td>
    <td class="num"><input type="text" inputmode="decimal" class="ta-prix" value="${nouveau === undefined ? "" : prixSaisie(nouveau, l.contenance)}" placeholder="${l.prix === null ? "prix" : prixSaisie(prixPaquet(l, l.prix), l.contenance)}" aria-label="Nouveau prix de ${esc(l.designation)}"><div class="ta-ecart"></div></td></tr>`;
}

function poserTarif(tr, l, prix) {
  $("input", tr).value = prixSaisie(prix, l.contenance);
  noterTarif(tr, l);
}

function noterTarif(tr, l) {
  const t = etat.tarifs, entree = $("input", tr), prix = nombreSaisi(entree.value), illisible = prix !== null && !(prix >= 0);
  const connu = prixPaquet(l, l.prix), change = prix !== null && !illisible && (connu === null || ecartPrix(prix, connu, l.contenance) !== "");
  entree.classList.toggle("rc-manque", illisible);
  if (change) t.nouveaux.set(cleTarif(l), prix); else t.nouveaux.delete(cleTarif(l));
  $(".ta-ecart", tr).innerHTML = illisible ? `<span class="ecart-prix hausse">illisible</span>` : change ? ecartPrix(prix, connu, l.contenance) : "";
  entree.classList.toggle("rc-ecart", change && prixSuspect(prix, connu));
  t.relecture = false;
}

function filtrerTarifs() {
  const t = etat.tarifs, q = normaliser(t.q);
  noterTarifs();
  let n = 0;
  for (const tr of $$("#ta-liste tbody tr")) {
    const l = t.lignes.find((x) => cleTarif(x) === tr.dataset.cle);
    tr.hidden = !!q && !normaliser(`${l.code} ${l.designation} ${l.reference || ""}`).includes(q);
    if (!tr.hidden) n++;
  }
  if ($("#ta-aucun")) $("#ta-aucun").hidden = n > 0;
}

/** Article que ce fournisseur ne vendait pas encore : son conditionnement d'achat, et un prix à saisir. */
async function ajouterTarif(id) {
  const t = etat.tarifs;
  if (!id) return;
  remplirCombo("ta-article", "", "", $("#ta-ajout"));
  let l = t.lignes.find((x) => String(x.article_id) === String(id) && !x.pour);
  if (!l) {
    const a = await api(`/api/e/article/${id}`);
    const k = a.conditionnement_achat_id ? await api(`/api/e/conditionnement/${a.conditionnement_achat_id}`) : null;
    const prix = (await api(`/api/e/article_fournisseur?article_id=${id}&actif=true`)).filter((x) => x.prix_unitaire_ht !== null).sort((x, y) => x.prix_unitaire_ht - y.prix_unitaire_ht)[0];
    l = { article_id: a.id, code: a.code, designation: a.designation, unite: a.unite_stock, fournisseur_id: Number(t.fournisseur), prix: null, conditionnement_id: k && k.id, conditionnement: k && k.libelle,
      contenance: k ? Number(k.quantite) : 1, repere: prix ? Number(prix.prix_unitaire_ht) : null };
    t.lignes.unshift(l);
  }
  t.q = $("#ta-q").value = "";
  dessinerTarifs();
  for (const tr of $$("#ta-liste tbody tr")) noterTarif(tr, t.lignes.find((x) => cleTarif(x) === tr.dataset.cle));
  const entree = $(`#ta-liste tr[data-cle="${cleTarif(l)}"] input`);
  entree.scrollIntoView({ block: "center" });
  entree.focus();
}

/** Bas de page : ce qui change ; puis la relecture, ancien et nouveau prix côte à côte. */
function dessinerPanierTarifs() {
  const t = etat.tarifs, zone = $("#ta-panier"), n = t.nouveaux.size;
  etat.modifie = n > 0;
  zone.hidden = !n;
  zone.classList.toggle("ta-relecture", t.relecture);
  if (!n) return;
  const changes = t.lignes.filter((l) => t.nouveaux.has(cleTarif(l))).map((l) => {
    const prix = t.nouveaux.get(cleTarif(l)), connu = prixPaquet(l, l.prix ?? l.repere);
    return { l, prix, connu, suspect: prixSuspect(prix, connu) };
  }).sort((a, b) => b.suspect - a.suspect);
  const suspects = changes.filter((c) => c.suspect).length;
  if (!t.relecture) {
    zone.innerHTML = `<div class="ac-fours"><span><b>${n} tarif${n > 1 ? "s" : ""} à changer</b>${suspects ? ` <span class="badge petit attention">${suspects} à plus de ${seuilPrix()} % d'écart</span>` : ""}</span></div>
      <div class="ac-valider"><button type="button" class="principal" id="ta-relire">Relire avant d'appliquer</button></div>`;
    $("#ta-relire").addEventListener("click", () => { t.relecture = true; dessinerPanierTarifs(); });
    return;
  }
  zone.innerHTML = `<div class="ta-relire"><table><thead><tr><th>Article</th><th>Conditionnement</th><th class="num">Ancien</th><th class="num">Nouveau</th><th class="num">Écart</th><th></th></tr></thead><tbody>
      ${changes.map(({ l, prix, connu, suspect }) => `<tr class="${suspect ? "suspect" : ""}"><td>${codeHtml(l.code)} ${esc(l.designation)}</td><td>${esc(l.conditionnement || l.unite)}${l.pour ? ` · ${esc(l.pour)}` : ""}</td>
        <td class="num">${l.prix === null ? "nouveau" : prixVendu(connu, l.contenance)}</td><td class="num"><b>${prixVendu(prix, l.contenance)}</b></td><td class="num">${connu === null ? "" : ecartPrix(prix, connu, l.contenance, l.prix === null ? "Chez un autre fournisseur" : "Tarif")}</td>
        <td class="ta-coche">${suspect ? `<label><input type="checkbox" class="ta-verifie"> Prix vérifié</label>` : ""}</td></tr>`).join("")}</tbody></table></div>
    <div class="ac-valider">${suspects ? `<span class="ta-consigne">Écart de plus de ${seuilPrix()} % : cocher « Prix vérifié » sur ${suspects > 1 ? `les ${suspects} lignes surlignées` : "la ligne surlignée"} pour appliquer.</span>` : ""}
      <button type="button" id="ta-revenir">Revenir à la saisie</button>
      <button type="button" class="principal" id="ta-appliquer">Appliquer ${n > 1 ? `les ${n} tarifs` : "le tarif"}</button></div>`;
  const pret = () => { $("#ta-appliquer").disabled = $$(".ta-verifie", zone).some((x) => !x.checked); };
  for (const x of $$(".ta-verifie", zone)) x.addEventListener("change", pret);
  pret();
  $("#ta-revenir").addEventListener("click", () => { t.relecture = false; dessinerPanierTarifs(); });
  $("#ta-appliquer").addEventListener("click", async () => {
    $("#ta-appliquer").disabled = true;
    const lignes = changes.map(({ l, prix, suspect }) => {
      const unitaire = +(prix / Number(l.contenance)).toFixed(4);
      return l.id ? { id: l.id, avant: l.prix, prix: unitaire, confirme: suspect } : { article_id: l.article_id, fournisseur_id: l.fournisseur_id, conditionnement_id: l.conditionnement_id, prix: unitaire };
    });
    try { await api("/api/tarifs", { method: "POST", body: JSON.stringify({ lignes }) }); }
    catch (err) { t.relecture = false; dessinerPanierTarifs(); direTarifs(err.message, "erreur"); window.scrollTo(0, 0); return; }
    await chargerTarifs();
    direTarifs(`${n > 1 ? `${n} tarifs appliqués` : "Tarif appliqué"}. L'ancien prix reste dans l'historique de chaque prix.`, "ok");
  });
}
