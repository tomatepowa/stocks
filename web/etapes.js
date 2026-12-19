// Le parcours du produit : lieu de travail (une pharmacie ou un économat), menu par étapes et accueil « À faire ».
// Un compteur de l'accueil est le nombre de lignes de la liste qu'il ouvre : même adresse, mêmes filtres.
"use strict";

// ------------------------------------------------------------------ Métier (pharmacie, économat, bloc, comptabilité…)

/** Métier choisi sur ce poste (table `metier`) : menu à sa mesure, types de produits et lieux de travail. Ce n'est pas un
 *  droit : tout reste accessible par « Tout le menu » (☰) et Ctrl K. Plus tard, chaque profil d'utilisateur aura ses métiers. */
function choisirMetier() {
  const voulu = prefs.lire("metier", null);
  etat.metier = etat.metiers.find((m) => m.code === voulu) || etat.metiers[0] || null;
}

/** Menus proposés (`metier.menu`) : pages gardées, ou retirées du menu complet. Un espace vidé disparaît. */
const MENUS = {
  complet: null,
  pharmacie: { retirer: [] },
  economat: { retirer: ["recevoir_depot", "convention_depot", "suivi_depot", "depots", "rendre_depot", "recevoir_pret", "prets", "pose_pret", "rendre_pret", "hybrides", "poses", "ruptures", "registre", "admin_pui", "rappel", "en_sus", "fichcomp", "sejour", "risque_service",
    "carte_referentiels", "referentiel", "source_externe", "mises_a_jour", "import", "codes", "societes", "echanges", "connexion", "uf_externe"] },
  bloc: { garder: ["achats", "commande", "article_magasin", "attendues", "receptionner", "retour_fournisseur", "convention_depot", "suivi_depot", "recevoir_depot", "depots", "rendre_depot", "recevoir_pret", "prets", "pose_pret", "rendre_pret", "reception", "vue_stock", "stock", "lot", "mouvement", "inventaire", "deplacement", "destruction",
    "sortie", "retour_service", "transfert", "distributions", "sejour", "rappel", "article", "reference", "fournisseur"] },
  comptabilite: { garder: ["commande", "tarifs", "prix_modifie", "reception", "vue_stock", "stock", "convention_depot", "suivi_depot", "depots", "prets", "hybrides", "poses", "mouvement", "distributions", "valorisation", "cessions",
    "article", "famille", "fournisseur", "etablissement", "entite_juridique", "compte_entite"] },
};

/** Menu du métier : le menu complet, trié selon son modèle. */
function groupesMetier(tout) {
  const modele = etat.metier && MENUS[etat.metier.menu];
  if (!modele) return tout;
  const garde = (nom) => (modele.garder ? modele.garder.includes(nom) : !modele.retirer.includes(nom));
  return new Map([...tout].map(([g, l]) => [g, l.filter((e) => garde(e.nom))]).filter(([, l]) => l.length));
}

/** Listes ouvertes sur les types de produits du métier (filtre « Métier », à retirer d'un clic). */
const LISTES_DU_METIER = new Set(["article", "reference", "stock", "lot", "mouvement", "article_magasin", "dotation", "suivi_depot", "prix_modifie"]);
const naturesMetier = () => {
  const n = (etat.metier && etat.metier.natures) || [];
  return n.length && etat.natures.some((x) => x.actif && !n.includes(x.code)) ? n : [];
};

function dessinerMetier() {
  const el = $("#metier");
  el.innerHTML = etat.metiers.map((m) => `<option value="${esc(m.code)}" ${m === etat.metier ? "selected" : ""}>${esc(m.libelle)}</option>`).join("");
  el.hidden = etat.metiers.length < 2;
  el.title = `Mon métier : menu, accueil, types de produits et lieux de travail à sa mesure${etat.metier && etat.metier.description ? `\n${etat.metier.description}` : ""}`;
  el.onchange = async () => {
    if (etat.modifie && !(await demander("Abandonner la saisie en cours ?\nElle n'est pas enregistrée.", "Abandonner"))) { el.value = etat.metier.code; return; }
    etat.modifie = false;
    prefs.ecrire("metier", el.value);
    location.assign("/");  // tout repart du métier choisi : menu, lieux, listes
  };
}

