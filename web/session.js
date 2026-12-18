// Qui utilise ce poste : connexion, droits, session qui expire, changement d'utilisateur. Une session perdue pendant une saisie se
// rouvre par-dessus, sans rien perdre ; une autre personne, elle, repart toujours d'une page neuve.
"use strict";

/** La personne connectée (`GET /api/moi`) ; null avant la connexion. */
let moi = null;

/** Ai-je ce droit ? Le nom est celui du serveur (`src/socle/droit.rs` ; un test Rust vérifie ceux qui sont écrits dans `web/`). Un bouton
 *  dépend du droit de l'action qu'il déclenche, jamais d'un profil. L'écran prévient seulement : c'est le serveur qui refuse. */
const peut = (droit) => !!moi && moi.droits.includes(droit);

const nomDe = (c) => [c.prenom, c.nom].filter(Boolean).join(" ");
const compteAffiche = () => (moi ? moi.id : null);

/** Tout appel à l'API passe ici. Session perdue : on se reconnecte, puis la même demande repart (le serveur l'avait refusée avant de
 *  la lire). `X-Compte` : le serveur refuse si quelqu'un d'autre s'est connecté entre-temps dans ce navigateur. */
async function requete(url, options = {}) {
  for (;;) {
    const r = await fetch(url, { ...options, headers: { ...options.headers, ...(moi ? { "X-Compte": moi.id } : {}) } });
    dernierAppel = Date.now();
    if (r.status !== 401) return r;
    const d = await r.json().catch(() => null);
    await seReconnecter((d && d.erreur) || "Votre session a expiré");
  }
}

/** Appel sans rien présumer de la session : rend { ok, statut, d }. */
async function appelSession(methode, url, corps) {
  try {
    const r = await fetch(url, { method: methode, ...(corps ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps) } : {}) });
    return { ok: r.ok, statut: r.status, d: await r.json().catch(() => null) };
  } catch {
    return { ok: false, statut: 0, d: { erreur: "Serveur injoignable" } };
  }
}

// ------------------------------------------------------------------ Ouvrir le logiciel

/** Au démarrage : attend que quelqu'un soit connecté, avec un mot de passe à lui. */
async function identifier() {
  for (;;) {
    const { ok, statut, d } = await appelSession("GET", "/api/moi");
    if (ok && d.mot_de_passe_provisoire && !EN_TUNNEL) await changerMotDePasse({ oblige: true });
    else if (ok) { moi = d; break; }
    else if (statut !== 401) throw new Error((d && d.erreur) || `Erreur ${statut}`);
    else if (EN_TUNNEL) await window.top.seReconnecter("Votre session a expiré");
    else await pageConnexion();
  }
  noterCompte(moi.id);
  // Les fiches récentes du « Aller à… » sont celles de la personne, pas du poste.
  if (prefs.lire("recentsDe", null) !== moi.id) { prefs.ecrire("recents", []); prefs.ecrire("recentsDe", moi.id); }
  document.body.classList.remove("hors-session");
  dessinerMoi();
}

const champsConnexion = (identifiant) => `
    <label class="champ"><span>Identifiant</span><input type="text" name="identifiant" autocomplete="username" autocapitalize="none" spellcheck="false" required
      ${identifiant ? `value="${esc(identifiant)}" readonly tabindex="-1"` : "autofocus"}></label>
    <label class="champ"><span>Mot de passe</span><input type="password" name="mot_de_passe" autocomplete="current-password" required ${identifiant ? "autofocus" : ""}></label>
    <p class="message erreur" role="alert" hidden></p>`;

/** Branche un formulaire de connexion : `suite` est appelée une fois la session ouverte. */
function activerConnexion(form, suite) {
  const message = $(".message", form), bouton = $("button.principal, button.cx-entrer", form);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (bouton.disabled) return;
    bouton.disabled = true;
    const { identifiant, mot_de_passe } = form.elements;
    const { ok, d } = await appelSession("POST", "/api/session", { identifiant: identifiant.value, mot_de_passe: mot_de_passe.value });
    bouton.disabled = false;
    mot_de_passe.value = "";
    message.hidden = ok;
    if (ok) return suite();
    message.textContent = (d && d.erreur) || "Connexion impossible";
    mot_de_passe.focus();
  });
}

/** Pourquoi le retour de l'annuaire n'a pas ouvert de session (`?refus=`, `routes/comptes.rs`). */
const REFUS_ANNUAIRE = {
  inconnu: "L'annuaire vous a reconnu, mais aucun compte actif ne vous correspond ici : demandez à une personne qui gère les comptes",
  annuaire: "L'annuaire de l'établissement ne répond pas, ou refuse : réessayez, ou utilisez un compte local",
  abandon: "Connexion interrompue ou trop longue : recommencez",
};

