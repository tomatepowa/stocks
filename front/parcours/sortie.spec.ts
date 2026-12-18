// Sortie vers un service, du choix du service au stock : le premier écran prévu en Vue. Ces parcours doivent réussir à
// l'identique avant et après sa conversion. Chacun crée son article : il ne touche au stock d'aucun cas d'usage.
import type { APIRequestContext, Page } from "@playwright/test";
import { envoyer, expect, test, type Socle } from "./base";

async function articleEnStock(request: APIRequestContext, S: Socle, nom: string) {
  const designation = `PARCOURS ${nom} ${Date.now()}`;
  const article = await envoyer<{ id: number }>(request, "/e/article", {
    referentiel_id: S.ref["MED-GRP"]!.id, nature: "medicament", famille_id: S.fam["medicament:SOLUTES"]!.id,
    designation, unite_stock: "comprimé",
  });
  const lot = (n: string, quantite: number, peremption: string) =>
    ({ article_id: article.id, quantite, prix_unitaire: 0.5, lot: `PARCOURS-${n}`, peremption });
  await envoyer(request, "/reception", {
    magasin_destination_id: S.mag["PIN:RES"]!.id, fournisseur_id: S.four.grossiste!.id, document: "PARCOURS BL",
    lignes: [lot("LONG", 20, "2030-12-31"), lot("COURT", 10, "2029-06-30")],
  });
  return { id: article.id, designation };
}

async function stock(request: APIRequestContext, article: number) {
  const lignes = (await (await request.get(`/api/e/stock?article_id=${article}`)).json()) as { lot: string; quantite: string }[];
  return Object.fromEntries(lignes.map((l) => [l.lot, Number(l.quantite)]));
}

async function choisir(page: Page, champ: ReturnType<Page["locator"]>, texte: string) {
  await champ.locator(".combo-texte").fill(texte);
  await champ.locator(".combo-option").filter({ hasText: texte }).first().click();
}

async function remplir(page: Page, designation: string, quantite: string) {
  await page.goto("/preparer?type=sortie");
  await choisir(page, page.locator('#pb-form .combo[data-col="uf_id"]'), "Hospitalisation médecine");
  await choisir(page, page.locator("#pb-form tbody tr .combo").first(), designation);
  // Le stock de l'article arrive après son choix, et remet la ligne à vide : la quantité se tape ensuite.
  await expect(page.locator("#pb-form tbody tr").first()).toContainText("30 comprimé");
  await page.locator(".pb-qte").first().fill(quantite);
}

test("une sortie prend d'abord le lot qui périme le premier, après relecture", async ({ page, request, S }) => {
  const a = await articleEnStock(request, S, "SORTIE");
  await remplir(page, a.designation, "12");
  await page.getByRole("button", { name: "Délivrer" }).click();

  const relecture = page.locator("dialog.recap");
  await expect(relecture).toContainText("PARCOURS-COURT");
  await expect(relecture).toContainText("PARCOURS-LONG");
  expect(await stock(request, a.id), "rien ne sort avant la relecture").toEqual({ "PARCOURS-COURT": 10, "PARCOURS-LONG": 20 });

  await relecture.locator("button.principal").click();
  await expect(page.locator("#pb-resultat")).toContainText(/Bon SOR\d+ enregistré/);
  expect(await stock(request, a.id)).toEqual({ "PARCOURS-LONG": 18 });
});

test("une sortie au-delà du stock est refusée et n'enregistre rien", async ({ page, request, S }) => {
  const a = await articleEnStock(request, S, "REFUS");
  await remplir(page, a.designation, "31");
  await page.getByRole("button", { name: "Délivrer" }).click();
  await expect(page.locator("#pb-message")).toContainText("quantité non couverte par le stock");
  await expect(page.locator("dialog.recap")).toHaveCount(0);
  expect(await stock(request, a.id)).toEqual({ "PARCOURS-COURT": 10, "PARCOURS-LONG": 20 });
});