// ------------------------------------------------------------------ Lieu de travail

/** Listes ouvertes d'office sur le lieu de travail (filtre « Lieu », à retirer d'un clic). */
const LISTES_DU_LIEU = new Set(["commande", "reception", "bon", "stock", "mouvement", "article_magasin", "magasin", "convention_depot", "suivi_depot"]);

/** Lieux de travail : les magasins livrés par les fournisseurs, regroupés comme pour les commandes (réserve,
 *  frigo et coffre d'une même pharmacie font un seul lieu), et les armoires ou arsenaux des rôles du métier (bloc),
 *  chacun à part. Le métier ne garde que les magasins de ses rôles. `id` : magasin qui représente le lieu. */
async function chargerLieux() {
  const roles = (etat.metier && etat.metier.roles) || [];
  let magasins = await api("/api/e/magasin?_livrable=oui&actif=true");
  const services = roles.filter((r) => (etat.roles.find((x) => x.code === r) || {}).type === "service");
  if (services.length) magasins = magasins.concat((await api("/api/e/magasin?actif=true&type=service")).filter((m) => services.includes(m.role)));
  if (roles.length) magasins = magasins.filter((m) => roles.includes(m.role));
  // Profil donné sur un périmètre : on ne travaille que là où l'on voit le stock.
  if (moi.magasins) magasins = magasins.filter((m) => moi.magasins.includes(m.id));
  magasins.sort((a, b) => a.id - b.id);
  const lieux = new Map();
  for (const m of magasins) {
    const cle = m.type === "service" ? `service/${m.id}` : [m.type, m.etablissement_id, m.pui_id].join("/");
    if (!lieux.has(cle)) lieux.set(cle, { id: m.id, type: m.type, pui_id: m.pui_id, etablissement_id: m.etablissement_id,
      recoit: m.approvisionnement !== "magasin", site: decouper(m._l_etablissement_id)[1], pui: decouper(m._l_pui_id)[1], libelle: m.libelle, magasins: new Set() });
    lieux.get(cle).magasins.add(m.id);
  }
  etat.lieux = [...lieux.values()];
  for (const l of etat.lieux) {
    const seul = etat.lieux.filter((x) => x.pui_id === l.pui_id).length === 1;
    l.nom = l.type === "service" ? `${l.libelle} (${l.site})` : l.type === "economat" ? `Économat ${l.site}` : seul ? l.pui : `${l.pui} (${l.site})`;
  }
  const voulu = prefs.lire("lieu", null);
  etat.lieu = etat.lieux.find((l) => l.id === voulu) || etat.lieux[0] || null;
}

const lieuDuMagasin = (id) => (etat.lieux || []).find((l) => l.magasins.has(Number(id)));

function dessinerLieu() {
  const el = $("#lieu");
  const options = (titre, type) => {
    const l = etat.lieux.filter((x) => x.type === type).sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
    return l.length ? `<optgroup label="${titre}">${l.map((x) => `<option value="${x.id}" ${x === etat.lieu ? "selected" : ""}>${esc(x.nom)}</option>`).join("")}</optgroup>` : "";
  };
  el.innerHTML = options("Pharmacies", "pui") + options("Économats", "economat") + options("Blocs et services", "service");
  el.hidden = !etat.lieu;
  el.onchange = async () => {
    if (etat.modifie && !(await demander("Abandonner la saisie en cours ?\nElle n'est pas enregistrée.", "Abandonner"))) { el.value = etat.lieu.id; return; }
    etat.modifie = false;
    etat.lieu = etat.lieux.find((l) => String(l.id) === el.value);
    prefs.ecrire("lieu", etat.lieu.id);
    // Tout ce qui était réglé sur l'ancien lieu repart sur le nouveau.
    for (const nom of Object.keys(etat.memo)) if (LISTES_DU_LIEU.has(nom) || etat.memo[nom].passage) delete etat.memo[nom];
    etat.nav = { cle: null };
    delete etat.achats; delete etat.ruptures; delete etat.reception; delete etat.registre; delete etat.adminPui; delete etat.vueStock;
    // Une liste ou une commande de l'ancien lieu n'a plus de sens ici ; une fiche de référentiel, si.
    const [nom, id] = etat.hash.slice(1).split("?")[0].split("/");
    const fiche = id && id !== "nouveau" && (!LISTES_DU_LIEU.has(nom) || nom === "magasin") && nom !== "receptionner";
    if (!fiche && (etat.hash.includes("?") || nom === "receptionner" || LISTES_DU_LIEU.has(nom))) {
      const but = `#${nom}`;
      if (etat.hash !== but) { location.hash = but; return; }
    }
    router();
  };
}

