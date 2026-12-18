# Architecture cible et plan de refonte

Pour les développeurs qui rejoignent le projet : où va le code, dans quel ordre, et pourquoi. Décidé en décembre 2026.
Les profils et leurs droits sont dans [profils_et_droits.md](profils_et_droits.md).

## Les couches

| Couche | Son rôle | Ce qu'elle ne fait pas |
|---|---|---|
| PostgreSQL | Règles métier et calculs, en petites fonctions nommées | Tout faire dans un seul trigger |
| Rust, opérations | Une opération = une fonction, sa transaction, le droit qu'elle exige | Connaître HTTP |
| Rust, routes | Lire la demande, appeler l'opération, répondre | Contenir du SQL |
| Écrans Vue (`front/`) | Afficher et saisir | Décider d'un droit ou d'une règle |

Une règle vit à un seul endroit. L'écran peut l'anticiper (griser un bouton, prévenir), jamais la remplacer.

## Le plan

| Étape | Contenu | État |
|---|---|---|
| 0. Outils | Node, Vite, Vue, TypeScript, tests de navigateur, intégration à Docker et à GitHub | **fait** |
| 1. Socle Rust | Erreurs, réponses et lecture des paramètres hors de `crud.rs` ; structures serde ; **OpenAPI** (utoipa à essayer) pour en tirer les types TypeScript et la documentation de l'API ; **contexte de requête** (qui agit, quels droits, quel périmètre) à la place du « poste local » | **fait** (`src/socle/`, `src/api.rs`, `src/formes.rs`) |
| 2. Opérations | Routes et opérations séparées, un droit déclaré sur chacune ; `crud::lister` découpé ; `appliquer_mouvement` découpé en étapes | à faire |
| 3. Connexion et profils | Comptes, sessions, profils paramétrables ; connexion par **OIDC** (Keycloak ou annuaire du client, Pro Santé Connect possible) et LDAP, compte de secours local | à faire |
| 4. Essai Vue | Un seul écran, la préparation d'un bon (`web/preparer.js`) ; on compare taille, confort et anomalies, puis on confirme ou on arrête | à faire |
| 5. Conversion | Composants communs (listes de choix, grille, fiche), puis les pages une par une ; l'ancien code part avec chaque page convertie | à faire |
| Exploitation | Voir plus bas ; indépendante des autres étapes, mais terminée **avant le premier client** | à faire |

**Les droits passent avant la conversion** : sinon chaque écran serait repris deux fois. D'ici là, pas de gros écran nouveau dans
l'ancien style.

À chaque étape, le comportement ne change pas : les cas de `tests/` et les parcours de `front/parcours/` réussissent avant et après.
Nettoyage et nouvelle fonction ne vont pas dans le même envoi.

## Le socle Rust (`src/socle/`)

- **`Erreur`** : un motif (`Motif` : invalide, introuvable, conflit…) et un message en français. `Erreur::invalide("…")` dans une opération ; le
  code HTTP n'est choisi qu'à la réponse. Une erreur SQL devient une `Erreur` par `?`.
- **`reponse`** : `json` (200), `cree` (201), `fait` (`{"ok": true}`).
- **`Params`** : paramètres d'une adresse, lus partout de la même façon ; vide ou illisible compte pour absent.
- **`Saisie<T>`** et **`Corps<T>`** : corps d'une demande, lu dans une structure serde. `Saisie` pour ce qui vient d'un écran (textes rognés,
  champ vide compté pour absent, « 12 » et « 2,5 » compris par `entier` et `Nombre`), `Corps` pour un import, tel quel. Un corps illisible est refusé en
  français, en nommant le champ (cas API02).
- **`Contexte`** : qui agit. Une route qui écrit au nom de quelqu'un le demande et ouvre sa transaction par `ctx.transaction(&mut c)`. L'auteur
  est encore toujours le « poste local » ; les droits et leur périmètre s'y ajouteront à l'étape 2, la session à l'étape 3.
- **Une seule connexion à la base par demande** : en demander une deuxième en gardant la première bloque tout le serveur dès que les
  16 connexions sont prises en même temps (cas REC11, PAR04 et DPI06) ; la rendre (`drop(c)`) avant d'appeler une fonction qui en prend une.

## La description de l'API (OpenAPI)

utoipa convient : une route ne s'ajoute que par `routes!` (`src/api.rs`), qui exige sa description (`#[utoipa::path]`). Aucune ne peut donc être
oubliée. La description est servie par `/api/openapi.json`, et se lit et s'essaie sur `/documentation`.

