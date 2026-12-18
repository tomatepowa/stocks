// Le menu s'ouvre au survol, après le délai choisi par la personne dans « Mes préférences ».
import type { Page } from "@playwright/test";
import { expect, test } from "./base";

const espace = (page: Page, i: number) => page.locator("#espaces button.pas").nth(i);

test("le menu s'ouvre au survol, pas en le traversant ; le clic qui suit ne le referme pas", async ({ page }) => {
  await page.goto("/");
  const panneau = page.locator("#panneau-menu");
  await espace(page, 0).hover();
  await page.mouse.move(640, 400);
  await page.waitForTimeout(500);
  await expect(panneau).toBeHidden();

  await espace(page, 0).hover();
  await expect(panneau).toBeVisible();
  await espace(page, 0).click();
  await expect(panneau).toBeVisible();
  await espace(page, 1).hover();
  await expect(espace(page, 1)).toHaveClass(/ouvert/);

  await page.waitForTimeout(700);
  await espace(page, 1).click();
  await expect(panneau).toBeHidden();
});

test("le délai du survol se règle par personne", async ({ page }, infos) => {
  await page.goto("/");
  await page.locator("#moi summary").click();
  await page.getByRole("button", { name: "Mes préférences" }).click();
  const curseur = page.getByRole("slider");
  await expect(curseur).toHaveAttribute("aria-valuetext", "Moyen");
  await curseur.press("ArrowRight");
  await expect(curseur).toHaveAttribute("aria-valuetext", "Long");
  await page.screenshot({ path: infos.outputPath("preferences.png") });
  await page.getByRole("button", { name: "Fermer" }).click();

  await page.reload();
  await espace(page, 0).hover();
  await expect(espace(page, 0)).toHaveCSS("animation-duration", "0.6s");
  await expect(page.locator("#panneau-menu")).toBeVisible();
  // Une autre personne sur ce poste garde le délai moyen.
  expect(await page.evaluate("moi = { ...moi, id: -1 }, delaiMenu().code")).toBe("moyen");
});
