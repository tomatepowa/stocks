# Architecture cible et plan de refonte

Pour les développeurs qui rejoignent le projet : où va le code, dans quel ordre, et pourquoi. Décidé en décembre 2026.
**Où on en est** : étapes 0 à 3 faites : on se connecte, par un compte d'ici ou par l'annuaire de l'établissement, avec des profils qui valent partout
ou sur un lieu. La suite est l'étape 4.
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
| 1. Socle Rust | Erreurs, réponses et lecture des paramètres hors de `crud.rs` ; structures serde ; **OpenAPI** (utoipa) pour en tirer les types TypeScript et la documentation de l'API ; **contexte de requête** (qui agit) | **fait** (`src/socle/`, `src/api.rs`, `src/formes.rs`) |
| 2. Opérations | Routes et opérations séparées, un droit déclaré sur chacune ; `crud::lister` découpé ; `appliquer_mouvement` découpé en étapes | **fait** (`src/routes/`, `src/socle/droit.rs`, `src/liste.rs`, migration 023) |
| 3. Connexion et profils | Comptes, sessions, profils paramétrables, **périmètre** des droits, identité des programmes ; connexion par **OIDC** (Keycloak ou annuaire du client, Pro Santé Connect possible) et LDAP, compte de secours local | **fait en version réduite** (migration 024, `src/comptes.rs`, `src/socle/session.rs`, `web/session.js`) ; reste : voir plus bas |
| 4. Essai Vue | Un seul écran, la préparation d'un bon (`web/preparer.js`) ; on compare taille, confort et anomalies, puis on confirme ou on arrête | à faire |
| 5. Conversion | Composants communs (listes de choix, grille, fiche), puis les pages une par une ; l'ancien code part avec chaque page convertie | à faire |
| Exploitation | Voir plus bas ; indépendante des autres étapes, mais terminée **avant le premier client** | à faire |

**Les droits passent avant la conversion** : sinon chaque écran serait repris deux fois. D'ici là, pas de gros écran nouveau dans
l'ancien style.

Pendant un nettoyage, le comportement ne change pas : les cas de `tests/` et les parcours de `front/parcours/` réussissent avant et après.
Nettoyage et nouvelle fonction ne vont pas dans le même envoi.

## Le socle Rust (`src/socle/`)

- **`Erreur`** : un motif (`Motif` : invalide, introuvable, conflit…) et un message en français. `Erreur::invalide("…")` dans une opération ; le
  code HTTP n'est choisi qu'à la réponse. Une erreur SQL devient une `Erreur` par `?`.
- **`reponse`** : `json` (200), `cree` (201), `fait` (`{"ok": true}`).
- **`Params`** : paramètres d'une adresse, lus partout de la même façon ; vide ou illisible compte pour absent.
- **`Saisie<T>`** et **`Corps<T>`** : corps d'une demande, lu dans une structure serde. `Saisie` pour ce qui vient d'un écran (textes rognés,
  champ vide compté pour absent, « 12 » et « 2,5 » compris par `entier` et `Nombre`), `Corps` pour un import, tel quel. Un corps illisible est refusé en
  français, en nommant le champ (cas API02).
- **`Contexte`** : qui agit, et avec quels droits. Toute opération le reçoit en premier ; une écriture au nom de quelqu'un ouvre sa transaction par
  `ctx.transaction(&mut c)`. Il vient de la session de la personne ou du jeton d'un programme, relus à chaque demande (`src/socle/session.rs`).
  Toute connexion rendue par `ctx.base` porte l'auteur : même une écriture sans transaction à elle est signée.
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

## Routes, opérations et droits

