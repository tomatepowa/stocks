// Échanges avec le dossier patient (#echanges) : connexions et leur état, codes d'UF à faire correspondre, messages reçus ou
// envoyés (contenu, erreur, rejeu). La réception elle-même est dans src/hl7.rs.
"use strict";

const REGLAGES_ECHANGES = { connexion: "", statut: "" };
const STATUTS_MESSAGE = { traite: ["Traité", "ok"], ignore: ["Sans effet", "gris"], erreur: ["En erreur", "alerte"], refuse: ["Refusé", "alerte"], a_envoyer: ["À envoyer", "attention"], envoye: ["Envoyé", "ok"] };

async function pageEchanges() {
  marquerMenu("echanges", "Réglages");
  const r = lireReglages("echanges", (etat.echanges ??= { ...REGLAGES_ECHANGES }), REGLAGES_ECHANGES);
  $("#page").innerHTML = `<div class="tete-liste"><h1>Échanges avec le dossier patient</h1><span class="compte" id="ec-port"></span><span class="espace"></span>
      <a class="bouton" href="#connexion/nouveau">Nouvelle connexion</a></div>
    <div id="message"></div><div id="ec-etat"><p class="vide">Chargement…</p></div>
    <div class="mj-titre"><h2>Messages</h2><label class="filtre"><select id="ec-connexion" aria-label="Connexion"></select></label>
      <label class="filtre"><select id="ec-statut" aria-label="État">${[["", "Tous les états"], ...Object.entries(STATUTS_MESSAGE).map(([k, [l]]) => [k, l])].map(([k, l]) => `<option value="${k}"${k === r.statut ? " selected" : ""}>${l}</option>`).join("")}</select></label>
      <span class="espace"></span><button type="button" id="ec-rejouer" hidden></button></div>
    <div id="ec-messages"></div>`;
  $("#ec-statut").addEventListener("change", (ev) => { r.statut = ev.target.value; dessinerMessages(); });
  $("#ec-connexion").addEventListener("change", (ev) => { r.connexion = ev.target.value; dessinerMessages(); });
  $("#ec-rejouer").addEventListener("click", () => rejouerMessages({}));
  $("#ec-messages").addEventListener("click", async (ev) => {
    const b = ev.target.closest("button[data-agir]");
    if (!b) return;
    if (b.dataset.agir === "rejouer") rejouerMessages({ id: Number(b.dataset.id) });
    else if (b.dataset.agir === "suite") dessinerMessages(b.dataset.id);
    else voirMessage(b);
  });
  await dessinerEchanges();
}

async function dessinerEchanges() {
  const zone = $("#ec-etat"), d = await api("/api/echanges"), r = etat.echanges;
  if (!zone || !zone.isConnected) return;
  $("#ec-port").textContent = d.port ? `écoute MLLP sur le port ${d.port}` : "pas d'écoute MLLP : messages reçus par HTTP seulement";
  zone.innerHTML = `${d.connexions.length ? `<div class="tableau"><table><thead><tr><th>Connexion</th><th>Établissement</th><th>Émetteur</th><th>Dernier message</th><th class="num">Séjours en cours</th><th>À traiter</th></tr></thead><tbody>
      ${d.connexions.map((c) => `<tr><td><a href="#connexion/${esc(c.code)}">${codeHtml(c.code)} ${esc(c.libelle)}</a> <span class="badge petit ${c.actif ? "ok" : "gris"}">${c.actif ? "active" : "inactive"}</span></td><td>${avecCodes(c.etablissement)}</td>
        <td>${esc([c.application, c.site].filter(Boolean).join(" / "))}</td><td>${quandMaj(c.dernier)}</td><td class="num">${nf.format(c.en_cours)}<div class="discret">${pluriel(c.patients, "patient")}</div></td>
        <td>${[c.erreurs && `<span class="badge petit alerte">${pluriel(c.erreurs, "erreur")}</span>`, c.a_envoyer && `<span class="badge petit attention">${c.a_envoyer} à envoyer</span>`].filter(Boolean).join(" ") || `<span class="discret">rien</span>`}</td></tr>`).join("")}</tbody></table></div>`
    : `<p class="vide">Aucune connexion : les séjours se saisissent à la main. Une connexion se crée inactive ; ses messages sont refusés tant qu'on ne l'active pas.</p>`}
    ${d.uf.length ? `<h2>${pluriel(d.uf.length, "code")} d'UF à faire correspondre</h2><p class="discret">Reçu${d.uf.length > 1 ? "s" : ""} dans les messages et inconnu${d.uf.length > 1 ? "s" : ""} ici. Les séjours se mettent à jour dès le choix ; un code sans intérêt pour la pharmacie peut rester ainsi.</p>
      <div class="tableau"><table><thead><tr><th>Connexion</th><th>Code là-bas</th><th class="num">Séjours</th><th>UF d'ici</th></tr></thead><tbody>
      ${(await Promise.all(d.uf.map(async (u) => `<tr data-id="${u.id}"><td>${codeHtml(u.connexion)}</td><td><b>${esc(u.code_externe)}</b> ${esc(u.libelle_externe || "")}</td><td class="num">${u.sejours}</td><td>${await comboHtml(`uf_${u.id}`, "uf", "", { placeholder: "Choisir l'UF…" })}</td></tr>`))).join("")}</tbody></table></div>` : ""}`;
  for (const div of $$(".combo", zone)) {
    activerCombo(div, () => ({ actif: "true" }), async (id) => {
      if (!id) return;
      try { await api(`/api/e/uf_externe/${div.closest("tr").dataset.id}`, { method: "PUT", body: JSON.stringify({ uf_id: Number(id) }) }); message("Correspondance enregistrée, séjours mis à jour.", "ok"); } catch (err) { message(err.message, "erreur"); }
      await dessinerEchanges();
    });
  }
  const erreurs = d.connexions.reduce((n, c) => n + c.erreurs, 0);
  $("#ec-rejouer").hidden = !erreurs;
  $("#ec-rejouer").textContent = `Rejouer ${erreurs > 1 ? `les ${erreurs} messages` : "le message"} en erreur`;
  $("#ec-connexion").innerHTML = `<option value="">Toutes les connexions</option>${d.connexions.map((c) => `<option value="${c.id}"${String(c.id) === r.connexion ? " selected" : ""}>${esc(c.code)} ${esc(c.libelle)}</option>`).join("")}`;
  await dessinerMessages();
}

