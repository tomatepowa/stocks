// Fichiers de facturation des médicaments et des DMI en sus (#fichcomp) : pour un établissement et une période, les FICHCOMP de son
// secteur et de ses activités, les lignes à reprendre sur la facture du séjour quand il n'y a pas de FICHCOMP, et ce qui
// n'y est pas parce qu'il manque une donnée. Les formats sont tenus par la base (src/fichcomp.rs).
"use strict";

const SECTEURS = { ex_dg: "Public / ESPIC (ex-DG)", ex_oqn: "Privé (ex-OQN)" };
const REGLAGES_FICHCOMP = { etablissement: "", du: "", au: "", regroupement: "" };

/** Du 1er janvier à la fin du mois dernier : l'envoi à l'ATIH reprend l'année depuis janvier. En janvier : l'année d'avant. */
function periodeFichcomp() {
  const [a, m] = aujourdhuiIso().split("-").map(Number), annee = m === 1 ? a - 1 : a, mois = m === 1 ? 12 : m - 1;
  return { du: `${annee}-01-01`, au: `${annee}-${String(mois).padStart(2, "0")}-${new Date(annee, mois, 0).getDate()}` };
}

async function pageFichcomp() {
  const r = lireReglages("fichcomp", (etat.fichcomp ??= { ...REGLAGES_FICHCOMP }), REGLAGES_FICHCOMP), l = etat.lieu;
  marquerMenu("fichcomp", "Contrôler");
  const etabs = (await api(`/api/e/etablissement?limit=200${l && l.pui_id ? `&pui_id=${l.pui_id}` : ""}`)).filter((e) => e.actif !== false);
  if (!etabs.some((e) => String(e.id) === r.etablissement)) r.etablissement = String(((l && etabs.find((e) => e.id === l.etablissement_id)) || etabs[0] || {}).id || "");
  if (!r.du || !r.au) Object.assign(r, periodeFichcomp());
  const regroupement = r.regroupement || parametre("fichcomp_regroupement", "administration");
  const option = (v, t, choisi) => `<option value="${esc(v)}"${String(v) === String(choisi) ? " selected" : ""}>${esc(t)}</option>`;
  $("#page").innerHTML = `<div class="tete-liste"><h1>FICHCOMP et lignes de facture</h1><span class="compte">${esc(l ? l.nom : "")}</span></div>
    <form class="ligne-champs" id="fc-form">
      <label class="filtre"><span>Établissement</span><select name="etablissement">${etabs.map((e) => option(e.id, `${e.code} – ${e.nom_usuel || e.raison_sociale}`, r.etablissement)).join("")}</select></label>
      <label class="filtre"><span>Du</span><input type="date" name="du" value="${esc(r.du)}"></label>
      <label class="filtre"><span>Au</span><input type="date" name="au" value="${esc(r.au)}"></label>
      <label class="filtre"><span>Une ligne par</span><select name="regroupement">${option("administration", "jour de délivrance", regroupement)}${option("sejour", "séjour (dernière date)", regroupement)}</select></label>
    </form><div id="fc-resultat"></div>`;
  const form = $("#fc-form");
  form.addEventListener("submit", (ev) => ev.preventDefault());
  form.addEventListener("change", () => {
    for (const k of Object.keys(REGLAGES_FICHCOMP)) r[k] = form.elements[k].value;
    dessinerFichcomp();
  });
  await dessinerFichcomp();
}

/** Propose un texte à l'enregistrement. Un FICHCOMP n'a que de l'ASCII ; un CSV commence par la marque UTF-8 (Excel). */
function enregistrerTexte(nom, contenu, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([contenu], { type }));
  a.download = nom;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Délivrances écartées ou à vérifier : ce qu'elles sont, et pourquoi. */
const tableauFichcomp = (lignes) => `<div class="tableau"><table class="fc-lignes"><thead><tr><th>Date</th><th>Bon</th><th>Séjour</th><th>UF</th><th>Activité</th><th>Article</th><th class="num">Quantité</th><th>Motif</th></tr></thead><tbody>
  ${lignes.slice(0, 200).map((l) => `<tr><td data-v="${l.le}">${dateFr(l.le)}</td><td><a href="#bon/${esc(l.bon)}">${codeHtml(l.bon)}</a>${l.type === "retour_service" ? ` <span class="badge petit">Retour</span>` : ""}</td><td>${esc(l.sejour)}</td>
    <td>${codeHtml(l.uf)}</td><td>${esc(l.activite)}</td><td><a href="#article/${l.article_id}">${avecCodes(l.article)}</a></td>
    <td class="num">${esc(enUnites(l.quantite, l.unite))}</td><td>${esc(l.motifs.join(" ; "))}</td></tr>`).join("")}</tbody></table></div>
  ${lignes.length > 200 ? `<p class="discret">200 premières lignes sur ${lignes.length}.</p>` : ""}`;

