# Stocks pharmacie et économat

Gestion des stocks de la PUI et de l'économat des cliniques, pour un établissement ou un groupe.
Le besoin est décrit dans [CAHIER_DES_CHARGES.md](CAHIER_DES_CHARGES.md).

## Lancer

Avec Docker (base et serveur) :

```
docker compose up -d --build
```

Pages : http://127.0.0.1:8090. Créer d'abord un compte : la commande affiche un mot de passe provisoire, à changer à la première connexion.

```
docker compose exec serveur stocks --compte-secours jdupont
```

Les migrations de `migrations/` s'appliquent au démarrage du serveur.

Après une modification du Rust ou une nouvelle migration, relancer la même commande. Une modification de `web/`
se voit au simple rechargement de la page. Base accessible sur le port 5433 de ce poste.

Sans conteneur pour le serveur : `docker compose stop serveur`, puis `cargo run`.

Groupe de test complet (base vide, serveur lancé, compte créé : variables `STOCKS_COMPTE` et `STOCKS_MOT_DE_PASSE`, sinon demandé) : `python -I outils/groupe_test.py`, avec un an d'achats et de consommations fictifs. Tous les noms sont fictifs, et aucun code officiel n'est renseigné.

- **Organisation** : la Clinique des Pins (MCO) et sa PUI ; une PUI centrale pour les cliniques du Nord et du Sud (MCO, dépôt au Sud) ; un SMR et une HAD, chacun avec sa PUI.
- **Historique** : un an de commandes aux fournisseurs, de réceptions et de sorties vers les UF (`outils/historique_test.sql`) ; les commandes des derniers jours restent attendues. `--sans-historique` pour s'en passer.
- **Patients** : identités et séjours fictifs, reçus comme d'un dossier patient (`outils/patients_test.py`, à lancer seul sur un groupe déjà chargé).

### Sauvegarder et restaurer la base

Sauvegarder, serveur en marche :

    docker compose exec db pg_dump -U stocks -Fc -f /tmp/stocks.dump stocks
    docker compose cp db:/tmp/stocks.dump stocks.dump

Restaurer (la base actuelle est effacée et remplacée) :

    docker compose stop serveur
    docker compose exec db psql -U stocks -d postgres -c "create role stocks_limite nologin"    # sur un serveur neuf seulement
    docker compose cp stocks.dump db:/tmp/stocks.dump
    docker compose exec db pg_restore -U stocks -d postgres --clean --if-exists --create /tmp/stocks.dump
    docker compose start serveur

### Migrations

Le serveur applique au démarrage celles qui manquent (table `_migration`), et s'arrête s'il en trouve une qu'il ne connaît pas. Le 18 décembre 2026, 001 à
026 ont été regroupées dans `001_schema.sql`. Une base qui a déjà les 26 (version `0f8d4ee`) a le même schéma et garde ses données :

    docker compose exec db psql -U stocks -c "delete from _migration where nom <> '001_schema'"

Une base plus ancienne passe d'abord par cette version, ou se reconstruit.

## Contenu

- `migrations/` : schéma PostgreSQL. `001_schema.sql` contient le schéma complet ; les évolutions s'ajoutent en `002_…`, `003_…`. Une migration appliquée ne se modifie plus : on en ajoute une nouvelle.
- `src/schema.rs` : description des fichiers de base. Elle fixe les tables et colonnes que l'API expose et sert à dessiner les pages.
- `src/routes/` : routes ; `src/*.rs` : opérations, chacune avec le droit qu'elle exige.
- `src/crud.rs`, `src/liste.rs` : API générique (`/api/e/{fichier}`), ses listes, et historique (`/api/journal/{fichier}/{id}`).
- `web/` : pages (thème clair uniquement).
- `front/` : futurs écrans en Vue et TypeScript, et parcours dans le navigateur ([front/README.md](front/README.md)).
- `docs/architecture_cible.md` : couches, plan de refonte et raisons des choix, pour qui rejoint le projet.