```rust
// src/routes/tarifs.rs : lire la demande, appeler, répondre
pub async fn appliquer(ctx: Contexte, Saisie(corps): Saisie<Tarifs>) -> Result<Response, Erreur> {
    Ok(reponse::json(tarifs::appliquer(&ctx, corps).await?))
}

// src/tarifs.rs : le droit d'abord, puis le travail
pub async fn appliquer(ctx: &Contexte, Tarifs { lignes }: Tarifs) -> Result<Value, Erreur> {
    let mut c = ctx.base(Droit::TarifsGerer).await?;
```

- **Pas de droit, pas de base** : une connexion ne s'obtient que par `ctx.base(droit)`. Une opération qui oublie son droit ne peut rien lire.
- **Droits** (`src/socle/droit.rs`) : une trentaine. Le refus est un 403, « Vous n'avez pas le droit de : changer les tarifs ».
- **Droit selon la demande** : celui d'un bon ou d'un mouvement dépend de son type (`reception::droit_du_mouvement`), celui d'une commande, de l'action.
- **API générique** : chaque fichier de `schema.rs` déclare `lecture` et `ecriture` ; le Rust ne compile pas sans. Une liste ne montre pas les
  étiquettes des fiches liées qu'on n'a pas le droit de lire, et refuse de filtrer ou de trier dessus.
- **Un droit n'en comprend pas un autre** : gérer les articles ne donne pas le droit de les lire. C'est au profil de réunir ce qu'il faut.
- **Programmes** : la réception HL7 par MLLP, l'entretien des échanges et FHIR agissent sous leur propre identité, avec leur seul droit
  (`Contexte::technique`). Le collecteur et `POST /api/hl7` s'identifient par un jeton (`programme`), avec leur seul droit.
- **Tests** (`src/routes/mod.rs`) : sans aucun droit, chaque route et chaque fichier refuse (403), et sans session aussi (401) ; un droit nommé
  par un écran de `web/` existe ; pas d'axum dans une opération, pas de SQL dans une route.

## Les étapes d'un mouvement (migration 023)

`appliquer_mouvement` n'est plus qu'une suite d'appels : quantité, lieux, série, lot, propriétaire au départ, régime, UF, propriétaire à l'arrivée,
cession, réception, stupéfiants, traçabilité, valeur, PUMP, stock. Chaque étape est une fonction qui reçoit le mouvement : `etape_…` le rend complété,
`verifier_…` ne fait que refuser, `ecrire_…` écrit ce qui en découle. Leur ordre décide du premier message quand plusieurs règles refusent. Pour changer une
règle, une nouvelle migration remplace la seule fonction concernée.

## L'étape 3 : connexion et profils

Les principes :

- **Un droit = une action et un périmètre** (« valider une commande », « PUI du Littoral »). Un profil regroupe des droits. Le code
  teste le droit, jamais le profil.
