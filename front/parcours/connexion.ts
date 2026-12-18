// Avant les parcours : une seule connexion avec le compte d'essai, dont la session sert ensuite à toutes les pages.
import { request } from "@playwright/test";
import { ADRESSE, compteEssai, SESSION } from "./base";

export default async function connecter() {
  const ici = await request.newContext({ baseURL: ADRESSE });
  const r = await ici.post("/api/session", { data: compteEssai() });
  if (!r.ok()) throw new Error(`Connexion du compte d'essai : ${await r.text()}`);
  await ici.storageState({ path: SESSION });
  await ici.dispose();
}
