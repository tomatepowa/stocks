// Comptes et profils (#comptes) : qui peut se connecter, ce que chacun peut faire, et les programmes qui s'identifient par un jeton.
"use strict";

/** « 18/12/2026 14:05 ». */
const dateHeureFr = (v) => new Date(v).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });

const ORIGINES = { local: "Mot de passe tenu ici", oidc: "Annuaire, par sa page de connexion (OIDC)", ldap: "Annuaire, même mot de passe que le poste (LDAP)" };

/** « Préparateur · PUI001 – PUI Clinique des Pins » ; rien de plus si le profil est donné partout. */
const attributionTexte = (a, profil) => `${esc(profil.get(a.profil_id)?.libelle)}${a.perimetre === "partout" ? "" : ` <span class="cp-lieu">· ${a.lieu ? avecCodes(a.lieu) : "lieu effacé"}</span>`}`;

const GENRES_PROGRAMME = { collecteur: "Collecteur des référentiels", dossier_patient: "Dossier patient, par HTTP" };

async function pageComptes() {
  const gereComptes = peut("ComptesGerer"), gereProfils = peut("ProfilsGerer");
  const vide = () => Promise.resolve([]);
  const [profils, domaines, comptes, programmes, historique] = await Promise.all([api("/api/profils"), api("/api/droits"),
    gereComptes ? api("/api/comptes") : vide(), gereComptes ? api("/api/programmes") : vide(), gereComptes ? api("/api/comptes/historique") : vide()]);
  const profil = new Map(profils.map((p) => [p.id, p]));
  const libelles = new Map(domaines.flatMap((x) => x.droits.map((y) => [y.droit, y.libelle])));
  const etatCompte = (c) => (c.utilisable ? (c.mot_de_passe_provisoire ? `<span class="badge petit attention">mot de passe provisoire</span>` : c.origine === "local" ? "Actif" : `Actif <span class="badge petit">annuaire</span>`)
    : `<span class="badge petit gris">${c.actif ? "date de fin passée" : "désactivé"}</span>`);

  $("#page").innerHTML = `
    <div class="tete-liste"><h1>Comptes et profils</h1><span class="compte">Un changement vaut aussitôt, même pour quelqu'un de déjà connecté</span></div>
    ${gereComptes ? `<section class="panneau-admin cp-bloc"><div class="cp-tete"><h3>Comptes</h3><button type="button" class="principal" id="cp-compte">Nouveau compte</button></div>
      <div class="tableau"><table class="cp-comptes"><thead><tr><th>Identifiant</th><th>Nom</th><th>Prénom</th><th>Profils</th><th>Fin</th><th>État</th><th data-fixe></th></tr></thead>
      <tbody>${comptes.map((c) => `<tr class="${c.utilisable ? "" : "inactif"}"><td>${codeHtml(c.identifiant)}</td><td>${esc(c.nom)}</td><td>${esc(c.prenom || "")}</td>
        <td>${c.attributions.map((a) => attributionTexte(a, profil)).join("<br>") || `<span class="badge petit alerte">aucun : ne peut rien faire</span>`}</td>
        <td data-v="${c.fin_le || ""}">${c.fin_le ? dateFr(c.fin_le) : ""}</td><td>${etatCompte(c)}</td>
        <td><button type="button" class="petit" data-compte="${c.id}">Modifier</button></td></tr>`).join("")}</tbody></table></div></section>` : ""}
    <section class="panneau-admin cp-bloc"><div class="cp-tete"><h3>Profils</h3>${gereProfils ? `<button type="button" id="cp-profil">Nouveau profil</button>` : ""}</div>
      <div class="tableau"><table class="cp-profils"><thead><tr><th>Profil</th><th>Description</th><th class="num">Droits</th><th class="num">Comptes</th><th data-fixe></th></tr></thead>
      <tbody>${profils.map((p) => `<tr><td><b>${esc(p.libelle)}</b></td><td>${esc(p.description || "")}</td><td class="num">${p.tous_droits ? "tous" : p.droits.length}</td><td class="num">${p.comptes}</td>
        <td><button type="button" class="petit" data-profil="${p.id}">${p.tous_droits || !gereProfils ? "Voir" : "Modifier"}</button></td></tr>`).join("")}</tbody></table></div></section>
    ${gereComptes ? `<section class="panneau-admin cp-bloc"><div class="cp-tete"><h3>Programmes</h3><button type="button" id="cp-programme">Nouveau programme</button></div>
      <p class="aide-champ">Un programme s'identifie par un jeton et n'a que le droit de son travail. Le jeton de l'API FHIR se règle sur la fiche de sa connexion.</p>
      ${programmes.length ? `<div class="tableau"><table class="cp-programmes"><thead><tr><th>Programme</th><th>Travail</th><th>Jeton créé</th><th>Vu</th><th>État</th><th data-fixe></th></tr></thead>
      <tbody>${programmes.map((p) => `<tr class="${p.actif ? "" : "inactif"}"><td>${esc(p.libelle)}</td><td>${esc(GENRES_PROGRAMME[p.genre])}</td>
        <td data-v="${p.jeton_cree_le || ""}">${p.jeton_cree_le ? dateHeureFr(p.jeton_cree_le) : ""}</td><td data-v="${p.vu_le || ""}">${p.vu_le ? dateHeureFr(p.vu_le) : "jamais"}</td>
        <td>${p.actif ? "Actif" : `<span class="badge petit gris">désactivé</span>`}</td>
        <td><button type="button" class="petit" data-jeton="${p.id}">Nouveau jeton</button> <button type="button" class="petit" data-activer="${p.id}">${p.actif ? "Désactiver" : "Activer"}</button></td></tr>`).join("")}</tbody></table></div>` : ""}</section>
    <details class="bo-fixe cp-historique"><summary>Derniers changements</summary><div class="tableau"><table><thead><tr><th>Le</th><th>Par</th><th>Sur</th><th>Changement</th></tr></thead>
      <tbody>${historique.map((h) => `<tr><td data-v="${h.le}">${dateHeureFr(h.le)}</td><td>${esc(h.utilisateur)}</td><td>${esc(objetHistorique(h))}</td><td>${esc(changementHistorique(h, libelles))}</td></tr>`).join("")}</tbody></table></div></details>` : ""}`;

  for (const t of $$("#page table")) activerTableau(t);
  const cliquer = (sel, faire) => { for (const b of $$(sel)) b.addEventListener("click", () => faire(b)); };
  cliquer("#cp-compte", () => saisirCompte(null, profils, domaines));
  cliquer("[data-compte]", (b) => saisirCompte(comptes.find((c) => c.id === Number(b.dataset.compte)), profils, domaines));
  cliquer("#cp-profil", () => saisirProfil(null, domaines));
  cliquer("[data-profil]", (b) => saisirProfil(profil.get(Number(b.dataset.profil)), domaines, !gereProfils));
  cliquer("#cp-programme", saisirProgramme);
  cliquer("[data-jeton]", async (b) => {
    const p = programmes.find((x) => x.id === Number(b.dataset.jeton));
    if (!(await demander(`Remplacer le jeton de « ${p.libelle} » ?\nL'ancien cesse aussitôt d'être accepté : le programme s'arrête jusqu'à ce qu'il reçoive le nouveau.`, "Remplacer"))) return;
    await agirCompte(async () => montrerUneFois("Nouveau jeton", p.libelle, (await api(`/api/programmes/${p.id}/jeton`, { method: "POST" })).jeton));
  });
  cliquer("[data-activer]", (b) => {
    const p = programmes.find((x) => x.id === Number(b.dataset.activer));
    agirCompte(() => api(`/api/programmes/${p.id}`, { method: "PUT", body: JSON.stringify({ actif: !p.actif }) }));
  });
}

