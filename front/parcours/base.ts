// Ce que partagent les parcours : la base d'essai, le lieu de travail du poste, et une page qui fait échouer le test à la
// moindre erreur JavaScript.
import { readFileSync } from "node:fs";
import { test as origine, type APIRequestContext } from "@playwright/test";

type Cles = Record<string, { id: number }>;
/** Repères de la base d'essai, notés par tests/base.py : S.mag["PIN:RES"], S.uf["PIN:MED"]… */
export interface Socle { mag: Cles; uf: Cles; four: Cles; ref: Cles; fam: Cles }

export function socle(): Socle {
  const fichier = new URL("../../tests/.etat/base.json", import.meta.url);
  try {
    return (JSON.parse(readFileSync(fichier, "utf-8")) as { S: Socle }).S;
  } catch (cause) {
    throw new Error("Base d'essai absente : lancer d'abord « python -I -X utf8 tests/base.py »", { cause });
  }
}

export const test = origine.extend<{ S: Socle }>({
  S: async ({}, fournir) => { await fournir(socle()); },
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
