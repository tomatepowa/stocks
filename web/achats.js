// Achats : préparer des commandes (#achats), fiche d'une commande (lignes et actions) et bon imprimable
// (#bon_commande/ID). On remplit un seul panier ; il donne une commande par fournisseur.
"use strict";

const euros = (n) => `${Number(n || 0).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const dateFr = (v) => (v ? afficher({ genre: "date" }, v.slice(0, 10)) : "");
const pluriel = (n, mot) => `${nf.format(n)} ${mot}${n > 1 ? "s" : ""}`;

// ------------------------------------------------------------------ Préparer des commandes

/** Panier : article → { nombre, offre (fournisseur retenu), article, auto (quantité proposée, pas encore touchée) }. */
async function pageAchats() {
  etat.modifie = false;
  const requete = new URLSearchParams(etat.hash.split("?")[1] || "");
  const a = (etat.achats ??= { magasin: "", etab: "", panier: new Map() });
  Object.assign(a, { fournisseur: requete.get("fournisseur_id") || "", vue: "besoins", q: "", commande: null });
  a.panier.clear();
  if (requete.get("commande")) {
    a.commande = await api(`/api/commandes/${requete.get("commande")}`);
    Object.assign(a, { magasin: a.commande.magasin_id, etab: a.commande.etablissement_id, fournisseur: a.commande.fournisseur_id, vue: "catalogue" });
  } else if (a.fournisseur) a.vue = "catalogue";
  // Magasin demandé, sinon celui du lieu de travail.
  if (!a.commande) {
    const possibles = await api("/api/e/magasin?_livrable=oui&actif=true");
    const voulu = requete.get("magasin_id") || (etat.lieu || {}).id;
    a.etab = "";
    a.magasin = (possibles.find((m) => String(m.id) === String(voulu)) || possibles[0] || { id: "" }).id;
  }
  const fixe = a.commande;
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>${fixe ? `Compléter la commande ${esc(fixe.code)}` : "Préparer des commandes"}</h1>
      <span class="compte">${fixe ? `${esc(fixe.fournisseur.raison_sociale)} · ${esc(fixe.magasin)}` : "Un panier, une commande par fournisseur"}</span>
      <span class="espace"></span>${fixe ? `<a class="bouton" href="#commande/${fixe.id}">Retour à la commande</a>` : `<a class="bouton" href="#commande">Commandes en cours</a>`}</div>
    <div class="ligne-champs ac-tete">
      ${fixe ? "" : `<div class="filtre"><span>Livrer à</span>${await comboHtml("ac-magasin", "magasin", a.magasin, { placeholder: "Pharmacie, économat…" })}</div>
      <label class="filtre" id="ac-etab-zone" hidden><span title="À qui appartiendra la marchandise">Pour l'établissement</span><select id="ac-etab"></select></label>
      <div class="filtre"><span>Fournisseur</span>${await comboHtml("ac-fournisseur", "fournisseur", a.fournisseur, { placeholder: "Tous les fournisseurs" })}</div>`}
      <div class="filtre ac-vue"><span>Articles</span><div class="segments"><button type="button" data-vue="besoins">À commander</button><button type="button" data-vue="catalogue">Tout le catalogue</button></div></div>
      <label class="filtre"><span>Rechercher</span><input type="search" id="ac-q" placeholder="Nom, code, CIP, référence…" autocomplete="off"></label>
    </div>
    <div id="ac-liste"></div>
    <div class="ac-panier" id="ac-panier" hidden></div>`;
  const recharger = () => chargerAchats();
  if (!fixe) {
    activerCombo($(".combo[data-col=ac-magasin]"), () => ({ actif: "true", _livrable: "oui" }), async (id) => {
      if (!id) return;
      a.magasin = id; a.etab = ""; a.panier.clear();
      await choisirEtablissementAchats();
      recharger();
    });
    activerCombo($(".combo[data-col=ac-fournisseur]"), () => ({ actif: "true" }), (id) => { a.fournisseur = id; recharger(); });
    $("#ac-etab").addEventListener("change", (ev) => { a.etab = ev.target.value; a.panier.clear(); recharger(); });
    await choisirEtablissementAchats();
  }
  for (const b of $$("[data-vue]")) b.addEventListener("click", () => { a.vue = b.dataset.vue; recharger(); });
  let minuterie;
  $("#ac-q").addEventListener("input", (ev) => { clearTimeout(minuterie); minuterie = setTimeout(() => { a.q = ev.target.value.trim(); recharger(); }, 250); });
  await recharger();
}

