// Fiche d'un article : tout ce qui le concerne au même endroit. En tête, où il en est dans le parcours pour le lieu de
// travail ; sous la description, ses références (les produits précis qu'il rassemble, et ceux que la BDPM dit
// équivalents), ses fournisseurs et prix, ses conditionnements et codes-barres, puis ses établissements et magasins
// (réglages, seuils, stock). Ces fichiers n'ont plus d'entrée de menu : on y vient par l'article.
"use strict";

/** Fichiers qui sont des morceaux d'un article, et la section de sa fiche qui les montre. */
const MORCEAUX_ARTICLE = { reference: "s-references", article_fournisseur: "s-achat", conditionnement: "s-conditionnements", code_barre: "s-conditionnements",
  article_site: "s-sites", article_magasin: "s-sites", valorisation: "s-sites" };

/** Parcours de l'article dans le lieu de travail (ou l'économat, la pharmacie du même établissement s'il n'y est pas géré). */
async function dessinerParcoursArticle(a) {
  const zone = $("#parcours-article");
  const voisins = [etat.lieu, ...(etat.lieux || []).filter((l) => l !== etat.lieu && l.etablissement_id === (etat.lieu || {}).etablissement_id)].filter(Boolean);
  let x, lieu;
  for (lieu of voisins) {
    const r = await api(`/api/achats?${new URLSearchParams({ magasin_id: lieu.id, etablissement_id: lieu.etablissement_id, catalogue: "oui", q: a.code })}`).catch(() => ({ lignes: [] }));
    x = r.lignes.find((l) => l.id === a.id);
    if (x) break;
  }
  if (!x || !zone || !zone.isConnected || etat.fiche !== a) return;
  const o = x.offres[0], u = x.unite, q = (n) => enUnites(n, u), stock = Number(x.stock), sorties = Number(x.sorties);
  const jours = sorties > 0 ? Math.floor(stock / (sorties / 30)) : null;
  const carte = (lien, titre, fort, detail, alerte) => `<a href="${esc(lien)}" class="${alerte ? "alerte" : ""}"><span>${titre}</span><b>${fort}</b><small>${detail}</small></a>`;
  zone.innerHTML = carte("#s-achat", "Acheter", o ? (o.prix === null ? "Prix à saisir" : prixVendu(o.prix * o.contenance, o.contenance)) : "Aucun fournisseur",
      o ? `${esc(o.conditionnement || u)} · ${esc(o.fournisseur)}${x.offres.length > 1 ? ` et ${x.offres.length - 1} autre${x.offres.length > 2 ? "s" : ""}` : ""}` : "à ajouter ci-dessous", !o)
    + carte(`#commande_ligne?article_id=${a.id}`, "En commande", Number(x.en_commande) ? q(x.en_commande) : "Rien d'attendu", Number(x.besoin) > 0 ? `à commander : ${q(x.besoin)}` : "pas de besoin d'après les seuils", Number(x.besoin) > 0)
    + carte("#s-sites", `En stock · ${esc(lieu.nom)}`, `${q(stock)} ${minigraphe({ article_id: a.id, lieu_id: lieu.id }, `${a.designation} · ${lieu.nom}`, u)}`, [x.mini !== null ? `mini ${nf.format(Number(x.mini))}` : "", x.point !== null ? `commander à ${nf.format(Number(x.point))}` : "", x.maxi !== null ? `maxi ${nf.format(Number(x.maxi))}` : ""].filter(Boolean).join(" · ") || "aucun seuil",
      x.mini !== null && stock <= Number(x.mini))
    + carte(`#mouvement?article_id=${a.id}&circuit=distribution`, "Distribué en 30 jours", q(sorties), jours === null ? "aucune sortie" : `reste ${pluriel(jours, "jour")} de stock`);
  zone.title = lieu.nom;
  zone.hidden = false;
  for (const el of $$('a[href^="#s-"]', zone)) el.addEventListener("click", (ev) => { ev.preventDefault(); allerSection(el.getAttribute("href").slice(1)); });
}

