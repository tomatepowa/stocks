// Médicaments en sus : choix de l'indication d'une sortie, et page « Produits en sus délivrés » (#en_sus) où l'on complète ce
// qui manque avant la facturation. Les codes viennent du référentiel national (ATIH, ministère de la santé).
"use strict";

/** Liste de choix des indications d'un produit (réponse de /api/indications) : en cours, accès dérogatoires, codes valables
 *  pour tous (hors référentiel, recherche), puis plus prises en charge. */
function choixIndication(d, valeur = "") {
  const option = (i) => `<option value="${esc(i.code)}" title="${esc(i.libelle)}"${i.code === valeur ? " selected" : ""}>${esc(i.code)} – ${esc(i.libelle.length > 150 ? `${i.libelle.slice(0, 150)}…` : i.libelle)}${i.inscription === "*" && !i.tous ? " (inscription à vérifier)" : ""}</option>`;
  const groupe = (titre, ls) => (ls.length ? `<optgroup label="${esc(titre)}">${ls.map(option).join("")}</optgroup>` : "");
  const propres = d.indications.filter((i) => !i.tous), derogatoires = d.derogatoires || [], connu = !valeur || [...d.indications, ...derogatoires].some((i) => i.code === valeur);
  return `<select class="indication" aria-label="Indication du médicament en sus"><option value="">${d.en_sus === false ? "Accès dérogatoire ? (facultatif)" : "Indication…"}</option>${connu ? "" : `<option value="${esc(valeur)}" selected>${esc(valeur)}</option>`}
    ${groupe("Prises en charge en sus", propres.filter((i) => i.en_cours))}${groupe("Accès précoces et compassionnels (AAP, AAC, CPC)", derogatoires)}${d.en_sus === false ? "" : groupe("Autres cas", d.indications.filter((i) => i.tous))}${groupe("Non prises en charge en sus", propres.filter((i) => !i.en_cours))}</select>`;
}

/** Ce qui manque à une sortie pour être facturée (vide : rien). `d` : réponse de /api/indications. Un coûteux de la HAD n'a pas
 *  d'indication ; un produit qui n'a que des accès dérogatoires se délivre aussi dans son AMM, sans rien à déclarer. */
const manqueEnSus = (sejour, indication, d) => [(d.en_sus || d.couteux || d.dmi || indication) && !String(sejour || "").trim() && "séjour", d.en_sus && !indication && "indication"].filter(Boolean).join(" et ");

const RUBRIQUES_EN_SUS = { liste_smr: "liste SMR", derogatoire: "accès dérogatoire", couteux: "coûteux HAD", dmi: "DMI" };

const REGLAGES_EN_SUS = { du: "", au: "", manquantes: false };

async function pageEnSus() {
  const r = lireReglages("en_sus", (etat.enSus ??= { ...REGLAGES_EN_SUS }), REGLAGES_EN_SUS), l = etat.lieu;
  marquerMenu("en_sus", "Contrôler");
  $("#page").innerHTML = `<div class="tete-liste"><h1>Produits en sus délivrés</h1><span class="compte">${esc(l ? l.nom : "")}</span></div>
    <form class="ligne-champs" id="es-form">
      <label class="filtre"><span>Du</span><input type="date" name="du" value="${esc(r.du)}"></label>
      <label class="filtre"><span>Au</span><input type="date" name="au" value="${esc(r.au)}"></label>
      <label class="case"><input type="checkbox" name="manquantes" ${r.manquantes ? "checked" : ""}> À compléter seulement</label>
      <a class="bouton petit" href="#fichcomp">FICHCOMP et lignes de facture</a>
    </form><div id="es-liste"></div>`;
  if (!l) return;
  $("#es-form").addEventListener("submit", (ev) => ev.preventDefault());
  $("#es-form").addEventListener("change", (ev) => {
    const f = ev.currentTarget.elements;
    Object.assign(r, { du: f.du.value, au: f.au.value, manquantes: f.manquantes.checked });
    dessinerEnSus();
  });
  await dessinerEnSus();
}

