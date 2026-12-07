// Back-office : tout ce qui se règle globalement. Types de produits (une colonne par type, une ligne
// par réglage, modifiable sur place), paramètres généraux, et accès aux autres réglages.
"use strict";

/** Ce que veut dire un groupe « @… » dans la condition d'affichage d'un champ d'article. */
function natureCorrespond(valeurs, code) {
  if (!valeurs.some((v) => v.startsWith("@"))) return valeurs.includes(code);
  const n = (etat.natures || []).find((x) => x.code === code);
  if (!n) return false;
  return valeurs.some((v) => (v === "@medicament" && n.champs_medicament) || (v === "@dm" && n.champs_dm)
    || (v === "@pharmacie" && n.circuit === "pharmacie") || v === code);
}

/** Rôle de magasin (réglé au back-office) d'après son code ; undefined si aucun. */
const roleMagasin = (code) => (code ? (etat.roles || []).find((r) => r.code === code) : undefined);

/** Fiche magasin : la liste des rôles ne propose que ceux qui conviennent au type choisi (et actifs),
 *  en gardant le rôle déjà porté. */
function filtrerRoles(form) {
  const type = form.elements.type, role = form.elements.role;
  if (!type || !role || role.tagName !== "SELECT") return;
  const champ = { pui: "pour_pui", service: "pour_service", economat: "pour_economat" }[type.value];
  for (const o of role.options) {
    if (!o.value) continue;
    const r = roleMagasin(o.value);
    o.hidden = o.disabled = !(r && (!champ || r[champ]) && (r.actif || o.defaultSelected));
  }
  if (role.selectedOptions[0]?.disabled) role.value = "";
}

const parametre = (cle, defaut = "") => ((etat.parametres || {})[cle] ?? defaut);

// ------------------------------------------------------------------ Date de référence des péremptions

/** Date du jour, sur ce poste (pas en UTC). */
function aujourdhuiIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const dateReference = () => etat.dateRef || aujourdhuiIso();
const moisAlerte = () => Number(parametre("alerte_peremption_mois", 3)) || 0;

/** Premier jour après le délai d'alerte : un lot qui périme avant est « bientôt périmé ». */
function limitePeremption() {
  const [a, m, j] = dateReference().split("-").map(Number);
  const l = new Date(a, m - 1 + moisAlerte(), j + 1);
  return `${l.getFullYear()}-${String(l.getMonth() + 1).padStart(2, "0")}-${String(l.getDate()).padStart(2, "0")}`;
}

/** Péremption vue à la date de référence : « perime », « proche » (dans le délai d'alerte) ou « ». */
function etatPeremption(date) {
  if (!date) return "";
  if (date < dateReference()) return "perime";
  return date < limitePeremption() ? "proche" : "";
}
const classePeremption = (date) => (etatPeremption(date) ? `per-${etatPeremption(date)}` : "");

/** Date à laquelle les péremptions sont jugées : aujourd'hui, sauf choix d'un autre jour dans la vue du stock ou la liste
 *  des lots (champ « Périmé au »). Une autre date reste signalée dans la barre du haut, d'où l'on revient à aujourd'hui. */
const champDateReference = () => `<label class="filtre date-ref${dateReference() !== aujourdhuiIso() ? " autre-jour" : ""}"
  title="Date à laquelle les péremptions sont jugées : périmé en rouge, bientôt périmé en orange"><span>Périmé au</span>
  <input type="date" class="date-ref-champ" value="${dateReference()}"></label>`;

function changerDateReference(date) {
  etat.dateRef = date && date !== aujourdhuiIso() ? date : null;
  const badge = $("#date-ref-badge");
  badge.hidden = !etat.dateRef;
  badge.innerHTML = etat.dateRef ? `Péremptions jugées au <b>${dateFr(etat.dateRef)}</b> <span aria-hidden="true">✕</span>` : "";
  // Une fiche en cours de saisie n'est pas redessinée (rien ne se perd).
  if (!etat.modifie) router();
}