/** Sections regroupées de la fiche article. */
async function sectionsArticle(a) {
  const lire = (nom, plus = "") => api(`/api/e/${nom}?article_id=${a.id}${plus}`);
  const [refs, prix, conds, codes, sites, seuils, stock, pump, lots] = await Promise.all([lire("reference"), lire("article_fournisseur"), lire("conditionnement"),
    lire("code_barre"), lire("article_site"), lire("article_magasin"), lire("stock"), lire("valorisation"), lire("lot")]);
  const u = a.unite_stock || "unité", jour = aujourdhuiIso();
  const section = (id, titre, n, teinteDe, aide, ajouts, corps) => `<section class="lie" id="${id}" data-sommaire="${titre}" data-court="${titre.split(" et ")[0]}" data-nombre="${n || ""}" data-teinte="${teinte(etat.entites[teinteDe])}" style="--teinte: ${teinte(etat.entites[teinteDe])}">
      <header class="lie-tete"><h2>${titre}</h2><span class="compte">${aide}</span><span class="espace"></span>${id === "s-sites" ? choixDuree() : ""}${ajouts.map(([nom, lib]) => `<button type="button" class="petit" data-ajouter="${nom}">＋ ${lib}</button>`).join("")}</header>
      <div class="lie-corps">${corps}</div></section>`;
  const table = (tetes, lignes, vide) => (lignes ? `<div class="tableau"><table class="sa-table"><thead><tr>${tetes.map((t) => `<th${t[0] === "#" ? ` class="num"` : ""}>${t.replace("#", "")}</th>`).join("")}</tr></thead><tbody>${lignes}</tbody></table></div>` : `<p class="vide">${vide}</p>`);
  const nombre = (v) => (v === null || v === undefined ? "" : nf.format(Number(v)));

  // Références : la retenue d'abord, les inactives à la fin ; leur stock se lit par les lots qu'elles ont fait entrer.
  const refDe = new Map(refs.map((r) => [r.id, r]));
  const nomRef = (id) => { const r = refDe.get(id); return r ? (r.laboratoire || r.designation || r.code) : ""; };
  const refLot = new Map(lots.filter((l) => l.reference_id).map((l) => [l.lot, l.reference_id]));
  const stockRef = new Map();
  for (const s of stock) { const r = refLot.get(s.lot); if (r) stockRef.set(r, (stockRef.get(r) || 0) + Number(s.quantite)); }
  const codeOff = (lib, v) => (v ? `<span class="discret">${lib}</span> <span class="code-officiel">${esc(v)}</span>` : "");
  const lignesRefs = refs.sort((x, y) => y.actif - x.actif || x.rang - y.rang || x.id - y.id).map((r) => {
    const n = prix.filter((p) => p.reference_id === r.id && p.actif).length;
    return `<tr data-lien="reference/${r.id}" class="${r.actif ? "" : "inactif"}"><td>${codeHtml(r.code)} ${esc(r.designation || a.designation)}${r.rang === 1 && r.actif ? ` <span class="badge petit">Retenue</span>` : ""}${r.actif ? "" : ` <span class="badge petit gris">Inactive</span>`}</td>
      <td>${esc(r.laboratoire || "")}${r.reference_fabricant ? ` <span class="discret">réf. ${esc(r.reference_fabricant)}</span>` : ""}</td>
      <td>${[codeOff("CIP", r.cip13), codeOff("UCD", r.ucd7), codeOff("LPP", r.lpp), codeOff("GTIN", r.gtin)].filter(Boolean).join(" · ")}</td>
      <td class="num">${n ? pluriel(n, "prix") : `<span class="discret">aucun prix</span>`}</td><td class="num">${stockRef.has(r.id) ? nombre(stockRef.get(r.id)) : ""}</td></tr>`;
  }).join("");
  const multi = a.references_multiples === null ? ((etat.natures || []).find((n) => n.code === a.nature) || {}).references_multiples !== false : a.references_multiples;

  // Fournisseurs et prix : le principal d'abord, les moins chers ensuite.
  const cond = new Map(conds.map((k) => [k.id, k]));
  const lignesPrix = prix.sort((x, y) => y.actif - x.actif || x.rang - y.rang || x.prix_unitaire_ht - y.prix_unitaire_ht).map((p) => {
    const k = cond.get(p.conditionnement_id) || (p.conditionnement_id ? null : cond.get(a.conditionnement_achat_id)), coef = k ? Number(k.quantite) : 1;
    const expire = p.date_fin && p.date_fin < jour, futur = p.date_debut && p.date_debut > jour;
    return `<tr data-lien="article_fournisseur/${p.id}" class="${p.actif ? "" : "inactif"}"><td>${avecCodes(p._l_fournisseur_id)}${p.rang === 1 && p.actif ? ` <span class="badge petit">Principal</span>` : ""}${p.actif ? "" : ` <span class="badge petit gris">Inactif</span>`}</td>
      <td>${refs.length > 1 ? `${esc(nomRef(p.reference_id))}<br>` : ""}<span class="discret">${esc(p.reference_fournisseur || "")}</span></td><td>${esc(k ? k.libelle : u)}</td><td class="num"><b>${p.prix_unitaire_ht === null ? "à saisir" : prixVendu(p.prix_unitaire_ht * coef, coef)}</b></td>
      <td class="num">${p.prix_unitaire_ht === null ? "" : `${prixFin(p.prix_unitaire_ht)} / ${esc(u)}`}</td>
      <td>${avecCodes(p._l_etablissement_id || "Tout le groupe")}${expire ? ` <span class="badge petit alerte">expiré</span>` : futur ? ` <span class="badge petit gris">dès le ${dateFr(p.date_debut)}</span>` : ""}</td>
      <td class="num"><a class="bouton petit" href="#tarifs?fournisseur_id=${p.fournisseur_id}&amp;q=${encodeURIComponent(a.code)}">Changer le prix</a></td></tr>`;
  }).join("");

  // Unité de stock et conditionnements, chacun avec les codes-barres qu'il porte.
  const codesDe = (id) => codes.filter((c) => (c.conditionnement_id || null) === id).map((c) => `<a class="code-officiel${c.actif ? "" : " inactif"}" href="#code_barre/${c.id}">${esc(c.valeur)}</a>`).join(" · ");
  const usage = (k) => [k.id === a.conditionnement_achat_id ? "achat" : "", k.id === a.conditionnement_delivrance_id ? "délivrance" : ""].filter(Boolean).join(" et ");
  const lignesConds = `<tr><td><b>${esc(u)}</b> <span class="badge petit">Unité de stock</span></td><td class="num">1</td><td>${codesDe(null)}</td><td></td><td></td></tr>`
    + conds.sort((x, y) => y.actif - x.actif || x.quantite - y.quantite).map((k) => `<tr data-lien="conditionnement/${k.id}" class="${k.actif ? "" : "inactif"}"><td>${esc(k.libelle)}${k.origine === "bdpm" ? ` <span class="badge petit attention">à vérifier</span>` : ""}</td>
      <td class="num">${nombre(k.quantite)}</td><td>${codesDe(k.id)}</td><td>${usage(k)}</td><td>${[esc(nomRef(k.reference_id)), avecCodes(k._l_fournisseur_id || "")].filter(Boolean).join(" · ")}</td></tr>`).join("");

  // Chaque établissement, puis ses magasins où l'article est en stock ou a un seuil.
  const etabs = new Map();
  const etab = (id, lib) => { if (!etabs.has(id)) etabs.set(id, { id, lib, magasins: new Map() }); return etabs.get(id); };
  const magasin = (l) => {
    const m = etab(l.etablissement_id, l._l_etablissement_id).magasins;
    if (!m.has(l.magasin_id)) m.set(l.magasin_id, { id: l.magasin_id, lib: l._l_magasin_id, q: 0, lots: [] });
    return m.get(l.magasin_id);
  };
  for (const s of sites) etab(s.etablissement_id, s._l_etablissement_id).site = s;
  for (const s of seuils) magasin(s).seuil = s;
  for (const s of stock) { const m = magasin(s); m.q += Number(s.quantite); m.lots.push(s); }
  const ici = (etat.lieu || {}).etablissement_id;
  const locaux = ["designation_locale", "famille_id", "au_livret", "a_risque", "compte_comptable", "conditionnement_achat_id", "conditionnement_delivrance_id", "lot_entree", "lot_sortie", "serie_entree", "serie_sortie", "peremption_entree", "peremption_sortie"];
  const lignesSites = [...etabs.values()].sort((x, y) => (y.id === ici) - (x.id === ici) || x.lib.localeCompare(y.lib)).map((e) => {
    const s = e.site, n = s ? locaux.filter((c) => s[c] !== null).length : 0, v = pump.find((p) => p.etablissement_id === e.id), total = [...e.magasins.values()].reduce((t, m) => t + m.q, 0);
    return `<tr class="sa-etab" ${s ? `data-lien="article_site/${s.id}"` : ""}><td><b>${avecCodes(e.lib)}</b>${s && s.code_local ? ` <span class="discret">code ${esc(s.code_local)}</span>` : ""}${n ? ` <span class="badge petit">${pluriel(n, "réglage")} propre${n > 1 ? "s" : ""}</span>` : ""}${s && !s.actif ? ` <span class="badge petit gris">Inactif</span>` : ""}</td>
        <td class="num"><b>${total ? nombre(total) : ""}</b></td><td>${minigraphe({ article_id: a.id, etablissement_id: e.id }, `${a.designation} · ${decouper(e.lib)[1]}`, u)}</td><td colspan="3"></td><td></td><td class="num">${v ? `PUMP ${prixFin(v.pump)}` : ""}</td></tr>`
      + [...e.magasins.values()].sort((x, y) => x.lib.localeCompare(y.lib)).map((m) => {
        const t = m.seuil || {}, prochain = m.lots.filter((l) => l.peremption).sort((x, y) => x.peremption.localeCompare(y.peremption))[0], bas = t.actif && (t.point_commande ?? t.stock_mini) !== null && m.q <= Number(t.point_commande ?? t.stock_mini);
        return `<tr data-lien="${m.seuil ? `article_magasin/${t.id}` : `article_magasin/nouveau?article_id=${a.id}&magasin_id=${m.id}`}"><td class="sa-magasin">${avecCodes(m.lib)}${t.emplacement_principal_id ? ` <span class="discret">${avecCodes(decouper(t._l_emplacement_principal_id)[0] ? `${decouper(t._l_emplacement_principal_id)[0]} – ` : decouper(t._l_emplacement_principal_id)[1])}</span>` : ""}</td>
          <td class="num${bas ? " ac-bas" : ""}">${nombre(m.q)}</td><td>${minigraphe({ article_id: a.id, magasin_id: m.id }, `${a.designation} · ${decouper(m.lib)[1]}`, u)}</td><td class="num">${nombre(t.stock_mini)}</td><td class="num">${nombre(t.point_commande)}</td><td class="num">${nombre(t.stock_maxi)}</td>
          <td>${prochain ? `<span class="${classePeremption(prochain.peremption)}">${dateFr(prochain.peremption)}</span> <span class="discret">lot ${esc(prochain.lot || "?")}</span>` : ""}</td><td></td></tr>`;
      }).join("");
  }).join("");

  return section("s-references", "Références", refs.length, "reference", multi ? "les produits précis qui partagent son stock" : "une seule référence pour cet article", multi || !refs.some((r) => r.actif) ? [["reference", "Référence"]] : [],
      table(["Référence", "Laboratoire ou fabricant", "Codes", "#Prix", `#Stock (${esc(u)})`], lignesRefs, "Aucune référence : ajoutez le produit précis (CIP, LPP, GTIN, fabricant) pour le scanner et suivre ses lots.")
      + `<div id="equivalents-bdpm"></div>`)
    + section("s-achat", "Fournisseurs et prix", prix.length, "article_fournisseur", "chez qui l'acheter, à quel prix", [["article_fournisseur", "Fournisseur"]],
      table(["Fournisseur", "Référence vendue", "Conditionnement vendu", "#Prix HT", "#Soit", "Pour", "#"], lignesPrix, "Aucun fournisseur : l'article ne peut pas être commandé."))
    + section("s-conditionnements", "Conditionnements et codes-barres", conds.length + codes.length, "conditionnement", "comment il se compte et se scanne", [["conditionnement", "Conditionnement"], ["code_barre", "Code-barres"]],
      table(["Conditionnement", `#Contient (${esc(u)})`, "Codes-barres", "Utilisé pour", "Propre à"], lignesConds))
    + section("s-sites", "Établissements et magasins", etabs.size, "article_site", "qui l'utilise, où il est rangé, quand le commander", [["article_site", "Établissement"], ["article_magasin", "Seuil"]],
      table(["Établissement et magasin", `#Stock (${esc(u)})`, "Évolution", "#Mini", "#Commander à", "#Maxi", "Prochain à périmer", "#"], lignesSites, "Aucun établissement ne l'a référencé."));
}

