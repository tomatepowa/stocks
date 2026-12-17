// Séjours reçus du dossier patient : choix du séjour d'une sortie ou d'un retour (n°, IPP, nom, date de naissance), qui
// remplit l'UF et montre à qui l'on délivre ; délivrances sur la fiche d'un séjour. Un établissement sans dossier patient relié
// garde sa saisie libre : rien ne change pour lui.
"use strict";

const STATUTS_SEJOUR = { en_cours: ["En cours", "ok"], prevu: ["Prévu", "attention"], sorti: ["Sorti", "gris"], annule: ["Annulé", "alerte"] };
const SEXES = { F: "F", M: "M" };

/** Identité d'un séjour sur une ligne : patient, naissance, IPP, présence, lieu. */
function identiteSejour(s) {
  const [statut, classe] = STATUTS_SEJOUR[s.statut];
  const lieu = [s.uf && avecCodes(s.uf), s.chambre && `ch. ${esc(s.chambre)}`, s.lit && `lit ${esc(s.lit)}`].filter(Boolean).join(" · ");
  return `<b>${esc(s.patient)}</b> ${[SEXES[s.sexe], s.naissance && `né(e) le ${dateFr(s.naissance)}`, `IPP ${esc(s.ipp)}`].filter(Boolean).join(" · ")}
    <span class="badge petit ${classe}">${statut}${s.statut === "sorti" && s.sortie_le ? ` le ${dateFr(s.sortie_le)}` : ""}</span>${s.statut_identite === "PROV" ? ` <span class="badge petit attention">Identité provisoire</span>` : ""} ${lieu}`;
}

const chercherSejours = (q, filtres) => api(`/api/sejours?${new URLSearchParams({ q, ...filtres })}`);

/** Séjour que désigne exactement un n° de séjour ; à défaut un IPP, s'il n'a qu'un séjour en cours. */
function sejourDesigne(texte, sejours) {
  const enCours = sejours.filter((s) => s.ipp === texte && s.statut === "en_cours");
  return sejours.find((s) => s.numero === texte) || (enCours.length === 1 ? enCours[0] : null);
}

/** Identité du séjour noté sur un bon (vide si on ne la connaît pas). */
async function patientDuBon(b) {
  if (!b.sejour || !b.uf_id) return "";
  const { sejours } = await chercherSejours(b.sejour, { uf_id: b.uf_id });
  const s = sejours.find((x) => x.numero === b.sejour || x.ipp === b.sejour);
  return s ? `<b>${esc(s.patient)}</b>${s.naissance ? `, né(e) le ${dateFr(s.naissance)}` : ""}` : "";
}

/** Champ « Séjour ou IPP » d'un bon : liste des séjours de l'établissement servi, identité sous l'en-tête.
 *  `magasin()` : d'où part le bon ; `surUf()` : l'UF du séjour vient d'être choisie. */