- **L'API générique** n'a que cinq chemins, que utoipa décrit comme les autres. La forme de chaque fichier (`FicheArticle`, `SaisieArticle`…) est tirée
  de `schema.rs`, à la volée : un champ ajouté là est décrit sans rien écrire de plus. `Fichiers` et `Saisies` les rassemblent par nom de fichier.
- **Les corps** viennent des structures que le serveur lit vraiment : ils ne peuvent pas mentir.
- **Les réponses** sont écrites en JSON par PostgreSQL : leur forme est décrite à part (`src/formes.rs`). Pour qu'elle ne mente pas, `tests/contrat.py`
  compare chaque réponse reçue par les tests à sa forme, et refuse un paramètre ou un champ envoyé que la route ne lit pas.
- **Une réponse reçoit sa forme quand un écran Vue s'en sert.** C'est fait pour la préparation d'un bon (étape 4) ; les autres annoncent `Value`,
  « unknown » en TypeScript : l'écran ne peut pas s'en servir sans la décrire d'abord.
- **Types des écrans** : `front/openapi.json` est la copie de la description, suivie par git (`npm run openapi` la refait, un test Rust échoue si elle
  a vieilli) ; les types TypeScript en sont tirés à chaque vérification.

## Préparer les droits

- **Un droit = une action et un périmètre** (« valider une commande », « PUI du Littoral »). Un profil regroupe des droits. Le code
  teste le droit, jamais le profil.
- **Le serveur décide.** Il envoie ses droits à l'écran, qui masque ou grise ; le refus (403) vient toujours de lui.
- **Ce qui n'est pas déclaré est refusé.** L'API générique `/api/e/…` ouvre presque tous les fichiers par le même chemin : chaque entité
  de `schema.rs` déclarera ses droits de lecture et d'écriture. Un test passe toutes les routes et échoue si l'une n'en déclare pas.
- **Trois notions distinctes** : le métier (ce qu'on me montre), le droit (ce que je peux faire), le module (ce qui est installé).
- **Comptes techniques** : le collecteur, HL7 et FHIR ont leur propre identité.

## Exploitation, avant le premier client

- **Sauvegardes** automatiques, et restaurations réellement essayées.
- **Mises à jour** simples chez chaque client, avec retour arrière.
- **Surveillance** : disque plein, base saturée, flux HL7 arrêté, collecteur en échec.
- **Essai de charge** à 200 utilisateurs simultanés : jamais fait.
- **Panne de réseau ou de serveur** : procédure papier et saisie après coup, plutôt qu'un mode hors ligne (deux postes pourraient sortir le
  même lot), sauf besoin avéré.
- **Hébergement de données de santé (HDS)** : à faire valider par un juriste avant la première vente, selon qui héberge et exploite le
  serveur, et quand un groupe héberge les données de plusieurs entités juridiques.

## Les choix, et leurs raisons

| Choix | Raison |
|---|---|
| Les règles restent dans PostgreSQL | Elles s'imposent quelle que soit l'interface ; elles sont déjà testées |
| Pas d'ORM | Il décrirait les tables une deuxième fois, sans les règles |
| Vue 3 et TypeScript | Écrans de saisie qui suivent leurs données ; connus des développeurs ; adoptables page par page |
| Types générés depuis le Rust | Un type écrit à la main peut mentir : le premier écrit ici (`parametres`) était faux, et c'est un parcours qui l'a vu |
| Pas de bibliothèque de composants | La grille et les fiches sont trop particulières |
| Pinia et Vue Router ajoutés au premier écran qui en a besoin | Rien d'installé d'avance |
| Pas de framework au-dessus d'axum | Il convient |
| SQLx : à essayer, pas imposé | Vérifie les requêtes fixes à la compilation ; aide peu pour les listes construites à la volée |
| OIDC, sans Keycloak d'office | Un serveur de plus à maintenir chez chaque client ; celui qui en a un s'y branche |
| Docker Compose, pas Kubernetes | Un serveur par client |
| Pas de temps réel pour commencer | Un rafraîchissement régulier de l'accueil suffit |

## Questions ouvertes

- **Cohabitation** pendant la conversion : comment une page de `web/` laisse sa place à un écran Vue (menu, adresses, tunnels, saisie en
  cours). À régler pendant l'essai de l'étape 4 ; rien n'est encore écrit.
