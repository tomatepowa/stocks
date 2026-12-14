// Mises à jour des référentiels officiels (#mises_a_jour) : les nouvelles versions à valider et ce qu'elles changent
// pour nos produits, chaque source (dernière vérification, rythme, fichiers), le dépôt d'un fichier à la main et les
// dernières décisions. Le collecteur (conteneur à part) télécharge ; rien ici ne touche aux articles ni aux tarifs.
"use strict";

const quandMaj = (d) => (d ? `${new Date(d).toLocaleDateString("fr-FR")} à ${new Date(d).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : "jamais");

/** « +4 ajoutées, 32 modifiées » ; vide si l'import n'a pas compté. */
function ecartsMaj(v) {
  if (v.ajoutees === null && v.retirees === null) return "";
  return [[v.ajoutees, "ajoutée"], [v.modifiees, "modifiée"], [v.retirees, "retirée"]].filter(([n]) => n)
    .map(([n, m]) => `${nf.format(n)} ${m}${n > 1 ? "s" : ""}`).join(", ") || "aucun changement";
}

async function pageMisesAJour() {
  $("#page").innerHTML = `<div class="tete-liste"><h1>Mises à jour des référentiels</h1><span class="compte" id="mj-etat"></span><span class="espace"></span>
      <label class="interrupteur" title="Le collecteur vérifie chaque source à son rythme ; sinon, seulement à la demande"><input type="checkbox" id="mj-active"> Vérification automatique</label>
      <button type="button" id="mj-deposer" title="Fichier officiel téléchargé à la main, sous son nom d'origine">Déposer un fichier…</button>
      <input type="file" id="mj-fichier" multiple hidden>
      <button type="button" id="mj-tout" title="Toutes les sources téléchargeables">Tout vérifier</button></div>
    <div id="message"></div><div id="mj-corps"><p class="vide">Chargement…</p></div>`;
  const agir = async (f, texte) => {
    try { await f(); message(texte || "", "ok"); } catch (err) { message(err.message, "erreur"); }
    await dessinerMaj();
  };
  const poster = (url, corps = {}, methode = "POST") => api(url, { method: methode, body: JSON.stringify(corps) });
  $("#mj-active").addEventListener("change", (ev) => agir(() => poster("/api/parametres", { collecte_active: ev.target.checked }, "PUT")));
  $("#mj-tout").addEventListener("click", () => agir(() => poster("/api/collecte/verifier")));
  $("#mj-deposer").addEventListener("click", () => $("#mj-fichier").click());
  $("#mj-fichier").addEventListener("change", (ev) => agir(async () => {
    for (const f of ev.target.files) {
      await api(`/api/collecte/depot?nom=${encodeURIComponent(f.name)}`, { method: "POST", body: f, headers: { "Content-Type": "application/octet-stream" } });
    }
    ev.target.value = "";
  }, "Fichier déposé : le collecteur va le lire."));
  $("#mj-corps").addEventListener("click", async (ev) => {
    const b = ev.target.closest("button[data-agir]");
    if (!b) return;
    const id = b.dataset.id;
    if (b.dataset.agir === "verifier") return agir(() => poster("/api/collecte/verifier", { source: id }));
    if (b.dataset.agir === "voir") return voirChangements(b, id);
    if (b.dataset.agir === "ecarter") {
      if (!(await demander("Écarter cette version ?\nElle ne sera plus proposée ; la prochaine version publiée le sera.", "Écarter"))) return;
      return agir(() => poster(`/api/collecte/version/${id}/ecarter`), "Version écartée.");
    }
    b.disabled = true;
    if (b.dataset.agir === "tout") {
      return agir(async () => { for (const i of id.split(",")) await poster(`/api/collecte/version/${i}/appliquer`); }, "Nouvelles versions appliquées.");
    }
    let fait = false;
    await agir(async () => { fait = await apiConfirme(`/api/collecte/version/${id}/appliquer`, "POST", {}); });
    if (fait) message("Nouvelle version appliquée.", "ok");
  });
  $("#mj-corps").addEventListener("change", (ev) => {
    const s = ev.target;
    if (s.dataset.rythme) agir(() => poster(`/api/collecte/source/${s.dataset.rythme}`, s.value ? { actif: true, rythme_jours: Number(s.value) } : { actif: false }, "PUT"));
    if (s.dataset.application) agir(() => poster(`/api/collecte/referentiel/${s.dataset.application}`, { application: s.value }, "PUT"));
  });
  await dessinerMaj();
}

async function dessinerMaj() {
  const zone = $("#mj-corps");
  if (!zone) return;
  let d;
  try { d = await api("/api/collecte"); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (!zone.isConnected) return;
  $("#mj-active").checked = d.active;
  $("#mj-etat").innerHTML = d.repond ? `<span class="badge ok">Collecteur en marche</span>`
    : `<span class="badge alerte" title="À lancer sur le serveur : docker compose --profile collecte up -d">Collecteur ${d.vu_le ? `arrêté, vu le ${quandMaj(d.vu_le)}` : "pas encore lancé"}</span>`;

  const attente = d.sources.flatMap((s) => s.referentiels.filter((r) => r.attente).map((r) => ({ ...r.attente, nom: r.libelle })));
  attente.sort((a, b) => b.articles - a.articles);
  const simples = attente.filter((v) => !v.alerte);
  const ouverts = new Set($$("tr.mj-detail", zone).map((x) => x.dataset.version));
  const aValider = attente.length ? `<div class="mj-titre"><h2>À valider</h2>
      ${simples.length > 1 ? `<button type="button" class="petit" data-agir="tout" data-id="${simples.map((v) => v.id).join(",")}">Tout appliquer (${simples.length})</button>` : ""}</div>
    <div class="tableau"><table class="mj-attente"><thead><tr><th>Référentiel</th><th>Nouvelle version</th><th>Lignes</th><th>Nos articles</th><th></th></tr></thead>
    <tbody>${attente.map((v) => `<tr data-version="${v.id}"><td><b>${esc(v.nom)}</b></td>
      <td>${esc(v.version || "")}<div class="discret">reçue le ${quandMaj(v.recue_le)}</div></td>
      <td>${esc(ecartsMaj(v))}<div class="discret">sur ${nf.format(v.lignes)}</div>${v.alerte ? `<div class="badge petit alerte">${esc(v.alerte)}</div>` : ""}</td>
      <td>${v.articles ? `<button type="button" class="petit" data-agir="voir" data-id="${v.id}">${nf.format(v.articles)} article${v.articles > 1 ? "s" : ""} touché${v.articles > 1 ? "s" : ""}</button>` : `<span class="discret">aucun touché</span>`}</td>
      <td class="mj-actions"><button type="button" class="petit principal" data-agir="appliquer" data-id="${v.id}">Appliquer</button>
        <button type="button" class="petit" data-agir="ecarter" data-id="${v.id}">Écarter</button></td></tr>`).join("")}</tbody></table></div>`
    : `<p class="mj-rien">Aucune nouvelle version à valider.</p>`;

  const rythmes = [[1, "chaque jour"], [7, "chaque semaine"], [30, "chaque mois"], ["", "à la demande"]];
  const etatSource = (s) => {
    if (s.en_cours) return `<span class="badge attention">en cours…</span>`;
    if (s.demandee) return `<span class="badge attention">${d.repond ? "va commencer…" : "attend le collecteur"}</span>`;
    return `${s.erreur ? `<span class="badge alerte">échec</span> <span class="mj-erreur">${esc(s.erreur)}</span>` : s.verifiee_le ? `<span class="badge ok">${esc(s.bilan || "vérifiée")}</span>` : `<span class="badge gris">jamais vérifiée</span>`}
      ${s.verifiee_le ? `<div class="discret">le ${quandMaj(s.verifiee_le)}</div>` : ""}`;
  };
  const fichiers = (s) => (s.fichiers || []).map((f) => {
    const nom = f.adresse ? `<a href="${esc(f.adresse)}" target="_blank" rel="noopener">${esc(f.exemple)}</a>` : esc(f.exemple);
    return `<div>${nom} <span class="${f.automatique ? "discret" : "mj-manuel"}">${f.automatique ? "téléchargé" : "à déposer, une fois par an"}</span></div>`;
  }).join("");
  const source = (s) => `<tbody class="mj-source"><tr class="mj-tete"><td><b>${esc(s.libelle)}</b></td><td>${etatSource(s)}</td>
      <td>${s.rythme_jours === null ? `<span class="discret">fichiers à déposer</span>` : `<select data-rythme="${esc(s.source)}" aria-label="Rythme de vérification">${rythmes.map(([v, l]) =>
        `<option value="${v}"${(s.actif ? String(s.rythme_jours) : "") === String(v) ? " selected" : ""}>${l}</option>`).join("")}</select>`}</td>
      <td class="mj-actions">${s.rythme_jours === null ? "" : `<button type="button" class="petit" data-agir="verifier" data-id="${esc(s.source)}"${s.en_cours || s.demandee ? " disabled" : ""}>Vérifier maintenant</button>`}</td></tr>
    ${s.referentiels.map((r) => `<tr><td class="mj-ref">${esc(r.libelle)}</td>
      <td>${r.en_place ? `${esc(r.en_place.version || "")}<span class="discret"> · ${nf.format(r.en_place.lignes)} lignes</span>` : `<span class="badge petit gris">non importé</span>`}</td>
      <td><select data-application="${esc(r.referentiel)}" aria-label="Application des nouvelles versions">
        <option value="validation"${r.application === "validation" ? " selected" : ""}>à valider</option><option value="auto"${r.application === "auto" ? " selected" : ""}>appliqué d'office</option></select></td>
      <td>${r.attente ? `<span class="badge petit attention">version à valider</span>` : ""}</td></tr>`).join("")}
    <tr class="mj-fichiers"><td></td><td colspan="3"><details><summary>Fichiers lus</summary>${fichiers(s)}</details></td></tr></tbody>`;

  const historique = d.historique.length ? `<details class="mj-historique"><summary>Dernières versions (${d.historique.length})</summary><div class="tableau"><table>
      <thead><tr><th>Décidée le</th><th>Référentiel</th><th>Version</th><th>Changements</th><th>Décision</th></tr></thead><tbody>${d.historique.map((h) => `<tr data-version="${h.id}">
        <td class="court">${quandMaj(h.decidee_le)}</td><td>${esc(h.libelle)}</td><td>${esc(h.version || "")}</td>
        <td>${esc(ecartsMaj(h))} ${h.articles ? `<button type="button" class="petit" data-agir="voir" data-id="${h.id}">${nf.format(h.articles)} article${h.articles > 1 ? "s" : ""}</button>` : ""}</td>
        <td>${h.statut === "ecartee" ? "écartée" : "appliquée"} <span class="discret">${esc(h.decidee_par || "")}</span></td></tr>`).join("")}</tbody></table></div></details>` : "";

  const deplies = $$("details", zone).map((x) => x.open);
  zone.innerHTML = `${d.depots.length ? `<p class="message">Fichiers déposés, en attente du collecteur : ${d.depots.map(esc).join(", ")}</p>` : ""}
    ${aValider}<div class="mj-titre"><h2>Sources</h2><span class="discret">${d.active ? `vérifiées à partir de ${esc(d.heure)} h` : "vérifiées seulement à la demande"} · <a href="#parametres">réglages</a></span></div>
    <div class="tableau"><table class="mj-sources"><thead><tr><th>Source et référentiels</th><th>Dernière vérification, version en place</th><th>Rythme, application</th><th></th></tr></thead>${d.sources.map(source).join("")}</table></div>
    ${historique}`;
  $$("details", zone).forEach((x, i) => { x.open = !!deplies[i]; });
  for (const id of ouverts) {
    const b = $(`button[data-agir="voir"][data-id="${id}"]`, zone);
    if (b) voirChangements(b, id);
  }
  // Vérification en cours : la page suit toute seule.
  clearTimeout(etat.suiviMaj);
  if (d.sources.some((s) => s.en_cours || s.demandee) || d.depots.length) etat.suiviMaj = setTimeout(dessinerMaj, 4000);
}

/** Déplie sous la ligne ce que la version change pour nos produits (avant → après). */
async function voirChangements(bouton, id) {
  const ligne = bouton.closest("tr"), suivante = ligne.nextElementSibling;
  if (suivante && suivante.classList.contains("mj-detail")) { suivante.remove(); return; }
  let d;
  try { d = await api(`/api/collecte/version/${id}`); } catch (err) { message(err.message, "erreur"); return; }
  if (!ligne.isConnected) return;
  let dernier = null;
  ligne.insertAdjacentHTML("afterend", `<tr class="mj-detail" data-version="${esc(id)}"><td colspan="${ligne.children.length}"><table><thead><tr><th>Article</th><th>Produit</th><th>Ce qui change</th><th>En place</th><th>Nouvelle version</th></tr></thead>
    <tbody>${d.changements.map((c) => {
      const meme = dernier === c.reference_id;
      dernier = c.reference_id;
      return `<tr><td>${meme ? "" : `<a href="#article/${c.article_id}" data-tunnel="1">${codeHtml(c.article)} ${esc(c.designation)}</a>`}</td>
        <td>${meme ? "" : `${codeHtml(c.produit)} ${esc(c.laboratoire || "")}`}</td><td>${esc(c.champ)}</td>
        <td>${esc(c.avant || "—")}</td><td><b>${esc(c.apres || "—")}</b></td></tr>`;
    }).join("")}</tbody></table></td></tr>`);
}
