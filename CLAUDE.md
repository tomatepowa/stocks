# Stocks pharmacie et économat — consignes pour Claude

Logiciel de gestion des stocks de la PUI (médicaments, DM, DMI) et de l'économat (entretien, droguerie,
consommables ; pas de linge) pour un groupe de cliniques (MCO, SMR, HAD), et potentiellement des
établissements publics ou privés non lucratifs. Destiné à être commercialisé, avec un serveur installé chez
chaque client (cible : un groupe d'environ 15 établissements). Tout doit donc rester **paramétrable** :
modes de fonctionnement, types de produits, règles, formats d'import et d'export.

Le besoin complet est dans [CAHIER_DES_CHARGES.md](CAHIER_DES_CHARGES.md) ; le lancement et les
référentiels officiels dans [README.md](README.md).

## Environnement de dev : jetable

- Le serveur et la base sont **de dev**. Tu peux y faire ce que tu veux : écrire, effacer, vider la base,
  la reconstruire, redémarrer. Les données ne servent qu'à tester et peuvent être supprimées à tout moment.
- Pour repartir de zéro : `python -I -X utf8 tests/base.py` (base effacée, migrations rejouées, extrait des référentiels
  officiels, socle du groupe d'essai, chaque cas d'usage ; voir `tests/README.md`). Les référentiels complets s'importent à part
  (`outils/import_officiel.py`) ; `outils/groupe_test.py` charge un groupe plus volumineux, avec un an d'achats et de consommations.
- Dépôt : `tomatepowa/stocks` (GitHub, public), branche `main`. Rester dans `C:\Users\DELL\stocks`
  (pas le dossier `Dpi`, qui est un autre projet).

## Échanges avec l'utilisateur

- **Tout en français** : interface, messages d'erreur, commentaires, messages de commit, réponses.
- L'utilisateur connaît très bien le métier (PUI, pharmacien gérant, HM, FICHCOMP, Helpévia, Sage X3,
  PMSI) ; il pilote par l'usage et les copies d'écran. Expliquer les choix techniques simplement.
- Quand il demande « est-ce que ça casserait si… », **analyser sans corriger** ; corriger seulement quand
  il le dit.
- **Commit et push automatiquement ** Messages de commit courts, en français, décrivant le résultat fonctionnel (voir `git log`).
- Vérifier soi-même dans le navigateur (Chrome, onglet dédié) seulement si nécessaire, plutôt que de demander à l'utilisateur de regarder : copie d'écran à l'appui si gros changement.

## Lancer et tester

- Base : PostgreSQL 16 dans Docker, conteneur `stocks-db-1`, `127.0.0.1:5433`, utilisateur, mot de passe,
  base : `stocks` / `stocks_dev` / `stocks`. Fuseau de la base : Europe/Paris (réglé dans `001_schema.sql`), pour toute connexion.
- Serveur : conteneur `stocks-serveur-1` → http://127.0.0.1:8090. `docker compose up -d --build` construit et
  lance tout ; à refaire après une modification Rust ou une migration. Journal : `docker compose logs serveur`.
  Ne pas lancer `cargo run` sur 8090 (port pris par le conteneur).
  `.claude/launch.json` (ignoré par git) contient `stocks` (8090, ouvre le conteneur) et `stocks-essai`
  (8091, `cargo run` sous Windows, pour essayer à côté).
- Les pages sont servies avec `Cache-Control: no-cache` : un simple rechargement suffit après une
  modification de `web/`. Le dossier `web/` est monté dans le conteneur.
