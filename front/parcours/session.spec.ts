// Connexion, session expirée pendant une saisie (fenêtre par-dessus comprise), changement d'utilisateur, refus faute de droit. Chaque
// parcours a son propre compte : il peut fermer ses sessions sans gêner les autres.
import type { APIRequestContext, Page } from "@playwright/test";
import { envoyer, expect, test } from "./base";

test.use({ storageState: { cookies: [], origins: [] } });

const MOT_DE_PASSE = "une boite de gants bleus";
interface Compte { id: number; identifiant: string; mot_de_passe: string }

/** Compte neuf, avec son mot de passe provisoire ; `droits` null : tous. */
async function compte(admin: APIRequestContext, nom: string, droits: string[] | null): Promise<Compte> {
  const profils = (await (await admin.get("/api/profils")).json()) as { id: number; tous_droits: boolean; libelle: string }[];
  let profil = profils.find((p) => (droits ? p.libelle === `Parcours ${nom}` : p.tous_droits))?.id;
  profil ??= (await envoyer<{ id: number }>(admin, "/profils", { libelle: `Parcours ${nom}`, droits })).id;
  const identifiant = `${nom}-${Date.now()}`;
  const c = await envoyer<Compte>(admin, "/comptes", { identifiant, nom, prenom: "Parcours", profils: [{ profil_id: profil }] });
  return { ...c, identifiant };
}

async function connecter(page: Page, c: Compte, motDePasse: string) {
  await page.getByLabel("Identifiant").fill(c.identifiant);
  await page.getByLabel("Mot de passe").fill(motDePasse);
  await page.getByRole("button", { name: "Se connecter" }).click();
}

/** Son nom dans l'en-tête. */
const nom = (c: Compte) => `Parcours ${c.identifiant.split("-")[0]}`;

/** Première connexion : le mot de passe provisoire se remplace aussitôt. */
async function entrer(page: Page, c: Compte) {
  await connecter(page, c, c.mot_de_passe);
  const choix = page.locator("dialog.session");
  await choix.getByLabel("Mot de passe provisoire").fill(c.mot_de_passe);
  await choix.getByLabel("Nouveau mot de passe").fill(MOT_DE_PASSE);
  await choix.getByLabel("Le même, encore une fois").fill(MOT_DE_PASSE);
  await choix.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.locator("#moi")).toContainText(nom(c));
}

/** Ferme les sessions du compte comme le ferait leur expiration : la page ne l'apprend qu'à sa demande suivante. */
async function expirer(admin: APIRequestContext, c: Compte) {
  const { mot_de_passe } = await envoyer<{ mot_de_passe: string }>(admin, `/comptes/${c.id}/mot_de_passe`, {});
  return mot_de_passe;
}

async function reconnecter(page: Page, provisoire: string) {
  const d = page.locator("dialog.session").first();
  await expect(d).toBeVisible();
  await expect(d.getByLabel("Identifiant")).toHaveAttribute("readonly");
  await d.getByLabel("Mot de passe").fill(provisoire);
  await d.getByRole("button", { name: "Se reconnecter" }).click();
  const choix = page.locator("dialog.session").last();
  await choix.getByLabel("Mot de passe provisoire").fill(provisoire);
  await choix.getByLabel("Nouveau mot de passe").fill(`${MOT_DE_PASSE} encore`);
  await choix.getByLabel("Le même, encore une fois").fill(`${MOT_DE_PASSE} encore`);
  await choix.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.locator("dialog.session")).toHaveCount(0);
}

test("la page de connexion cache tout, refuse sans rien dire de plus, puis ouvre la page demandée", async ({ page, admin }) => {
  const c = await compte(admin, "entree", null);
  await page.goto("/parametres");
  await expect(page.getByRole("heading", { name: "Stocks pharmacie et économat" })).toBeVisible();
  await expect(page.locator(".barre")).toBeHidden();
  await connecter(page, c, "pas celui-là");
  await expect(page.getByRole("alert")).toHaveText("Identifiant ou mot de passe incorrect");
  await entrer(page, c);
  await expect(page.locator("#page h1").first()).toHaveText(/Paramètres/);
  await expect(page).toHaveURL(/\/parametres$/);
});

test("session expirée pendant une saisie : reconnecté par-dessus, rien n'est perdu et l'enregistrement repart", async ({ page, admin }) => {
  const c = await compte(admin, "saisie", null);
  const raison = `PARCOURS session ${Date.now()}`;
  await page.goto("/fournisseurs/nouveau");
  await entrer(page, c);
  const champ = page.locator('#page [name="raison_sociale"]');
  await champ.fill(raison);
  const provisoire = await expirer(admin, c);
  await page.keyboard.press("Control+s");
  await expect(page.locator("dialog.session")).toContainText("Votre saisie est conservée");
  await reconnecter(page, provisoire);
  await expect(page).toHaveURL(/\/fournisseurs\/FRN/);
  const crees = (await (await admin.get(`/api/e/fournisseur?q=${encodeURIComponent(raison)}`)).json()) as unknown[];
  expect(crees, "enregistré une fois, et une seule").toHaveLength(1);
});

