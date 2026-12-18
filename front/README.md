# Écrans Vue et parcours dans le navigateur

Les écrans actuels sont dans `web/`, en JavaScript sans framework. Les prochains s'écriront ici, en Vue 3 et TypeScript, selon
[le plan](../docs/architecture_cible.md). Pour l'instant, une seule page technique (`/ecrans/`) vérifie la chaîne ; elle n'est dans aucun menu.

Il faut Node 24 ou plus, et le serveur lancé (`docker compose up -d --build`, à la racine).

```
cd front
npm ci
npm run dev          # http://127.0.0.1:5173/ecrans/ : la page suit chaque modification, l'API vient du serveur
npm run verifier     # types, tests, construction : à lancer avant d'envoyer
npm run parcours     # parcours dans Chrome, sur la base d'essai (python -I -X utf8 tests/base.py)
```

`STOCKS_API=http://127.0.0.1:8091` vise un autre serveur, comme pour les tests Python. Docker construit les écrans lui-même : rien à installer chez
le client.

| Dossier | Contenu |
|---|---|
| `src/api/` | Appels au serveur (`client.ts`, seul à connaître `fetch`) et formes de ses réponses |
| `src/*.test.ts` | Tests sans navigateur, à côté de ce qu'ils vérifient |
| `parcours/` | Parcours dans le navigateur ; `base.ts` règle le poste et fait échouer un test à la moindre erreur JavaScript |
| `resultats/` | Traces des échecs : `npx playwright show-trace resultats/…/trace.zip` |

## Écrire un parcours

- Il décrit ce que fait l'utilisateur et ce qu'il constate : il doit réussir à l'identique quand l'écran passe en Vue.
- S'il touche au stock, il crée son article (voir `parcours/sortie.spec.ts`) : les cas d'usage de `tests/` ne bougent pas.
- Une règle se teste par l'API, dans `tests/cas/` ; un parcours vérifie que l'écran la respecte.