function activerDateReference() {
  $("#date-ref-badge").addEventListener("click", () => changerDateReference(null));
  document.addEventListener("change", (ev) => { if (ev.target.matches(".date-ref-champ")) changerDateReference(ev.target.value); });
}

/** Recharge le schéma (types de produits, paramètres) après un réglage. */
async function rechargerSchema() {
  const s = await api("/api/schema");
  for (const e of s.entites) etat.entites[e.nom] = e;
  etat.natures = s.natures;
  etat.roles = s.roles_magasin;
  etat.parametres = s.parametres;
  const nom = $(".barre .sous-titre");
  if (nom) nom.textContent = parametre("nom_installation", "pharmacie et économat");
}

/** Nouvel article : le type choisi propose sa traçabilité, sa conservation, son unité et son compte. */
function valeursDuType(form) {
  const n = (etat.natures || []).find((x) => x.code === form.elements.nature.value);
  if (!n) return;
  for (const col of ["lot_entree", "lot_sortie", "serie_entree", "serie_sortie", "peremption_entree", "peremption_sortie",
    "conservation", "unite_stock", "compte_comptable"]) {
    const el = form.elements[col];
    if (el && n[col] !== null && n[col] !== undefined) el.value = n[col];
  }
}

// ------------------------------------------------------------------ Page

const REGLAGES_TYPE = [
  ["Circuit et champs", ["circuit", "champs_medicament", "champs_dm", "tracabilite_minimale", "sortie_nominative"]],
  ["Traçabilité proposée aux nouveaux articles", ["lot_entree", "lot_sortie", "serie_entree", "serie_sortie", "peremption_entree", "peremption_sortie"]],
  ["Valeurs proposées aux nouveaux articles", ["conservation", "unite_stock", "compte_comptable"]],
  ["Affichage", ["sigle", "couleur", "ordre", "actif"]],
];

