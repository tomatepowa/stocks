import { afterEach, expect, test, vi } from "vitest";
import { appeler, ecrire, ErreurApi, lister } from "./client";

const repondre = (...reponses: Response[]) => {
  const faux = vi.fn<typeof fetch>();
  for (const r of reponses) faux.mockResolvedValueOnce(r);
  vi.stubGlobal("fetch", faux);
  return faux;
};
const json = (corps: unknown, statut = 200, entetes = {}) => new Response(JSON.stringify(corps), { status: statut, headers: entetes });

afterEach(() => vi.unstubAllGlobals());

test("un refus porte le message du serveur et son statut", async () => {
  repondre(json({ erreur: "Stock insuffisant" }, 400));
  const e = await appeler("/api/bon", "POST", {}).catch((x: unknown) => x);
  expect(e).toBeInstanceOf(ErreurApi);
  expect(e).toMatchObject({ message: "Stock insuffisant", statut: 400 });
});

test("une erreur sans JSON reste lisible", async () => {
  repondre(new Response("panne", { status: 502 }));
  await expect(appeler("/api/schema")).rejects.toThrow("Erreur 502");
});

test("une suppression sans contenu rend null", async () => {
  repondre(new Response(null, { status: 204 }));
  expect(await appeler("/api/e/article/1", "DELETE")).toBeNull();
});

test("une liste rend son total, pas le nombre de lignes de la page", async () => {
  repondre(json([{ id: 1 }], 200, { "x-total": "250" }));
  expect(await lister("/api/e/article?limit=1")).toEqual({ lignes: [{ id: 1 }], total: 250 });
});

test("une écriture à confirmer repart avec _confirme, si l'on confirme", async () => {
  const faux = repondre(json({ erreur: "À confirmer : prix inhabituel" }, 400), json({ id: 7 }));
  const question = vi.fn(async () => true);
  expect(await ecrire("/api/e/reference", "POST", { prix: 9 }, question)).toEqual({ id: 7 });
  expect(question).toHaveBeenCalledWith("prix inhabituel");
  expect(JSON.parse(String(faux.mock.calls[1]?.[1]?.body))).toEqual({ prix: 9, _confirme: true });
});

test("une écriture à confirmer ne repart pas si l'on renonce", async () => {
  const faux = repondre(json({ erreur: "À confirmer : prix inhabituel" }, 400));
  expect(await ecrire("/api/e/reference", "POST", {}, async () => false)).toBeNull();
  expect(faux).toHaveBeenCalledTimes(1);
});

test("un vrai refus ne pose pas de question", async () => {
  repondre(json({ erreur: "Stock insuffisant" }, 400));
  const question = vi.fn(async () => true);
  await expect(ecrire("/api/bon", "POST", {}, question)).rejects.toThrow("Stock insuffisant");
  expect(question).not.toHaveBeenCalled();
});