- Tests : `tests/` (urllib contre l'API, pytest), un fichier par cas d'usage dans `tests/cas/`, inventaire dans
  `tests/INVENTAIRE.md`. `python -I -X utf8 tests/base.py` puis `python -X utf8 -m pytest tests` (sans `-I`, qui cache pytest).
  Tests unitaires du Rust : `cargo test --target-dir target-essai`.
  Tous rejoués par GitHub Actions à chaque envoi (`.github/workflows/tests.yml`). Une règle nouvelle ou une anomalie trouvée
  = un cas (ou `ANOMALIE` dans le cas). Éviter curl depuis Git Bash : les accents s'y abîment.
- Écrans Vue et parcours dans le navigateur : `front/` (Node 24, voir `front/README.md`). `npm run verifier` (types, tests, construction), puis
  `npm run parcours` (Playwright, Chrome du poste, base d'essai chargée). Servis sous `/ecrans` ; `docker compose up -d --build` après une modification.
- Les heredocs contenant `$$(` ou `.remove()` sont bloqués par la vérification de sécurité du shell :
  écrire le script avec Write dans le scratchpad, puis l'exécuter.
- Écran de l'utilisateur petit (~1366×577 dans Chrome), mais les clients ont des écrans courants : tester une page à 1366×577, 1536×730,
  1920×945 et 2560×1305 (zone utile du navigateur). Minimum : 1280. Pas de version mobile.

## Se connecter

- Tout demande une session (401 sinon). Base d'essai : le compte `essai` de `tests/api.py`, créé par `tests/base.py`. Autre base : `docker compose exec serveur stocks
  --compte-secours IDENTIFIANT` affiche un mot de passe provisoire. Outils : `STOCKS_COMPTE` et `STOCKS_MOT_DE_PASSE` (`outils/connexion.py`).
- Collecteur : jeton dans `.env` (`JETON_COLLECTEUR`, ignoré par git), créé par `stocks --jeton collecteur`. Une base vidée perd comptes et jetons : le recréer.
- Essayer une migration sur une pile à part : `COMPOSE_PROJECT_NAME`, `PORT_BASE`, `PORT_SERVEUR`, `PORT_HL7` et `STOCKS_API` (les tests suivent).

## Architecture

- **Rust** : axum 0.8, tokio-postgres 0.7, deadpool-postgres, tower-http. Pas de `FromSql` pour
  `serde_json::Value` : sélectionner `::text` puis `serde_json::from_str`. Regex dans les chaînes SQL :
  chaînes brutes `r"…"`.
- **PostgreSQL** : les règles métier vivent en base, dans des triggers PL/pgSQL (voir plus bas). Le Rust
  reste mince.
- **Cap** : couches, droits et passage progressif à Vue 3 et TypeScript, dans l'ordre de `docs/architecture_cible.md` ; profils proposés dans
  `docs/profils_et_droits.md`. Chaque opération exige son droit côté serveur ; comptes, profils, périmètre, OIDC et LDAP sont faits (étape 3). Pas de gros écran nouveau dans l'ancien style.
- **Front** (`web/`) : JavaScript sans framework, page unique, adresses lisibles (`/articles/MED000005`, voir `adresses.js`) ; dans le code, liens internes par hash (`#fichier`, `#fichier/id ou code`,
  `#fichier/nouveau?col=val`, pages outils `#registre`, `#plan`, `#vue_stock`, `#parametres`, `#codes`,
  `#receptionner`…). Ordre de chargement dans `index.html` : modules, puis `app.js`.

| Fichier | Rôle |
|---|---|
| `src/main.rs` | CLI, liste `MIGRATIONS` (include_str!), fuseau `Europe/Paris` |
| `src/api.rs` | Liste des routes (`routes!`) et description OpenAPI qui en est tirée (`/api/openapi.json`, `/documentation`), fiches de `schema.rs` comprises ; copie pour les écrans : `front/openapi.json` (`npm run openapi`) |
| `src/formes.rs` | Formes des réponses que la base écrit en JSON, vérifiées par `tests/contrat.py` ; une réponse reçoit la sienne quand un écran Vue s'en sert |
| `src/schema.rs` | Métadonnées des entités : tables et colonnes exposées, et dessin des pages |
| `src/routes/` | Routes : lire la demande, appeler l'opération du module de même nom, répondre ; ni SQL ni règle. Tests des droits et des couches dans `mod.rs` |
| `src/crud.rs` | API générique `/api/e/{entite}` : fiche, création, modification, suppression, paramètres, journal |
| `src/liste.rs` | Listes de l'API générique : recherche, filtres par colonne (`%` contient, `^` commence, `!` sauf, `:` bornes ou vide ; colonnes liées `article_id.designation`, `_cols`), filtres spéciaux (`filtre_special`), tri, pages |
| `src/socle/` | Commun à toutes les routes : `Erreur` (un motif et un message ; traduction des erreurs SQL en français), `reponse` (`json`, `cree`, `fait`), `Params` (paramètres d'une adresse : `texte`, `entier`, `oui`, `brut`), `Saisie` et `Corps` (corps lu dans une structure serde ; `entier`, `Nombre`), `Droit` (ce qu'on peut faire), `session` (cookie, jetons des programmes, demandes d'un autre site refusées), `Contexte` (qui agit, avec quels droits ; `ctx.base(droit)` donne la seule connexion à la base, `ctx.transaction` signe ce qui s'écrit) |
| `src/reception.rs` | Réception d'un colis et bons multi-articles (sortie, transfert, retour, destruction), en une seule transaction |
| `src/commandes.rs` | Commandes fournisseurs : plan de réapprovisionnement (consommation ou seuils), création (une par fournisseur), envoi, livraisons attendues ; articles en rupture (ANSM) |
| `src/tarifs.rs` | Tarifs d'un fournisseur : lecture, application en une fois, tarifs payés à un autre prix |
| `src/registre.rs` | Registre des stupéfiants, déduit des mouvements |
| `src/evolution.rs` | Évolution du stock (quantités et valeur au PUMP de chaque date) et du PUMP (`mouvement.pump_apres`), déduite des mouvements |
| `src/indications.rs` | Médicaments en sus : indications possibles d'une sortie, code complété après coup, délivrances en sus d'une période |
| `src/facturation.rs` | Envoi des délivrances en sus au logiciel de facturation (DFT^P03) : différence avec ce qui est déjà parti (`facturation_envoi`) |
| `src/fhir.rs` | API FHIR R4 en lecture (`/fhir/Patient`, `Encounter`, `MedicationDispense`), jeton par connexion |
| `src/fichcomp.rs` | FICHCOMP des médicaments et des DMI (formats tenus dans `fichcomp_format`) et lignes pour la facture du séjour ; n° de facture d'un séjour (`facture_sejour`) |
| `src/hl7.rs` | Échanges HL7 v2.5 (IHE PAM France) : écoute MLLP et HTTP, acquittements, journal et rejeu, envois en attente ; séjours proposés à la saisie (règles des identités et des mouvements en base) |
| `src/comptes.rs` | Connexion, comptes, profils, programmes et leurs jetons, compte de secours (règles en base) |
| `src/annuaire.rs` | Annuaires du client : OIDC et LDAP, réglés par des variables d'environnement (README) |
| `src/rapports.rs` | Rappel de lot, cessions, vue du stock |
| `src/officiel.rs` | Référentiels officiels (ATC, LPP, UCD, CIP, génériques, composition, EUDAMED ; import par paquets, mis à jour par différence), recherche, équivalents BDPM, vue unifiée des codes, sociétés |
| `src/collecte.rs` | Mises à jour des référentiels : travail du collecteur, versions en attente (`_attente_ref_…`), effets sur nos produits (`comparaison`), appliquer ou écarter |
| `src/assistant.rs` | Assistants de création : propositions d'après la BDPM, EUDAMED, la LPP ; article, produits et codes-barres créés en une transaction |
| `src/referentiels.rs` | Catalogues des centrales, comparaison et reprise champ par champ |
| `src/gs1.rs` | Lecture d'un code scanné : GS1 (parenthèses ou brut), HIBC, simple ; clé de contrôle |
| `src/en_ligne.rs` | Identification d'un code (BDPM, EUDAMED, puis GUDID et Open Facts en ligne), répertoire des entreprises ; réponses gardées dans `ref_en_ligne` |
| `web/app.js` | Cœur du front : menu, listes, fiches, combos, mouvements, onglets, impacts |
| `web/grille.js` | La grille, commune à toutes les listes (fichiers, fiches liées, lignes de document) : colonnes d'origine de chaque fichier (`COLONNES`, « ?N » : si l'écran en a la place), largeurs, tri et filtre par colonne, bouton « Colonnes » ; `activerTableau` donne le même en-tête à un tableau déjà entier à l'écran |
| `web/bons.js` | Fiches des réceptions et des bons numérotés, détail de leurs lignes |
| `web/adresses.js` | Adresses lisibles, pages outils, liens internes |
| `web/filtres.js` | Recherche des listes : mots cumulés, raccourcis `clé:valeur` (`labo:`, `nature:`, `-clé:` pour exclure), filtres d'un clic, pastilles (un clic inverse « est » / « sauf »), menu « Ajouter un filtre » des listes (critères tirés du schéma, `criteresFiltre`) |
| `web/periode.js` | Filtre de période commun « ‹ Décembre 2026 › » (`activerPeriode`, `periodePage`) : codes relatifs (« mois », « 7j ») ou bornes ; dates de chaque liste dans `DATES_LISTES` (« > » : à venir). Jamais deux champs « du, au » pour filtrer |
| `web/tunnel.js` | Tunnels : pendant une saisie, une fiche (ou une page) s'ouvre par-dessus dans un cadre qui charge le logiciel entier ; création depuis une liste de choix (`activerCombo(…, { creer: true })`), fiche choisie d'office ; libellés repris par la page du dessous (`rafraichirFiche`) |
| `web/etapes.js` | Parcours du produit : lieu de travail, menu par étapes, accueil « À faire », filtres par adresse |
| `web/parametres.js`, `codes.js`, `plan.js`, `vuestock.js`, `reception.js` | Paramètres généraux, codes et scan GS1, plan de la structure, vue du stock, réception |
| `web/carte.js` | Carte des référentiels : sources officielles et centrales → référentiels articles (produits reconnus) → établissements |
| `web/majs.js` | Mises à jour des référentiels (`#mises_a_jour`) : versions à valider, sources, dépôt de fichiers |
| `web/assistant.js` | Page `#creer` (médicament, DM/DMI, économat, fournisseur) et fenêtre ouverte depuis un scan inconnu (`ouvrirAssistantCreation`) |
| `web/achats.js` | Réapprovisionnement (jours à couvrir, couverture, relecture avant de commander chez plusieurs fournisseurs), fiche commande et sa frise, bons de commande (un ou plusieurs : `#bon_commande/CDE…,CDE…`) |
| `web/ruptures.js` | Articles en rupture (`#ruptures`) : ruptures, tensions et arrêts de l'ANSM d'un magasin, jours de stock, équivalents du livret |
| `web/evolution.js` | Minigraphes du stock et du PUMP (`minigraphe(serie, titre, unite)`, série `{ pump: … }`) et courbe agrandie, durée commune à toutes les vues |
| `web/article.js` | Fiche article rassemblée : parcours, fournisseurs et prix, conditionnements, établissements et magasins |
| `web/tarifs.js` | Tarifs par fournisseur, relecture avant application, confirmation des prix inhabituels |
| `web/preparer.js` | Préparation d'un bon de plusieurs articles, lots pris au premier périmé |
| `web/selection.js` | Volet « Sélection… » (bons et réception) : documents (réceptions, commandes, dotations) cochés en entier ou ligne par ligne pour remplir la saisie ; une source = `chercher`, `lignes`, `refus` |
| `web/compter.js` | Retours de service et inventaires : lots attendus, quantité rendue ou comptée |
| `web/ensus.js` | Choix de l'indication d'une sortie en sus, page « Produits en sus délivrés » (`#en_sus`) |
| `web/fichcomp.js` | FICHCOMP et lignes de facture (`#fichcomp`) : fichiers d'un établissement et d'une période, délivrances hors des fichiers |
| `web/sejours.js` | Choix du séjour d'une sortie ou d'un retour, identité affichée, délivrances sur la fiche d'un séjour |
| `web/echanges.js` | Échanges avec le dossier patient (`#echanges`) : connexions, UF à faire correspondre, messages, rejeu ; jeton FHIR sur la fiche d'une connexion |
| `web/session.js` | Qui est connecté : `peut("ArticlesGerer")`, `requete` (seul à appeler `fetch` avec `appelSession`), connexion, reconnexion par-dessus la saisie, verrouillage, changement d'utilisateur, « Mes préférences » (par compte, gardées par le poste) |
| `web/comptes.js` | Comptes et profils (`#comptes`) : comptes, profils et leur périmètre, droits à cocher, jetons des programmes |
| `web/dupliquer.js` | Dupliquer : toute fiche (`#fichier/nouveau?copie=ID`, fiches liées au choix), commande (`#achats?copie=`), réception (`#receptionner?copie=`), bon (`#preparer?type=…&copie=`, `&ligne=ID`) |
| `front/src/`, `front/parcours/` | Écrans Vue (pour l'instant une page technique, `/ecrans/`) et leurs appels à l'API (`api/client.ts`, `api/session.ts` pour `peut` ; types tirés du Rust, `api/types.ts`, jamais écrits à la main) ; parcours Playwright |
| `outils/groupe_test.py` | Groupe de cliniques de test (un seul), chargé par l'API, puis un an d'historique |
| `outils/produits_reels.py` | Produits réels tirés des référentiels importés, pour le générateur |
| `outils/seuils_test.py` | Articles suivis dans les magasins, avec ou sans seuils (lancé par `groupe_test.py`) |
| `outils/patients_test.py` | Patients et séjours fictifs envoyés en HL7, une connexion par établissement : un séjour par sortie nominative de l'historique, présents du jour, entrées prévues, cas particuliers (lancé par `groupe_test.py`, ou seul) |
| `outils/historique_test.sql` | Un an d'achats (commandes, réceptions) et de consommations (sorties vers les UF), lancé par `groupe_test.py` |
| `tests/base.py`, `socle.py`, `cas/` | Base d'essai : socle du groupe et un fichier par cas d'usage (construire, vérifier) |
| `tests/annuaires/` | OpenLDAP et faux fournisseur OIDC des essais (second fichier compose) |
| `tests/referentiels/` | Extrait réel des référentiels officiels, refait par `outils/extrait_referentiels.py` |
| `outils/import_officiel.py` | Lecture et import des fichiers officiels téléchargés |
| `outils/collecteur.py` | Collecteur : télécharge les fichiers officiels et envoie les nouvelles versions (conteneur `collecteur`, `docker compose --profile collecte up -d`) |

### Ajouter un champ ou une entité

1. Nouvelle migration `migrations/0NN_xxx.sql`, ajoutée à `MIGRATIONS` dans `src/main.rs`.
2. Déclarer le champ dans `src/schema.rs` (genre, `.req()`, `.l()` liste, `.s()` section, `.quand()`,
   `.x()` externe, `.calc()`, `.derive()`…) ; une entité dit aussi qui la lit et qui y écrit (`lecture`, `ecriture`). Le front dessine la fiche à partir de `/api/schema`.
3. Si une règle s'impose quelle que soit l'interface, la mettre dans un trigger, et ajouter le message
   français de la contrainte dans `src/socle/erreur.rs`.
4. Une colonne nommée `code` est ignorée en écriture par `crud::nettoyer` (codes attribués par la base) :
   ne pas appeler ainsi une colonne saisissable.

### Changer une règle de mouvement

`appliquer_mouvement` enchaîne des fonctions nommées (`etape_…`, `verifier_…`, `ecrire_…`) : une nouvelle migration remplace celle
de la règle, pas tout le trigger.

### Ajouter une route

L'opération d'abord, dans son module : `pub async fn …(ctx: &Contexte, …)`, dont la première ligne demande la base contre un droit (`ctx.base(Droit::…)`),
sans rien de HTTP. Puis la route, dans `src/routes/` : `#[utoipa::path(…)]` devant la fonction (première phrase du commentaire : son résumé), structure serde pour son corps
(`Saisie<T>`), ajout dans `src/api.rs`, et `npm run openapi` dans `front/` (aussi après tout changement de `schema.rs`) : un test Rust échoue si la copie a vieilli.

### Migrations

- Appliquées au démarrage, suivies dans la table `_migration`. **Une migration appliquée ne se modifie
  pas** : on en ajoute une nouvelle. Comme la base est jetable, on peut aussi, sur demande, regrouper les
  migrations dans `001_schema.sql` et reconstruire la base (dernière fois le 18 décembre 2026 : 001 à 026 regroupées dans 001 ; les commentaires de colonnes y sont écrits en commentaires SQL, pas en `comment on`). Garder son rangement (tables par
  thème, données de référence, puis chaque fonction suivie de ses triggers) et ses commentaires ; vérifier que le `pg_dump`
  d'une base neuve est le même avant et après, objet par objet. Mettre de côté les tables `ref_*` et les remettre ensuite.
- Une fonction lue par une colonne calculée, un index ou une contrainte nomme `public.` les fonctions qu'elle appelle : sinon la sauvegarde
  ne se restaure pas (cas SQL04).
- Les triggers d'un même moment s'exécutent par ordre alphabétique : nommer en conséquence
  (ex. `a_verrou_lot` avant `appliquer_mouvement`).

## Règles métier (ne pas les contourner)

- **Codes** : jamais saisis ni modifiables, quel que soit l'objet. Toujours attribués par un compteur
  (préfixe, longueur, prochain numéro), éventuellement par nature, par établissement ou par référentiel.
  Sans compteur, la base en crée un.
- **Stock** : modifié uniquement par des **mouvements**, eux-mêmes immuables (mode « ajout »). Les tables
  `stock`, `lot`, `valorisation` sont en lecture seule. Le **journal** d'audit est immuable.
- **Mouvements** : deux circuits.
  - Approvisionnement : réceptions (tête de chaîne, réception directe possible, hybride selon l'article),
    retours fournisseur, transferts, cessions entre sites.
  - Distribution : sorties vers une UF, retours de service.
  - Séjour ou IPP saisi à la main, ou choisi parmi les séjours reçus du dossier patient si l'établissement est relié.
- **Commandes** : une commande ne touche pas au stock ; chaque réception se lie à sa ligne (`commande_ligne_id`), le
  reçu et le reste en sont déduits. On commande au choix n'importe quel niveau du produit (N1, N2, N3), celui du prix étant
  proposé ; le tarif est celui de ce niveau s'il en a un (`prix_en_vigueur`). Lignes figées à la validation ; un reliquat se solde, il ne s'efface pas.
  Stupéfiants commandés avec le reste par défaut, en section à part sur le bon (réglage `commande_stupefiants_a_part`
  pour des commandes distinctes). Franco et minimum suivis à la préparation : jauge, « Compléter » (articles sous leur
  maxi, ou pris à un autre fournisseur), commande déjà en préparation complétée plutôt qu'une nouvelle (`ajouter`).
  **Besoin** (`article_magasin.methode`, vide : seuils s'il y en a, sinon consommation) : seuils (sous le point de commande,
  jusqu'au maxi) ou consommation moyenne par jour (`consommations()`, période `reappro_periode_jours`) : déclenché sous
  délai de livraison + sécurité, de quoi couvrir délai + jours à couvrir + sécurité. Jours à couvrir : écran, sinon
  article-magasin, fournisseur (`couverture_jours`), réglage `reappro_couverture_jours`. Tapés à l'écran, ils l'emportent sur les seuils
  pour tout article consommé (dépassement du maxi signalé, pas empêché). Fournisseur retenu d'office : le premier
  dont le produit n'est ni en rupture ni arrêté (`disponibilite_bdpm`, `disponibilite_article`). Pas d'achat groupé : les
  commandes passées ensemble s'impriment ensemble.
- **Dossier patient** (`connexion`, `patient`, `sejour`, `sejour_mouvement`) : reçu par messages, jamais saisi ni modifié à l'écran. Une connexion naît inactive ; un établissement
  sans connexion active garde la saisie libre. L'état d'un séjour se recalcule de ses mouvements (`recalculer_sejour`), quel que soit leur ordre d'arrivée. Réglage `sejour_connu` : signaler (défaut), obligatoire, non.
  Une sortie doit tomber dans les dates du séjour, au jour près (`ecart_dates_sejour`) ; réglage `sejour_dates` : signaler (défaut), bloquer, non. Les retours n'y sont pas soumis.
  Jamais d'identité de patient dans l'adresse d'une page, ni gardée par le navigateur.
- **Commander au bloc** (cas CMD11, PRX06) : un magasin de service qui reçoit des fournisseurs (l'arsenal) commande aussi, seul et sans la pharmacie, des dispositifs médicaux
  seulement. `commande.magasin_id` : pour qui ; `commande.livraison_id` : où le colis arrive, sur place ou à la pharmacie qui le remplit (préférence `magasin.livraison_commandes`,
  à changer tant que la commande est en préparation). La destination est recopiée sur chaque ligne (`commande_ligne.magasin_id`) ; reçue à la pharmacie, la marchandise est « en route »
  jusqu'à son transfert. Un prix changé passe, au choix, dans le tarif de l'établissement qui commande (droit `TarifsCommander`, `reporter_tarif`), jamais dans celui du groupe ; un gros écart se confirme.
  « Prix modifiés » (`prix_modifie`, écrite par la base seule) : qui, quand, ancien et nouveau prix, écart ; pour information, rien n'est bloqué.
- **Retours fournisseur** : une réception ou une commande entière se renvoie d'un coup ; chaque ligne désigne la ligne reçue (`retour_de_id`).
  Liée aussi à la ligne de commande, elle attend un remplacement. Le fournisseur n'est jamais mémorisé d'une réception à l'autre.
- **Tarifs** : un prix saisi en commande ou en réception ne change jamais le tarif de lui-même. Le tarif se change dans « Tarifs des fournisseurs »
  (ou la fiche du prix) ; au-delà de l'écart `ecart_prix_alerte`, la base le refuse sans confirmation.
- **Réceptions** : chaque colis a un numéro (`reception`, REC…) attribué par la base, même saisi comme simple mouvement. Les autres mouvements
  ont un **bon** (`bon` : SOR, RSV, TRF, DEP, RTF, DES, INV), qui regroupe les lignes d'un même jour et d'un même destinataire.
  Réceptions et bons ne se modifient pas.
- **Transferts vers un autre site** : l'établissement choisi propose son magasin par défaut (`magasin.par_defaut`, un par site pour la pharmacie, un pour
  l'économat ; sinon `magasin_defaut` prend la tête de chaîne). Sans « Pour le compte de », le propriétaire ne change que si l'arrivée ne peut pas garder son stock.
  À l'écran, seul le numéro du document existe : un mouvement est une ligne de sa réception ou de son bon (pas de fiche, pas de numéro MVT
  affiché), et toute saisie passe par « Réceptionner un colis » ou la préparation d'un bon.
- **Références** : l'article est ce qu'on gère (stock, seuils, PUMP, livret : « Paracétamol 500 mg gélule ») ; une
  référence (`reference`, PRD…) est le produit précis d'un fabricant (CIP, UCD, LPP, laboratoire). **À l'écran elle s'appelle
  « produit »** (sigle PRD) ; « référence » y est réservé aux codes de catalogue (réf. fournisseur, réf. fabricant). Plusieurs références
  interchangeables partagent un article ; une référence n'appartient qu'à un article (codes uniques dans le référentiel).
  **Un seul parent par table** : tout article a au moins une référence (créée vierge avec lui ; le premier produit précis
  ajouté la remplace tant qu'elle n'a servi à rien) ; conditionnements, codes-barres et prix appartiennent à une référence,
  leur `article_id` est déduit par la base (`deduire_article`). Lignes de commande, lots et mouvements désignent leur
  référence (déduite du code lu, du lot, de la commande ou du prix ; hors réception, le lot l'emporte et la boîte d'un autre produit est refusée). Une seule si `references_multiples` (article, sinon type : non pour les DMI) l'exige,
  une seule UCD pour un médicament en sus ; une unité différente ou un produit que la BDPM ne dit pas équivalent (répertoire
  des génériques, composition et forme : `equivalence_cis`) se confirment (« À confirmer : », `_confirme`).
- **Indications (en sus)** : code porté par la sortie (`mouvement.indication`), vérifié contre `ref_indication` selon l'activité de l'UF (MCO et HAD : codes I ; SMR :
  S et I ; le SMR a aussi sa propre liste en sus, `en_sus_smr`, lue à la date de la sortie). C'est la seule colonne d'un mouvement qui se complète ou se corrige (facturation, hors stock et registre), journalisée. Réglage `indication_en_sus`.
- **FICHCOMP** : `rubrique_en_sus` classe chaque délivrance à sa date (liste, liste du SMR, accès dérogatoire : code choisi à la sortie dans `ref_acces_derogatoire`,
  préfixes I, N, C, R, D ; coûteux de la HAD : `ref_couteux_had`). Le fichier dépend de l'activité de l'UF et du secteur de l'établissement. En privé, la liste en sus
  (et tout, en MCO et en SMR) va sur la facture du séjour (RSF H, fait par le logiciel de facturation) : nous donnons les lignes, en CSV. Prix d'achat TTC
  du lot délivré (réglages `prix_en_sus`, `tva_en_sus`), retours déduits. Une donnée obligatoire manque : la délivrance est écartée et affichée avec son
  motif, jamais complétée d'office. Formats : classeurs de l'ATIH « Formats PMSI », seuls à faire foi ; un changement d'année = des lignes de `fichcomp_format`.
- **DMI en sus** : rubrique « dmi » de `delivrance_en_sus` (LPP en sus, `lpp_en_sus`), en MCO seulement, sans indication. **Envoi à la facturation** : jamais d'office, seulement par le bouton ;
  ce qui est parti se lit dans `facturation_envoi`, un nouvel envoi ne porte que la différence.
- **Dotations** (`dotation`, par UF et article) : pour un service dont le stock n'est pas suivi (une armoire suivie a son stock maxi ; jamais les deux).
  Renouvelées par une sortie (« Plein-vide », « Dotation complète »). Un stupéfiant se renouvelle sans séjour sur la référence de l'état récapitulatif
  d'administration (`mouvement.etat_administration`), jamais au-delà de la dotation pour un même état (`refus_renouvellement`).
- **Lots** : une seule péremption par lot ; en sortie, on choisit parmi les lots disponibles et la
  péremption se remplit. Traçabilité (lot, série, péremption) obligatoire ou non selon le type de produit,
  en entrée et en sortie ; obligatoire pour les DMI.
- **Unités** : une seule unité de stock par article (stock, PUMP, cessions, registre), figée après le premier
  mouvement ou la première commande. Les **conditionnements** sont des **niveaux par produit** (table `conditionnement`) :
  le niveau (1 à 3) appartient au conditionnement du produit, pas à sa forme (`forme_conditionnement`, paramétrable, n'a
  qu'un niveau habituel, proposé) : boîte au niveau 1 de gélules en vrac, au niveau 2 d'une poudre en sachets. Chaque
  référence a au plus un conditionnement par niveau (boîte = 14 gélules, carton = 10 boîtes) ; un plus petit posé à une
  place prise glisse dessous, un niveau déplacé garde ce qu'il contient en unités de stock. Niveau toujours affiché (N1…). Le nombre compte le
  niveau du dessous (sinon des unités de stock) ; contenu, libellé et unités contenues sont calculés par la base, et les
  niveaux du dessus suivent (`enchainer_niveaux`). Le contenu se modifie : chaque commande et mouvement recopie le sien
  (`contenance`). On les tape dans les listes de choix (« boîte de 14 », « 14 », « carton de 10 », « carton de 10 boîtes
  de 14 ») : retrouvés ou créés chez le produit (`conditionnement_texte`, `POST /api/conditionnement`, `CREATION_TEXTE` dans
  `app.js`) ; un niveau déjà là avec un autre contenu est refusé. Prix, codes-barres (un GTIN par niveau), lignes de commande
  et mouvements désignent un niveau de leur produit. Boîte des médicaments : premier niveau déduit de la présentation BDPM du
  CIP, qui porte le CIP comme code-barres (`code_barre.origine` « bdpm » : le CIP est le code de la boîte, seul son contenu est lu dans la présentation), jamais imposée. Boîte d'achat : celle
  du prix (du fournisseur, sinon le principal) ; délivrance : un niveau par article (`article.niveau_delivrance`), pris chez
  le produit sorti (`conditionnement_defaut`, `designer_reference`).
- **Valorisation** : PUMP par propriétaire du stock (établissement ou PUI centrale), avec verrous
  `pg_advisory_xact_lock`. Cessions valorisées au PUMP de celui qui cède.
  Retour au fournisseur : réduction d'achat, au prix de la réception renvoyée, PUMP recalculé sans elle (sans
  réception désignée : au PUMP, inchangé).
- **Organisation** : entité juridique → établissement → pôle (facultatif) → service → UF ; PUI (une par
  établissement ou centrale pour plusieurs) → magasins → emplacements (facultatifs ; spéciaux : frigo, coffre…). Un article
  (référentiel partagé ou propre à un établissement) se décline en article-site, qui ne porte que livret, code et libellé
  locaux : traçabilité, conditionnements, famille et compte valent pour tout le groupe (un site qui gère autrement a son
  propre article). Compte comptable : article, sinon famille, transcodé par entité juridique (`compte_entite`,
  `compte_comptable(article, établissement)`). Toujours afficher les
  filiations (à quel établissement, quelle PUI appartient l'objet), au besoin en grisé.
- **Types de produits** (médicament, DM, DMI, économat…) : table `nature`, paramétrable dans le
  menu « Réglages », jamais codés en dur. Côté schéma, les conditions passent par `@medicament`, `@dm`,
  `@pharmacie`. Tout réglage global va dans les paramètres généraux (table `parametre`) ; le reste se règle fiche par fiche, sans page « back-office » qui rassemblerait tout.
- **Métiers** (table `metier`, paramétrable : pharmacie, économat, bloc, comptabilité, commissaire aux comptes) : choisis sur le poste comme le lieu de
  travail ; chacun a un modèle de menu (`metier.menu`, `MENUS` dans `etapes.js`), ses types de produits (`metier_nature`, filtre `_natures` des listes) et
  les rôles des magasins où il travaille (`metier_role` : lieux proposés ; un arsenal ou une armoire est un lieu à lui seul). **Ergonomie, pas un droit** :
  tout reste accessible (☰, Ctrl K). Plus tard, chaque profil d'utilisateur recevra ses métiers, puis ses droits.
- **Statut d'un article** (table `statut_article`, paramétrable : se commande, se réceptionne, se délivre, demande un remplaçant, archive) : les règles
  suivent ces propriétés, jamais un code (`refus_statut`, filtre `_permet`). `article.actif` en est déduit, jamais saisi ; `remplace_par_id` : le remplaçant.
- **Rôles des magasins** (réserve de pharmacie, dépôt, armoire de service, économat…) : table `role_magasin`, paramétrable,
  rôle obligatoire ; son `type` donne celui du magasin (un seul choix à faire). Approvisionnement en un champ
  (`approvisionnement` : fournisseurs, un autre magasin, les deux ; `reception_directe` en est déduit).
  **Réception au bloc** : un magasin de service dont le rôle le permet (`role_magasin.recoit_fournisseurs`, l'arsenal) reçoit aussi des fournisseurs, d'office, mais
  seulement des dispositifs médicaux (`type_recoit`) ; la ligne y reste. Qui ne voit pas les prix reçoit au prix de la
  commande, sinon au tarif ; sans tarif, refusé. Convention de l'arsenal, sinon de la pharmacie qui le remplit : `conventions_du_magasin` (cas REC12).
- **Emplacements spéciaux** (frigo, congélateur, coffre des stupéfiants, réserve des DMI) : ce sont des emplacements d'un
  magasin, plus des magasins (table `type_emplacement`, paramétrable, `emplacement.type`). Les règles suivent leurs propriétés
  (`conservation`, `securise_stupefiants`, `nature`), jamais un code. Un stupéfiant n'entre que dans un emplacement sécurisé
  (sans emplacement précisé : le coffre du magasin s'il n'en a qu'un) ; ranger au frigo de la pharmacie est un déplacement.
- **Stupéfiants** : contrôle strict ou souple selon la PUI. Un assouplissement est **tracé** (motif,
  marque « hors règle », visible au registre), jamais obtenu en falsifiant un mouvement. Refuser toute
  demande qui reviendrait à fausser le registre.
- **Retours** : les retours de service sont gérés (pratique officieuse mais réelle).
- **Dépôt et prêt** (`stock.regime` / `mouvement.regime` : propre, depot, pret ; `deposant_id`, `pret_id`) : un colis est reçu en achat, en dépôt-vente ou en
  prêt d'un fournisseur (`reception.regime`), si le type de produit le permet (`nature.depot_pret`, DMI par défaut). Dépôt et prêt : ni prix, ni valeur, ni
  PUMP ; le régime suit le lot (transfert, déplacement, inventaire, retour) ; la pose (sortie vers une UF) est l'achat, au tarif du déposant ; ce qui n'est
  pas posé lui est rendu, sans avoir ; ni destruction ni cession. Le PUMP, toute valeur et le calcul du besoin ne comptent que le stock propre (cas DEP01).
  **Convention** (`convention_depot`, CDP… : fournisseur, magasin, dates, ordre de sortie ; produits et quantités convenues) : elle donne le régime proposé à
  la réception (`convention_du_produit`, armoires remplies par le magasin comprises) ; acheter quand même reste possible, choisi et signalé ; un colis ne mêle
  pas les deux. **Stock hybride** (acheté et en dépôt au même endroit) : permis ; l'ordre de sortie départage (`rang_sortie`, l'achat d'abord par défaut) quand
  lot et série ne suffisent pas. Acheté, en dépôt, convenu, écart : vue `suivi_depot` (cas DEP02).
  **Prêt** : reçu à l'avance pour une intervention (`reception.intervention_le`, `commentaire` libre, jamais d'identité de patient ni de séjour), il attend en
  stock ; à la pose (`POST /api/pose_pret`) on choisit la pièce (`stock_id`) et on saisit le séjour. Pose d'une pièce jamais reçue toujours possible : entrée
  et sortie en une transaction, datées du jour de la pose (cas DEP03). À venir : régularisation des poses et réassort, puis arrêté des stocks.
- **Deux circuits à l'écran** : achats (bleu) et dépôt et prêt (violet) ne se mêlent jamais. Chacun a sa voie à l'accueil, son espace de menu, son bandeau
  (`circuitDe`, `marquerCircuit` dans `etapes.js`, `body[data-circuit]`) ; là où l'on choisit (réception, retour au fournisseur), les deux blocs sont côte à
  côte (`.circuits-choix`) ; là où ils se côtoient (lots, fiche article, inventaire), chaque ligne dit son régime (`regimeHtml`). Une page nouvelle suit cette règle.

- **Comptes** (`compte`, `profil`, `session`, `programme`) : un bouton ou une opération dépend d'un **droit**, jamais d'un profil. Un droit nouveau s'ajoute dans
  `droit.rs` ; « Tous les droits » le comprend d'office. Mot de passe, jeton et empreintes ne sortent jamais par l'API ni au journal (cas CPT08). Un compte se désactive, il ne
  s'efface pas ; il en reste toujours un qui gère les comptes.
- **Périmètre** (`compte_profil.perimetre` : partout, entité juridique, établissement, PUI, magasin) : appliqué par la base (Row-Level Security, rôle `stocks_limite`
  posé par `ctx.base(droit)`), jamais par un filtre dans une requête. Table nouvelle qui nomme un lieu : ses politiques ; vue : `security_invoker` ; fonction de
  trigger : `security definer` (cas PER04). Un droit du groupe (`du_groupe`, `droit.rs`) ne vaut que donné partout. Un patient se voit par ses séjours du périmètre,
  sans rien dire des autres. Stupéfiants : manier, détruire, passer outre ont chacun leur droit, vérifié en base (`droits_stupefiant`).
- **Annuaire** (`origine` du compte : local, oidc, ldap) : réglé par variables d'environnement ; il dit qui est la personne, jamais ses droits. Compte créé ici d'avance.

## Données officielles et de test

- **Aucune donnée officielle inventée** : pas de faux FINESS, CIP, UCD, LPP, ATC, GTIN. Les codes réels
  viennent des fichiers publics importés (BDPM/ANSM, ATIH, Assurance Maladie, Open Medic) ; un produit
  introuvable reste absent. Clés GS1 vérifiées (mod 10) ; UCD13 = `34008` + UCD7 + clé.
- Établissements, structures, prix et stocks de test : fictifs. Les fournisseurs de test reprennent les
  sociétés réelles des référentiels (titulaires CIP, fabricants LPP) ; grossistes, hygiène et centrales
  restent des noms « Test ».
- Groupe de test (un seul) : PUI propre aux Pins (MCO) ; PUI centrale du Littoral pour le Nord et le Sud (MCO, dépôt
  au Sud) ; SMR et HAD avec leur PUI. Médicaments et économat communs, DM communs aux MCO, DMI aux Pins et au Littoral.
  Un an d'achats et de consommations fictifs (`historique_test.sql`), commandes des derniers jours encore attendues.
- `groupe_test.py` s'exécute à l'import : n'importer ses fonctions qu'avec la garde `__main__` en place.

## Interface : les attentes de l'utilisateur

- **Thème clair uniquement**, contraste net entre les données et la structure de la page (sans
  noir et blanc pur). Pas de look « logiciel daté plein de champs ».
- **Toutes les largeurs d'ordinateur**, de 1280 à 2560 : compact sur un portable, et la place utilisée sur un grand écran (infos en colonnes,
  fiche et tableaux liés côte à côte, champs qui ne s'étirent pas en bandes vides). La place d'un contenu se règle par `@container page`.
- **Pas de défilement horizontal**, dès 1280 px. Listes compactes.
- **Une seule vue en liste, partout** (`creerGrille`, `web/grille.js`) : mêmes en-têtes, tri et filtre par colonne, qu'il s'agisse d'un fichier,
  des fiches liées ou des lignes d'un document ; seuls le contenu et les colonnes changent. **Une information par colonne**, jamais deux
  cumulées dans une cellule (elles ne se trient ni ne se filtrent). Un écran large montre plus de colonnes ; le choix de l'utilisateur prime.
- En-tête d'une fiche article : code, abrégé du référentiel, désignation, dans cet ordre (le référentiel ne bouge pas d'un article à l'autre).
- La **fiche est au centre** de l'écran, en page entière ; en-tête fixe avec le rattachement de l'objet ;
  liste latérale pour passer d'un élément à l'autre (‹ ›, Alt+↑/↓). Lecture par défaut, « Modifier » / F2 /
  double-clic pour saisir, Ctrl+S pour enregistrer.
- Chaque type de fiche est **identifiable au premier coup d'œil** (couleur, sigle, titre lisible : map
  `IDENTITE` dans `app.js`). L'utilisateur ne doit jamais se demander s'il regarde un article, un
  article-site, un prix ou un fournisseur.
- Les **codes** des objets se voient au premier coup d'œil, sur tous les écrans : toujours les afficher avec `codeHtml(code)` ou
  `avecCodes(étiquette)` (`app.js`), jamais le nom seul ni en gris.
- Les listes de choix ne proposent que ce qui est utilisable dans le contexte (magasins pouvant recevoir,
  magasins ayant du stock, lots disponibles…) ; les prix déjà connus s'affichent quand on en saisit un ;
  les impacts d'une modification s'affichent (avec un compteur cliquable s'ils sont nombreux).
- **Recherche sans accents, partout** : « parace » trouve tout ce que trouve « paracé » (et « coeur », « cœur »). En SQL, comparer
  `sans_accent(texte) like '%' || sans_accent($n) || '%'` (`contient` dans `liste.rs`, `contient_mots`), jamais `ilike` seul ; à l'écran,
  `plier(texte)` (`filtres.js`). Cas LST02.
- Vocabulaire : « frigo » plutôt que « chambre froide » dans les exemples.

## Hors périmètre pour l'instant

Prescription, validation pharmaceutique, FMD, préparations magistrales, factures fournisseurs,
trace des consultations d'un patient (indispensable avant de recevoir de vrais patients). Prévus plus tard : exports Sage X3 / Sage 100,
FICHCOMP des DMI (type 02), interfaces avec les centrales (Helpévia, CACIP, Exhausmed : pas de contact pour l'instant,
on prévoit API ou fichiers à plat).