const objetHistorique = (h) => (h.fichier === "profil_droit" ? `Profil ${h.profil || ""}` : h.fichier === "profil" ? `Profil ${h.objet}` : h.objet || "");

function changementHistorique(h, libelles) {
  const d = h.apres || h.avant || {}, retire = h.operation === "suppression";
  if (h.fichier === "compte_profil") return `${retire ? "profil retiré" : "profil donné"} : ${h.profil}${d.perimetre === "partout" ? "" : ` (${PERIMETRES[d.perimetre] || d.perimetre} n° ${d.perimetre_id})`}`;
  if (h.fichier === "profil_droit") return `${retire ? "droit retiré" : "droit ajouté"} : ${libelles.get(d.droit) || d.droit}`;
  if (h.operation !== "modification") return h.operation;
  const noms = { nom: "nom", prenom: "prénom", actif: "actif", fin_le: "date de fin", origine: "mot de passe tenu par", reference_externe: "personne de l'annuaire", libelle: "libellé", description: "description" };
  const dire = (v) => (v === true ? "oui" : v === false ? "non" : v || "vide");
  return Object.keys(noms).filter((k) => (h.avant || {})[k] !== (h.apres || {})[k]).map((k) => `${noms[k]} : ${dire(h.avant[k])} → ${dire(h.apres[k])}`).join(", ");
}

