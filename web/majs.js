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

const dureeMaj = (s) => (s < 60 ? "moins d'une minute" : s < 5400 ? `${Math.round(s / 60)} min` : `${nf.format(Math.round(s / 360) / 10)} h`);

/** Où en est une source en cours : { etape, texte, pourcent (null : durée inconnue), alerte }. */
function avancementMaj(s, repond) {
  const a = s.avancement;
  if (!repond) return { etape: "arret", texte: "Interrompue : le collecteur ne répond plus, il reprendra à son redémarrage", pourcent: null, alerte: true };
  if (!a) return { etape: "debut", texte: "Vérification en cours…", pourcent: null, alerte: false };
  const part = a.total ? Math.min(a.fait / a.total, 1) : null;
  const octets = a.etape === "telechargement";
  const taille = (n) => (n >= 1e9 ? `${nf.format(Math.round(n / 1e7) / 100)} Go` : `${nf.format(Math.round(n / 1e6))} Mo`);
  const referentiel = ((s.referentiels || []).find((r) => r.referentiel === a.detail) || {}).libelle;
  const infos = [];
  if (octets && a.fait) infos.push(a.total ? `${taille(a.fait)} sur ${taille(a.total)}` : taille(a.fait));
  if (!octets && a.lignes) infos.push(`${nf.format(a.lignes)} lignes`);
  // Bloqué ? Téléchargement et envoi progressent sans cesse ; la base, elle, ne dit rien pendant un long calcul.
  const alerte = a.immobile > (octets || a.etape === "envoi" ? 180 : 1800);
  if (alerte) infos.push(`rien n'avance depuis ${dureeMaj(a.immobile)}`);
  else if (part > 0.02 && part < 1 && a.secondes >= 15) infos.push(`encore ${dureeMaj(a.secondes * (1 - part) / part)}`);
  else if (part === null && a.secondes >= 60) infos.push(`depuis ${dureeMaj(a.secondes)}`);
  const nom = { telechargement: "Téléchargement", lecture: "Lecture des fichiers", envoi: "Envoi dans la base", comparaison: "Comparaison avec la version en place", mise_en_place: "Mise en place" }[a.etape];
  return { etape: `${a.etape} ${a.detail || ""}`, texte: [`${nom}${referentiel || a.detail ? ` : ${referentiel || a.detail}` : ""}`, ...infos].join(" · "),
    pourcent: part === null ? null : Math.floor(part * 100), alerte };
}

function barreMaj(s, repond) {
  const v = avancementMaj(s, repond), inconnu = v.pourcent === null;
  return `<div class="mj-avance${v.alerte ? " alerte" : ""}" data-avance="${esc(s.source)}" data-etape="${esc(v.etape)}">
    <div class="mj-jauge${inconnu ? " inconnue" : ""}" role="progressbar" aria-label="${esc(s.libelle)}" aria-valuemin="0" aria-valuemax="100"${inconnu ? "" : ` aria-valuenow="${v.pourcent}"`}><i${inconnu ? "" : ` style="width:${v.pourcent}%"`}></i></div>
    <b class="mj-pourcent">${inconnu ? "" : `${v.pourcent} %`}</b><div class="mj-texte">${esc(v.texte)}</div></div>`;
}

/** Met à jour une barre sur place (le mouvement reste continu) ; elle n'est redessinée que si l'étape change. */
function avancerBarreMaj(el, s, repond) {
  const v = avancementMaj(s, repond);
  if (el.dataset.etape !== v.etape || v.alerte !== el.classList.contains("alerte") || (v.pourcent === null) !== $(".mj-jauge", el).classList.contains("inconnue")) {
    el.outerHTML = barreMaj(s, repond);
    return;
  }
  $(".mj-texte", el).textContent = v.texte;
  if (v.pourcent === null) return;
  $(".mj-jauge", el).setAttribute("aria-valuenow", v.pourcent);
  $(".mj-jauge i", el).style.width = `${v.pourcent}%`;
  $(".mj-pourcent", el).textContent = `${v.pourcent} %`;
}