// ------------------------------------------------------------------ Listes ouvertes par une adresse (#fichier?filtre=…)

/** Filtres qui ne sont pas des champs de la fiche : libellé de leur pastille. */
const FILTRES_SPECIAUX = {
  _lieu: (v) => `Lieu : ${(lieuDuMagasin(v) || {}).nom || v}`,
  _livree: (v) => `Livrée à : ${(lieuDuMagasin(v) || {}).nom || v}`,
  _service: () => "Commandes du bloc et des services",
  _gros: () => "Gros écarts",
  _attendue: (v) => (v === "retard" ? "Livraison en retard" : "À livrer"),
  _a_envoyer: () => "Bon à envoyer",
  _rupture: (v) => `En rupture : ${(lieuDuMagasin(v) || {}).nom || v}`,
  _a_remplir: (v) => `À réapprovisionner par : ${(lieuDuMagasin(v) || {}).nom || v}`,
  _pret: (v) => (v === "depasse" ? "Prêts dont l'intervention est passée" : "Prêts en attente de pose"),
  _suivi: () => "Sous convention ou en dépôt",
  _natures: (v) => `Métier : ${v.split(",").map((c) => (etat.natures.find((n) => n.code === c) || {}).libelle || c).join(", ")}`,
};

/** Période d'office d'une liste, à changer d'un clic. */
const PERIODES_LISTES = { prix_modifie: { ":le": "mois" } };

/** Filtres d'une liste ouverte par une adresse. Le lieu de travail s'ajoute, sauf « _lieu= » vide. */
function filtresAdresse(nom, requete = "") {
  const f = LISTES_DU_LIEU.has(nom) && etat.lieu ? { _lieu: String(etat.lieu.id) } : {};
  Object.assign(f, PERIODES_LISTES[nom]);
  if (LISTES_DU_METIER.has(nom) && naturesMetier().length) f._natures = naturesMetier().join(",");
  Object.assign(f, Object.fromEntries(new URLSearchParams(requete)));
  delete f.etape; delete f.q; delete f.tri; delete f._voir;
  for (const k of Object.keys(f)) if (f[k] === "lieu") f[k] = etat.lieu ? String(etat.lieu.id) : "";
  for (const k of Object.keys(f)) if (f[k] === "") delete f[k];
  return f;
}

/** Filtres envoyés au serveur : les périodes relatives (« mois », « 7j »…) deviennent des dates (« Périmé au » compris). */
function parametresListe(filtres) {
  const p = { ...filtres };
  for (const k of Object.keys(p)) if (k[0] === ":") p[k] = resoudrePeriode(p[k], jourDePeriode(k));
  return new URLSearchParams(p);
}

/** Colonnes des prêts en attente : ce qui dit pour quand, et qui les a prêtés. */
const VOIR_PRETS = "intervention_le,commentaire,article_id,article_id.designation,lot,numero_serie,peremption,quantite,magasin_id,deposant_id,pret_id";

