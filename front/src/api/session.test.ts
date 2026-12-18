import { afterEach, expect, test, vi } from "vitest";
import { appeler } from "./client";
import { identifier, moi, peut } from "./session";

const json = (corps: unknown, statut = 200) => new Response(JSON.stringify(corps), { status: statut });
const personne = { id: 7, identifiant: "essai", nom: "Essai", prenom: null, mot_de_passe_provisoire: false, inactivite_min: 30, droits: ["StockLire"] };

afterEach(() => vi.unstubAllGlobals());

test("un droit se lit dans « qui suis-je », et chaque demande dit pour qui la page est ouverte", async () => {
  const faux = vi.fn<typeof fetch>().mockImplementation(async () => json(personne));
  vi.stubGlobal("fetch", faux);
  expect(peut("StockLire"), "avant la connexion : rien").toBe(false);
  await identifier();
  expect(moi.value?.identifiant).toBe("essai");
  expect(peut("StockLire")).toBe(true);
  expect(peut("ComptesGerer")).toBe(false);
  // @ts-expect-error un nom de droit que le serveur ne connaît pas
  expect(peut("Tout")).toBe(false);
  await appeler("/api/schema");
  expect(faux.mock.calls[1]![1]!.headers).toMatchObject({ "X-Compte": "7" });
});

test("sans session, plus aucun droit", async () => {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockImplementation(async () => json({ erreur: "Connectez-vous" }, 401)));
  await expect(identifier()).rejects.toMatchObject({ statut: 401 });
  expect(moi.value).toBeNull();
  expect(peut("StockLire")).toBe(false);
});