/** Fait, puis redessine la page ; un refus s'affiche tel quel. */
async function agirCompte(faire) {
  try { await faire(); } catch (err) { await demanderChoix(`Refusé\n${err.message}`, []); return; }
  if (etat.hash.startsWith("#comptes")) pageComptes();
}

/** Mot de passe provisoire ou jeton : le serveur n'en garde que l'empreinte, il ne se montre qu'une fois. */
function montrerUneFois(titre, pour, secret) {
  return fenetreCompte(`${titre} : ${pour}`, `<p class="raison">À noter maintenant : il ne sera plus jamais affiché.</p>
    <p class="cp-secret" tabindex="0">${esc(secret)}</p>`, "C'est noté", async () => {}, { sansRetour: true });
}

/** Petite fenêtre de saisie ; `envoyer(form)` lève une erreur pour la garder ouverte. Rend vrai si elle a abouti. */
function fenetreCompte(titre, champs, oui, envoyer, { sansRetour = false, large = false, autres = "" } = {}) {
  const d = document.createElement("dialog");
  d.className = `cp-fenetre${large ? " large" : ""}`;
  d.innerHTML = `<form><h2>${esc(titre)}</h2>${champs}<p class="message erreur" role="alert" hidden></p>
    <div class="actions">${autres}<span class="espace"></span>${sansRetour ? "" : `<button type="button" class="retour">Retour</button>`}${oui ? `<button class="principal">${esc(oui)}</button>` : ""}</div></form>`;
  document.body.append(d);
  d.addEventListener("keydown", (ev) => ev.stopPropagation());
  const form = $("form", d), message = $(".message.erreur", d);
  return new Promise((rendre) => {
    let fait = false;
    d.addEventListener("close", () => { d.remove(); rendre(fait); });
    $(".retour", d)?.addEventListener("click", () => d.close());
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try { await envoyer(form); fait = true; d.close(); } catch (err) { message.textContent = err.message; message.hidden = false; }
    });
    d._form = form;
    d.showModal();
    etat.fenetreCompte = d;
  });
}

const PERIMETRES = { entite_juridique: "Entités juridiques", etablissement: "Établissements", pui: "PUI", magasin: "Magasins" };

/** Choix du lieu d'un profil : partout, ou l'un des lieux, par genre. */
async function choixPerimetres() {
  const groupes = await Promise.all(Object.entries(PERIMETRES).map(async ([genre, titre]) => [genre, titre, await api(`/api/e/${genre}?actif=true`)]));
  return (a) => {
    const voulu = `${a.perimetre}/${a.perimetre_id || ""}`, option = (v, t) => `<option value="${esc(v)}" ${v === voulu ? "selected" : ""}>${esc(t)}</option>`;
    const connu = a.perimetre === "partout" || groupes.some(([g, , l]) => g === a.perimetre && l.some((x) => x.id === a.perimetre_id));
    return `${option("partout/", "Partout dans le groupe")}${connu ? "" : option(voulu, a.lieu || "Lieu effacé")}${groupes.map(([genre, titre, l]) =>
      `<optgroup label="${titre}">${l.map((x) => option(`${genre}/${x.id}`, x._etiquette)).join("")}</optgroup>`).join("")}`;
  };
}