/** Règle les filtres d'une liste selon son adresse. Ceux qui viennent d'un lien ne durent que le temps d'y
 *  travailler : gardés au retour d'une fiche, oubliés quand on rouvre la liste par le menu. */
function preparerListe(nom, requete, ancien) {
  if (etat.hash === ancien && etat.memo[nom]) return;  // même page redessinée
  if (requete) {
    if (etat.memo[nom] && requeteListe(nom) === requete) return;  // retour sur la liste telle qu'on l'a laissée
    const p = new URLSearchParams(requete), tri = p.get("tri");
    // `_voir=col,col` : colonnes de la vue que le lien ouvre (poses à régulariser : séjour, déposant, valeur), sauf choix du poste.
    etat.memo[nom] = { filtres: filtresAdresse(nom, requete), q: p.get("q") || "", vu: true, passage: true, etape: p.get("etape"), voir: p.get("_voir") || (p.get("_pret") ? VOIR_PRETS : ""),
      tri: tri && champDe(etat.entites[nom], tri.replace("-", "")) ? { col: tri.replace("-", ""), sens: tri[0] === "-" ? -1 : 1 } : null };
  } else if (etat.memo[nom] && etat.memo[nom].passage) {
    const [avant, id] = (ancien || "").slice(1).split("?")[0].split("/");
    if (avant !== nom || !id) delete etat.memo[nom];
  }
}

/** Ce qu'on vient faire sur une liste de travail en attente : [libellé, adresse]. */
function actionListe(nom, f) {
  if (f._pret) return ["Poser un DMI prêté", "#receptionner?regime=pose"];
  if (nom === "stock" && f.regime === "depot") return ["Recevoir un dépôt", "#receptionner?regime=depot"];
  if (nom === "suivi_depot") return ["Recevoir un dépôt", "#receptionner?regime=depot"];
  if (nom === "stock" && f[":peremption"] === "depasse") return ["Retirer les périmés", "#preparer?type=destruction&perimes=oui"];
  if (nom === "article_magasin" && f._a_remplir) return ["Remplir les armoires", "#preparer?type=transfert"];
  if (nom === "dotation") return ["Renouveler une dotation", "#preparer?type=sortie"];
  if (nom === "article" && f._rupture) return ["Réapprovisionnement", "#achats"];
  if (nom === "commande" && f._attendue) return ["Réceptionner un colis", "#receptionner"];
  if (nom === "mouvement" && f.circuit === "distribution") return ["Sortie vers un service", OUTILS.sortie[3]];
  if (nom === "article") return ["Créer depuis les référentiels", "#creer"];
  if (nom === "fournisseur") return ["Créer depuis les référentiels", "#creer?type=fournisseur"];
  if (nom === "referentiel" || nom === "source_externe") return ["Voir la carte des référentiels", "#carte_referentiels"];
  return null;
}

// ------------------------------------------------------------------ Menu par étapes

/** Deux circuits, jamais mêlés à l'écran : l'achat (bleu : commandé, payé, valorisé au PUMP) et le dépôt et prêt (violet : au
 *  fournisseur tant que ce n'est pas posé). Chacun a son espace de menu, sa voie à l'accueil, son bandeau et sa couleur. */
const DEPOT = "Dépôt et prêt";
const CIRCUITS = { achats: "Circuit achats", depot: "Circuit dépôt et prêt" };
const PAGES_ACHATS = ["achats", "tarifs", "prix_modifie", "bon_commande", "commande", "commande_ligne"];
const FICHES_DEPOT = ["convention_depot", "convention_depot_ligne", "suivi_depot"];

/** Circuit d'une page : d'après son nom, et ce que montrent ses filtres ou sa fiche (`regime`). */
function circuitDe(nom, f = {}) {
  if (FICHES_DEPOT.includes(nom) || f._pret || ["depot", "pret"].includes(f.regime) || f["!regime"] === "propre") return "depot";
  return PAGES_ACHATS.includes(nom) || (nom === "reception" && f.regime === "propre") ? "achats" : null;
}