## Socle actuel

- **Structure** : entités juridiques, établissements, PUI (une par établissement, ou centrale pour plusieurs), pôles (facultatifs), services, UF (activité, code UM, section analytique), magasins, emplacements.
- **Articles** : référentiels partagés ou propres à un établissement, familles, articles, articles-sites (seuils et traçabilité locale), médicaments à risque par service.
- **Achats** : fournisseurs, centrales, prix et références par article (pour le groupe ou pour un établissement).
- **Règles en base** :
  - traçabilité obligatoire des DMI ;
  - listes I, II et stupéfiants réservées aux médicaments ;
  - cohérence entre établissement, service, UF, référentiel et famille.
- **Codes** : attribués par la base à la création, jamais saisis ni modifiés. Un compteur par fichier (préfixe, longueur, prochain numéro), avec une variante selon la nature ou le type (articles : MED, DM, DMI, ECO), et au besoin un compteur propre à un établissement pour la structure (UF, services, magasins). Sans compteur, la base en crée un. L'appartenance d'un article à un référentiel se lit dans l'abrégé du référentiel, pas dans le code.
- **Fournisseur principal** : un seul par article et par portée (groupe ou établissement) ; en désigner un nouveau fait passer l'ancien au rang 2.
- **Pages** : liste avec recherche et filtres. La fiche s'ouvre en page entière : en-tête et pastilles, cartes par section, champs selon la nature, fiches liées, historique.
- **Sources externes** (centrales, référentiels) :
  - un article est lié à chaque source par le code article de cette source ;
  - les catalogues s'importent en CSV (Outils › Import de catalogues), avec choix des colonnes ;
  - sur la fiche article, le bouton « Centrales » ou le bouton au bout d'un champ ouvre la comparaison avec chaque source, et l'on reprend les valeurs choisies champ par champ ;
  - la provenance de chaque champ repris est conservée.
- **Journal d'audit** : il ne peut être ni modifié ni effacé, et toute écriture y est enregistrée.

## Comptes et profils

Réglages › **Comptes et profils**. Chacun a son compte : le journal, les mouvements, les réceptions et les bons portent son nom.

- **Profils** : un profil est une liste de droits à cocher. Seize sont livrés, à ajuster ([lesquels](docs/profils_et_droits.md)), en plus de « Tous les droits ».
- **Périmètre** : un profil se donne partout, ou sur une entité juridique, un établissement, une PUI ou un magasin : le reste ne se voit pas et ne s'écrit pas.
- **Mot de passe** : 12 caractères au moins, sans majuscule ni chiffre imposés. Oublié : une personne qui gère les comptes en donne un provisoire.
- **Session** : fermée après 30 minutes sans activité, et au bout de 12 heures (Paramètres généraux › Connexion). On se reconnecte sans perdre sa saisie.
- **Plus personne ne peut entrer** : `docker compose exec serveur stocks --compte-secours IDENTIFIANT` crée le compte ou le rétablit, avec tous les
  droits et un mot de passe provisoire. Il faut pour cela la main sur le serveur.
- **Programmes** : le collecteur et le dossier patient par `POST /api/hl7` s'identifient par un jeton, montré une seule fois, créé sur cette page ou par
  `docker compose exec serveur stocks --jeton collecteur` (ou `dossier_patient`). Un nouveau jeton remplace l'ancien.
- **HTTPS** : derrière un serveur HTTPS, mettre `STOCKS_HTTPS=true` dans `.env` : le cookie de session ne part plus qu'en HTTPS. Ce serveur doit
  transmettre l'en-tête `Host` d'origine.

### Se connecter avec l'annuaire de l'établissement

Réglages dans `.env`, puis `docker compose up -d`. Le compte se crée d'abord ici, avec l'identifiant que la personne a dans l'annuaire, en choisissant
« Annuaire » ; il se relie à elle à sa première connexion. Garder au moins un compte local, pour le jour où l'annuaire ne répond pas.