// Colonnes des référentiels, telles que la fenêtre des modifications les nomme.
const CHAMPS_MAJ = {
  tarif: "Tarif", tarif_depuis: "Tarif depuis le", prix: "Prix public", prix_ht: "Prix HT", date_fin: "Fin de prise en charge", en_sus: "Liste en sus",
  en_sus_depuis: "En sus depuis le", libelle: "Libellé", chemin: "Branche", type_prestation: "Type de prestation", indication: "Indication",
  specialite: "Spécialité", presentation: "Présentation", libelle_atih: "Libellé ATIH", forme: "Forme", voies: "Voies", titulaire: "Titulaire",
  etat: "Autorisation", commercialise: "Commercialisation", taux: "Remboursement", agrement_collectivites: "Agrément collectivités",
  surveillance_renforcee: "Surveillance renforcée", cis: "CIS", cip7: "CIP7", cip13: "CIP13", ucd7: "UCD7", ucd13: "UCD13", code: "Code",
  laboratoire: "Laboratoire", listes: "Listes", inscrit_le: "Inscrit le", radie_le: "Radié le", motif_fin: "Motif de fin", dci: "DCI", code_atc: "Classe ATC",
  niveau: "Niveau", parent: "Classe du dessus", statut: "Statut", debut: "Début", fin: "Fin", mise_a_jour: "Mis à jour le", remise_dispo: "Remise à disposition le",
  lien: "Lien", condition: "Condition", groupe: "Groupe générique", type: "Type", ordre: "Ordre", element: "Élément", code_substance: "Code de la substance",
  substance: "Substance", dosage: "Dosage", reference_dosage: "Pour", nature: "Nature", liaison: "Liaison", avis: "Avis", dossier: "Dossier", motif: "Motif",
  date_avis: "Date de l'avis", valeur: "Valeur", champ: "Champ", classe: "Classe", inscription: "Inscription", produit: "Produit", denomination: "Dénomination",
  exploitant: "Exploitant", publie_le: "Publié le", basic_udi: "IUD-ID de base", nom_commercial: "Nom commercial", designation: "Désignation", modele: "Modèle",
  reference_fabricant: "Réf. fabricant", fabricant: "Fabricant", srn: "SRN", mandataire: "Mandataire", classe_dm: "Classe de DM", legislation: "Législation",
  emdn: "EMDN", sterile: "Stérile", implantable: "Implantable", reutilisable: "Réutilisable", latex: "Latex", actif: "Actif", sur_le_marche: "Sur le marché",
  unite_utilisation: "Unité d'utilisation", conditionnements: "Conditionnements",
};

function valeurMaj(champ, v) {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "oui" : "non";
  if (["tarif", "prix", "prix_ht"].includes(champ)) return `${Number(v).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 4 })} €`;
  if (Array.isArray(v)) return v.join(", ");
  const d = /^(\d{4})-(\d\d)-(\d\d)$/.exec(v);
  return d ? `${d[3]}/${d[2]}/${d[1]}` : String(v);
}

/** Ce qui change sur une ligne du référentiel : [{ champ, avant, apres }], sans les champs restés les mêmes. Ligne
 *  ajoutée ou retirée : ses champs remplis, hors code et désignation (déjà affichés). */
function champsChanges({ avant, apres, code, nom }) {
  const tous = Object.keys(apres || avant);
  if (avant && apres) {
    return tous.filter((k) => JSON.stringify(avant[k]) !== JSON.stringify(apres[k]))
      .map((k) => ({ champ: CHAMPS_MAJ[k] || k, avant: valeurMaj(k, avant[k]), apres: valeurMaj(k, apres[k]) }));
  }
  const ligne = apres || avant, vus = [code, ...String(nom || "").split(" · "), nom];
  return tous.filter((k) => ligne[k] !== null && ligne[k] !== "" && !vus.includes(String(ligne[k])))
    .map((k) => ({ champ: CHAMPS_MAJ[k] || k, avant: null, apres: valeurMaj(k, ligne[k]) }));
}

/** Nos articles touchés par une version, avant → après ; un produit changé sur plusieurs points n'est nommé qu'une fois. */
function tableauArticlesMaj(changements, lien) {
  let dernier = null;
  return `<table><thead><tr><th>Article</th><th>Produit</th><th>Ce qui change</th><th>En place</th><th>Nouvelle version</th></tr></thead>
    <tbody>${changements.map((c) => {
      const meme = dernier === c.reference_id;
      dernier = c.reference_id;
      return `<tr><td>${meme ? "" : `<a href="#article/${c.article_id}" ${lien}>${codeHtml(c.article)} ${esc(c.designation)}</a>`}</td>
        <td>${meme ? "" : `${codeHtml(c.produit)} ${esc(c.laboratoire || "")}`}</td><td>${esc(c.champ)}</td>
        <td>${esc(c.avant || "—")}</td><td><b>${esc(c.apres || "—")}</b></td></tr>`;
    }).join("")}</tbody></table>`;
}

