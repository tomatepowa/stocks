// Formes de l'API, tirées de la description du serveur : `npm run generer` écrit `genere.ts` d'après `openapi.json` (non suivi par
// git, refait par `npm run types`). Rien ne s'écrit à la main ici : une forme qui manque se décrit en Rust (voir front/README.md).
import type { components, paths } from "./genere";

type Json<R> = R extends { content: { "application/json": infer T } } ? T : never;
type Operation<C extends keyof paths, M extends "get" | "post" | "put" | "delete"> = NonNullable<paths[C][M]>;

/** Ce que rend une route : `Reponse<"/api/commandes/{id}">`, `Reponse<"/api/bon", "post">`. */
export type Reponse<C extends keyof paths, M extends "get" | "post" | "put" | "delete" = "get"> =
  Operation<C, M> extends { responses: infer R } ? { [S in keyof R]: S extends 200 | 201 ? Json<R[S]> : never }[keyof R] : never;

/** Ce qu'une route reçoit : `Corps<"/api/reception", "post">`. */
export type Corps<C extends keyof paths, M extends "post" | "put" = "post"> =
  Operation<C, M> extends { requestBody: infer R } ? Json<R> : never;

type Composants = components["schemas"];
/** Nom d'un droit, tel que le serveur le connaît. */
export type Droit = Composants["Droit"];
export type NomFichier = keyof Composants["Fichiers"];
/** Fiche rendue par `/api/e/{entite}` : `Fiche<"article">`. */
export type Fiche<N extends NomFichier> = Composants["Fichiers"][N];
/** Champs à lui envoyer : `Saisie<"article">`. */
export type Saisie<N extends keyof Composants["Saisies"]> = Composants["Saisies"][N];
