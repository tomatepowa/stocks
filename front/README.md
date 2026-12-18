# Écrans Vue et parcours dans le navigateur

Les écrans actuels sont dans `web/`, en JavaScript sans framework. Les prochains s'écriront ici, en Vue 3 et TypeScript, selon
[le plan](../docs/architecture_cible.md). Pour l'instant, une seule page technique (`/ecrans/`) vérifie la chaîne ; elle n'est dans aucun menu.

Il faut Node 24 ou plus, et le serveur lancé (`docker compose up -d --build`, à la racine).

```
cd front
npm ci
npm run dev          # http://127.0.0.1:5173/ecrans/ : la page suit chaque modification, l'API vient du serveur
npm run openapi      # après un changement de l'API : refait openapi.json, la description tirée du Rust (cargo)
npm run verifier     # types, tests, construction : à lancer avant d'envoyer
npm run parcours     # parcours dans Chrome, sur la base d'essai (python -I -X utf8 tests/base.py)
```

En développement, se connecter d'abord sur http://127.0.0.1:8090 : la page de connexion est encore celle de `web/`, et la session vaut aussi pour le port 5173.

`STOCKS_API=http://127.0.0.1:8091` vise un autre serveur, comme pour les tests Python. Docker construit les écrans lui-même : rien à installer chez
le client.

| Dossier | Contenu |
|---|---|
| `src/api/` | Appels au serveur (`client.ts`, seul à connaître `fetch`) ; `types.ts` : formes de ses demandes et réponses, tirées de `openapi.json` ; `session.ts` : qui est connecté, et `peut("ArticlesGerer")` |
| `src/*.test.ts` | Tests sans navigateur, à côté de ce qu'ils vérifient |
| `parcours/` | Parcours dans le navigateur ; `connexion.ts` ouvre une session avec le compte d'essai ; `base.ts` règle le poste et fait échouer un test à la moindre erreur JavaScript |
| `resultats/` | Traces des échecs : `npx playwright show-trace resultats/…/trace.zip` |

## Types de l'API

Aucun type de l'API ne s'écrit à la main : `Reponse<"/api/bon", "post">`, `Corps<"/api/reception">`, `Fiche<"article">`, `Saisie<"article">` viennent de
`openapi.json`, par `src/api/genere.ts` (refait par `npm run types`, non suivi par git).

Une réponse « unknown » n'est pas encore décrite. Quand un écran en a besoin : écrire sa forme dans `src/formes.rs` (côté Rust), l'annoncer dans le
`#[utoipa::path]` de la route, `npm run openapi`. Les tests de `tests/` vérifient ensuite que le serveur rend bien cela.

## Écrire un parcours

- La page est déjà connectée avec le compte d'essai. Un parcours qui ferme une session prend son propre compte (voir `parcours/session.spec.ts`).
- Il décrit ce que fait l'utilisateur et ce qu'il constate : il doit réussir à l'identique quand l'écran passe en Vue.
- S'il touche au stock, il crée son article (voir `parcours/sortie.spec.ts`) : les cas d'usage de `tests/` ne bougent pas.
- Une règle se teste par l'API, dans `tests/cas/` ; un parcours vérifie que l'écran la respecte.