async function dessinerMessages(avant = "") {
  const r = etat.echanges, zone = $("#ec-messages");
  noterReglages("echanges", r, REGLAGES_ECHANGES);
  const l = await api(`/api/echanges/messages?${new URLSearchParams({ connexion_id: r.connexion, statut: r.statut, avant })}`);
  if (!zone || !zone.isConnected) return;
  const lignes = l.map((m) => {
    const [statut, classe] = STATUTS_MESSAGE[m.statut];
    return `<tr><td>${quandMaj(m.le)}</td><td>${m.connexion ? codeHtml(m.connexion) : ""}</td><td>${m.sens === "sortant" ? "→ " : ""}${esc((m.type || "").replace("^", " "))}<div class="discret">${esc(m.identifiant || "")}</div></td>
      <td><span class="badge petit ${classe}">${statut}</span>${m.essais > 1 ? ` <span class="discret">${m.essais} essais</span>` : ""}</td><td>${esc(m.detail || "")}</td>
      <td class="mj-actions">${m.statut === "erreur" ? `<button type="button" class="petit" data-agir="rejouer" data-id="${m.id}">Rejouer</button> ` : ""}<button type="button" class="petit discret" data-agir="voir" data-id="${m.id}">Voir</button></td></tr>`;
  }).join("");
  const suite = l.length === 100 ? `<p><button type="button" class="petit" data-agir="suite" data-id="${l[99].id}">Messages plus anciens</button></p>` : "";
  zone.innerHTML = l.length ? `<div class="tableau"><table><thead><tr><th>Reçu le</th><th>Connexion</th><th>Message</th><th>État</th><th>Détail</th><th></th></tr></thead><tbody>${lignes}</tbody></table></div>${suite}`
    : `<p class="vide">Aucun message. Ils s'effacent après ${esc(parametre("hl7_conservation_jours", "30"))} jours.</p>`;
}

async function voirMessage(bouton) {
  const tr = bouton.closest("tr"), deja = tr.nextElementSibling;
  if (deja && deja.classList.contains("ec-contenu")) { deja.remove(); return; }
  const { segments } = await api(`/api/echanges/message/${bouton.dataset.id}`);
  tr.insertAdjacentHTML("afterend", `<tr class="ec-contenu"><td colspan="6"><pre>${segments.map((s) => `<b>${esc(s.slice(0, 3))}</b>${esc(s.slice(3))}`).join("\n")}</pre></td></tr>`);
}

async function rejouerMessages(corps) {
  try {
    const r = await api("/api/echanges/rejouer", { method: "POST", body: JSON.stringify(corps) });
    message(`${pluriel(r.traites, "message")} repris${r.erreurs ? `, ${r.erreurs} toujours en erreur` : ""}.`, r.erreurs ? "attention" : "ok");
  } catch (err) { message(err.message, "erreur"); }
  await dessinerEchanges();
}

/** Accès à l'API FHIR, sur la fiche d'une connexion : jeton montré une seule fois, remplacé ou retiré. */
async function dessinerJeton(c, jeton = "") {
  const etatCnx = (await api("/api/echanges")).connexions.find((x) => x.id === c.id), zone = $("#bloc-connexion");
  if (!zone || !zone.isConnected || !etatCnx) return;
  const cree = etatCnx.jeton_le;
  zone.innerHTML = `<div class="prix-connus-tete cd-tete"><strong>API FHIR (lecture)</strong>
      <span class="discret">${cree ? `jeton créé le ${quandMaj(cree)}` : "aucun jeton : l'API ne répond pas à ce logiciel"}</span><span class="espace"></span>
      <button type="button" class="petit" id="jt-creer">${cree ? "Remplacer le jeton" : "Créer un jeton"}</button>${cree ? ` <button type="button" class="petit" id="jt-retirer">Retirer</button>` : ""}</div>
    ${jeton ? `<p class="message attention">À copier maintenant, il ne sera plus affiché : <code class="jt-jeton">${esc(jeton)}</code><br>Adresse : <code>${esc(location.origin)}/fhir</code>, en-tête <code>Authorization: Bearer …</code></p>` : ""}`;
  const agir = (methode) => async () => {
    try { dessinerJeton(c, (await api(`/api/connexion/${c.id}/jeton`, { method: methode })).jeton); } catch (err) { message(err.message, "erreur"); }
  };
  $("#jt-creer").addEventListener("click", async () => {
    if (!cree || await demander("Remplacer le jeton ?\nLe logiciel qui utilise l'ancien n'aura plus accès tant qu'il n'a pas le nouveau.", "Remplacer")) agir("POST")();
  });
  if (cree) $("#jt-retirer").addEventListener("click", async () => {
    if (await demander("Retirer le jeton ?\nLe logiciel relié ne pourra plus lire les séjours ni les dispensations.", "Retirer")) agir("DELETE")();
  });
}