function marquerCircuit(c) {
  document.body.dataset.circuit = c || "";
  // Une réception ou un stock en dépôt se lit dans son circuit, où que la page soit rangée.
  if (c === "depot") for (const b of $$("#espaces button")) b.classList.toggle("actif", b.dataset.groupe === DEPOT);
}

/** Étapes du parcours, puis ce qui est à côté (référentiels, réglages) : rubrique → fichiers et outils. Une étape
 *  courte n'a qu'une rubrique sans titre. Une nouvelle page se range ici ; un fichier oublié va dans « Autres ». */
const ETAPES = {
  Commander: { "": ["achats", "commande", "ruptures", "tarifs", "prix_modifie", "article_magasin"] },
  Recevoir: { "": ["receptionner", "attendues", "reception", "retour_fournisseur"] },
  Stocker: {
    "Voir le stock": ["vue_stock", "stock", "lot", "mouvement"],
    "Compter et ranger": ["inventaire", "deplacement", "destruction"],
  },
  Distribuer: {
    "Vers un service": ["sortie", "retour_service", "dotation"],
    "Vers un magasin ou une armoire": ["transfert", "armoires"],
    "Suivre": ["distributions", "sejour"],
  },
  "Contrôler": {
    "Stupéfiants et lots": ["registre", "admin_pui", "rappel"],
    "Produits en sus": ["en_sus", "fichcomp"],
    "Valeur et cessions": ["valorisation", "cessions"],
  },
};
/** Le circuit du stock des fournisseurs, à part de celui des achats. */
const CIRCUIT_DEPOT = {
  [DEPOT]: {
    "Dépôt (reste ici, acheté à la pose)": ["convention_depot", "suivi_depot", "recevoir_depot", "depots", "rendre_depot"],
    "Prêt (pour une intervention)": ["recevoir_pret", "prets", "pose_pret", "rendre_pret"],
    "Suivre": ["poses", "hybrides"],
  },
};
const HORS_PARCOURS = {
  "Référentiels": {
    "Articles et fournisseurs": ["article", "reference", "famille", "risque_service", "fournisseur", "creer"],
    "Catalogues et sources officielles": ["carte_referentiels", "referentiel", "source_externe", "mises_a_jour", "import", "codes", "societes"],
    "Établissements": ["plan", "entite_juridique", "etablissement", "pole", "service", "uf"],
    "Pharmacies et magasins": ["pui", "magasin", "emplacement", "magasin_partage"],
  },
  "Réglages": {
    "Général": ["parametres", "comptes", "compteur", "compte_entite"],
    "Types et listes": ["nature", "statut_article", "forme_conditionnement", "role_magasin", "type_emplacement"],
    "Logiciels reliés": ["echanges", "connexion", "uf_externe"],
  },
};
/** Fichiers sans entrée de menu → espace allumé quand on les ouvre. Ils se gèrent depuis la fiche de leur parent (ex. :
 *  les prix, conditionnements et codes d'un article, sur la fiche de l'article). Les bons se retrouvent par l'historique
 *  du stock ou par leur numéro ; leur espace dépend de leur type (BONS). */
const HORS_MENU = { bon: null, convention_depot_ligne: DEPOT, commande_ligne: "Commander", patient: "Distribuer", sejour_mouvement: "Distribuer",
  etablissement_referentiel: "Référentiels", article_fournisseur: "Référentiels", article_site: "Référentiels",
  conditionnement: "Référentiels", code_barre: "Référentiels", article_code_externe: "Référentiels" };

/** Pages que leur droit ouvre ; les autres se masqueront à leur conversion. */
const DROITS_PAGES = { achats: "CommandesLire", commande: "CommandesLire", attendues: "CommandesLire", prix_modifie: "PrixLire" };
const pageOuverte = (nom) => (nom === "comptes" ? peut("ComptesGerer") || peut("ProfilsGerer") : !DROITS_PAGES[nom] || peut(DROITS_PAGES[nom]));

