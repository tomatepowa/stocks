import { defineConfig } from "@playwright/test";

// Parcours dans un vrai navigateur, sur la base d'essai (tests/base.py). En local : le Chrome du poste, sans rien télécharger ;
// sur GitHub : le Chromium de Playwright. Serveur visé : STOCKS_API, comme pour les tests Python.
const CI = !!process.env.CI;

export default defineConfig({
  testDir: "parcours",
  outputDir: "resultats",
  forbidOnly: CI,
  reporter: "list",
  timeout: 30_000,
  workers: 2,
  use: {
    baseURL: process.env.STOCKS_API ?? "http://127.0.0.1:8090",
    ...(CI ? {} : { channel: "chrome" }),
    locale: "fr-FR",
    timezoneId: "Europe/Paris",
    viewport: { width: 1280, height: 577 }, // le plus petit écran admis
    trace: "retain-on-failure",
  },
});
