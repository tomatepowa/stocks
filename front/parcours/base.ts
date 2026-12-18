// Ce que partagent les parcours : la base d'essai, le lieu de travail du poste, et une page qui fait échouer le test à la
// moindre erreur JavaScript.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test as origine, type APIRequestContext } from "@playwright/test";

type Cles = Record<string, { id: number }>;
/** Repères de la base d'essai, notés par tests/base.py : S.mag["PIN:RES"], S.uf["PIN:MED"]… */
export interface Socle { mag: Cles; uf: Cles; four: Cles; ref: Cles; fam: Cles }

/** Serveur visé. */
export const ADRESSE = process.env.STOCKS_API ?? "http://127.0.0.1:8090";
/** Session du compte d'essai, ouverte une fois pour tous les parcours (connexion.ts). */
export const SESSION = fileURLToPath(new URL("../../tests/.etat/session.json", import.meta.url));

interface Compte { identifiant: string; mot_de_passe: string }
function base(): { S: Socle; compte: Compte } {
  const fichier = new URL("../../tests/.etat/base.json", import.meta.url);
  try {
    return JSON.parse(readFileSync(fichier, "utf-8")) as { S: Socle; compte: Compte };
  } catch (cause) {
    throw new Error("Base d'essai absente : lancer d'abord « python -I -X utf8 tests/base.py »", { cause });
  }
}

/** Compte d'essai, créé avec la base d'essai (tests/api.py). */
export const compteEssai = (): Compte => base().compte;

export const test = origine.extend<{ S: Socle; admin: APIRequestContext }>({
  S: async ({}, fournir) => { await fournir(base().S); },
  // Le compte d'essai, quelle que soit la personne connectée dans la page.
  admin: async ({ playwright }, fournir) => {
    const r = await playwright.request.newContext({ baseURL: ADRESSE, storageState: SESSION });
    await fournir(r);
    await r.dispose();
  },
  page: async ({ page, S }, fournir) => {
    const erreurs: string[] = [];
    page.on("pageerror", (e) => erreurs.push(e.message));
    // Poste réglé sur la réserve de la Clinique des Pins, tous métiers.
    await page.addInitScript((lieu) => localStorage.setItem("stocks.lieu", JSON.stringify(lieu)), S.mag["PIN:RES"]!.id);
    await fournir(page);
    if (erreurs.length) throw new Error(`Erreurs JavaScript dans la page :\n${erreurs.join("\n")}`);
  },
});
export { expect } from "@playwright/test";

/** Envoi à l'API, pour préparer un parcours ; échoue avec le message du serveur. */
export async function envoyer<T>(request: APIRequestContext, chemin: string, data: object): Promise<T> {
  const r = await request.post(`/api${chemin}`, { data });
  if (!r.ok()) throw new Error(`${chemin} : ${await r.text()}`);
  return (await r.json()) as T;
}
