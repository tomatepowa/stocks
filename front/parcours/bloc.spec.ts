// Le bloc reçoit un colis à l'arsenal : compte « rec12 » de la base d'essai (cas REC12), profil sans les prix ni les commandes, sur ce seul lieu.
import type { Page } from "@playwright/test";
import { expect, test } from "./base";

test.use({ storageState: { cookies: [], origins: [] } });

async function entrer(page: Page) {
  await page.addInitScript(() => localStorage.setItem("stocks.metier", JSON.stringify("bloc")));
  await page.goto("/");
  await page.getByLabel("Identifiant").fill("rec12");
  await page.getByLabel("Mot de passe").fill("une boite de gants bleus");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.locator("#lieu option:checked")).toContainText("Arsenal");
}

/** Article choisi dans la dernière ligne du colis ; rend cette ligne, une fois prête. */
async function choisir(page: Page, nom: string) {
  const ligne = page.locator(".rc-lignes tbody tr").last();
  await ligne.locator(".rc-article .combo-texte").fill(nom);
  await ligne.locator(".rc-article .combo-option").filter({ hasText: nom }).first().click();
  await expect(ligne.locator(".rc-magasin .combo-texte")).toHaveValue(/Arsenal/);
  return ligne;
}

async function fournisseur(page: Page) {
  const combo = page.locator(".rc-tete .combo[data-col=fournisseur_id]");
  await combo.locator(".combo-texte").fill("biotronik");
  await combo.locator(".combo-option").filter({ hasText: /biotronik/i }).first().click();
}

test("réception d'un achat à l'arsenal, sans prix à l'écran", async ({ page }) => {
  await entrer(page);
  await page.getByRole("link", { name: "Réceptionner un colis" }).first().click();
  await expect(page.locator("h1")).toHaveText("Réception d'un achat");
  await fournisseur(page);
  const ligne = await choisir(page, "REC12 Champ");
  await ligne.locator("[name=quantite]").fill("2");
  await expect(ligne.locator("[name=prix]")).toBeHidden();
  await page.locator("#rc-enregistrer").click();
  await page.getByRole("button", { name: "Réceptionner", exact: true }).click();
  const fait = page.locator("#rc-resultat");
  await expect(fait).toContainText("enregistrée");
  await expect(fait).toContainText("Arsenal");
});

test("dépôt proposé d'office sous la convention de l'arsenal, et sous celle de la pharmacie", async ({ page }) => {
  await entrer(page);
  for (const nom of ["REC12 Vis", "REC12 Plaque"]) {
    await page.goto("/#receptionner");
    await page.reload();
    await fournisseur(page);
    await choisir(page, nom);
    await expect(page.locator("#rc-convention")).toContainText("Reçu en dépôt d'office");
    await expect(page.locator("h1")).toHaveText("Réception d'un dépôt");
  }
});

test("retour au fournisseur depuis l'arsenal", async ({ page }) => {
  await entrer(page);
  await page.getByRole("link", { name: "Retour au fournisseur" }).first().click();
  await expect(page.locator("h1")).toHaveText("Retour au fournisseur");
  await page.locator("#pb-selection").click();
  const volet = page.locator("dialog.sel-fenetre");
  await expect(volet.locator(".sel-doc").first()).toBeVisible();
  await expect(volet.getByRole("button", { name: "Commandes reçues" })).toHaveCount(0);
});