- **Le serveur décide.** Il envoie ses droits à l'écran (`GET /api/moi`), qui masque ou grise ; le refus (403) vient toujours de lui.
- **Trois notions distinctes** : le métier (ce qu'on me montre), le droit (ce que je peux faire), le module (ce qui est installé).

### Ce qui est fait

- **Comptes** (`compte`) : identifiant définitif, date de fin facultative ; un compte se désactive, il ne s'efface pas. Le mot de passe (Argon2id)
  est dans une table à part (`compte_secret`), que ni l'API ni le journal ne lisent. Provisoire, il ne sert qu'à en choisir un autre.
- **Profils** (`profil`, `profil_droit`) : une liste de droits, cochés dans Réglages › Comptes et profils. Seize sont livrés, à ajuster
  ([profils_et_droits.md](profils_et_droits.md)), et « Tous les droits » (`tous_droits`), qui comprend aussi tout droit ajouté plus tard au code. Un compte peut en cumuler plusieurs.
- **Sessions en base** : le cookie porte un jeton aléatoire, la base n'en garde que l'empreinte. Tout est relu à chaque demande : compte désactivé,
  profil ou mot de passe changé valent aussitôt. Expiration après inactivité et durée maximale : réglages `session_inactivite_min`, `session_duree_h`.
- **Demandes venues d'ailleurs** : une écriture demandée par un autre site est refusée (`proteger`). L'écran dit pour quel compte il a été dessiné
  (`X-Compte`) : si quelqu'un d'autre s'est connecté entre-temps dans ce navigateur, rien n'est enregistré à son nom.
- **Essais ratés** ralentis par identifiant, qu'il existe ou non, sans jamais bloquer définitivement un compte.
- **Garde-fous en base** : il reste toujours un compte actif, sans date de fin, capable de gérer les comptes. Personne ne change ses propres profils.
  Qui gère les comptes peut toutefois créer un second compte avec tous les droits : c'est au journal, pas empêché.
- **Secours** : `stocks --compte-secours IDENTIFIANT`, sur le serveur, crée le premier compte ou rétablit l'accès.
- **À l'écran** (`web/session.js`, `front/src/api/session.ts`) : `peut("ArticlesGerer")`, le nom du droit étant celui du Rust. Session expirée : on se
  reconnecte par-dessus la saisie, fenêtres comprises, et la demande repart.

- **Périmètre** (`compte_profil.perimetre`) : partout, une entité juridique, un établissement, une PUI ou un magasin. Il tient dans la base
  (migration 025, *Row-Level Security*) : une connexion limitée prend le rôle `stocks_limite`, et chaque table montre et laisse écrire ce que ses
  politiques permettent, quel que soit l'écran ou la requête. « Partout » ne filtre rien et ne coûte rien. Deux profils sur deux lieux : on agit là où
  un profil le permet. On écrit seulement chez soi, mais un transfert vers un autre site part normalement.
  - **Droits du groupe** (articles, fournisseurs, réglages, référentiels, échanges, comptes) : ils ne valent que dans un profil donné partout.
  - **Patients** : un patient se voit dès qu'un de ses séjours est dans le périmètre, avec ces séjours-là seulement ; rien ne dit qu'il en a eu ailleurs.
  - **Registre** : refusé si une partie de ses mouvements est hors du périmètre, plutôt qu'incomplet.
- **Stupéfiants** : les manier, les détruire et passer outre une règle ont chacun leur droit, vérifié sur le mouvement lui-même.
- **Annuaire** (`src/annuaire.rs`) : OIDC (code, PKCE, signature du jeton vérifiée) ou LDAP (recherche, puis essai du mot de passe). Il dit qui est la
  personne ; son compte se crée ici d'avance, avec ses profils, et se relie à elle à la première connexion (`reference_externe`). Ni mot de passe
  gardé ici, ni groupes de l'annuaire traduits en profils. Réglages dans le [README](../README.md).

### Quand on ajoute quelque chose en base

Le cas PER04 échoue si c'est oublié :

- une **table** qui nomme un lieu (magasin, établissement, PUI, UF, séjour, mouvement…) a ses politiques ;
- une **vue** est `security_invoker` : elle se lit avec le périmètre de qui la lit ;
- une **fonction de trigger** est `security definer` : une règle voit toute la base.

### Ce qui reste

- **Les anciens écrans** ne masquent pas les boutons sans droit (sauf Comptes et profils) : ils affichent le refus. Chaque page le fera à sa conversion.
- **Les données sensibles d'une fiche** : un droit ouvre une fiche entière, pas une colonne. Qui lit le stock en lit aussi la valeur, qui lit les
  mouvements en lit le séjour et le prix.
- **UF et services** : pas de périmètre par UF ; un cadre de service reçoit le magasin de son armoire.
- **Seuils** (montant d'une commande, écart d'inventaire), destruction à deux, horaires de garde, trace des consultations d'un patient : à faire.
- **OIDC** : essayé contre un faux fournisseur, LDAP contre OpenLDAP ; à essayer chez le client avec le sien (Entra ID, Keycloak, Active Directory).
  Une autorité de certification interne doit être ajoutée à l'image du serveur.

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