async function saisirCompte(c, profils, domaines) {
  const [perimetres, { d: moyens }] = await Promise.all([choixPerimetres(), appelSession("GET", "/api/session")]);
  const groupe = new Map(domaines.flatMap((x) => x.droits.filter((y) => y.du_groupe).map((y) => [y.droit, y.libelle])));
  const origines = Object.keys(ORIGINES).filter((o) => o === "local" || (moyens && moyens[o]) || (c && c.origine === o));
  const ligne = (a) => `<div class="cp-attribution"><select name="profil" aria-label="Profil">${a.profil_id ? "" : `<option value="">Choisir un profil…</option>`}${profils.map((p) =>
    `<option value="${p.id}" ${p.id === a.profil_id ? "selected" : ""}>${esc(p.libelle)}</option>`).join("")}</select>
    <select name="perimetre" aria-label="Où">${perimetres(a)}</select><button type="button" class="discret petit cp-retirer" title="Retirer ce profil">✕</button>
    <p class="aide-champ cp-limite" hidden></p></div>`;
  const soi = !!c && c.id === compteAffiche();
  const champ = (nom, lib, type, v, plus = "") => `<label class="champ"><span>${lib}</span><input type="${type}" name="${nom}" value="${esc(v || "")}" ${plus}></label>`;
  let cree = null;
  const attente = fenetreCompte(c ? `${nomDe(c)} (${c.identifiant})` : "Nouveau compte", `<div class="cp-champs">
      ${c ? "" : champ("identifiant", "Identifiant", "text", "", `required autocapitalize="none" spellcheck="false" placeholder="jdupont"`)}
      ${champ("nom", "Nom", "text", c && c.nom, "required")}${champ("prenom", "Prénom", "text", c && c.prenom)}
      ${champ("fin_le", "Dernier jour (remplaçant, stagiaire)", "date", c && c.fin_le)}</div>
    ${c ? `<label class="interrupteur"><input type="checkbox" name="actif" ${c.actif ? "checked" : ""}><span>Peut se connecter</span></label>` : ""}
    ${origines.length > 1 ? `<label class="champ"><span>Connexion</span><select name="origine" ${soi ? "disabled" : ""}>${origines.map((o) => `<option value="${o}" ${o === (c ? c.origine : "local") ? "selected" : ""}>${ORIGINES[o]}</option>`).join("")}</select></label>` : ""}
    <fieldset class="cp-droits" ${soi ? "disabled" : ""}><legend>Profils, et où ils valent</legend>
      <div class="cp-attributions">${(c ? c.attributions : [{ perimetre: "partout" }]).map(ligne).join("")}</div>
      <button type="button" class="discret petit cp-ajouter">+ Ajouter un profil</button>
      ${soi ? `<p class="aide-champ">Personne ne change ses propres profils : demandez à une autre personne qui gère les comptes.</p>` : ""}</fieldset>
    ${c ? "" : `<p class="aide-champ">L'identifiant ne change plus ensuite : il signe tout ce que fait la personne. ${origines.length > 1 ? "Pour l'annuaire, c'est l'identifiant qu'elle y a. " : ""}Un compte local reçoit un mot de passe provisoire, affiché une fois.</p>`}`,
  c ? "Enregistrer" : "Créer le compte", async (form) => {
    const f = form.elements, corps = { nom: f.nom.value, prenom: f.prenom.value, fin_le: f.fin_le.value };
    if (!soi) {
      corps.profils = $$(".cp-attribution", form).filter((l) => $("[name=profil]", l).value).map((l) => {
        const [perimetre, lieu] = $("[name=perimetre]", l).value.split("/");
        return { profil_id: Number($("[name=profil]", l).value), perimetre, perimetre_id: lieu ? Number(lieu) : null };
      });
      if (f.origine) corps.origine = f.origine.value;
    }
    if (c) await api(`/api/comptes/${c.id}`, { method: "PUT", body: JSON.stringify({ ...corps, actif: f.actif.checked }) });
    else cree = { nom: f.identifiant.value, ...(await api("/api/comptes", { method: "POST", body: JSON.stringify({ ...corps, identifiant: f.identifiant.value }) })) };
  }, { autres: c && !soi && c.origine === "local" ? `<button type="button" class="discret cp-mdp">Mot de passe oublié…</button>` : "" });
  const zone = $(".cp-attributions", etat.fenetreCompte);
  /** Dit ce qu'un profil donné sur un lieu n'ouvre pas : ce qui est commun à tout le groupe. */
  const prevenir = () => {
    for (const l of $$(".cp-attribution", zone)) {
      const p = profils.find((x) => x.id === Number($("[name=profil]", l).value)), m = $(".cp-limite", l);
      const perdus = !p || $("[name=perimetre]", l).value === "partout/" ? [] : p.tous_droits ? [...groupe.values()] : p.droits.filter((x) => groupe.has(x)).map((x) => groupe.get(x));
      m.hidden = !perdus.length;
      m.textContent = perdus.length ? `Sans effet sur un seul lieu, car commun à tout le groupe : ${perdus.join(", ")}.` : "";
    }
  };
  zone.addEventListener("change", prevenir);
  zone.addEventListener("click", (ev) => { const b = ev.target.closest(".cp-retirer"); if (b) b.closest(".cp-attribution").remove(); });
  $(".cp-ajouter", etat.fenetreCompte).addEventListener("click", () => { zone.insertAdjacentHTML("beforeend", ligne({ perimetre: "partout" })); $("select", zone.lastElementChild).focus(); });
  prevenir();
  $(".cp-mdp", etat.fenetreCompte)?.addEventListener("click", async () => {
    etat.fenetreCompte.close();
    if (!(await demander(`Nouveau mot de passe pour ${nomDe(c)} ?\nL'ancien ne vaut plus rien, et ses sessions ouvertes se ferment.`, "Donner un mot de passe provisoire"))) return;
    await agirCompte(async () => montrerUneFois("Mot de passe provisoire", c.identifiant, (await api(`/api/comptes/${c.id}/mot_de_passe`, { method: "POST" })).mot_de_passe));
  });
  if (!(await attente)) return;
  if (cree && cree.mot_de_passe) await montrerUneFois("Mot de passe provisoire", cree.nom, cree.mot_de_passe);
  pageComptes();
}

