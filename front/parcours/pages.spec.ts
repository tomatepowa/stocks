// Chaque page s'ouvre, sans erreur et sans défilement horizontal sur le plus petit écran.
import { expect, test } from "./base";

const PAGES: [adresse: string, titre: RegExp][] = [
  ["/", /À faire/],
  ["/articles", /Articles/],
  ["/stock", /Stock/i],
  ["/commandes", /Commandes/],
  ["/achats", /Réapprovisionn/],
  ["/ruptures", /Articles en rupture/],
  ["/tarifs", /Tarifs/],
  ["/receptionner", /Réception/],
  ["/vue-stock", /stock/i],
  ["/preparer?type=sortie", /Sortie vers un service/],
  ["/preparer?type=transfert", /Transfert entre magasins/],
  ["/preparer?type=retour_service", /Retour/],
  ["/preparer?type=inventaire", /Inventaire/],
  ["/registre", /Registre/],
  ["/rappel", /Rappel/],
  ["/cessions", /Cessions/],
  ["/en-sus", /sus/],
  ["/plan", /./],
  ["/parametres", /Paramètres/],
];

for (const [adresse, titre] of PAGES) {
  test(`la page ${adresse} s'ouvre`, async ({ page }) => {
    await page.goto(adresse);
    await expect(page.locator("#page h1").first()).toHaveText(titre);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("#page .message.erreur")).toHaveCount(0);
    // Les polices de GitHub (Linux) n'ont pas la largeur de celles des postes : se juge sur un poste.
    if (process.env.CI) return;
    const depasse = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(depasse, "défilement horizontal (px)").toBeLessThanOrEqual(0);
  });
}

test("la barre du haut tient à toutes les largeurs, quel que soit le métier", async ({ page, request }) => {
  test.skip(!!process.env.CI, "polices de GitHub plus larges que celles des postes");
  const { metiers } = (await (await request.get("/api/schema")).json()) as { metiers: { code: string }[] };
  for (const { code } of metiers) {
    await page.goto("/");
    await page.locator("#metier").waitFor();
    await page.evaluate((m) => localStorage.setItem("stocks.metier", JSON.stringify(m)), code);
    await page.reload();
    await expect(page.locator("#metier")).toHaveValue(code);
    await page.locator("#moi .moi-nom").evaluate((e) => { e.textContent = "Marie-Christine DE LA ROCHEFOUCAULD"; });
    for (const width of [1280, 1366, 1400, 1536, 1800, 1920, 2300]) {
      await page.setViewportSize({ width, height: 577 });
      const depasse = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect.soft(depasse, `métier ${code}, largeur ${width} (px)`).toBeLessThanOrEqual(0);
    }
  }
});

for (const height of [577, 945]) {
  test(`l'onglet du circuit se lit en entier au-dessus d'une fiche (hauteur ${height})`, async ({ page, request }) => {
    const [commande] = (await (await request.get("/api/e/commande?limit=1")).json()) as { code: string }[];
    await page.setViewportSize({ width: 1366, height });
    await page.goto(`/commandes/${commande!.code}`);
    await expect(page.locator("#page > .tete")).toBeVisible();
    const marge = await page.evaluate(() => {
      const cadre = document.querySelector("#page")!, onglet = getComputedStyle(cadre, "::before"), px = parseFloat;
      const bas = cadre.getBoundingClientRect().top + px(getComputedStyle(cadre).borderTopWidth) + px(onglet.height)
        + (onglet.boxSizing === "border-box" ? 0 : px(onglet.paddingTop) + px(onglet.paddingBottom));
      return document.querySelector("#page > .tete")!.getBoundingClientRect().top - bas;
    });
    expect(marge, "place entre l'onglet et l'en-tête (px)").toBeGreaterThanOrEqual(0);
  });
}

test("la page technique des écrans Vue lit l'API", async ({ page }) => {
  await page.goto("/ecrans/");
  await expect(page.getByRole("status")).toContainText("Serveur connecté");
});
