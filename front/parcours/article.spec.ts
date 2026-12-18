import { expect, test } from "./base";

test("un article se trouve sans accents et s'ouvre à une adresse lisible", async ({ page }) => {
  await page.goto("/articles");
  await page.locator("#recherche").fill("parace");
  const ligne = page.locator("#liste").getByText(/Paracétamol/).first();
  await expect(ligne).toBeVisible();
  await ligne.click();
  await expect(page).toHaveURL(/\/articles\/MED\d+/);
  await expect(page.locator("#page h1").first()).toContainText(/Paracétamol/);
});