/** Menu complet : toutes les pages, rangées par espace. */
function groupesMenu() {
  const entree = (nom) => etat.entites[nom] || entreeOutil(nom);
  const groupes = new Map(Object.entries({ ...ETAPES, ...CIRCUIT_DEPOT, ...HORS_PARCOURS }).map(([g, rubriques]) =>
    [g, Object.entries(rubriques).flatMap(([rubrique, noms]) => noms.filter(pageOuverte).map((nom) => ({ ...entree(nom), rubrique })))]));
  const places = new Set([...groupes.values()].flat().map((e) => e.nom));
  for (const nom of etat.ordre) {
    if (places.has(nom) || nom in HORS_MENU) continue;
    const e = etat.entites[nom];
    groupes.get(e.groupe === "Paramètres" ? "Réglages" : "Référentiels").push({ ...e, rubrique: "Autres" });
  }
  return groupes;
}

// ------------------------------------------------------------------ Accueil : ce qui attend, étape par étape

/** Pour chaque étape : des compteurs [libellé au singulier, au pluriel, adresse, à surveiller], puis des actions.
 *  Le métier ne garde que les étapes de son menu ; la comptabilité regarde la valeur du stock et les cessions. */
function travailDuLieu(l) {
  const metier = etat.metier ? etat.metier.menu : "complet";
  if (metier === "comptabilite") return {
    Stocker: {
      compteurs: [["lot périmé (à déprécier)", "lots périmés (à déprécier)", "#stock?etape=Stocker&:peremption=depasse", true],
        ["lot bientôt périmé", "lots bientôt périmés", "#stock?etape=Stocker&:peremption=proche"]],
      actions: [["Vue du stock", "#vue_stock"], ["Valorisation", "#valorisation"]],
    },
    "Contrôler": {
      compteurs: [["cession ce mois-ci", "cessions ce mois-ci", "#mouvement?etape=Contrôler&cession=true&:le=mois"],
        ["commande reçue en partie", "commandes reçues en partie", "#commande?etape=Contrôler&statut=partielle"]],
      actions: [["Cessions à facturer", "#cessions"]],
    },
    "Dépôt et poses": {
      compteurs: [["pose à régulariser ce mois-ci", "poses à régulariser ce mois-ci", OUTILS.poses[3]], ["stock hybride", "stocks hybrides", OUTILS.hybrides[3]]],
      actions: [["Stock en dépôt", OUTILS.depots[3]]], circuit: "depot",
    },
  };
  const travail = travailComplet(l);
  if (l.type === "service") travail["Contrôler"] = { compteurs: [], actions: [["Rappel de lot", "#rappel"]] };
  return Object.fromEntries(Object.entries(travail).filter(([etape, t]) => etat.groupes.has(t.circuit === "depot" ? DEPOT : etape)));
}

