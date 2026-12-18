import { expect, test } from "./base";

// <body> porte data-circuit (couleur du circuit) : pris pour un onglet, il relançait la liste à chaque clic, deux fois plus
// chaque fois, jusqu'à figer la page.
for (const adresse of ["/achat-depot-et-convenu", "/commandes", "/historique-du-stock"]) {
  test(`${adresse} : cliquer dans la page ne relance pas la liste`, async ({ page }) => {
    await page.goto(adresse);
    await page.waitForLoadState("networkidle");
    let demandes = 0;
    page.on("request", (r) => { if (r.url().includes("/api/e/")) demandes++; });
    for (let i = 0; i < 4; i++) await page.locator(".tf-nom h1").click();
    await page.waitForTimeout(1000);
    expect(demandes).toBe(0);
  });
}