async function dessinerEnSus() {
  const r = etat.enSus, zone = $("#es-liste");
  noterReglages("en_sus", r, REGLAGES_EN_SUS);
  const p = new URLSearchParams({ du: r.du, au: r.au, magasin_id: etat.lieu.id, manquantes: r.manquantes ? "oui" : "" });
  let d;
  try { d = await api(`/api/en_sus?${p}`); } catch (err) { zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`; return; }
  if (!d.lignes.length) { zone.innerHTML = `<p class="vide">${r.manquantes ? "Rien à compléter." : "Aucun produit en sus délivré."}</p>`; return; }
  const signe = (l) => (l.type === "retour_service" ? -1 : 1), total = d.lignes.reduce((n, l) => n + signe(l) * Number(l.valeur || 0), 0);
  zone.innerHTML = `<p class="discret">${pluriel(d.lignes.length, "ligne")} · ${euros(total)} au PUMP${d.incompletes ? ` · <b class="ac-bas">${d.incompletes} à compléter</b>` : ""}</p>
    <div class="tableau"><table><thead><tr><th>Date</th><th>Bon</th><th>Séjour</th><th>UF</th><th>Activité</th><th>Article</th><th>Désignation</th><th>UCD ou LPP</th><th class="num">Quantité</th><th class="num">Valeur</th><th>Indication</th></tr></thead><tbody>
    ${d.lignes.map((l) => `<tr data-id="${l.id}"><td data-v="${l.le}">${dateFr(l.le.slice(0, 10))}</td><td><a href="#bon/${esc(l.bon)}">${codeHtml(l.bon)}</a>${l.type === "retour_service" ? ` <span class="badge petit">Retour</span>` : ""}</td>
      <td>${esc(l.sejour || "") || (l.type === "sortie" ? `<span class="badge petit alerte">sans séjour</span>` : "")}</td><td>${avecCodes(l.uf)}</td><td>${esc(l.activite)}</td>
      <td><a href="#article/${l.article_id}">${codeHtml(l.code)}</a></td><td><a href="#article/${l.article_id}">${esc(l.designation)}</a></td><td><span class="code-officiel">${esc(l.lpp ? `LPP ${l.lpp}` : l.ucd13 || l.ucd7 || "")}</span>${RUBRIQUES_EN_SUS[l.rubrique] ? ` <span class="badge petit">${RUBRIQUES_EN_SUS[l.rubrique]}</span>` : ""}</td>
      <td class="num">${signe(l) < 0 ? "−" : ""}${esc(enUnites(l.quantite, l.unite_stock))}</td><td class="num">${euros(signe(l) * Number(l.valeur || 0))}</td>
      <td class="es-indication">${l.type !== "sortie" || (["couteux", "dmi"].includes(l.rubrique) && !l.indication) ? "" : `${l.indication ? `<span class="code-officiel">${esc(l.indication)}</span> <span class="es-libelle" title="${esc(l.libelle_indication || "")}">${esc(l.libelle_indication || "")}</span>` : `<span class="badge petit alerte">sans indication</span>`}
        <button type="button" class="petit discret">${l.indication ? "Corriger" : "Choisir"}</button>`}</td></tr>`).join("")}</tbody></table></div>`;
  activerTableau($(".tableau table", zone));
  for (const b of $$(".es-indication button", zone)) {
    const tr = b.closest("tr"), l = d.lignes.find((x) => String(x.id) === tr.dataset.id);
    b.addEventListener("click", async () => {
      const i = await api(`/api/indications?article_id=${l.article_id}&uf_id=${l.uf_id}&le=${l.le.slice(0, 10)}`), td = $(".es-indication", tr);
      td.innerHTML = choixIndication(i, l.indication || "");
      $("select", td).focus();
      $("select", td).addEventListener("change", async (ev) => {
        if (!ev.target.value) return;
        try { await api(`/api/mouvement/${l.id}/indication`, { method: "PUT", body: JSON.stringify({ indication: ev.target.value }) }); await dessinerEnSus(); } catch (err) { td.insertAdjacentHTML("beforeend", `<div class="message erreur">${esc(err.message)}</div>`); }
      });
    });
  }
}