function travailComplet(l) {
  // Un arsenal commande, reçoit et garde des dépôts comme la pharmacie. Les tarifs se tiennent à la pharmacie ou à l'économat.
  const pui = l.type === "pui", service = l.type === "service", depots = l.recoit && l.type !== "economat";
  // À recevoir : ce qui arrive ici, même commandé pour un autre (bloc livré à la pharmacie).
  const ici = "etape=Recevoir&_lieu=&_livree=lieu", commandes = peut("CommandesLire");
  return {
    ...(l.recoit && commandes ? { Commander: {
      compteurs: [["article à commander", "articles à commander", "#achats"],
        ...(pui ? [["article en rupture ou en tension (ANSM)", "articles en rupture ou en tension (ANSM)", "#ruptures", true]] : []),
        ["commande à valider", "commandes à valider", "#commande?etape=Commander&statut=brouillon"],
        ...(suivreEnvoi() ? [["bon de commande à envoyer", "bons de commande à envoyer", "#commande?etape=Commander&_a_envoyer=oui", true]] : []),
        ...(service || !peut("PrixLire") ? [] : [["tarif à vérifier", "tarifs à vérifier", "#tarifs?ecarts=oui"],
          ["prix modifié ce mois-ci", "prix modifiés ce mois-ci", "#prix_modifie?etape=Commander"]])],
      actions: [["Réapprovisionner", "#achats"]],
    } } : {}),
    ...(l.recoit ? { Recevoir: {
      compteurs: !commandes ? [] : [["commande à recevoir", "commandes à recevoir", `#commande?${ici}&_attendue=oui`],
        ["commande en retard", "commandes en retard", `#commande?${ici}&_attendue=retard`, true],
        ["commande reçue en partie", "commandes reçues en partie", `#commande?${ici}&statut=partielle`]],
      actions: [["Réceptionner un colis", "#receptionner"], ...(service ? [["Retour au fournisseur", OUTILS.retour_fournisseur[3]]] : [])],
    } } : {}),
    Stocker: {
      compteurs: [["article en rupture", "articles en rupture", `#article?etape=Stocker&_rupture=lieu`, true],
        ["lot périmé à retirer", "lots périmés à retirer", "#stock?etape=Stocker&:peremption=depasse", true],
        ["lot bientôt périmé", "lots bientôt périmés", "#stock?etape=Stocker&:peremption=proche"]],
      actions: [["Voir le stock", "#vue_stock"]],
    },
    Distribuer: {
      compteurs: [["article à remettre dans les services", "articles à remettre dans les services",
        `#article_magasin?etape=Distribuer&_lieu=&_a_remplir=lieu`]],
      actions: [["Sortie vers un service", OUTILS.sortie[3]], ["Retour d'un service", OUTILS.retour_service[3]]],
    },
    "Contrôler": {
      compteurs: [...(pui ? [["écart hors règle ce mois-ci", "écarts hors règle ce mois-ci", "#mouvement?etape=Contrôler&hors_regle=true&:le=mois", true],
          ["délivrance en sus à compléter", "délivrances en sus à compléter", "#en_sus?manquantes=oui", true],
          ["mise à jour officielle à valider", "mises à jour officielles à valider", "#mises_a_jour"]] : []),
        ["cession ce mois-ci", "cessions ce mois-ci", "#mouvement?etape=Contrôler&cession=true&:le=mois"]],
      actions: [pui ? ["Registre des stupéfiants", "#registre"] : ["Cessions à facturer", "#cessions"]],
    },
    ...(l.type === "economat" ? {} : {
      "Dépôt": {
        compteurs: [...(depots ? [["produit à compléter par le fournisseur", "produits à compléter par le fournisseur", "#suivi_depot?etat=a_completer", true],
            ["produit en excès", "produits en excès", "#suivi_depot?etat=en_exces"]] : []),
          ["produit acheté et en dépôt ici", "produits achetés et en dépôt ici", OUTILS.hybrides[3]]],
        actions: depots ? [["Recevoir un dépôt", OUTILS.recevoir_depot[3]], ["Conventions", "#convention_depot"]] : [["Stock en dépôt", OUTILS.depots[3]]], circuit: "depot",
      },
      "Prêt": {
        compteurs: [["pièce en attente de pose", "pièces en attente de pose", "#stock?_pret=attente"],
          ["pièce dont l'intervention est passée", "pièces dont l'intervention est passée", "#stock?_pret=depasse", true]],
        actions: [["Poser un DMI prêté", OUTILS.pose_pret[3]], ["Recevoir un prêt", OUTILS.recevoir_pret[3]]], circuit: "depot",
      },
      "Poses et retours": {
        compteurs: [["pose à régulariser ce mois-ci", "poses à régulariser ce mois-ci", OUTILS.poses[3]]],
        actions: [["Rendre au fournisseur", OUTILS.rendre_depot[3]]], circuit: "depot",
      },
    }),
  };
}