| Variable | OIDC (Keycloak, Entra ID…) |
|---|---|
| `STOCKS_ADRESSE` | Adresse du logiciel vue des postes, en `https://`. Adresse de retour à déclarer chez le fournisseur : `<cette adresse>/api/session/oidc/retour` |
| `STOCKS_OIDC_EMETTEUR` | Adresse de l'émetteur, en `https://` |
| `STOCKS_OIDC_CLIENT`, `STOCKS_OIDC_SECRET` | Identité du logiciel chez le fournisseur ; le secret peut être vide pour un client public |
| `STOCKS_OIDC_LIBELLE` | Texte du bouton : « Se connecter avec … » |
| `STOCKS_OIDC_IDENTIFIANT` | Information égale à l'identifiant du compte à la première connexion ; `preferred_username` par défaut |
| `STOCKS_OIDC_SESSION_COMMUNE` | `oui` : ne redemande pas de s'identifier si une session est déjà ouverte chez le fournisseur ; à éviter sur des postes partagés |

| Variable | LDAP (Active Directory, OpenLDAP) |
|---|---|
| `STOCKS_LDAP_ADRESSE` | `ldaps://…`, ou `ldap://…`, alors chiffré par StartTLS |
| `STOCKS_LDAP_BASE` | Où chercher les personnes : `ou=personnes,dc=clinique,dc=fr` |
| `STOCKS_LDAP_COMPTE`, `STOCKS_LDAP_MOT_DE_PASSE` | Compte de lecture de l'annuaire ; vides : recherche anonyme |
| `STOCKS_LDAP_FILTRE` | `{}` est l'identifiant tapé ; par défaut celui d'Active Directory ou d'OpenLDAP |

Un réglage incomplet ou non chiffré empêche le serveur de démarrer ; le journal dit lequel.

## Référentiels officiels

ATC, LPP, UCD, CIP et dispositifs médicaux d'EUDAMED sont importés des sources publiques, jamais saisis :

| Référentiel | Source | Fichiers |
|---|---|---|
| Présentations CIP 7 et 13 | ATIH (enquête médicaments), BDPM de l'ANSM | `ref_cip_AAAA.xlsx`, `CIS_bdpm.txt`, `CIS_CIP_bdpm.txt` |
| UCD 7 et 13, liste en sus | ATIH, nomenclature UCD de l'Assurance Maladie | `ref_ucd_AAAA.xlsx`, `Historique liste UCD en sus MMAAAA.xls`, `ucd-dbf-*.zip` |
| Indications des médicaments en sus (codes I et S) | ATIH (MCO, valable en SMR et en HAD), ministère de la santé (SMR) | `REFERENTIEL_UCD_INDICATION_LES_COMPLET_RTU_MMAAAA.csv`, `Referentiel LES SMR MMAAAA.xlsx` |
| Accès précoces et compassionnels (AAP, AAC, CPC) | ATIH, chaque mois | `lst_ref_fichcomp_aap_aac_medatu_MMAAAA.csv` |
| Médicaments coûteux de la HAD hors liste en sus | ATIH, chaque année | `fichcomp_had_AAAA_vdef_JJMM.xlsx` |
| LPP, tarifs, liste en sus | Assurance Maladie (data.gouv.fr), ATIH | `lpp-dbf-*.zip`, `arborescencecodelpp.xlsx`, `Historique liste LPP en sus MMAAAA.xls` |
| Classification ATC | Open Medic, Assurance Maladie | `NB_AAAA_atc1.CSV.gz` à `NB_AAAA_atc5.CSV.gz` |
| Répertoire des génériques, composition des spécialités | BDPM de l'ANSM | `CIS_GENER_bdpm.txt`, `CIS_COMPO_bdpm.txt` |
| Conditions de prescription et de délivrance (listes, stupéfiants, réserve hospitalière…) | BDPM de l'ANSM | `CIS_CPD_bdpm.txt` |
| Disponibilité : ruptures, tensions, arrêts de commercialisation | BDPM de l'ANSM | `CIS_CIP_Dispo_Spec.txt` |
| Avis SMR et ASMR de la commission de la transparence | BDPM (HAS) | `CIS_HAS_SMR_bdpm.txt`, `CIS_HAS_ASMR_bdpm.txt`, `HAS_LiensPageCT_bdpm.txt` |
| Médicaments d'intérêt thérapeutique majeur | BDPM de l'ANSM | `CIS_MITM.txt` |
| Dispositifs médicaux (IUD-ID, fabricant, classe, EMDN, conditionnements) | EUDAMED, Commission européenne (fichier complet refait chaque jour, plus de 1,8 Go) | `eudamed-udi-full.json.gz` |