async function pageParametres() {
  await rechargerSchema();
  const [params, comptes, puis, compteurs, refs, familles, sources, magasins, partages] = await Promise.all([
    api("/api/parametres"),
    api("/api/e/article?limit=5000").then((l) => l.reduce((m, a) => m.set(a.nature, (m.get(a.nature) || 0) + 1), new Map())),
    api("/api/e/pui?limit=500"), api("/api/e/compteur?limit=500"), api("/api/e/referentiel?limit=500"),
    api("/api/e/famille?limit=2000"), api("/api/e/source_externe?limit=500"), api("/api/e/magasin?limit=2000"),
    api("/api/e/magasin_partage?limit=500")]);
  const natures = etat.natures;
  const roles = etat.roles || [];
  const parRole = magasins.reduce((m, x) => m.set(x.role, (m.get(x.role) || 0) + 1), new Map());
  const champRole = (col) => etat.entites.role_magasin.champs.find((c) => c.col === col);
  const COLS_ROLE = ["pour_pui", "pour_service", "pour_economat", "refrigere", "securise_stupefiants", "nature", "ordre", "actif"];
  const TITRES_ROLE = { pour_pui: "PUI", pour_service: "Service", pour_economat: "Économat", securise_stupefiants: "Sécurisé stupéfiants", nature: "Type rangé en priorité", ordre: "Ordre" };
  const celluleRole = (r, col) => {
    const attr = `data-role="${r.id}" data-col="${col}"`;
    if (champRole(col).genre === "booleen") return `<label class="interrupteur"><input type="checkbox" ${attr} ${r[col] ? "checked" : ""}><span>${r[col] ? "Oui" : "Non"}</span></label>`;
    if (col === "nature") return `<select ${attr}><option value="">—</option>${natures.map((n) => `<option value="${esc(n.code)}" ${r.nature === n.code ? "selected" : ""}>${esc(n.libelle)}</option>`).join("")}</select>`;
    return `<input ${attr} type="number" class="court" value="${esc(r[col] ?? "")}">`;
  };
  const champ = (col) => etat.entites.nature.champs.find((c) => c.col === col);
  const cellule = (n, col) => {
    const c = champ(col);
    const attr = `data-nature="${n.id}" data-col="${col}"`;
    if (c.genre === "booleen") return `<label class="interrupteur"><input type="checkbox" ${attr} ${n[col] ? "checked" : ""}><span>${n[col] ? "Oui" : "Non"}</span></label>`;
    if (col === "couleur") return `<select ${attr} class="choix-couleur${n.couleur ? ` type-${n.couleur}` : ""}"><option value="">Gris neutre</option>${c.extra.map(([k, l]) => `<option value="${k}" ${n[col] === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
    if (c.genre === "choix") return `<select ${attr}>${c.extra.map(([k, l]) => `<option value="${k}" ${n[col] === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
    return `<input ${attr} type="${c.genre === "entier" ? "number" : "text"}" value="${esc(n[col] ?? "")}">`;
  };
  const groupesParam = [...params.reduce((m, p) => m.set(p.groupe, [...(m.get(p.groupe) || []), p]), new Map())];
  const champParam = (p) => {
    const attr = `data-param="${p.cle}"`;
    const entree = p.genre === "booleen"
      ? `<label class="interrupteur"><input type="checkbox" ${attr} ${p.valeur === "oui" ? "checked" : ""}><span>${p.valeur === "oui" ? "Oui" : "Non"}</span></label>`
      : p.genre === "choix" ? `<select ${attr}>${(p.choix || []).map((k) => `<option ${p.valeur === k ? "selected" : ""}>${esc(k)}</option>`).join("")}</select>`
        : `<input ${attr} type="${p.genre === "entier" ? "number" : "text"}" min="0" value="${esc(p.valeur)}">`;
    return `<div class="champ"><label>${esc(p.libelle)}</label>${entree}${p.aide ? `<div class="aide-champ">${esc(p.aide)}</div>` : ""}</div>`;
  };
  const carte = (lien, titre, chiffre, texte) => `<a class="bo-carte" href="${lien}"><strong>${titre}</strong><span class="bo-chiffre">${chiffre}</span><span>${texte}</span></a>`;
  const souples = puis.filter((p) => p.controle_stupefiants === "souple").length;

  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Back-office</h1><span class="compte">Tout ce qui se règle pour l'ensemble de l'installation</span></div>
    <h2 class="sous-titre-page">Types de produits <span class="compte">${natures.length}</span>
      <a class="bouton petit" href="#nature/nouveau">Nouveau type</a></h2>
    <p class="texte-aide">Chaque type définit le circuit de réception, les champs proposés sur la fiche article, les règles imposées à
      ses articles, et les valeurs proposées à la création d'un article. Une modification qui rendrait des articles non conformes est refusée.</p>
    <div class="tableau"><table class="bo-types"><thead><tr><th>Réglage</th>
      ${natures.map((n) => `<th><a href="#nature/${n.id}">${esc(n.libelle)}</a><span class="th-sous">${comptes.get(n.code) || 0} article${(comptes.get(n.code) || 0) > 1 ? "s" : ""}</span></th>`).join("")}</tr></thead>
      <tbody>${REGLAGES_TYPE.map(([titre, cols]) => `<tr class="bo-groupe"><td colspan="${natures.length + 1}">${esc(titre)}</td></tr>`
        + cols.map((col) => `<tr><th title="${esc(champ(col).aide || "")}">${esc(champ(col).libelle)}</th>${natures.map((n) => `<td>${cellule(n, col)}</td>`).join("")}</tr>`).join("")).join("")}
      </tbody></table></div>
    <p id="bo-message" class="bo-message"></p>

    <h2 class="sous-titre-page">Rôles des magasins <span class="compte">${roles.length}</span>
      <a class="bouton petit" href="#role_magasin/nouveau">Nouveau rôle</a></h2>
    <p class="texte-aide">Le rôle d'un magasin est facultatif. Il dit à quels types de magasin il s'applique, et porte les comportements :
      frigo (proposé aux articles réfrigérés, alertes de conservation), sécurisé d'office pour les stupéfiants, type de produit rangé en priorité à la réception.</p>
    <div class="tableau"><table class="bo-roles"><thead><tr><th>Rôle</th>
      ${COLS_ROLE.map((col) => `<th title="${esc(champRole(col).aide || "")}">${esc(TITRES_ROLE[col] || champRole(col).libelle)}</th>`).join("")}
      <th class="num">Magasins</th></tr></thead>
      <tbody>${roles.map((r) => `<tr${r.actif ? "" : ` class="inactif"`}><th><a href="#role_magasin/${r.id}">${esc(r.libelle)}</a><span class="th-sous">${esc(r.code)}</span></th>
        ${COLS_ROLE.map((col) => `<td>${celluleRole(r, col)}</td>`).join("")}
        <td class="num">${parRole.get(r.code) || 0}</td></tr>`).join("")}
        ${parRole.get(null) ? `<tr><th><span class="discret">Sans rôle</span></th><td colspan="${COLS_ROLE.length}"></td><td class="num">${parRole.get(null)}</td></tr>` : ""}
      </tbody></table></div>
    <p id="bo-message-roles" class="bo-message"></p>

    <h2 class="sous-titre-page">Paramètres généraux</h2>
    <div class="bo-params">${groupesParam.map(([g, ps]) => `<section class="panneau-admin"><h3>${esc(g)}</h3>${ps.map(champParam).join("")}</section>`).join("")}</div>

    <h2 class="sous-titre-page">Autres réglages</h2>
    <div class="bo-cartes">
      ${carte("#compteur", "Compteurs de codes", compteurs.length, "Préfixe et numérotation des codes de chaque fichier")}
      ${carte("#admin_pui", "PUI et stupéfiants", puis.length, `${souples} en contrôle souple ; magasins sécurisés, écarts à régulariser`)}
      ${carte("#referentiel", "Référentiels articles", refs.length, "Catalogues et établissements qui les utilisent")}
      ${carte("#famille", "Familles", familles.length, "Classement et comptes comptables")}
      ${carte("#forme_conditionnement", "Formes de conditionnement", "", "Boîte, carton, sachet… qui composent le libellé des conditionnements")}
      ${carte("#conditionnement", "Conditionnements", "", "Boîte de 14, carton de 10 boîtes… communs à tous les articles ; se créent aussi en tapant leur description")}
      ${carte("#source_externe", "Sources externes", sources.length, "Centrales et référentiels officiels importés")}
      ${carte("#magasin", "Magasins en réception directe", magasins.filter((m) => m.reception_directe && m.magasin_source_id).length, "Approvisionnement hybride (case sur la fiche du magasin)")}
      ${carte("#magasin_partage", "Magasins partagés", partages.length, "Stock d'un autre établissement gardé dans un magasin")}
      ${carte("#import", "Import de catalogues", "", "Charger le fichier d'une centrale")}
      ${carte("#codes", "Vue unifiée des codes", "", "Un même GTIN, CIP ou UCD dans plusieurs référentiels")}
      ${carte("#societes", "Sociétés des référentiels", "", "Titulaires d'AMM et fabricants LPP à reprendre comme fournisseurs")}
    </div>
    <h2 class="sous-titre-page">Référentiels officiels</h2>
    <div id="bo-officiel"></div>
    <details class="bo-fixe"><summary>Ce qui n'est pas paramétrable, et pourquoi</summary>
      <p>Ces listes portent des règles de la base ; les changer demanderait de changer les règles :</p>
      <ul><li><b>Types de magasins</b> (PUI, armoire de service, économat) : circuit de réception et d'approvisionnement, PUI responsable.</li>
        <li><b>Types de mouvements</b> (réception, transfert, sortie…) : chacun a ses champs obligatoires et son effet sur le stock et le PUMP.</li>
        <li><b>Classements</b> (listes I et II, stupéfiants, assimilés) : réglementaires, ils déclenchent coffre, sortie nominative et registre.</li>
        <li><b>Niveaux de traçabilité</b> (obligatoire, facultatif, sans objet).</li></ul></details>`;

  const officiels = await api("/api/officiel");
  $("#bo-officiel").innerHTML = officiels.length ? `<div class="tableau"><table><thead><tr><th>Référentiel</th><th class="num">Lignes</th><th>Fichiers (version)</th><th>Importé le</th></tr></thead><tbody>
    ${officiels.map((o) => `<tr><td>${esc(o.libelle)}</td><td class="num">${nf.format(o.lignes)}</td><td>${esc(o.version || "")}</td>
      <td class="court">${esc(new Date(o.importe_le).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }))}</td></tr>`).join("")}</tbody></table></div>
    <p class="texte-aide">Mise à jour : télécharger les nouvelles versions (BDPM de l'ANSM, nomenclatures UCD et LPP de l'Assurance Maladie, listes en sus et
      référentiels UCD/CIP de l'ATIH, Open Medic pour l'ATC) dans un dossier, puis <code>python -I outils/import_officiel.py DOSSIER</code>.</p>`
    : `<p class="vide">Aucun référentiel officiel importé : <code>python -I outils/import_officiel.py DOSSIER</code>.</p>`;
  const message = (texte, genre) => { $("#bo-message").innerHTML = texte ? `<span class="message ${genre}">${esc(texte)}</span>` : ""; };
  const majInterrupteur = (el) => { if (el.type === "checkbox") el.nextElementSibling.textContent = el.checked ? "Oui" : "Non"; };
  for (const el of $$("[data-nature]")) {
    el.addEventListener("change", async () => {
      const n = natures.find((x) => String(x.id) === el.dataset.nature);
      const v = el.type === "checkbox" ? el.checked : el.type === "number" ? Number(el.value) : el.dataset.col === "couleur" ? el.value || null : el.value;
      if (el.dataset.col === "couleur") el.className = `choix-couleur${v ? ` type-${v}` : ""}`;
      try {
        await api(`/api/e/nature/${n.id}`, { method: "PUT", body: JSON.stringify({ [el.dataset.col]: v }) });
        n[el.dataset.col] = v;
        majInterrupteur(el);
        message(`${n.libelle} : « ${champ(el.dataset.col).libelle} » enregistré.`, "ok");
        await rechargerSchema();
      } catch (err) {
        if (el.type === "checkbox") el.checked = !el.checked; else el.value = n[el.dataset.col] ?? "";
        message(`${n.libelle} : ${err.message}`, "erreur");
      }
    });
  }
  const messageRoles = (texte, genre) => { $("#bo-message-roles").innerHTML = texte ? `<span class="message ${genre}">${esc(texte)}</span>` : ""; };
  for (const el of $$("[data-role]")) {
    el.addEventListener("change", async () => {
      const r = roles.find((x) => String(x.id) === el.dataset.role);
      const col = el.dataset.col;
      const v = el.type === "checkbox" ? el.checked : el.type === "number" ? Number(el.value) : (el.value || null);
      try {
        await api(`/api/e/role_magasin/${r.id}`, { method: "PUT", body: JSON.stringify({ [col]: v }) });
        r[col] = v;
        majInterrupteur(el);
        if (col === "actif") el.closest("tr").classList.toggle("inactif", !v);
        messageRoles(`${r.libelle} : « ${champRole(col).libelle} » enregistré.`, "ok");
        await rechargerSchema();
      } catch (err) {
        if (el.type === "checkbox") el.checked = !el.checked; else el.value = r[col] ?? "";
        messageRoles(`${r.libelle} : ${err.message}`, "erreur");
      }
    });
  }
  for (const el of $$("[data-param]")) {
    el.addEventListener("change", async () => {
      const v = el.type === "checkbox" ? el.checked : el.value;
      try {
        await api("/api/parametres", { method: "PUT", body: JSON.stringify({ [el.dataset.param]: v }) });
        majInterrupteur(el);
        message("Paramètre enregistré.", "ok");
        await rechargerSchema();
      } catch (err) {
        message(err.message, "erreur");
      }
    });
  }
}