async function compter(lien, l) {
  const [nom, requete] = lien.slice(1).split("?");
  if (nom === "achats") return Number((await api(`/api/achats?magasin_id=${l.id}&etablissement_id=${l.etablissement_id}&compte=oui`)).total);
  if (nom === "ruptures") return (await api(`/api/ruptures?magasin_id=${l.id}&etablissement_id=${l.etablissement_id}`)).lignes.length;
  if (nom === "mises_a_jour") return (await api("/api/collecte?compte=oui")).total;
  if (nom === "en_sus") return Number((await api(`/api/en_sus?compte=oui&magasin_id=${l.id}`)).total);
  if (nom === "tarifs") return Number((await api(`/api/tarifs?ecarts=oui&compte=oui&magasin_id=${l.id}`)).total);
  const p = parametresListe(filtresAdresse(nom, requete));
  p.set("limit", "0");
  return (await apiListe(`/api/e/${nom}?${p}`)).total;
}

function pageAccueil() {
  etat.fiche = null;
  const l = etat.lieu, r = recents();
  if (!l) {
    $("#page").innerHTML = `<div class="accueil"><h1>${esc(parametre("nom_installation", "Stocks pharmacie et économat"))}</h1>
      <p class="vide">Aucun magasin ne reçoit encore de fournisseurs : créez d'abord la <a href="#plan">structure</a> et ses <a href="#magasin">magasins</a>.</p></div>`;
    return;
  }
  const travail = Object.entries(travailDuLieu(l));
  const etapeHtml = ([etape, t], i) => `<section class="etape">
      <h2>${t.circuit ? "" : `<span class="etape-no">${i + 1}</span>`}${esc(etape)}</h2>
      <div class="etape-compteurs">${t.compteurs.map(([, libelles, lien, surveiller]) => `<a class="compteur attente" href="${esc(lien)}" data-lien="${esc(lien)}"${surveiller ? " data-surveiller" : ""}>
        <b>…</b><span>${esc(libelles)}</span></a>`).join("")}</div>
      <div class="etape-actions">${t.actions.map(([lib, lien], j) => `<a class="bouton${j ? "" : " premier"}" href="${esc(lien)}">${esc(lib)}</a>`).join("")}</div>
    </section>`;
  // Deux circuits : ce qu'on achète, ce que les fournisseurs laissent ou prêtent ; entre les deux, le stock et les services.
  const voies = [["achats", CIRCUITS.achats, "commandé, payé, valorisé", travail.filter(([e]) => ["Commander", "Recevoir"].includes(e))],
    ["commun", "Stock et services", "les deux circuits", travail.filter(([e, t]) => !t.circuit && !["Commander", "Recevoir"].includes(e))],
    ["depot", CIRCUITS.depot, "au fournisseur tant que ce n'est pas posé", travail.filter(([, t]) => t.circuit)]].filter(([, , , e]) => e.length);
  $("#page").innerHTML = `<div class="accueil">
    <div class="accueil-titre"><h1>À faire</h1><span>${esc(l.nom)}</span></div>
    <div class="voies">${voies.map(([c, titre, sous, etapes]) => `<div class="voie voie-${c}" style="--etapes: ${etapes.length}">
      <h3 class="voie-titre">${esc(titre)}<small>${esc(sous)}</small></h3>
      <div class="parcours">${etapes.map((x) => etapeHtml(x, travail.indexOf(x))).join("")}</div></div>`).join("")}</div>
    ${r.length ? `<div class="accueil-recents"><h3>Reprendre</h3><div class="recents">${r.slice(0, 8).map((x, i) => ligneFicheHtml(x.nom, x.id, x.etiquette, i)).join("")}</div></div>` : ""}</div>`;
  for (const [singulier, libelles, lien] of travail.flatMap(([, t]) => t.compteurs)) {
    const a = $$(".compteur").find((x) => x.dataset.lien === lien);
    compter(lien, l).then((n) => {
      $("b", a).textContent = nf.format(n);
      $("span", a).textContent = n > 1 ? libelles : singulier;
      a.classList.remove("attente");
      a.classList.toggle("rien", !n);
      a.classList.toggle("alerte", n > 0 && "surveiller" in a.dataset);
    }).catch((err) => { $("b", a).textContent = "?"; a.title = err.message; });
  }
}