/** Page de connexion ; se termine quand une session est ouverte. */
async function pageConnexion() {
  moi = null;
  const { d: moyens } = await appelSession("GET", "/api/session");
  const refus = new URLSearchParams(location.search).get("refus");
  if (refus) history.replaceState(null, "", "/");
  document.body.classList.add("hors-session");
  $("#page").innerHTML = `<form class="connexion"><h1><span class="marque-logo">S</span> Stocks pharmacie et économat</h1>
    ${moyens && moyens.oidc ? `<a class="bouton principal cx-annuaire" href="/api/session/oidc">Se connecter avec ${esc(moyens.oidc)}</a><p class="cx-ou"><span>ou avec un compte local</span></p>` : ""}
    ${champsConnexion("")}<button class="${moyens && moyens.oidc ? "" : "principal "}cx-entrer">Se connecter</button>
    ${moyens && moyens.ldap ? `<p class="aide-champ">L'identifiant et le mot de passe sont ceux de votre poste, si votre compte est relié à l'annuaire.</p>` : ""}
    <p class="aide-champ">Mot de passe oublié : une personne qui gère les comptes vous en donne un provisoire.</p></form>`;
  const form = $("#page form.connexion");
  if (refus) { const m = $(".message", form); m.textContent = REFUS_ANNUAIRE[refus] || REFUS_ANNUAIRE.abandon; m.hidden = false; }
  form.elements.identifiant.focus();
  return new Promise((rendre) => activerConnexion(form, () => { noterActivite(true); rendre(); }));
}

// ------------------------------------------------------------------ Session perdue pendant le travail

let reconnexion = null;

/** Redemande le mot de passe par-dessus la page (et ses fenêtres), qui est masquée et garde sa saisie. Se termine quand la même
 *  personne est reconnectée ; pour une autre, la page repart de zéro. */
function seReconnecter(raison) {
  if (EN_TUNNEL) return window.top.seReconnecter(raison).then(rafraichirMoi);
  if (!reconnexion) reconnexion = ouvrirReconnexion(raison).finally(() => { reconnexion = null; });
  return reconnexion;
}

function ouvrirReconnexion(raison) {
  if (!moi) return new Promise(() => repartir());  // page d'accueil pas encore ouverte
  const d = document.createElement("dialog"), annuaire = moi.origine === "oidc";
  d.className = "session";
  d.innerHTML = `<form class="connexion"><h2>${esc(nomDe(moi))}</h2><p class="raison">${esc(raison)}.${toutesLesSaisies() ? " Votre saisie est conservée." : ""}</p>
    ${annuaire ? `<p class="message" role="status" hidden></p>` : champsConnexion(moi.identifiant)}
    <div class="actions"><button type="button" class="discret autre">Changer d'utilisateur${toutesLesSaisies() ? " (abandonne la saisie)" : ""}</button>
      <button class="principal">Se reconnecter</button></div></form>`;
  document.body.append(d);
  d.addEventListener("cancel", (ev) => ev.preventDefault());
  d.addEventListener("keydown", (ev) => { if (ev.key === "Escape") ev.preventDefault(); ev.stopPropagation(); });
  $(".autre", d).addEventListener("click", async () => { await fermerMaSession(); repartir(); });
  let attente = 0;
  return new Promise((rendre) => {
    // Reconnectée : ici, ou dans un autre onglet (`retenter`).
    const verifier = async () => {
      const r = await appelSession("GET", "/api/moi");
      if (!r.ok || r.d.id !== moi.id) return;
      if (r.d.mot_de_passe_provisoire) await changerMotDePasse({ oblige: true });
      noterActivite(true);
      noterCompte(moi.id);
      await rafraichirMoi();
      window.removeEventListener("stocks:compte", verifier);
      d.remove();
      rendre();
    };
    window.addEventListener("stocks:compte", verifier);
    if (annuaire) {
      // L'annuaire s'ouvre dans une fenêtre à part : la page, et sa saisie, restent dessous.
      $("form", d).addEventListener("submit", (ev) => {
        ev.preventDefault();
        const f = window.open("/api/session/oidc?fenetre=oui", "stocks-annuaire", "width=520,height=680");
        const message = $(".message", d), dire = (texte) => { message.textContent = texte; message.hidden = !texte; };
        if (!f) return dire("Le navigateur a bloqué la fenêtre de connexion : autorisez-la pour ce site");
        dire("Identifiez-vous dans la fenêtre qui vient de s'ouvrir.");
        // On ne se fie pas à la fermeture de cette fenêtre : un annuaire peut en couper le lien avec la page.
        clearInterval(attente);
        attente = setInterval(() => (d.isConnected ? verifier() : clearInterval(attente)), 2000);
      });
    } else activerConnexion($("form", d), verifier);
    d.showModal();
  });
}