test("session expirée dans une fenêtre ouverte par-dessus : la reconnexion couvre tout, les deux saisies restent", async ({ page, admin }) => {
  const c = await compte(admin, "fenetre", null);
  await page.goto("/fournisseurs/nouveau");
  await entrer(page, c);
  await page.locator('#page [name="raison_sociale"]').fill("PARCOURS dessous");
  await page.evaluate("ouvrirTunnel('#famille/nouveau')");
  const cadre = page.frameLocator("iframe").last();
  await cadre.locator('#page [name="libelle"]').fill("PARCOURS dessus");
  const provisoire = await expirer(admin, c);
  await cadre.locator('#page [name="libelle"]').press("Control+s");
  await reconnecter(page, provisoire);
  await expect(page.locator('#page [name="raison_sociale"]')).toHaveValue("PARCOURS dessous");
});

test("changer d'utilisateur : la personne suivante ne retrouve ni page, ni saisie, ni fiches récentes", async ({ page, admin }) => {
  const [a, b] = [await compte(admin, "premiere", null), await compte(admin, "suivante", null)];
  await page.goto("/articles");
  await entrer(page, a);
  await page.goto("/fournisseurs/nouveau");
  await page.locator('#page [name="raison_sociale"]').fill("PARCOURS secret");
  await page.locator(".moi-changer").click();
  await page.getByRole("button", { name: "Quitter", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("Identifiant")).toHaveValue("");
  await entrer(page, b);
  await expect(page.locator("#page h1").first()).toHaveText(/À faire/);
  expect(await page.evaluate(() => localStorage.getItem("stocks.recents"))).toBe("[]");
  await page.goBack();
  await expect(page.locator("#moi")).toContainText(nom(b));
  await expect(page.locator("body")).not.toContainText("PARCOURS secret");
});

test("une autre personne se connecte dans un autre onglet : le premier se masque", async ({ page, context, admin }) => {
  const [a, b] = [await compte(admin, "onglet", null), await compte(admin, "voisin", null)];
  await page.goto("/articles");
  await entrer(page, a);
  const autre = await context.newPage();
  await autre.goto("/");
  await autre.locator(".moi-changer").click();
  await expect(page.locator("dialog.session")).toBeVisible();
  await entrer(autre, b);
  await page.getByRole("button", { name: "Changer d'utilisateur" }).last().click();
  await expect(page.locator("#moi")).toContainText(nom(b));
});

test("sans activité, le poste se verrouille et masque ce qui est affiché", async ({ page, admin }) => {
  const c = await compte(admin, "absente", null);
  await page.goto("/articles");
  await entrer(page, c);
  await page.evaluate("derniereActivite = Date.now() - 31 * 60000; prefs.ecrire('activite', derniereActivite)");
  await expect(page.locator("dialog.session")).toContainText("Poste verrouillé après 30 minutes sans activité", { timeout: 15_000 });
  expect(await page.evaluate(async () => (await fetch("/api/moi")).status), "la session est fermée, pas seulement cachée").toBe(401);
  const opaque = await page.evaluate(() => getComputedStyle(document.querySelector("dialog.session")!, "::backdrop").backgroundColor);
  expect(opaque, "rien ne se lit dessous").toMatch(/^rgb\(/);
});

test("sans le droit, l'écran dit pourquoi, et les comptes ne s'affichent pas au menu", async ({ page, admin }) => {
  const c = await compte(admin, "lecture", ["Ouvrir", "ArticlesLire", "JournalLire"]);
  await page.goto("/articles");
  await entrer(page, c);
  await expect(page.locator("#page h1").first()).toHaveText(/Articles/);
  await page.goto("/registre");
  await expect(page.locator("#page")).toContainText("Vous n'avez pas le droit de");
  expect(await page.evaluate("[peut('ArticlesLire'), peut('ArticlesGerer'), pageOuverte('comptes')]")).toEqual([true, false, false]);
});

test("comptes et profils : créer un profil, puis un compte, dont le mot de passe se montre une fois", async ({ page, admin }) => {
  const c = await compte(admin, "gestion", null);
  const n = Date.now();
  await page.goto("/comptes");
  await entrer(page, c);
  await page.getByRole("button", { name: "Nouveau profil" }).click();
  const fenetre = page.locator("dialog.cp-fenetre");
  await fenetre.getByLabel("Libellé").fill(`Parcours inventaire ${n}`);
  await fenetre.getByRole("checkbox", { name: "Ouvrir le logiciel" }).check();
  await fenetre.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.locator(".cp-profils")).toContainText(`Parcours inventaire ${n}`);

  await page.getByRole("button", { name: "Nouveau compte" }).click();
  await fenetre.getByLabel("Identifiant").fill(`parcours-${n}`);
  await fenetre.getByLabel("Nom", { exact: true }).fill("Parcours");
  await fenetre.getByLabel("Profil", { exact: true }).selectOption({ label: `Parcours inventaire ${n}` });
  await fenetre.getByLabel("Où").selectOption({ index: 1 });
  await expect(fenetre.locator(".cp-limite")).toBeHidden();
  await fenetre.getByRole("button", { name: "+ Ajouter un profil" }).click();
  await fenetre.getByLabel("Profil", { exact: true }).last().selectOption({ label: "Pharmacien gérant" });
  await fenetre.getByLabel("Où").last().selectOption({ index: 2 });
  await expect(fenetre.locator(".cp-limite").last()).toContainText("commun à tout le groupe");
  await fenetre.getByRole("button", { name: "Créer le compte" }).click();
  const secret = await page.locator(".cp-secret").innerText();
  expect(secret.length).toBeGreaterThan(11);
  await page.getByRole("button", { name: "C'est noté" }).click();
  await expect(page.locator(".cp-comptes")).toContainText(`parcours-${n}`);
  await expect(page.locator("body")).not.toContainText(secret);
});