/** Établissement qui commande : celui du magasin ; au choix seulement si le magasin en sert plusieurs. */
async function choisirEtablissementAchats() {
  const a = etat.achats;
  if (!a.magasin) return;
  const [m, admis] = await Promise.all([api(`/api/e/magasin/${a.magasin}`), api(`/api/e/etablissement?actif=true&_admis_magasin=${a.magasin}`)]);
  a.etab = a.etab || m.etablissement_id;
  $("#ac-etab").innerHTML = admis.map((e) => `<option value="${e.id}" ${String(e.id) === String(a.etab) ? "selected" : ""}>${esc(e._etiquette)}</option>`).join("");
  $("#ac-etab-zone").hidden = admis.length < 2;
}

async function chargerAchats() {
  const a = etat.achats, zone = $("#ac-liste");
  for (const b of $$("[data-vue]")) b.classList.toggle("actif", b.dataset.vue === a.vue);
  if (!a.magasin) { zone.innerHTML = `<p class="vide">Aucun magasin ne reçoit de fournisseurs.</p>`; return; }
  const p = new URLSearchParams({ magasin_id: a.magasin, etablissement_id: a.etab });
  if (a.fournisseur) p.set("fournisseur_id", a.fournisseur);
  if (a.q) p.set("q", a.q);
  // Une recherche porte sur tout le catalogue : on cherche un article précis.
  if (a.vue === "catalogue" || a.q) p.set("catalogue", "oui");
  const demande = (a.demande = p.toString());
  let r;
  try { r = await api(`/api/achats?${p}`); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (a.demande !== demande || !zone.isConnected) return;  // une recherche plus récente est partie
  // Proposition restée telle quelle chez un autre fournisseur que celui qu'on vient de choisir : retirée.
  if (a.fournisseur) for (const [id, x] of a.panier) if (x.auto && String(x.offre.fournisseur_id) !== String(a.fournisseur)) a.panier.delete(id);
  for (const l of r.lignes) {
    l.offre = l.offres.find((o) => String(o.fournisseur_id) === String(a.fournisseur)) || l.offres[0] || null;
    const x = a.panier.get(l.id);
    if (x) { l.offre = l.offres.find((o) => o.fournisseur_id === x.offre.fournisseur_id) || l.offre; continue; }
    if (a.vue === "besoins" && !a.q && l.offre && Number(l.besoin) > 0) a.panier.set(l.id, { article: l, offre: l.offre, nombre: nombrePropose(l), auto: true });
  }
  a.lignes = r.lignes;
  if (!r.lignes.length) {
    zone.innerHTML = `<p class="vide">${a.q ? "Aucun article pour cette recherche." : a.vue === "besoins"
      ? "Rien à commander : aucun article sous son point de commande. « Tout le catalogue » montre les autres."
      : "Aucun article chez ce fournisseur pour cet établissement. Ajoutez ses prix sur sa fiche."}</p>`;
    dessinerPanier();
    return;
  }
  zone.innerHTML = `<div class="tableau principal"><table class="ac-lignes"><thead><tr><th>Article</th><th>Stock</th><th>Fournisseur et conditionnement</th>
      <th class="num">Commander</th><th class="num">Montant HT</th></tr></thead><tbody>${r.lignes.map(ligneAchat).join("")}</tbody></table></div>
    ${r.total > r.lignes.length ? `<p class="discret">${nf.format(r.lignes.length)} articles affichés sur ${nf.format(r.total)} : précisez la recherche.</p>` : ""}`;
  for (const tr of $$("tbody tr", zone)) {
    const l = r.lignes.find((x) => String(x.id) === tr.dataset.id);
    const entree = $("input", tr), choix = $("select", tr);
    if (!entree) continue;
    const retenir = (auto = false) => {
      const n = Number(entree.value.replace(",", "."));
      if (n > 0) a.panier.set(l.id, { article: l, offre: l.offre, nombre: n, auto }); else a.panier.delete(l.id);
      majMontantAchat(tr, l);
      dessinerPanier();
    };
    entree.addEventListener("input", () => retenir());
    entree.addEventListener("focus", () => entree.select());
    // Entrée ou flèches : ligne suivante ou précédente, pour saisir à la volée.
    entree.addEventListener("keydown", (ev) => {
      const sens = { Enter: 1, ArrowDown: 1, ArrowUp: -1 }[ev.key];
      if (!sens) return;
      ev.preventDefault();
      const tous = $$("input", zone), suivant = tous[tous.indexOf(entree) + sens];
      if (suivant) suivant.focus();
    });
    if (choix) choix.addEventListener("change", () => {
      const x = a.panier.get(l.id);
      l.offre = l.offres.find((o) => String(o.fournisseur_id) === choix.value);
      if (x && x.auto) entree.value = nombrePropose(l);
      $(".ac-cond", tr).innerHTML = conditionnementAchat(l);
      retenir(!!(x && x.auto));
    });
  }
  dessinerPanier();
}

/** Besoin arrondi au conditionnement supérieur. */
const nombrePropose = (l) => Math.ceil(Number(l.besoin) / Number(l.offre.contenance) - 1e-9);

function conditionnementAchat(l) {
  const o = l.offre;
  const prix = o.prix === null ? "prix inconnu" : euros(Number(o.prix) * Number(o.contenance));
  return `${esc(o.conditionnement || l.unite)} · <b>${prix}</b>${o.reference ? ` · réf. ${esc(o.reference)}` : ""}`;
}

function ligneAchat(l) {
  const a = etat.achats, x = a.panier.get(l.id);
  const seuils = [l.point !== null ? `commander à ${nf.format(Number(l.point))}` : l.mini !== null ? `mini ${nf.format(Number(l.mini))}` : "",
    l.maxi !== null ? `maxi ${nf.format(Number(l.maxi))}` : "", Number(l.sorties) ? `${nf.format(Number(l.sorties))} sortis en 30 j` : ""].filter(Boolean).join(" · ");
  const deja = a.commande && a.commande.lignes.find((c) => c.article_id === l.id);
  const offres = a.commande ? l.offres.filter((o) => o.fournisseur_id === a.commande.fournisseur_id) : l.offres;
  return `<tr data-id="${l.id}">
    <td><a href="#article/${l.id}" target="_blank" title="Ouvrir la fiche dans un autre onglet">${esc(l.designation)}</a>
      ${l.stupefiant ? `<span class="badge petit alerte">stup.</span>` : ""}<br><span class="discret"><b class="cell-code">${esc(l.code)}</b>${deja ? ` · déjà ${nf.format(Number(deja.nombre))} dans la commande` : ""}</span></td>
    <td><b class="${Number(l.besoin) > 0 ? "ac-bas" : ""}">${nf.format(Number(l.stock))}</b> ${esc(l.unite)}${Number(l.en_commande) ? ` <span class="badge petit">+ ${nf.format(Number(l.en_commande))} en commande</span>` : ""}
      ${seuils ? `<br><span class="discret">${seuils}</span>` : ""}</td>
    ${l.offre ? `<td>${offres.length > 1 ? `<select title="Fournisseur">${offres.map((o) => `<option value="${o.fournisseur_id}" ${o === l.offre ? "selected" : ""}>${esc(o.fournisseur)}</option>`).join("")}</select>` : esc(l.offre.fournisseur)}
      <div class="discret ac-cond">${conditionnementAchat(l)}</div></td>
    <td class="num"><input type="text" inputmode="decimal" value="${x ? String(x.nombre).replace(".", ",") : ""}" aria-label="Quantité à commander de ${esc(l.designation)}"></td>
    <td class="num ac-montant">${x ? euros(x.nombre * l.offre.contenance * l.offre.prix) : ""}</td>`
    : `<td colspan="3"><span class="discret">Aucun fournisseur.</span> <a href="#article_fournisseur/nouveau?article_id=${l.id}">Ajouter un prix</a></td>`}</tr>`;
}

function majMontantAchat(tr, l) {
  const x = etat.achats.panier.get(l.id);
  $(".ac-montant", tr).textContent = x ? euros(x.nombre * l.offre.contenance * l.offre.prix) : "";
}

/** Bas de page : ce qui sera commandé, fournisseur par fournisseur. */
function dessinerPanier() {
  const a = etat.achats, zone = $("#ac-panier");
  if (!zone) return;
  etat.modifie = [...a.panier.values()].some((x) => !x.auto);
  zone.hidden = !a.panier.size;
  if (!a.panier.size) return;
  const parFour = new Map();
  for (const x of a.panier.values()) {
    const f = parFour.get(x.offre.fournisseur_id) || { o: x.offre, lignes: 0, total: 0 };
    f.lignes++; f.total += x.nombre * x.offre.contenance * x.offre.prix;
    parFour.set(x.offre.fournisseur_id, f);
  }
  const total = [...parFour.values()].reduce((n, f) => n + f.total, 0);
  const alerte = (f) => (Number(f.o.minimum) > f.total ? `minimum ${euros(f.o.minimum)}` : Number(f.o.franco) > f.total ? `franco à ${euros(f.o.franco)}` : "");
  zone.innerHTML = `<div class="ac-fours">${[...parFour.values()].sort((x, y) => x.o.fournisseur.localeCompare(y.o.fournisseur)).map((f) => `<span class="ac-four">
      <b>${esc(f.o.fournisseur)}</b> ${pluriel(f.lignes, "ligne")}, ${euros(f.total)}${alerte(f) ? ` <span class="badge petit attention">${alerte(f)}</span>` : ""}</span>`).join("")}</div>
    <div class="ac-valider"><strong>${euros(total)} HT</strong>
      ${a.commande ? `<button type="button" class="principal" data-creer="non">Ajouter à la commande</button>`
        : `<button type="button" data-creer="non" title="À relire ou à compléter plus tard">Garder en préparation</button>
           <button type="button" class="principal" data-creer="oui">${parFour.size > 1 ? `Commander chez ${parFour.size} fournisseurs` : "Commander"}</button>`}</div>
    <div id="ac-message"></div>`;
  for (const b of $$("[data-creer]", zone)) b.addEventListener("click", () => creerCommandes(b.dataset.creer === "oui"));
}

async function creerCommandes(valider) {
  const a = etat.achats;
  for (const b of $$("#ac-panier button")) b.disabled = true;
  const corps = {
    magasin_id: Number(a.magasin), etablissement_id: Number(a.etab), commande_id: a.commande ? a.commande.id : null, valider,
    lignes: [...a.panier].map(([id, x]) => ({ article_id: id, fournisseur_id: x.offre.fournisseur_id, conditionnement_id: x.offre.conditionnement_id, nombre: x.nombre })),
  };
  let faites;
  try { faites = await api("/api/commandes", { method: "POST", body: JSON.stringify(corps) }); }
  catch (err) {
    for (const b of $$("#ac-panier button")) b.disabled = false;
    $("#ac-message").innerHTML = `<span class="message erreur">${esc(err.message)}</span>`;
    return;
  }
  a.panier.clear();
  etat.modifie = false;
  etat.nav.cle = null;
  if (faites.length === 1) { location.hash = `#commande/${faites[0].id}`; return; }
  $("#ac-panier").hidden = true;
  $("#ac-liste").innerHTML = `<div class="prix-connus"><div class="prix-connus-tete"><strong>${faites.length} commandes ${valider ? "validées" : "en préparation"}</strong></div>
    <table><thead><tr><th>Commande</th><th>Fournisseur</th><th class="num">Lignes</th><th class="num">Montant HT</th><th></th></tr></thead><tbody>
    ${faites.map((c) => `<tr><td><a href="#commande/${c.id}">${esc(c.code)}</a></td><td>${esc(c.fournisseur)}</td><td class="num">${c.lignes}</td>
      <td class="num">${euros(c.montant)}</td><td>${valider ? `<a href="#bon_commande/${c.code}">Bon de commande</a>` : ""}</td></tr>`).join("")}</tbody></table>
    <div class="suite"><span>${valider ? "Bons à envoyer aux fournisseurs, puis :" : "À relire, puis à valider :"}</span>${valider
      ? `<a class="bouton" href="${esc(OUTILS.attendues[3])}">Livraisons attendues</a>`
      : `<a class="bouton" href="#commande?etape=Commander&amp;statut=brouillon">Commandes à valider</a>`}</div></div>`;
}

// ------------------------------------------------------------------ Fiche d'une commande

const ACTIONS_COMMANDE = {
  valider: ["Valider la commande", ""],
  reprendre: ["Remettre en préparation", "Remettre la commande en préparation pour la modifier ?\nSi elle est déjà partie chez le fournisseur, prévenez-le."],
  solder: ["Solder le reste", "Ne plus attendre ce qui reste à livrer sur cette commande ?"],
  annuler: ["Annuler la commande", "Annuler cette commande ? Elle ne pourra pas être rouverte."],
};

/** Étape en cours d'une commande, parmi : préparation, commandée, livraison, terminée (4 : tout est fait). */
const ETAPE_COMMANDE = { brouillon: 0, validee: 2, partielle: 2, terminee: 4 };
const commandeAttendue = (c) => ["validee", "partielle"].includes(c.statut);
const commandeEnRetard = (c) => commandeAttendue(c) && !!c.livraison_prevue && c.livraison_prevue < aujourdhuiIso();
const resteALivrer = (c) => c.lignes.filter((l) => Number(l.reste) > 0).length;

/** Frise d'une commande : où elle en est, et quand. */
function friseCommande(c) {
  const ici = ETAPE_COMMANDE[c.statut], retard = commandeEnRetard(c), derniere = c.receptions[c.receptions.length - 1];
  const solde = c.lignes.some((l) => l.soldee && Number(l.recu) < Number(l.quantite));
  const livraison = c.statut === "partielle" ? `reste ${pluriel(resteALivrer(c), "article")}${retard ? ", en retard" : ""}`
    : c.statut === "terminee" ? (derniere ? `reçue le ${dateFr(derniere.le)}` : "rien reçu")
    : c.livraison_prevue ? `${retard ? "en retard, " : ""}prévue le ${dateFr(c.livraison_prevue)}` : "";
  const etapes = c.statut === "annulee"
    ? [["En préparation", dateFr(c.cree_le), "fait"], ...(c.validee_le ? [["Commandée", dateFr(c.validee_le), "fait"]] : []), ["Annulée", "", "alerte"]]
    : [["En préparation", dateFr(c.cree_le)], ["Commandée", dateFr(c.validee_le)], ["Livraison", livraison], ["Terminée", solde && c.statut === "terminee" ? "reste soldé" : ""]]
      .map(([nom, detail], i) => [nom, detail, i < ici ? "fait" : i > ici ? "" : retard ? "cours retard" : "cours"]);
  return `<ol class="frise">${etapes.map(([nom, detail, classe]) => `<li class="${classe}"${classe.startsWith("cours") ? ` aria-current="step"` : ""}>
    <b>${nom}</b><span>${detail}</span></li>`).join("")}</ol>`;
}

/** La même en tout petit, pour les listes. */
function avancementCommande(l) {
  const ici = ETAPE_COMMANDE[l.statut], retard = commandeEnRetard(l);
  return `${ici === undefined ? "" : `<span class="frise-mini${retard ? " retard" : ""}" aria-hidden="true">${[0, 1, 2, 3].map((i) =>
    `<i class="${i < ici ? "fait" : i === ici ? "cours" : ""}"></i>`).join("")}</span>`}${esc(choixLibelle("commande", "statut", l.statut))}${retard ? ` <span class="badge petit alerte">en retard</span>` : ""}`;
}

/** Lignes et actions de la commande, en tête de sa fiche. */
async function dessinerCommande(id) {
  const zone = $("#bloc-commande");
  const c = await api(`/api/commandes/${id}`);
  if (!zone || !zone.isConnected) return;
  const prepa = c.statut === "brouillon", attendue = commandeAttendue(c);
  const bouton = (a, classe = "") => `<button type="button" class="${classe}" data-action="${a}">${ACTIONS_COMMANDE[a][0]}</button>`;
  const recu = c.lignes.some((l) => Number(l.recu) > 0);
  const total = c.lignes.reduce((n, l) => n + l.quantite * l.prix_unitaire, 0);
  const unites = (l, q) => nf.format(+(Number(q) / Number(l.contenance)).toFixed(2));
  const ecart = (l) => l.valeur_recue !== null && l.prix_unitaire !== null && Math.abs(l.valeur_recue - l.prix_unitaire) > 0.0001;
  zone.innerHTML = `${friseCommande(c)}<div class="prix-connus-tete cd-tete">
      <strong>${pluriel(c.lignes.length, "article")} · ${euros(total)} HT</strong><span class="espace"></span>
      ${prepa ? `<a class="bouton${c.lignes.length ? "" : " principal"}" href="#achats?commande=${c.id}">＋ Ajouter des articles</a>${c.lignes.length ? bouton("valider", "principal") : ""}` : ""}
      ${attendue && !recu ? bouton("annuler", "discret") + bouton("reprendre", "discret") : ""}
      ${attendue && recu ? bouton("solder", "discret") : ""}
      ${prepa || c.statut === "annulee" ? "" : `<a class="bouton" href="#bon_commande/${c.code}">Bon de commande</a>`}
      ${attendue ? `<a class="bouton principal" href="#receptionner/${c.code}">${recu ? "Réceptionner le reste" : "Réceptionner"}</a>` : ""}</div>
    ${c.receptions.length ? `<div class="cd-receptions">Reçu : ${c.receptions.map((r) => `<span><a href="#reception/${r.code}">${esc(r.code)}</a> le ${dateFr(r.le)}${r.document ? `, BL ${esc(r.document)}` : ""} (${pluriel(r.articles, "article")})</span>`).join("")}</div>` : ""}
    ${c.lignes.length ? `<table class="cd-lignes"><thead><tr><th>Article</th><th>Conditionnement</th><th class="num">Commandé</th>${prepa ? "" : `<th class="num">Reçu</th><th class="num">Reste</th>`}
      <th class="num">Prix HT</th><th class="num">Montant HT</th>${prepa ? "<th></th>" : ""}</tr></thead><tbody>${c.lignes.map((l) => `<tr data-ligne="${l.id}">
      <td><a href="#article/${l.article_id}"><b class="cell-code">${esc(l.code)}</b> ${esc(l.designation)}</a>${l.reference ? ` <span class="discret">réf. ${esc(l.reference)}</span>` : ""}</td>
      <td>${esc(l.conditionnement || l.unite)}</td>
      <td class="num">${prepa ? `<input type="text" inputmode="decimal" value="${unites(l, l.quantite)}" aria-label="Quantité">` : unites(l, l.quantite)}</td>
      ${prepa ? "" : `<td class="num">${Number(l.recu) ? `<a href="#commande_ligne/${l.id}" title="Voir les réceptions">${unites(l, l.recu)}</a>` : ""}</td>
        <td class="num">${l.soldee && Number(l.recu) < Number(l.quantite) ? `<span class="badge petit gris">soldé</span>` : Number(l.reste) ? `<b class="ac-bas">${unites(l, l.reste)}</b>` : "✓"}</td>`}
      <td class="num">${l.prix_unitaire === null ? "" : euros(l.prix_unitaire * l.contenance)}${ecart(l) ? `<br><span class="badge petit attention" title="Prix constaté à la réception">reçu à ${euros(l.valeur_recue * l.contenance)}</span>` : ""}</td>
      <td class="num">${euros(l.quantite * l.prix_unitaire)}</td>
      ${prepa ? `<td><button type="button" class="discret icone" title="Retirer de la commande">✕</button></td>` : ""}</tr>`).join("")}</tbody></table>`
    : `<p class="vide">Commande vide.</p>`}<div id="cd-message"></div>`;
  const faire = async (f) => {
    try { await f(); } catch (err) { $("#cd-message").innerHTML = `<span class="message erreur">${esc(err.message)}</span>`; }
  };
  for (const b of $$("[data-action]", zone)) {
    b.addEventListener("click", () => faire(async () => {
      const question = ACTIONS_COMMANDE[b.dataset.action][1];
      if (question && !confirm(question)) return;
      await api(`/api/commandes/${id}/${b.dataset.action}`, { method: "POST", body: "{}" });
      etat.nav.cle = null;
      await pageFiche(id);
    }));
  }
  for (const tr of $$("[data-ligne]", zone)) {
    const url = `/api/e/commande_ligne/${tr.dataset.ligne}`, entree = $("input", tr);
    if (entree) {
      entree.addEventListener("change", () => faire(async () => {
        await api(url, { method: "PUT", body: JSON.stringify({ nombre: entree.value.replace(/\s/g, "").replace(",", ".") }) });
        await dessinerCommande(id);
      }));
      $("button", tr).addEventListener("click", () => faire(async () => { await api(url, { method: "DELETE" }); await dessinerCommande(id); }));
    }
  }
}

// ------------------------------------------------------------------ Bon de commande (imprimer ou PDF)

async function pageBonCommande() {
  const { id } = await api(`/api/e/commande/${encodeURIComponent(codeAdresse())}`);
  const c = await api(`/api/commandes/${id}`);
  const adresse = (x) => [x.adresse, [x.code_postal, x.commune].filter(Boolean).join(" ")].filter(Boolean).map(esc).join("<br>");
  const f = c.fournisseur, e = c.etablissement;
  const total = c.lignes.reduce((n, l) => n + l.quantite * l.prix_unitaire, 0);
  $("#page").innerHTML = `
    <div class="tete-liste sans-impression"><h1>Bon de commande ${esc(c.code)}</h1><span class="espace"></span>
      <a class="bouton" href="#commande/${c.id}">Retour à la commande</a><button type="button" class="principal" id="bon-imprimer">Imprimer ou PDF</button></div>
    <article class="bon">
      <header><div><strong>${esc(e.raison_sociale)}</strong><br>${adresse(e)}${e.siret ? `<br>SIRET ${esc(e.siret)}` : ""}</div>
        <div class="bon-titre"><h2>Bon de commande</h2><b>${esc(c.code)}</b>${c.statut === "brouillon" ? " (en préparation)" : c.statut === "annulee" ? " (annulée)" : ""}<br>${dateFr(c.validee_le)}</div></header>
      <div class="bon-parties"><div><span>Fournisseur</span><strong>${esc(f.raison_sociale)}</strong><br>${adresse(f)}${f.telephone ? `<br>Tél. ${esc(f.telephone)}` : ""}${f.email ? `<br>${esc(f.email)}` : ""}</div>
        <div><span>À livrer à</span><strong>${esc(decouper(c.magasin)[1])}</strong><br>${esc(e.nom_usuel || e.raison_sociale)}<br>${adresse(e)}
          ${c.livraison_prevue ? `<br>Livraison souhaitée le ${dateFr(c.livraison_prevue)}` : ""}</div></div>
      <table><thead><tr><th>Référence</th><th>Désignation</th><th>Conditionnement</th><th class="num">Quantité</th><th class="num">Prix HT</th><th class="num">Montant HT</th></tr></thead>
        <tbody>${c.lignes.map((l) => `<tr><td>${esc(l.reference || l.cip13 || l.code)}</td><td>${esc(l.designation)}</td><td>${esc(l.conditionnement || l.unite)}</td>
          <td class="num"><b>${nf.format(Number(l.nombre))}</b></td><td class="num">${l.prix_unitaire === null ? "" : euros(l.prix_unitaire * l.contenance)}</td>
          <td class="num">${euros(l.quantite * l.prix_unitaire)}</td></tr>`).join("")}</tbody>
        <tfoot><tr><td colspan="5">Total HT</td><td class="num">${euros(total)}</td></tr></tfoot></table>
      ${c.observations ? `<p>${esc(c.observations).replace(/\n/g, "<br>")}</p>` : ""}
    </article>`;
  $("#bon-imprimer").addEventListener("click", () => window.print());
}