async function activerSejour(form, magasin, surUf) {
  const champ = form.elements.sejour;
  if (!champ) return;
  const filtres = () => ({ ...(magasin() ? { magasin_id: magasin() } : {}) });
  const { relie, regle, regle_dates } = await chercherSejours("", filtres());
  if (!relie || !champ.isConnected) return;
  champ.placeholder = "N°, IPP, nom, date de naissance…";
  const combo = document.createElement("div");
  combo.className = "combo sj-combo";
  champ.replaceWith(combo);
  combo.append(champ);
  combo.insertAdjacentHTML("beforeend", `<div class="combo-liste" hidden></div>`);
  $(".ac-tete", form).insertAdjacentHTML("afterend", `<div class="sj-identite" hidden></div>`);
  const liste = $(".combo-liste", combo), zone = $(".sj-identite", form);
  let options = [], courant = -1, minuterie, tour = 0;

  const montrer = (html, classe = "") => { zone.className = `sj-identite ${classe}`; zone.innerHTML = html; zone.hidden = !html; };
  const dessiner = () => {
    liste.innerHTML = options.map((s, i) => `<div class="combo-option${i === courant ? " active" : ""}" data-i="${i}"><b>${esc(s.numero)}</b> ${identiteSejour(s)}</div>`).join("")
      || `<div class="combo-pied">Aucun séjour ne correspond</div>`;
    liste.hidden = false;
  };
  const poserUf = async (s) => {
    remplirCombo("uf_id", s.uf_id, s.uf, form);
    await surUf();
    retenir(s);
  };
  // Séjour retenu : qui c'est ; si le patient n'est pas là aujourd'hui (sortie seulement : un retour suit souvent son départ), ou
  // si l'UF du bon n'est pas la sienne, le dire (le bloc, un plateau technique restent possibles).
  const retenir = (s) => {
    form._sejour = s;
    form._ecartSejour = form._type === "sortie" && regle_dates !== "non" && s.ecart ? `Hors des dates du séjour : ${s.ecart}` : "";
    const bloque = form._ecartSejour && regle_dates === "bloquer";
    const uf = form.elements.uf_id.value, autre = uf && s.uf_id && String(s.uf_id) !== uf && !form._bon;
    montrer(identiteSejour(s) + (form._ecartSejour ? ` <span class="sj-autre">⚠ ${esc(form._ecartSejour)}${bloque ? " : la sortie sera refusée" : ""}</span>` : "") + (autre ? ` <span class="sj-autre">UF du bon différente <button type="button" class="petit">Prendre celle du séjour</button></span>` : ""), bloque ? "sj-inconnu" : autre || form._ecartSejour || s.statut !== "en_cours" ? "sj-attention" : "");
    const b = $("button", zone);
    if (b) b.addEventListener("click", () => poserUf(s));
  };
  const choisir = async (s) => {
    liste.hidden = true;
    champ.value = s.numero;
    if (!form.elements.uf_id.value && s.uf_id) await poserUf(s); else retenir(s);
  };
  // Tapé ou scanné sans passer par la liste : reconnu s'il est exact, sinon signalé.
  const verifier = async () => {
    const texte = champ.value.trim(), moi = ++tour;
    form._sejour = null;
    form._ecartSejour = "";
    if (!texte) { montrer(""); return; }
    const s = sejourDesigne(texte, (await chercherSejours(texte, filtres())).sejours);
    if (moi !== tour) return;
    if (s) await choisir(s);
    else montrer(regle === "non" ? "" : `Séjour « ${esc(texte)} » inconnu du dossier patient${regle === "obligatoire" ? " : la sortie sera refusée" : " : vérifiez le n°, ou continuez sans"}`, "sj-inconnu");
  };
  champ.addEventListener("input", () => {
    clearTimeout(minuterie);
    minuterie = setTimeout(async () => {
      const texte = champ.value.trim(), moi = ++tour;
      if (texte.length < 2) { liste.hidden = true; return; }
      const r = await chercherSejours(texte, filtres());
      if (moi !== tour || document.activeElement !== champ) return;
      options = r.sejours; courant = -1;
      dessiner();
    }, 200);
  });
  champ.addEventListener("keydown", (ev) => {
    if (liste.hidden) return;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (options.length) { courant = (courant + (ev.key === "ArrowDown" ? 1 : -1) + options.length) % options.length; dessiner(); }
    } else if (ev.key === "Enter" && (courant >= 0 || options.length === 1)) choisir(options[Math.max(courant, 0)]);
    else if (ev.key === "Escape") liste.hidden = true;
  });
  liste.addEventListener("mousedown", (ev) => {
    const o = ev.target.closest("[data-i]");
    if (o) { ev.preventDefault(); choisir(options[Number(o.dataset.i)]); }
  });
  champ.addEventListener("blur", () => { liste.hidden = true; });
  champ.addEventListener("change", verifier);
  form.elements.uf_id.addEventListener("change", () => { if (form._sejour) retenir(form._sejour); });
  if (champ.value) await verifier();
}

/** Délivrance un jour où le patient n'était pas là (même règle que `ecart_dates_sejour`, au jour près). */
const horsSejour = (s, m) => m.type === "sortie" && !!s.entree_le && (m.le.slice(0, 10) < s.entree_le.slice(0, 10) || (!!s.sortie_le && m.le.slice(0, 10) > s.sortie_le.slice(0, 10)));

/** Fiche d'un séjour : ce qui lui a été délivré, et une sortie à préparer pour lui. */
async function dessinerSejour(s) {
  const zone = $("#bloc-sejour");
  const lignes = s.etablissement_id ? await api(`/api/e/mouvement?${new URLSearchParams({ sejour: s.numero, limit: 500, _cols: "bon_id" })}`) : [];
  if (!zone || !zone.isConnected) return;
  const serie = lignes.some((m) => m.numero_serie);
  zone.innerHTML = `<div class="prix-connus-tete cd-tete"><strong>${lignes.length ? pluriel(lignes.length, "ligne délivrée ou rendue").replace("délivrée ou rendues", "délivrées ou rendues") : "Rien de délivré à ce séjour"}</strong><span class="espace"></span>
      ${s.statut === "annule" ? "" : `<a class="bouton" href="#preparer?type=sortie&amp;sejour_id=${s.id}">Délivrer</a><a class="bouton" href="#preparer?type=retour_service&amp;sejour_id=${s.id}">Reprendre</a>`}</div>
    ${lignes.length ? `<div class="tableau"><table><thead><tr><th>Date</th><th>Bon</th><th>Article</th><th>Désignation</th><th>Lot</th>${serie ? "<th>N° de série</th>" : ""}<th>UF</th><th class="num">Quantité</th></tr></thead><tbody>
      ${lignes.map((m) => `<tr><td data-v="${m.le}">${dateFr(m.le)}${horsSejour(s, m) ? ` <span class="badge petit attention">Hors dates</span>` : ""}</td><td><a href="#bon/${m.bon_id}">${codeHtml(decouper(m._l_bon_id || "")[0] || `bon ${m.bon_id}`)}</a>${m.type === "retour_service" ? ` <span class="badge petit">Retour</span>` : ""}</td>
        <td><a href="#article/${m.article_id}">${codeHtml(decouper(m._l_article_id)[0])}</a></td><td>${esc((lireArticle(m._l_article_id) || { lib: decouper(m._l_article_id)[1] }).lib)}</td><td>${esc(m.lot || "")}</td>${serie ? `<td>${esc(m.numero_serie || "")}</td>` : ""}
        <td>${avecCodes(m._l_uf_id || "")}</td><td class="num">${m.type === "retour_service" ? "−" : ""}${esc(enUnites(m.quantite, m.unite_stock))}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
  activerTableau($(".tableau table", zone));
}
