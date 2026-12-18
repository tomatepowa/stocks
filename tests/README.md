# Base d'essai et tests fonctionnels

Une seule base d'essai réunit tous les cas d'usage. On peut les manipuler à l'écran, et les tests les vérifient à chaque envoi sur GitHub.

## Lancer

Base et serveur lancés (`docker compose up -d --build`), puis :

```
python -I -X utf8 tests/base.py          # remet la base à zéro et charge tout (≈ 15 s)
python -X utf8 -m pytest tests           # vérifie chaque cas (pip install pytest)
```

- `tests/base.py --cas=CMD01,ART02` : ne construit que ces cas.
- `tests/base.py --sans-vider` : construit sur la base telle qu'elle est.
- `STOCKS_RECHARGER=1 python -X utf8 -m pytest tests` : recharge la base avant les tests.
- `STOCKS_API=http://127.0.0.1:8091` : vise un autre serveur.

`base.py` crée le compte d'essai (`api.py` : identifiant et mot de passe, sans valeur ailleurs que dans cette base) ; tous les appels des tests portent sa
session. Autre compte : `STOCKS_COMPTE` et `STOCKS_MOT_DE_PASSE`. Un cas sur les droits prend ses propres comptes (`cas/_comptes.py`).

Les cas CPT11 et CPT12 (OIDC, LDAP) sont sautés sans annuaire. Avec ceux de `annuaires/` (OpenLDAP et un faux fournisseur OIDC, comme sur GitHub) :
`COMPOSE_PATH_SEPARATOR=:` et `COMPOSE_FILE=docker-compose.yml:tests/annuaires/compose.yml`, puis `docker compose up -d --build` (port du fournisseur : `PORT_OIDC`).

`python -I` ne voit pas les modules installés pour l'utilisateur : pytest se lance donc sans `-I`.

## Contenu

| Fichier | Rôle |
|---|---|
| `base.py` | Remise à zéro (schéma effacé, migrations rejouées), extrait des référentiels, socle, puis chaque cas |
| `referentiels/*.json.gz` | Extrait réel des référentiels officiels (BDPM, UCD, LPP, ATC) : seulement ce qu'il faut aux produits choisis. Refait par `outils/extrait_referentiels.py` sur une base où les fichiers complets sont importés |
| `produits.py` | Produits réels de la base d'essai (CIP, LPP) et leur rôle dans les cas |
| `socle.py` | Le groupe d'essai : PUI propres et PUI centrale, établissements, structure, référentiels partagés ou propres, articles, fournisseurs, prix, seuils |
| `cas/` | Un fichier par cas d'usage (`cmd01_….py`) : `construire` le crée, `verifier` le contrôle |
| `contrat.py` | Compare chaque appel accepté à la description de l'API (`/api/openapi.json`) : forme de la réponse, paramètres et champs connus. Un écart fait échouer l'appel ; `test_contrat.py` vérifie qu'il les voit |
| `annuaires/` | Annuaires d'essai, ajoutés à la pile par un second fichier compose |
| `test_cas.py` | Lance la vérification de chaque cas |
| `test_ecrans.py` | Chaque écran lit la base sans erreur |
| `front.py` | Exécute dans Node des fonctions de `web/` (alertes, lots proposés, lots attendus) contre l'API, sans navigateur |
| `INVENTAIRE.md` | Tous les cas prévus, faits ou à faire |

## Écrire un cas

Un fichier `tests/cas/xxxNN_nom.py` définit :

- `CODE` (« CMD03 ») ;
- `TITRE` ;
- `THEME` ;
- `A_VOIR` : ce qu'on doit constater à l'écran ;
- `construire(S)` et `verifier(S, R)`.

Tout ce que le cas crée porte son code dans un libellé, une désignation, un lot ou un document : on le retrouve en tapant le code dans une liste.

`verifier` ne doit rien laisser derrière lui : il ne fait que des lectures et des appels qui doivent être refusés.

Une **anomalie connue** se décrit dans `ANOMALIE = "…"`. Son test doit échouer tant qu'elle n'est pas corrigée. Une fois l'anomalie corrigée, le test réussit et signale qu'il faut retirer `ANOMALIE`.