/** Fenêtre des modifications d'une version en attente : nos articles touchés, puis toutes les lignes modifiées, ajoutées et
 *  retirées. Rien n'est appliqué avant son bouton ; rend "appliquer", "ecarter", "passer" ou "" (Retour). `rang` : « 1 sur 3 ». */
async function fenetreMaj(id, rang = "") {
  const { version: v, libelle, changements } = await api(`/api/collecte/version/${id}`);
  if (v.statut !== "en_attente") throw new Error("Cette version a déjà été traitée");
  for (const x of $$("dialog.question")) x.close("");
  const d = document.createElement("dialog"), articles = new Set(changements.map((c) => c.article_id)).size;
  const onglets = [["articles", "Nos articles", articles], ["modifiee", "Modifiées", v.modifiees], ["ajoutee", "Ajoutées", v.ajoutees], ["retiree", "Retirées", v.retirees]];
  let onglet = (onglets.find(([, , n]) => n) || onglets[0])[0], q = "", appel = 0;
  d.className = "question mj-fenetre";
  d.innerHTML = `<div class="mj-cadre"><div class="mj-entete"><h2>${esc(libelle)}${rang ? ` <span class="discret">${esc(rang)}</span>` : ""}</h2>
      <div class="discret">${esc(v.version || "")} · ${nf.format(v.lignes)} lignes</div></div>
    ${v.alerte ? `<p class="recap-alerte">${esc(v.alerte)}</p>` : ""}
    <div class="mj-outils"><div class="onglets-circuit">${onglets.map(([o, nom, n]) =>
      `<button type="button" data-onglet="${o}">${nom} <span class="mj-n">${n === null ? "" : nf.format(n)}</span></button>`).join("")}</div>
      <input type="search" placeholder="Code, désignation…" aria-label="Rechercher dans les modifications"></div>
    <div class="recap-table mj-lignes" tabindex="-1"></div>
    <div class="actions"><button type="button" data-rendre="" autofocus>Retour</button><button type="button" data-rendre="ecarter">Écarter</button>
      ${rang ? `<button type="button" data-rendre="passer">Passer</button>` : ""}
      <button type="button" data-rendre="appliquer" class="principal">${v.alerte ? "Appliquer quand même" : "Appliquer cette version"}</button></div></div>`;
  const zone = $(".mj-lignes", d), recherche = $("input", d);
  const ligne = (l) => `<tr><td><b class="mj-code">${esc(l.code)}</b></td><td>${esc(l.nom || "")}</td><td>${champsChanges(l).map((c) =>
    `<div><span class="discret">${esc(c.champ)}</span> ${c.avant === null ? esc(c.apres) : `${esc(c.avant)} → <b>${esc(c.apres)}</b>`}</div>`).join("")}</td></tr>`;
  const montrer = async (depart = 0) => {
    const moi = ++appel;
    for (const b of $$("[data-onglet]", d)) { b.classList.toggle("actif", b.dataset.onglet === onglet); b.setAttribute("aria-pressed", b.dataset.onglet === onglet); }
    recherche.hidden = onglet === "articles";
    if (onglet === "articles") {
      zone.innerHTML = changements.length ? tableauArticlesMaj(changements, `target="_blank" title="Ouvrir la fiche dans un nouvel onglet"`) : `<p class="vide">Aucun de nos articles n'est touché par cette version.</p>`;
      zone.scrollTop = 0;
      return;
    }
    if (!depart) zone.innerHTML = `<p class="vide">Chargement…</p>`;
    let r;
    try { r = await api(`/api/collecte/version/${id}/lignes?genre=${onglet}&depart=${depart}&q=${encodeURIComponent(q)}`); } catch (err) {
      if (moi === appel) zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`;
      return;
    }
    if (moi !== appel) return;  // onglet ou recherche changés entre-temps
    if (r.trop) { zone.innerHTML = `<p class="vide">Trop de changements pour les montrer un à un. Seuls nos articles touchés sont détaillés.</p>`; return; }
    for (const [o, , n] of onglets.slice(1)) $(`[data-onglet="${o}"] .mj-n`, d).textContent = q ? `${nf.format(r.total[o] || 0)} sur ${nf.format(n)}` : nf.format(n);
    const total = r.total[onglet] || 0, vues = depart + r.lignes.length;
    if (!total) { zone.innerHTML = `<p class="vide">${q ? "Aucune ligne ne répond à cette recherche." : "Aucune ligne."}</p>`; return; }
    if (!depart) {
      zone.innerHTML = `<table><thead><tr><th>Code</th><th>Désignation</th><th>${{ modifiee: "Ce qui change", ajoutee: "Nouvelle ligne", retiree: "Ligne retirée" }[onglet]}</th></tr></thead><tbody></tbody></table>`;
      zone.scrollTop = 0;
    }
    const suite = $(".mj-suite", zone);
    if (suite) suite.remove();
    $("tbody", zone).insertAdjacentHTML("beforeend", r.lignes.map(ligne).join(""));
    if (vues < total) zone.insertAdjacentHTML("beforeend", `<button type="button" class="petit mj-suite" data-depart="${vues}">Afficher la suite (${nf.format(total - vues)})</button>`);
  };
  d.addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.rendre !== undefined) d.close(b.dataset.rendre);
    else if (b.dataset.onglet) { onglet = b.dataset.onglet; montrer(); } else if (b.dataset.depart) { b.disabled = true; montrer(Number(b.dataset.depart)); }
  });
  let attendre;
  recherche.addEventListener("input", () => { clearTimeout(attendre); attendre = setTimeout(() => { q = recherche.value.trim(); montrer(); }, 250); });
  d.addEventListener("keydown", (ev) => ev.stopPropagation());  // pas de raccourci de la page derrière
  document.body.append(d);
  montrer();
  return new Promise((rendre) => {
    d.addEventListener("close", () => { clearTimeout(attendre); d.remove(); rendre(d.returnValue); });
    d.showModal();
  });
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
    await dessinerMaj(true);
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
    const ecarter = async (i) => {
      if (!(await demander("Écarter cette version ?\nElle ne sera plus proposée ; la prochaine version publiée le sera.", "Écarter"))) return false;
      await poster(`/api/collecte/version/${i}/ecarter`);
      return true;
    };
    if (b.dataset.agir === "ecarter") {
      let fait = false;
      await agir(async () => { fait = await ecarter(id); });
      if (fait) message("Version écartée.", "ok");
      return;
    }
    // Rien ne s'applique sans être passé par la fenêtre des modifications ; à la suite s'il y en a plusieurs.
    const ids = id.split(","), bilan = { appliquer: 0, ecarter: 0 };
    await agir(async () => {
      for (const [n, i] of ids.entries()) {
        const choix = await fenetreMaj(i, ids.length > 1 ? `${n + 1} sur ${ids.length}` : "");
        if (!choix) break;
        if (choix === "appliquer") {
          message("Mise en place de la nouvelle version…", "ok");
          for (const x of $$(".mj-attente button, [data-agir=relire]")) x.disabled = true;  // rendus quand la page se redessine
          await poster(`/api/collecte/version/${i}/appliquer`, { _confirme: true });  // l'alerte était dans la fenêtre
          bilan.appliquer++;
        }
        if (choix === "ecarter" && await ecarter(i)) bilan.ecarter++;
      }
    });
    const s = (n) => (n > 1 ? "s" : ""), dit = [[bilan.appliquer, "appliquée"], [bilan.ecarter, "écartée"]].filter(([n]) => n).map(([n, m]) => `${n} version${s(n)} ${m}${s(n)}`);
    if (dit.length) message(`${dit.join(", ")}.`, "ok");
  });
  $("#mj-corps").addEventListener("change", (ev) => {
    const s = ev.target;
    if (s.dataset.rythme) agir(() => poster(`/api/collecte/source/${s.dataset.rythme}`, s.value ? { actif: true, rythme_jours: Number(s.value) } : { actif: false }, "PUT"));
    if (s.dataset.application) agir(() => poster(`/api/collecte/referentiel/${s.dataset.application}`, { application: s.value }, "PUT"));
  });
  await dessinerMaj(true);
}

/** `tout` : redessiner la page ; sinon, seulement les barres tant que rien d'autre n'a changé (une liste ouverte le reste). */
async function dessinerMaj(tout) {
  const zone = $("#mj-corps");
  if (!zone) return;
  let d;
  clearTimeout(etat.suiviMaj);
  const suivre = () => { clearTimeout(etat.suiviMaj); etat.suiviMaj = setTimeout(dessinerMaj, 3000); };
  try { d = await api("/api/collecte"); } catch (err) {
    if (!zone.isConnected) return;
    // Serveur relancé pendant le suivi : la page reste affichée et réessaie.
    if (tout !== true) { message("Le serveur ne répond pas, nouvel essai…", "erreur"); etat.coupureMaj = true; suivre(); return; }
    zone.innerHTML = `<p class="message erreur">${esc(err.message)}</p>`;
    return;
  }
  if (!zone.isConnected) return;
  if (etat.coupureMaj) { etat.coupureMaj = false; message(""); }
  // Vérification en cours : la page suit toute seule.
  if (d.sources.some((s) => s.en_cours || s.demandee) || d.depots.length) suivre();
  const signature = JSON.stringify({ ...d, vu_le: d.repond ? null : d.vu_le, sources: d.sources.map((s) => ({ ...s, avancement: null })) });
  if (tout !== true && signature === etat.signatureMaj) {
    for (const s of d.sources) {
      const el = $(`[data-avance="${s.source}"]`, zone);
      if (el) avancerBarreMaj(el, s, d.repond);
    }
    return;
  }
  etat.signatureMaj = signature;
  $("#mj-active").checked = d.active;
  $("#mj-etat").innerHTML = d.repond ? `<span class="badge ok">Collecteur en marche</span>`
    : `<span class="badge alerte" title="À lancer sur le serveur : docker compose --profile collecte up -d">Collecteur ${d.vu_le ? `arrêté, vu le ${quandMaj(d.vu_le)}` : "pas encore lancé"}</span>`;

  const attente = d.sources.flatMap((s) => s.referentiels.filter((r) => r.attente).map((r) => ({ ...r.attente, nom: r.libelle })));
  attente.sort((a, b) => b.articles - a.articles);
  const ouverts = new Set($$("tr.mj-detail", zone).map((x) => x.dataset.version));
  const aValider = attente.length ? `<div class="mj-titre"><h2>À valider</h2>
      ${attente.length > 1 ? `<button type="button" class="petit" data-agir="relire" data-id="${attente.map((v) => v.id).join(",")}" title="Une fenêtre après l'autre, chacune à appliquer, passer ou écarter">Tout relire (${attente.length})</button>` : ""}</div>
    <div class="tableau"><table class="mj-attente"><thead><tr><th>Référentiel</th><th>Nouvelle version</th><th>Lignes</th><th>Nos articles</th><th></th></tr></thead>
    <tbody>${attente.map((v) => `<tr data-version="${v.id}"><td><b>${esc(v.nom)}</b></td>
      <td>${esc(v.version || "")}<div class="discret">reçue le ${quandMaj(v.recue_le)}</div></td>
      <td>${esc(ecartsMaj(v))}<div class="discret">sur ${nf.format(v.lignes)}</div>${v.alerte ? `<div class="badge petit alerte">${esc(v.alerte)}</div>` : ""}</td>
      <td>${v.articles ? `<b>${nf.format(v.articles)}</b> article${v.articles > 1 ? "s" : ""} touché${v.articles > 1 ? "s" : ""}` : `<span class="discret">aucun touché</span>`}</td>
      <td class="mj-actions"><button type="button" class="petit principal" data-agir="relire" data-id="${v.id}">Voir et appliquer…</button>
        <button type="button" class="petit" data-agir="ecarter" data-id="${v.id}">Écarter</button></td></tr>`).join("")}</tbody></table></div>`
    : `<p class="mj-rien">Aucune nouvelle version à valider.</p>`;

  const rythmes = [[1, "chaque jour"], [7, "chaque semaine"], [30, "chaque mois"], ["", "à la demande"]];
  const etatSource = (s) => {
    if (s.en_cours) return barreMaj(s, d.repond);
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
}

/** Déplie sous la ligne ce que la version change pour nos produits (avant → après). */
async function voirChangements(bouton, id) {
  const ligne = bouton.closest("tr"), suivante = ligne.nextElementSibling;
  if (suivante && suivante.classList.contains("mj-detail")) { suivante.remove(); return; }
  let d;
  try { d = await api(`/api/collecte/version/${id}`); } catch (err) { message(err.message, "erreur"); return; }
  if (!ligne.isConnected) return;
  ligne.insertAdjacentHTML("afterend", `<tr class="mj-detail" data-version="${esc(id)}"><td colspan="${ligne.children.length}">${tableauArticlesMaj(d.changements, `data-tunnel="1"`)}</td></tr>`);
}
