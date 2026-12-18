import type { Page } from "@playwright/test";
import { expect, test } from "./base";

/** Adresse en clair (« :le=mois »). */
const adresse = (page: Page) => decodeURIComponent(page.url().replaceAll("+", " "));

test("le bouton de période filtre la liste, suit ses flèches et accorde la case de la colonne", async ({ page }) => {
  await page.goto("/historique-du-stock");
  const periode = page.locator("#periode-liste"), nom = periode.locator(".pr-nom"), le = page.locator("[data-filtre=le]");
  await expect(nom).toHaveText("Toutes les dates");
  await nom.click();
  await periode.getByRole("button", { name: "Ce mois-ci" }).click();
  await expect.poll(() => adresse(page)).toContain(":le=mois");
  const mois = await nom.textContent();
  await expect(periode.getByRole("button", { name: "Période suivante" })).toBeDisabled();
  await periode.getByRole("button", { name: "Période précédente" }).click();
  await expect(nom).not.toHaveText(mois!);
  await expect(le).toHaveValue(/^\d\d\/\d{4}$/);
  // La case de la colonne règle le même filtre.
  await le.fill("2020");
  await le.press("Enter");
  await expect(nom).toHaveText("2020");
  await expect(page.locator("#compte")).toHaveText("0 fiche");
});

test("un jour puis un second, au calendrier : toute la période", async ({ page }) => {
  await page.goto("/historique-du-stock");
  const periode = page.locator("#periode-liste");
  await periode.locator(".pr-nom").click();
  await periode.getByRole("button", { name: "Mois précédent" }).click();
  await periode.locator("[data-jour$='-12']:not(.autre)").click();
  await periode.locator("[data-jour$='-03']:not(.autre)").click();
  await expect(periode.locator(".pr-boite")).toBeHidden();
  await expect(periode.locator(".pr-nom")).toHaveText(/^3 – 12 /);
});

test("péremptions et livraisons se filtrent vers l'avenir", async ({ page }) => {
  await page.goto("/#stock");
  const periode = page.locator("#periode-liste"), nom = periode.locator(".pr-nom");
  await nom.click();
  await periode.getByRole("button", { name: "Périmés", exact: true }).click();
  await expect(page.getByRole("link", { name: "Retirer les périmés" })).toBeVisible();
  await page.goto("/#commande");
  await nom.click();
  await periode.getByRole("button", { name: "Livraison prévue" }).click();
  await periode.getByRole("button", { name: "7 prochains jours" }).click();
  await expect(nom).toHaveText("Livraison prévue : 7 prochains jours");
});

test("registre, cessions, produits en sus, FICHCOMP et historique d'une fiche ont le même bouton", async ({ page }) => {
  for (const [page_, id] of [["registre", "reg"], ["cessions", "ces"], ["en_sus", "es"], ["fichcomp", "fc"]] as const) {
    await page.goto(`/#${page_}`);
    const periode = page.locator(`#${id}-periode`);
    await periode.locator(".pr-nom").click();
    await periode.getByRole("button", { name: "Cette année" }).click();
    await expect(periode.locator(".pr-nom")).toHaveText(/^\d{4}$/);
    await expect.poll(() => adresse(page)).toContain("periode=annee");
    await expect(page.locator("#page .message.erreur")).toHaveCount(0);
  }
  await page.goto("/articles");
  await page.locator("#liste tbody tr").first().click();
  await expect(page.locator("#lie-historique .periode")).toBeAttached();
});
