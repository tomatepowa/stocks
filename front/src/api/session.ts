// Qui est connecté, et ce qu'il peut faire (`GET /api/moi`) : le pendant de `web/session.js` pour les écrans Vue. La connexion
// elle-même reste pour l'instant celle de `web/`.
import { readonly, ref } from "vue";
import { appeler, pourLeCompte } from "./client";
import type { Droit, Reponse } from "./types";

export type Moi = Reponse<"/api/moi">;

const connecte = ref<Moi | null>(null);
export const moi = readonly(connecte);

/** À appeler avant d'afficher un écran ; un refus 401 (personne n'est connecté) est laissé à l'appelant. */
export async function identifier(): Promise<void> {
  connecte.value = null;
  pourLeCompte(null);
  const m = await appeler<Moi>("/api/moi");
  pourLeCompte(m.id);
  connecte.value = m;
}

/** Ai-je ce droit ? Un bouton dépend du droit de l'action qu'il déclenche, jamais d'un profil. L'écran prévient seulement : c'est
 *  le serveur qui refuse. */
export const peut = (droit: Droit): boolean => connecte.value?.droits.includes(droit) ?? false;