async function dessinerFichcomp() {
  const r = etat.fichcomp, zone = $("#fc-resultat");
  noterReglages("fichcomp", r, REGLAGES_FICHCOMP);
  let d;
  try { d = await api(`/api/fichcomp?${new URLSearchParams({ etablissement_id: r.etablissement, du: r.du, au: r.au, regroupement: r.regroupement })}`); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  const fichiers = [...d.fichiers.map((f) => ({ ...f, titre: `FICHCOMP ${f.libelle}`, detail: `type ${f.type} · ${f.longueur} caractères`, mime: "text/plain" })),
    ...(d.facture ? [{ ...d.facture, titre: "Lignes pour la facture du séjour", detail: "CSV, données du RSF H", nature: "Pas de FICHCOMP dans ce cas : à reprendre par le logiciel de facturation", activite: "", mime: "text/csv", marque: "﻿" }] : []),
    ...(d.facture_dmi ? [{ ...d.facture_dmi, titre: "DMI pour la facture du séjour", detail: "CSV, données du RSF P", nature: "Pas de FICHCOMP dans ce cas : à reprendre par le logiciel de facturation", activite: "", mime: "text/csv", marque: "\ufeff" }] : [])];
  const e = d.envoi, plusieurs = e.inconnus.length > 1;
  const envoi = e.connexion ? `<div class="prix-connus"><div class="prix-connus-tete"><strong>Envoi au logiciel de facturation</strong> <a href="#connexion/${esc(e.connexion)}">${codeHtml(e.connexion)}</a>
      <span>${e.lignes ? `${pluriel(e.lignes, "ligne")} à envoyer, ${pluriel(e.sejours, "séjour")}` : "Rien de nouveau à envoyer"}</span>
      ${e.inconnus.length ? `<span class="badge petit alerte" title="${esc(e.inconnus.join(", "))}">${pluriel(e.inconnus.length, "séjour")} absent${plusieurs ? "s" : ""} du dossier patient : non envoyé${plusieurs ? "s" : ""}</span>` : ""}
      <span class="espace"></span><button type="button" class="petit" id="fc-envoyer" ${e.lignes ? "" : "disabled"}>Envoyer</button> <a class="bouton petit" href="#echanges">Messages</a></div><div id="fc-envoi-message"></div></div>` : "";
  const factures = d.sejours.length ? `<h2>N° de facture des séjours</h2>
    <p class="discret">Demandé par les FICHCOMP de la HAD privée. Le n° vient du logiciel de facturation ; il vaut pour les délivrances de ces dates.</p>
    <div class="tableau"><table><thead><tr><th>N° d'entrée</th><th>Délivrances</th><th>N° de facture</th></tr></thead><tbody>
    ${d.sejours.map((s, i) => `<tr data-i="${i}"><td>${esc(s.sejour)}</td><td>${s.delivrances} · ${s.du === s.au ? dateFr(s.du) : `${dateFr(s.du)} au ${dateFr(s.au)}`}</td>
      <td><input type="text" class="fc-facture" inputmode="numeric" maxlength="9" size="10" value="${esc(s.facture)}" aria-label="N° de facture du séjour ${esc(s.sejour)}"> ${s.facture ? "" : `<span class="badge petit alerte">manquant</span>`}</td></tr>`).join("")}</tbody></table></div>` : "";
  zone.innerHTML = `<p class="discret">${esc(SECTEURS[d.secteur] || d.secteur)} · n° FINESS ePMSI ${d.finess ? `<span class="code-officiel">${esc(d.finess)}</span>` : `<b class="ac-bas">absent</b>`}</p>
    ${d.finess || !d.fichiers.length ? "" : `<p class="message erreur">Sans n° FINESS ePMSI, les FICHCOMP ne sont pas recevables : <a href="#etablissement/${esc(r.etablissement)}">le compléter sur la fiche de l'établissement</a>.</p>`}
    ${fichiers.length ? `<div class="tableau"><table><thead><tr><th>Fichier</th><th>Contenu</th><th class="num">Lignes</th><th class="num">Montant TTC</th><th></th></tr></thead><tbody>
      ${fichiers.map((f, i) => `<tr><td><b>${esc(f.titre)}</b><div class="discret">${esc(f.detail)}</div></td><td>${esc([f.activite, f.nature].filter(Boolean).join(" · "))}</td><td class="num">${f.lignes}</td><td class="num">${euros(f.montant)}</td>
        <td><button type="button" class="petit" data-telecharger="${i}" ${f.contenu ? "" : "disabled"}>Télécharger</button> <button type="button" class="petit discret" data-voir="${i}" ${f.contenu ? "" : "disabled"}>Voir</button></td></tr>`).join("")}</tbody></table></div>
      <pre id="fc-apercu" class="fc-apercu" hidden></pre>` : `<p class="vide">Rien à déclarer sur cette période${d.ecartees.length ? " tant que les délivrances ci-dessous ne sont pas complétées" : ""}.</p>`}
    ${envoi}${factures}
    ${d.ecartees.length ? `<h2>${pluriel(d.ecartees.length, "délivrance")} hors des fichiers</h2>
      <p class="discret">Il leur manque une donnée obligatoire. L'indication se complète dans <a href="#en_sus?manquantes=oui">Produits en sus délivrés</a> ; un séjour oublié se reprend par un retour, puis une nouvelle sortie.</p>${tableauFichcomp(d.ecartees)}` : ""}
    ${d.avertissements.length ? `<h2>À vérifier</h2>${tableauFichcomp(d.avertissements)}` : ""}`;
  const envoyer = $("#fc-envoyer", zone);
  if (envoyer) envoyer.addEventListener("click", async () => {
    if (!(await demander(`Envoyer ${pluriel(e.lignes, "ligne")} au logiciel de facturation ?\nChaque délivrance n'y part qu'une fois ; un retour ou une indication corrigée y part ensuite en crédit.`, "Envoyer"))) return;
    envoyer.disabled = true;
    try {
      const f = await api("/api/facturation/envoyer", { method: "POST", body: JSON.stringify({ etablissement_id: Number(r.etablissement), du: r.du, au: r.au }) });
      await dessinerFichcomp();
      $("#fc-envoi-message").innerHTML = `<p class="message ${f.en_attente ? "attention" : "ok"}">${pluriel(f.messages, "message")}, un par séjour${f.en_attente ? ` ; pas encore accepté${f.en_attente > 1 ? "s" : ""} : ${f.en_attente}, voir <a href="#echanges">Échanges</a>` : ` : accepté${f.messages > 1 ? "s" : ""}`}.</p>`;
    } catch (err) { $("#fc-envoi-message").innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; envoyer.disabled = false; }
  });
  $$(".fc-lignes", zone).forEach(activerTableau);
  for (const b of $$("[data-telecharger]", zone)) {
    const f = fichiers[b.dataset.telecharger];
    b.addEventListener("click", () => enregistrerTexte(f.nom, (f.marque || "") + f.contenu, f.mime));
  }
  for (const b of $$("[data-voir]", zone)) {
    b.addEventListener("click", () => {
      const f = fichiers[b.dataset.voir], lignes = f.contenu.split("\r\n"), pre = $("#fc-apercu");
      pre.hidden = pre.dataset.nom === f.nom && !pre.hidden;
      pre.dataset.nom = f.nom;
      pre.textContent = `${f.nom}\n\n${lignes.slice(0, 50).join("\n")}${lignes.length > 51 ? "\n…" : ""}`;
    });
  }
  for (const champ of $$(".fc-facture", zone)) {
    const s = d.sejours[champ.closest("tr").dataset.i];
    champ.addEventListener("change", async () => {
      try {
        await api("/api/fichcomp/facture", { method: "PUT", body: JSON.stringify({ etablissement_id: Number(r.etablissement), sejour: s.sejour, du: s.du, au: s.au, facture: champ.value.trim() }) });
        await dessinerFichcomp();
      } catch (err) {
        for (const m of $$(".message", champ.parentElement)) m.remove();
        champ.insertAdjacentHTML("afterend", ` <span class="message erreur">${esc(err.message)}</span>`);
      }
    });
  }
}
