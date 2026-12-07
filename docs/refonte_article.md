# Fiche article : modèle cible

Étape 1 (modèle et maquette) validée ; étape 2 (base) faite : `migrations/004_article_unifie.sql`.

Maquette de la page : http://127.0.0.1:8090/maquettes/article.html (données figées, deux exemples).

## Le constat

L'article est réparti sur 10 tables, et plusieurs ont **deux ou trois parents à la fois** :

| Table | Rattachée à | Problème |
|---|---|---|
| `conditionnement` | article, référence **et** fournisseur | trois façons de dire à qui est une boîte |
| `code_barre` | article, référence **et** conditionnement | le CIP 13 est aussi rangé dans `reference.cip13`, le GTIN dans `reference.gtin` |
| `article_fournisseur` (prix) | article, référence (facultative), conditionnement (facultatif) | un prix peut ne pas dire quel produit ni quelle boîte : le Tramadol affiche « Boîte de 30 » par repli sur `article.conditionnement_achat_id` |
| `article_site` | — | répète 13 réglages de l'article (traçabilité ×6, conditionnements, famille, compte…) : chaque règle se lit à deux niveaux |
| `article` | — | garde des restes : `conditionnement` (texte), `conditionnement_achat_id`, `au_livret` (aussi sur le site) |

Un article d'économat n'a souvent **aucune référence** : ses cartons pendent directement à l'article, alors que ceux
d'un médicament pendent à la référence. Deux structures pour la même chose.

## Le principe : trois questions, un seul parent par table

```
article                         QUOI : ce que l'on gère (stock, PUMP, seuils, livret)
├─ reference  (1 ou plus)       QUEL PRODUIT : laboratoire ou fabricant, CIP, UCD, LPP
│  ├─ conditionnement           ses boîtes, cartons… (contenu en unités de stock)
│  ├─ code_barre                ce qui se scanne : la boîte (niveau = conditionnement) ou l'unité
│  └─ prix                      une offre : tel fournisseur vend telle boîte de ce produit, tel prix
├─ article_site                 OÙ : l'établissement qui l'utilise (livret, code local)
│  (article_magasin)            ses magasins : seuils, emplacement
└─ annexes                      risque par service, codes externes, provenance des champs (menu ⋯)
```

Les colonnes `article_id` des tables filles restent, **remplies par la base** à partir du parent (pour chercher vite),
jamais saisies.

## Table par table

| Table | Garde | Change |
|---|---|---|
| `article` | identité, type, famille, unité de stock, classement, champs médicament et DM, conservation, traçabilité, compte comptable | **retire** `conditionnement` (texte), `conditionnement_achat_id`, `conditionnement_delivrance_id`, `au_livret` |
| `reference` | tout | **toujours au moins une** : la base la crée avec l'article (sans laboratoire = « produit unique », que la fiche ne montre pas comme un niveau) ; **retire** `gtin` (→ `code_barre`) |
| `conditionnement` | forme, nombre, contenu, libellé, origine BDPM | `reference_id` **obligatoire** ; **retire** `fournisseur_id` (un carton propre à un grossiste est une boîte de la référence, que son prix désigne) ; **ajoute** `delivrance` (la boîte délivrée par défaut, au plus une par référence) |
| `code_barre` | valeur, type | parent = la référence (`reference_id` obligatoire), niveau = conditionnement ou unité |
| `article_fournisseur` (« prix ») | fournisseur, établissement, rang, prix, TVA, dates | `reference_id` **obligatoire** ; `conditionnement_id` vide = vendu à l'unité. Le conditionnement d'achat par défaut est celui du prix principal |
| `article_site` | actif, au livret, code local, désignation locale, observations | **retire** famille, à risque, conditionnements, traçabilité ×6, compte comptable |
| `article_magasin`, `risque_service`, `article_code_externe`, `article_provenance` | inchangées | |

Ne bougent pas : mouvements, stock, lots, PUMP, commandes, réceptions, bons et leurs règles.

### Conséquences sur les règles en base

- `tracabilite_effective(article, établissement)` ne lit plus que l'article ; `regles_article_site` disparaît.
- `conditionnement_defaut` : achat → boîte du prix principal du fournisseur ; délivrance → boîte marquée
  `delivrance` de la référence retenue, sinon l'unité.
- La création d'une référence « produit unique » se fait par un trigger sur `article` ; ajouter une seconde référence
  la nomme (laboratoire) si besoin.
- La boîte BDPM reçoit son code-barres (CIP 13) comme aujourd'hui, mais rangé une seule fois.

## La page

Trois blocs, chacun répond à une question, rien n'est affiché deux fois :

1. **En-tête et bandeau** (inchangés) : code, désignation, type, classement ; acheter, en commande, en stock, distribué.
2. **Article** : une carte dense (5 à 6 lignes), champs médicament ou DM selon le type ; traçabilité en une phrase.
3. **Produits et prix** : l'arbre référence → boîtes (avec leur code-barres) → prix. Une seule référence sans
   laboratoire : le niveau disparaît, on voit directement les boîtes. Équivalents BDPM repliés derrière un bouton.
4. **Établissements et magasins** : ceux qui ont du stock ou un seuil, en lignes ; les autres tiennent sur une ligne.
5. Historique, risques par service, codes externes : menu « ⋯ ».

## Décisions

1. **Réglages par établissement** : seulement livret, code et libellé locaux, actif, observations. Une gestion
   différente d'un site à l'autre passe par un article à part, dans le référentiel du site : moins d'erreurs au long cours.
2. **Compte comptable** : article, sinon famille, pour tout le groupe ; **transcodage facultatif par entité juridique**
   (`compte_entite` : compte du groupe → compte de l'entité). `compte_comptable(article, établissement)` donne le compte
   retenu, pour l'export Sage.
3. **Livret** : par établissement seulement (chaque COMEDIMS décide), au livret par défaut ; l'article n'a plus sa case.
   Filtre « Au livret » de la liste : celui de l'établissement du lieu de travail.

## Étapes suivantes

2. ~~Base~~ : faite en migration `004` (le regroupement dans `001_schema.sql` pourra se faire à part).
3. ~~Page article~~ : réécrite (`web/article.js`) : carte Article, arbre produits → boîtes → prix, établissements et magasins, le reste sur une ligne.
4. ~~Écrans~~ : adaptés et essayés (`outils/essai_ecrans.py`) ; un prix sans boîte est un prix à l'unité, sans repli sur une boîte par défaut.
