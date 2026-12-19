// Le bloc commande seul, prix compris : compte « prx06 » de la base d'essai (cas PRX06), profil Bloc opératoire sur l'arsenal des Pins.
// Le parcours crée ses articles, pour ne rien changer à ceux du cas.
import type { APIRequestContext, Page } from "@playwright/test";
import { ADRESSE, SESSION, envoyer, expect, test, type Socle } from "./base";

test.use({ storageState: { cookies: [], origins: [] } });

async function entrer(page: Page) {
  await page.addInitScript(() => localStorage.setItem("stocks.metier", JSON.stringify("bloc")));
  await page.goto("/");
  await page.getByLabel("Identifiant").fill("prx06");
  await page.getByLabel("Mot de passe").fill("une boite de gants bleus");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.locator("#lieu option:checked")).toContainText("Arsenal");
}

/** Un dispositif à 10 € chez un fournisseur à lui ; rend leurs noms. */
async function preparer(admin: APIRequestContext, S: Socle) {
  const nom = `Parcours bloc ${Date.now()}`;
  const gants = (await (await admin.get("/api/e/article?nature=dm&limit=1")).json()) as { famille_id: number }[];
  const four = await envoyer<{ id: number }>(admin, "/e/fournisseur", { raison_sociale: `${nom} Test`, type: "fournisseur", delai_livraison: 3 });
  const article = await envoyer<{ id: number }>(admin, "/e/article", { referentiel_id: S.ref["DM-MCO"]!.id, nature: "dm", famille_id: gants[0]!.famille_id, designation: nom, unite_stock: "unité" });
  await envoyer(admin, "/e/article_fournisseur", { article_id: article.id, fournisseur_id: four.id, rang: 1, prix_unitaire_ht: 10, taux_tva: 20 });
  return { nom, article: article.id, four: four.id };
}

test("commande livrée à la pharmacie, prix changé aussi dans le tarif de l'établissement", async ({ page, admin, S }) => {
  const { nom, article } = await preparer(admin, S);
  await entrer(page);
  await page.goto(`/#achats?q=${encodeURIComponent(nom)}`);
  await expect(page.locator("#ac-livraison option:checked")).toContainText("Sur place");
  await page.locator("#ac-livraison").selectOption({ index: 1 });
  const ligne = page.locator(".ac-lignes tbody tr").filter({ hasText: nom });
  await ligne.locator(".ac-qte").fill("4");
  await ligne.locator(".ac-prix").fill("15");
  await ligne.locator(".ac-prix").press("Tab");
  await ligne.locator(".ac-au-tarif").check();

  // Un gros écart se confirme, par le bloc lui-même.
  await page.locator("#ac-panier [data-creer=oui]").click();
  const fenetre = page.locator("dialog[open]").last();
  await expect(fenetre).toContainText("15,00");
  await fenetre.getByRole("button", { name: "Commander", exact: true }).click();
  await expect(page.locator(".cd-tete")).toContainText("pour Arsenal");

  const prix = (await (await admin.get(`/api/e/article_fournisseur?article_id=${article}`)).json()) as { etablissement_id: number | null; prix_unitaire_ht: string }[];
  expect(prix.map((p) => [p.etablissement_id !== null, Number(p.prix_unitaire_ht)]).sort()).toEqual([[false, 10], [true, 15]]);

  const [commande] = (await (await admin.get(`/api/e/commande_ligne?article_id=${article}`)).json()) as { commande_id: number }[];
  await page.goto(`/#bon_commande/${commande!.commande_id}`);
  await expect(page.locator(".bon-destination")).toContainText("Arsenal");
});

test("prix modifiés : ce mois-ci, gros écarts, et la commande d'un clic", async ({ page }) => {
  await entrer(page);
  await page.goto("/#prix_modifie");
  const lignes = page.locator("#page table tbody tr");
  await expect(lignes.filter({ hasText: "PRX06 Champ" })).toHaveCount(1);
  await page.getByRole("button", { name: "Gros écarts" }).click();
  await expect(lignes.filter({ hasText: "PRX06 Champ" })).toHaveCount(0);
  await lignes.filter({ hasText: "PRX06 Trocart" }).first().click();
  await expect(page).toHaveURL(/commandes\/CDE/);
});

test("la pharmacie reçoit la commande du bloc, et la transfère d'un clic", async ({ browser, admin, S }) => {
  const { article, four } = await preparer(admin, S);
  const etablissement = ((await (await admin.get(`/api/e/magasin/${S.mag["PIN:ARSENAL"]!.id}`)).json()) as { etablissement_id: number }).etablissement_id;
  const [commande] = await envoyer<{ code: string }[]>(admin, "/commandes", {
    magasin_id: S.mag["PIN:ARSENAL"]!.id, etablissement_id: etablissement, livraison_id: S.mag["PIN:RES"]!.id, valider: true,
    lignes: [{ article_id: article, fournisseur_id: four, nombre: 4 }] });
  // Compte d'essai, au poste de la réserve.
  const page = await browser.newPage({ storageState: SESSION, baseURL: ADRESSE });
  await page.addInitScript((lieu) => localStorage.setItem("stocks.lieu", JSON.stringify(lieu)), S.mag["PIN:RES"]!.id);
  await page.goto(`/#receptionner/${commande!.code}`);
  const ligne = page.locator(".rc-lignes tbody tr").filter({ has: page.locator("[name=quantite]") }).first();
  await expect(ligne.locator(".rc-magasin .combo-texte")).not.toHaveValue(/Arsenal/);
  await ligne.getByRole("button", { name: "✓ Tout reçu" }).click();
  for (const [champ, valeur] of [["lot", "PARCOURS"], ["peremption", "2029-06-30"]] as const) {
    const el = ligne.locator(`[name=${champ}]`);
    if (await el.isVisible()) await el.fill(valeur);
  }
  await page.locator("#rc-enregistrer").click();
  await page.getByRole("button", { name: "Réceptionner", exact: true }).click();
  await page.locator("#rc-resultat").getByRole("link", { name: /Transférer à Arsenal/ }).click();
  await expect(page.locator("h1")).toContainText("Transfert");
  await expect(page.locator("[name=magasin_destination_id]")).toHaveValue(String(S.mag["PIN:ARSENAL"]!.id));
  await expect(page.locator("#page")).toContainText(commande!.code);
  await expect(page.locator("#page")).toContainText("PARCOURS"); // le lot reçu, déjà pris
  await page.close();
});