/** Relit ses droits, ici et dans les fenêtres ouvertes par-dessus. */
async function rafraichirMoi() {
  const r = await appelSession("GET", "/api/moi");
  if (r.ok && moi && r.d.id === moi.id) moi = r.d;
}

/** Saisie en cours dans la page ou dans l'une de ses fenêtres. */
function toutesLesSaisies() {
  return saisieEnCours() || pileTunnels.some((t) => { try { return t.cadre.contentWindow.saisieEnCours(); } catch { return false; } });
}

/** Ferme la session si elle est encore à la personne de cette page, pas à celle qui l'aurait remplacée dans ce navigateur. */
async function fermerMaSession() {
  const r = await appelSession("GET", "/api/moi");
  if (r.ok && moi && r.d.id === moi.id) await appelSession("DELETE", "/api/session");
}

/** Page neuve : rien de ce qui était affiché ou saisi ne passe à la personne suivante. */
function repartir() {
  for (const t of pileTunnels.splice(0)) {
    try { t.cadre.contentWindow.oublierSaisie(); } catch { /* fenêtre pas encore chargée */ }
    t.voile.remove();
  }
  oublierSaisie();
  $("#page").innerHTML = $("#navigation").innerHTML = "";
  location.replace("/");
}
function oublierSaisie() { etat.modifie = false; }

/** Se déconnecter, ou laisser la place à quelqu'un d'autre. */
async function changerUtilisateur() {
  if (toutesLesSaisies() && !(await demander("Quitter sans enregistrer ?\nLa saisie en cours n'est pas enregistrée : elle sera perdue.", "Quitter"))) return;
  const r = await appelSession("DELETE", "/api/session");
  if (!r.ok) { await demanderChoix(`Déconnexion impossible\n${(r.d && r.d.erreur) || "Réessayez."}`, []); return; }
  noterCompte(null);
  repartir();
}

// ------------------------------------------------------------------ Activité du poste, commune à tous ses onglets

let dernierAppel = Date.now(), derniereActivite = Date.now();

function lireActivite() { return Math.max(derniereActivite, Number(prefs.lire("activite", 0)) || 0); }

function noterActivite(force) {
  const t = Date.now();
  if (!force && t - derniereActivite < 10000) return;
  derniereActivite = t;
  prefs.ecrire("activite", t);
}

const posteInactif = () => Date.now() - lireActivite() > ((moi && moi.inactivite_min) || 30) * 60000;

/** Personne n'a touché au poste pendant le délai réglé : la session se ferme, et ce qui est affiché se masque. */
function verrouiller() {
  if (!moi || reconnexion) return;
  if (EN_TUNNEL) { try { window.top.verrouiller(); } catch { /* page fermée */ } return; }
  fermerMaSession();
  seReconnecter(`Poste verrouillé après ${moi.inactivite_min} minutes sans activité`);
}

/** Prévient les autres onglets de qui est connecté. */
function noterCompte(id) { if (!EN_TUNNEL && prefs.lire("compte", null) !== id) prefs.ecrire("compte", id); }

function surveillerSession() {
  for (const ev of ["pointerdown", "keydown", "wheel"]) {
    window.addEventListener(ev, () => { if (moi && !reconnexion) { if (posteInactif()) verrouiller(); else noterActivite(); } }, { capture: true, passive: true });
  }
  // Page rendue telle quelle par « Page précédente » : elle date d'avant.
  window.addEventListener("pageshow", (ev) => { if (ev.persisted) location.reload(); });
  if (EN_TUNNEL) return;
  setInterval(() => {
    if (!moi || reconnexion) return;
    if (posteInactif()) verrouiller();
    // Longue saisie sans rien demander au serveur : lui dire que le poste sert.
    else if (Date.now() - dernierAppel > 120000 && Date.now() - lireActivite() < 120000) requete("/api/moi");
  }, 10000);
  window.addEventListener("storage", (ev) => {
    if (ev.key !== "stocks.compte" || !moi) return;
    window.dispatchEvent(new Event("stocks:compte"));
    if (prefs.lire("compte", null) !== moi.id) seReconnecter("Une autre personne a pris ce poste, ou vous vous êtes déconnecté ailleurs");
  });
}

// ------------------------------------------------------------------ En-tête et mot de passe

