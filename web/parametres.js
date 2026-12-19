// Réglages : ce qui découle des types de produits, des rôles des magasins et des paramètres généraux, et la page
// des paramètres généraux. Types, rôles, formes et compteurs se règlent chacun sur sa fiche (menu « Réglages »).
"use strict";

/** Ce que veut dire un groupe « @… » dans la condition d'affichage d'un champ d'article. */
function natureCorrespond(valeurs, code) {
  if (!valeurs.some((v) => v.startsWith("@"))) return valeurs.includes(code);
  const n = (etat.natures || []).find((x) => x.code === code);
  if (!n) return false;
  return valeurs.some((v) => (v === "@medicament" && n.champs_medicament) || (v === "@dm" && n.champs_dm)
    || (v === "@pharmacie" && n.circuit === "pharmacie") || (v === "@economat" && n.circuit === "economat") || v === code);
}

/** Rôle de magasin (menu « Réglages ») d'après son code ; undefined si aucun. */
const roleMagasin = (code) => (code ? (etat.roles || []).find((r) => r.code === code) : undefined);

/** Type d'emplacement spécial (frigo, coffre…) d'après son code ; undefined pour un emplacement ordinaire. */
const typeEmplacement = (code) => (code ? (etat.typesEmplacement || []).find((r) => r.code === code) : undefined);

/** Emplacement spécial qui convient à un article parmi ceux donnés : coffre pour un stupéfiant, réserve de son type de
 *  produit (réserve des DMI), frigo ou congélateur selon sa conservation. undefined : aucun. */
function emplacementDedie(a, emplacements) {
  const stup = ["stupefiant", "assimile_stupefiant"].includes(a.liste);
  const note = (x) => {
    const t = typeEmplacement(x.type);
    if (!t || x.actif === false) return 0;
    if (stup || t.securise_stupefiants) return stup && t.securise_stupefiants ? 3 : 0;
    return a.nature && t.nature === a.nature ? 2 : a.conservation && t.conservation === a.conservation ? 1 : 0;
  };
  return emplacements.filter(note).sort((x, y) => note(y) - note(x) || x.id - y.id)[0];
}

/** Fiche magasin : le type suit le rôle choisi (il décide des champs montrés). Un magasin de service est toujours approvisionné par
 *  un autre ; si son rôle le permet (arsenal), il reçoit aussi des fournisseurs, d'office. Seuls les rôles actifs se proposent, en gardant celui déjà porté. */
function typeDuRole(form) {
  const role = form.elements.role;
  if (!role) return;
  if (role.tagName === "SELECT") {
    for (const o of role.options) {
      if (!o.value) continue;
      const r = roleMagasin(o.value);
      o.hidden = o.disabled = !(r && (r.actif || o.defaultSelected));
    }
  }
  const { type = "", recoit_fournisseurs: permis } = roleMagasin(role.value) || {};
  const service = type === "service", change = form.dataset.role !== undefined && form.dataset.role !== role.value;
  Object.assign(form.dataset, { type, role: role.value, recoit: type && (!service || permis) ? "oui" : "", commande: service && permis ? "oui" : "" });
  // Le type se lit dès le choix du rôle ; les emplacements spéciaux n'existent qu'une fois le magasin créé.
  const champType = form.querySelector('.champ[data-col="type"] input');
  const choixType = (etat.entites.magasin.champs.find((c) => c.col === "type") || {}).extra || [];
  if (champType && type) champType.value = (choixType.find(([k]) => k === type) || [type, type])[1];
  const speciaux = form.querySelector('.champ[data-col="speciaux"]');
  if (speciaux && !(etat.fiche && etat.fiche.id)) speciaux.hidden = true;
  const appro = form.elements.approvisionnement;
  if (!type || !appro) return;
  if (appro.tagName === "SELECT") for (const o of appro.options) if (o.value === "fournisseurs") o.hidden = o.disabled = service;
  if (service && !permis) appro.value = "magasin";
  else if (service && (change || !["magasin", "les_deux"].includes(appro.value))) appro.value = "les_deux";
  else if (!appro.value) appro.value = "fournisseurs";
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
  etat.typesEmplacement = s.types_emplacement;
  etat.statuts = s.statuts_article;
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

// ------------------------------------------------------------------ Page des paramètres généraux
// Le reste se règle fiche par fiche, depuis le menu « Réglages » (types de produits, rôles des magasins, formes de
// conditionnement, compteurs) ou « Référentiels » (familles, centrales, carte des référentiels…).

async function pageParametres() {
  await rechargerSchema();
  const params = await api("/api/parametres");
  const groupes = [...params.reduce((m, p) => m.set(p.groupe, [...(m.get(p.groupe) || []), p]), new Map())];
  const champParam = (p) => {
    const attr = `data-param="${p.cle}"`;
    const entree = p.genre === "booleen"
      ? `<label class="interrupteur"><input type="checkbox" ${attr} ${p.valeur === "oui" ? "checked" : ""}><span>${p.valeur === "oui" ? "Oui" : "Non"}</span></label>`
      : p.genre === "choix" ? `<select ${attr}>${(p.choix || []).map((k) => `<option ${p.valeur === k ? "selected" : ""}>${esc(k)}</option>`).join("")}</select>`
        : `<input ${attr} type="${p.genre === "entier" ? "number" : "text"}" min="0" value="${esc(p.valeur)}">`;
    return `<div class="champ"><label>${esc(p.libelle)}</label>${entree}${p.aide ? `<div class="aide-champ">${esc(p.aide)}</div>` : ""}</div>`;
  };
  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Paramètres généraux</h1><span class="compte">Valables pour toute l'installation, enregistrés dès qu'on les change</span></div>
    <p id="bo-message" class="bo-message"></p>
    <div class="bo-params">${groupes.map(([g, ps]) => `<section class="panneau-admin"><h3>${esc(g)}</h3>${ps.map(champParam).join("")}</section>`).join("")}</div>
    <details class="bo-fixe"><summary>Ce qui n'est pas paramétrable, et pourquoi</summary>
      <p>Ces listes portent des règles de la base ; les changer demanderait de changer les règles :</p>
      <ul><li><b>Types de magasins</b> (PUI, armoire de service, économat) : circuit de réception et d'approvisionnement, PUI responsable.</li>
        <li><b>Types de mouvements</b> (réception, transfert, sortie…) : chacun a ses champs obligatoires et son effet sur le stock et le PUMP.</li>
        <li><b>Classements</b> (listes I et II, stupéfiants, assimilés) : réglementaires, ils déclenchent coffre, sortie nominative et registre.</li>
        <li><b>Niveaux de traçabilité</b> (obligatoire, facultatif, sans objet).</li></ul></details>`;
  const message = (texte, genre) => { $("#bo-message").innerHTML = texte ? `<span class="message ${genre}">${esc(texte)}</span>` : ""; };
  for (const el of $$("[data-param]")) {
    el.addEventListener("change", async () => {
      const v = el.type === "checkbox" ? el.checked : el.value;
      try {
        await api("/api/parametres", { method: "PUT", body: JSON.stringify({ [el.dataset.param]: v }) });
        if (el.type === "checkbox") el.nextElementSibling.textContent = el.checked ? "Oui" : "Non";
        message(`« ${el.closest(".champ").querySelector("label").textContent} » enregistré.`, "ok");
        await rechargerSchema();
      } catch (err) {
        message(err.message, "erreur");
      }
    });
  }
}