function lierSectionsArticle(zone, a) {
  for (const tr of $$("tr[data-lien]", zone)) tr.addEventListener("click", (ev) => { if (!ev.target.closest("a")) location.hash = `#${tr.dataset.lien}`; });
  dessinerEquivalents(a);
  // Ajouter un morceau sans quitter l'article (une référence s'ouvre en page, pour chercher ses codes officiels).
  for (const b of $$("[data-ajouter]", zone)) {
    b.addEventListener("click", async () => {
      const nom = b.dataset.ajouter, initiales = { article_id: a.id };
      if (nom === "reference") { location.hash = `#reference/nouveau?article_id=${a.id}`; return; }
      if (nom === "article_fournisseur") initiales.rang = (await api(`/api/e/article_fournisseur?article_id=${a.id}&rang=1&actif=true`)).length ? 2 : 1;
      if (await creerALaVolee(nom, initiales) && etat.fiche === a) { await chargerLies(a); dessinerParcoursArticle(a); }
    });
  }
}

/** Produits que la BDPM dit équivalents aux références de l'article (même spécialité, même groupe générique, ou
 *  mêmes substances, dosages et forme), une ligne par spécialité, ses boîtes à ajouter d'un clic. */
async function dessinerEquivalents(a) {
  const zone = $("#equivalents-bdpm");
  if (!zone || !natureCorrespond(["@medicament"], a.nature)) return;
  const l = await api(`/api/officiel/equivalents?article_id=${a.id}&limite=200`).catch(() => []);
  if (!zone.isConnected || etat.fiche !== a) return;
  const ici = l.filter((x) => x.reference && x.reference.ici);
  const autres = l.filter((x) => !(x.reference && x.reference.ici));
  if (!autres.length) { zone.innerHTML = ici.length ? `<p class="discret eq-vide">La BDPM ne connaît pas d'autre présentation équivalente.</p>` : ""; return; }
  const parSpe = new Map();
  for (const x of autres) { if (!parSpe.has(x.cis)) parSpe.set(x.cis, []); parSpe.get(x.cis).push(x); }
  const niveaux = { specialite: "même spécialité", groupe: "même groupe générique", composition: "même composition et forme" };
  const ligne = (boites) => {
    const x = boites[0], commerce = boites.some((b) => b.commercialise);
    return `<tr class="${commerce ? "" : "inactif"}"><td><b>${esc(x.specialite || "")}</b>${x.princeps ? ` <span class="badge petit">princeps</span>` : ""}
        <br><span class="discret">${esc(x.titulaire || "")}${commerce ? "" : " · arrêt de commercialisation"}</span></td>
      <td><span class="badge petit${x.niveau === "composition" ? " gris" : ""}">${niveaux[x.niveau] || ""}</span></td>
      <td>${boites.map((b) => {
        const lib = b.unite ? `${nf.format(Number(b.quantite))} ${b.quantite > 1 ? pluriel_(b.unite) : b.unite}` : "présentation";
        if (b.reference) return `<span class="eq-boite deja" title="Déjà la référence ${esc(b.reference.code)}">${esc(lib)} · déjà sous ${codeHtml(b.reference.article)}</span>`;
        return `<button type="button" class="petit eq-boite${b.meme_unite ? "" : " attention"}" data-cip="${esc(b.cip13)}"
          title="CIP ${esc(b.cip13)} · ${esc(b.presentation || "")}${b.meme_unite ? "" : ` · se compte en ${esc(b.unite)}, pas en ${esc(a.unite_stock)}`}">＋ ${esc(lib)}</button>`;
      }).join(" ")}</td></tr>`;
  };
  const toutes = [...parSpe.values()], visibles = toutes.filter((b) => b.some((x) => x.commercialise));
  const dessiner = (liste) => liste.map(ligne).join("");
  zone.innerHTML = `<div class="eq-tete"><strong>Équivalents dans la BDPM</strong> <span class="discret">${pluriel(toutes.length, "spécialité")} · un clic ajoute la boîte comme référence de cet article</span>
      ${toutes.length > visibles.length ? `<button type="button" class="discret petit" id="eq-tout">Montrer aussi les ${toutes.length - visibles.length} arrêtées</button>` : ""}</div>
    <div class="tableau"><table class="sa-table eq-table"><tbody>${dessiner(visibles.length ? visibles : toutes)}</tbody></table></div>`;
  const lier = () => {
    for (const b of $$("button[data-cip]", zone)) b.addEventListener("click", async () => {
      try {
        const r = await apiConfirme("/api/e/reference", "POST", { article_id: a.id, cip13: b.dataset.cip });
        if (!r) return;
        message(`Référence ${r.code} ajoutée.`, "ok");
        if (etat.fiche === a) await chargerLies(a);
      } catch (err) { message(err.message, "erreur"); }
    });
  };
  lier();
  $("#eq-tout", zone)?.addEventListener("click", (ev) => { $("tbody", zone).innerHTML = dessiner(toutes); ev.target.remove(); lier(); });
}

/** Pluriel d'une unité officielle (« comprimé » → « comprimés »). */
const pluriel_ = (u) => (/[sxz]$/.test(u) ? u : `${u}s`);