async function saisirProfil(p, domaines, lecture = false) {
  const fige = lecture || (!!p && p.tous_droits), a = (droit) => !!p && (p.tous_droits || p.droits.includes(droit));
  const attente = fenetreCompte(p ? `Profil ${p.libelle}` : "Nouveau profil", `
    ${p && p.tous_droits ? `<p class="raison">Livré avec le logiciel : il comprend tous les droits, y compris ceux qui seront ajoutés plus tard.</p>` : `<div class="cp-champs">
      <label class="champ"><span>Libellé</span><input type="text" name="libelle" required value="${esc(p ? p.libelle : "")}" ${fige ? "readonly" : ""}></label>
      <label class="champ"><span>Description</span><input type="text" name="description" value="${esc((p && p.description) || "")}" ${fige ? "readonly" : ""}></label></div>`}
    <div class="cp-domaines">${domaines.map((x) => `<fieldset class="cp-droits" ${fige ? "disabled" : ""}><legend>${esc(x.domaine)}</legend>
      ${x.droits.map((y) => `<label class="interrupteur"><input type="checkbox" name="droit" value="${y.droit}" ${a(y.droit) ? "checked" : ""}><span>${esc(y.libelle.charAt(0).toUpperCase() + y.libelle.slice(1))}</span></label>`).join("")}
      ${fige || x.droits.length < 2 ? "" : `<button type="button" class="discret petit cp-tous">Tout cocher</button>`}</fieldset>`).join("")}</div>
    ${fige ? "" : `<p class="aide-champ">Un droit n'en comprend pas un autre : pour gérer les articles, il faut aussi pouvoir les consulter. Sans « Ouvrir le logiciel », rien ne s'affiche. Ce qui change les articles, les fournisseurs, les réglages, les référentiels, les échanges ou les comptes vaut pour tout le groupe : seulement dans un profil donné partout.</p>`}`,
  fige ? "" : "Enregistrer", async (form) => {
    const corps = { libelle: form.elements.libelle.value, description: form.elements.description.value, droits: $$("[name=droit]:checked", form).map((x) => x.value) };
    await api(p ? `/api/profils/${p.id}` : "/api/profils", { method: p ? "PUT" : "POST", body: JSON.stringify(corps) });
  }, { large: true, autres: p && !fige && !p.comptes ? `<button type="button" class="discret danger cp-effacer">Effacer ce profil</button>` : "" });
  const d = etat.fenetreCompte;
  for (const b of $$(".cp-tous", d)) b.addEventListener("click", () => { for (const x of $$("input", b.closest("fieldset"))) x.checked = true; });
  $(".cp-effacer", d)?.addEventListener("click", () => { d.close(); agirCompte(() => api(`/api/profils/${p.id}`, { method: "DELETE" })); });
  if (await attente) pageComptes();
}

async function saisirProgramme() {
  let cree = null;
  const fait = await fenetreCompte("Nouveau programme", `<div class="cp-champs">
      <label class="champ"><span>Travail</span><select name="genre">${Object.entries(GENRES_PROGRAMME).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select></label>
      <label class="champ"><span>Nom</span><input type="text" name="libelle" required placeholder="EAI de la clinique"></label></div>`,
  "Créer son jeton", async (form) => {
    const corps = { genre: form.elements.genre.value, libelle: form.elements.libelle.value };
    cree = { ...corps, ...(await api("/api/programmes", { method: "POST", body: JSON.stringify(corps) })) };
  });
  if (!fait) return;
  await montrerUneFois("Jeton", cree.libelle, cree.jeton);
  pageComptes();
}