function dessinerMoi() {
  const zone = $("#moi");
  zone.hidden = false;
  zone.innerHTML = `<details class="plus-actions"><summary title="${esc(nomDe(moi))} (${esc(moi.identifiant)})"><span class="moi-nom">${esc(nomDe(moi))}</span> ▾</summary>
      <div class="menu-actions"><button type="button" class="moi-prefs">Mes préférences</button>${moi.origine === "local" ? `<button type="button" class="moi-mdp">Changer mon mot de passe</button>` : ""}<button type="button" class="moi-quitter">Se déconnecter</button></div></details>
    <button type="button" class="petit moi-changer" title="Laisser la place à quelqu'un d'autre : ce qui est affiché n'est pas gardé">⇄<span> Changer d'utilisateur</span></button>`;
  $(".moi-prefs", zone).addEventListener("click", () => { $("details", zone).open = false; ouvrirPreferences(); });
  $(".moi-mdp", zone)?.addEventListener("click", () => { $("details", zone).open = false; changerMotDePasse(); });
  for (const b of $$(".moi-quitter, .moi-changer", zone)) b.addEventListener("click", changerUtilisateur);
}

/** Préférences de la personne, gardées par ce poste ; chaque réglage vaut aussitôt. */
function ouvrirPreferences() {
  const d = document.createElement("dialog");
  d.className = "session leger";
  d.innerHTML = `<form class="connexion" method="dialog"><h2>Mes préférences</h2>
    <label class="champ"><span>Ouverture du menu au survol : délai</span>
      <input type="range" name="delai_menu" min="0" max="${DELAIS_MENU.length - 1}" step="1" value="${DELAIS_MENU.indexOf(delaiMenu())}"></label>
    <div class="crans" aria-hidden="true">${DELAIS_MENU.map((x) => `<span>${x.libelle}</span>`).join("")}</div>
    <p class="aide-champ">Temps pendant lequel la souris reste sur un menu avant qu'il s'ouvre. Un clic l'ouvre tout de suite.</p>
    <div class="actions"><button class="principal">Fermer</button></div></form>`;
  document.body.append(d);
  const curseur = $("input", d);
  const montrer = () => {
    curseur.setAttribute("aria-valuetext", DELAIS_MENU[curseur.value].libelle);
    $$(".crans span", d).forEach((s, i) => s.classList.toggle("choisi", i === Number(curseur.value)));
  };
  curseur.addEventListener("input", () => { prefs.ecrire(`delaiMenu.${moi.id}`, DELAIS_MENU[curseur.value].code); montrer(); });
  d.addEventListener("keydown", (ev) => ev.stopPropagation());
  d.addEventListener("close", () => d.remove());
  montrer();
  d.showModal();
}

/** Change son mot de passe. `oblige` : le provisoire doit l'être avant d'aller plus loin. */
function changerMotDePasse({ oblige = false } = {}) {
  const d = document.createElement("dialog");
  d.className = oblige ? "session" : "session leger";
  const champ = (nom, lib, auto) => `<label class="champ"><span>${lib}</span><input type="password" name="${nom}" autocomplete="${auto}" required></label>`;
  d.innerHTML = `<form class="connexion"><h2>${oblige ? "Choisissez votre mot de passe" : "Changer mon mot de passe"}</h2>
    <p class="raison">12 caractères au moins. Une phrase de plusieurs mots convient très bien, sans majuscule ni chiffre obligatoire.</p>
    ${champ("ancien", oblige ? "Mot de passe provisoire" : "Mot de passe actuel", "current-password")}
    ${champ("nouveau", "Nouveau mot de passe", "new-password")}${champ("encore", "Le même, encore une fois", "new-password")}
    <p class="message erreur" role="alert" hidden></p>
    <div class="actions">${oblige ? "" : `<button type="button" class="retour">Retour</button>`}<button class="principal">Enregistrer</button></div></form>`;
  document.body.append(d);
  d.addEventListener("keydown", (ev) => { if (oblige && ev.key === "Escape") ev.preventDefault(); ev.stopPropagation(); });
  if (oblige) d.addEventListener("cancel", (ev) => ev.preventDefault());
  const form = $("form", d), message = $(".message", d);
  return new Promise((rendre) => {
    d.addEventListener("close", () => { d.remove(); rendre(); });
    if (!oblige) $(".retour", d).addEventListener("click", () => d.close());
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const { ancien, nouveau, encore } = form.elements;
      const refuser = (texte) => { message.textContent = texte; message.hidden = false; };
      if (nouveau.value !== encore.value) return refuser("Les deux nouveaux mots de passe sont différents");
      const { ok, statut, d: r } = await appelSession("PUT", "/api/moi/mot_de_passe", { ancien: ancien.value, nouveau: nouveau.value });
      if (ok) return d.close();
      if (statut === 401) { d.close(); return moi ? seReconnecter((r && r.erreur) || "Votre session a expiré") : location.reload(); }
      refuser((r && r.erreur) || "Enregistrement impossible");
    });
    d.showModal();
  });
}