### Mises à jour automatiques

Le **collecteur** (`outils/collecteur.py`, conteneur à part) télécharge les fichiers publics et envoie au serveur chaque nouvelle
version :

    docker compose exec serveur stocks --jeton collecteur     # à recopier dans .env : JETON_COLLECTEUR=…
    docker compose --profile collecte up -d --build

(ou `COMPOSE_PROFILES=collecte` dans un fichier `.env`, pour qu'il suive `docker compose up`). Tout se règle et se valide à l'écran :
Référentiels › **Mises à jour des référentiels**.

- **Vérification automatique** : à cocher. Chaque source a son rythme (BDPM, UCD et LPP chaque jour, EUDAMED et les indications en sus, publiées chaque mois, chaque semaine, à partir de 5 h) ; « Vérifier maintenant » marche toujours.
- **Avancement** : pendant une vérification, une barre suit le téléchargement et l'envoi (pourcentage, temps restant), puis la mise en place, dont la base ne donne pas la durée. Interrompue par un redémarrage, la vérification reprend d'elle-même.
- **À valider** : une nouvelle version est comparée à celle en place ; la page montre ce qui change pour nos articles (prix, tarif, radiation, liste en sus, délivrance…). « Voir et appliquer… » ouvre la fenêtre des modifications : nos articles touchés, puis chaque ligne modifiée, ajoutée ou retirée (recherche par code ou désignation). On l'applique ou on l'écarte. Les ruptures de l'ANSM et EUDAMED s'appliquent d'office ; c'est réglable référentiel par référentiel.
- **Garde-fous** : une version qui perd plus de 20 % de ses lignes (réglable) ne s'applique jamais d'office ; un fichier illisible ou manquant laisse la version en place.
- **Fichiers à déposer**, une fois par an (« Déposer un fichier… ») : `ref_cip_AAAA.xlsx` et `ref_ucd_AAAA.xlsx` (ATIH), `NB_AAAA_atc1` à `atc5.CSV.gz` (Open Medic). Un serveur sans Internet reçoit tous ses fichiers ainsi (sauf EUDAMED, trop gros).

Les articles, les tarifs des fournisseurs et le stock ne sont jamais modifiés par une mise à jour.

### À la main

Fichiers téléchargés dans un dossier, importés sans validation :

    python -I outils/import_officiel.py DOSSIER     # compte demandé, ou STOCKS_COMPTE et STOCKS_MOT_DE_PASSE

La BDPM et EUDAMED se téléchargent aussi par cette commande (`--seulement=bdpm --telecharger`, `--seulement=eudamed --telecharger`).

Ce que la BDPM apporte se lit sur la fiche du produit (carte « Référentiels officiels » : délivrance, avis de la HAS, rupture,
MITM, agrément aux collectivités) et de l'article (bandeau BDPM : ruptures en cours, classement qui contredit celui de
l'article) ; l'assistant de création propose le classement et la prescription restreinte (réserve hospitalière,
prescription hospitalière, prescription initiale hospitalière…) d'après les conditions de
délivrance (l'assimilation aux stupéfiants, absente de la BDPM, reste à choisir).

Le fichier d'EUDAMED n'est téléchargé que s'il a changé (ETag gardé à côté), et une version déjà importée n'est pas renvoyée
(`--forcer` pour la renvoyer). EUDAMED est mis à jour **par différence** : seuls les dispositifs ajoutés, modifiés ou
disparus du fichier sont écrits, sans bloquer la lecture ; chaque dispositif garde la date où il est apparu ou a changé, et
l'import note son bilan (ajoutés, modifiés, retirés). La Commission ne publie pas de fichier des seules différences, et son
API ne retrouve pas un dispositif par son code : le fichier complet reste la source.

Les autres référentiels sont remplacés en entier ; la carte des référentiels (menu Référentiels) affiche la version importée. Les anciens
`.xls` de l'ATIH sont convertis par LibreOffice s'il est installé. Réutilisation : citer la source
et la date de mise à jour (BDPM), licence ODbL (données de l'Assurance Maladie).

### Dossier patient (HL7)

Le serveur reçoit les identités et les mouvements du dossier patient (HL7 v2.5, IHE PAM France) en MLLP sur le port 2575, ou par
`POST /api/hl7` (avec un jeton : voir Comptes et profils). Réglages › **Connexions** : une fiche par établissement et par logiciel émetteur, avec l'application annoncée dans ses
messages (MSH-3) ; inactive à la création. Réglages › **Échanges avec le dossier patient** : messages, erreurs à rejouer, codes d'UF à
faire correspondre.

Le port n'est ouvert que sur la machine elle-même (`127.0.0.1`, variable `PORT_HL7`) : la liaison MLLP n'est ni chiffrée ni
authentifiée, ne l'ouvrir que sur un réseau protégé ou derrière un tunnel.

### API FHIR R4 (lecture)

Sur la fiche d'une connexion, « Créer un jeton » ouvre l'accès à `/fhir` (en-tête `Authorization: Bearer …`) ; `/fhir/metadata` décrit
l'API. Exemples :

    GET  /fhir/Encounter?patient=12&status=in-progress
    GET  /fhir/MedicationDispense?context=Encounter/34
    GET  /fhir/MedicationDispense?patient=12&whenhandedover=ge2026-12-01
    POST /fhir/Patient/_search      name=dupont&birthdate=1950-01-01

Chercher un nom ou un IPP par `POST …/_search` : il ne passe alors pas dans l'adresse, donc pas dans les journaux. Réponses par pages
de 50 (`_count`, 200 au plus), lien `next`. Le jeton voyage en clair : placer le serveur derrière HTTPS.

### Identifier un code-barres, sources en ligne

Un code scanné (DataMatrix GS1 avec lot et péremption, HIBC, EAN, CIP, IUD-ID de tout niveau de conditionnement)
s'identifie sur la page Codes (et à la volée quand un scan ne trouve aucun article) : BDPM, EUDAMED, puis, s'ils ne le
connaissent pas, sources en ligne (`GET /api/identifier?code=…`). Sources en ligne, réglables dans les Paramètres
(« Sources en ligne » : activer, contact transmis, durée de conservation des réponses) :

| Source | Sert à |
|---|---|
| GUDID (FDA) | dispositifs non trouvés dans EUDAMED, conditionnements et quantités |
| Open Beauty Facts, Open Products Facts, Open Food Facts | hygiène, entretien, alimentaire de l'économat |
| Répertoire des entreprises (INSEE) | SIRET et adresse du siège d'un fournisseur (bouton sur sa fiche) |

Seuls le code ou le nom cherché quittent le serveur ; chaque réponse est gardée (`ref_en_ligne`). Le serveur passe par
le proxy de `HTTPS_PROXY` et reconnaît les certificats installés sur le système.
