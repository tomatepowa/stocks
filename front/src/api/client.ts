// Appels à l'API du serveur : le seul endroit des écrans Vue qui connaît `fetch` et la forme des erreurs.

/** Refus du serveur : le message français de la base, et le statut HTTP (401 : session fermée, 403 : droit manquant, 409 : conflit…). */
export class ErreurApi extends Error {
  readonly statut: number;

  constructor(message: string, statut: number) {
    super(message);
    this.name = "ErreurApi";
    this.statut = statut;
  }
}

export type Methode = "GET" | "POST" | "PUT" | "DELETE";

/** Compte pour lequel la page est ouverte : le serveur refuse si quelqu'un d'autre s'est connecté entre-temps dans ce navigateur. */
let compte: number | null = null;
export const pourLeCompte = (id: number | null) => { compte = id; };

async function envoyer(url: string, methode: Methode, corps?: unknown): Promise<{ donnees: unknown; entetes: Headers }> {
  const r = await fetch(url, {
    method: methode,
    headers: { "Content-Type": "application/json", ...(compte === null ? {} : { "X-Compte": String(compte) }) },
    ...(corps === undefined ? {} : { body: JSON.stringify(corps) }),
  });
  const donnees: unknown = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) {
    const message = (donnees as { erreur?: string } | null)?.erreur;
    throw new ErreurApi(message || `Erreur ${r.status}`, r.status);
  }
  return { donnees, entetes: r.headers };
}

/** Appel simple. `T` est la forme attendue : TypeScript s'y fie, il ne vérifie pas ce que le serveur envoie. */
export async function appeler<T>(url: string, methode: Methode = "GET", corps?: unknown): Promise<T> {
  return (await envoyer(url, methode, corps)).donnees as T;
}

/** Page d'une liste, avec son total (en-tête X-Total). */
export async function lister<T>(url: string): Promise<{ lignes: T[]; total: number }> {
  const { donnees, entetes } = await envoyer(url, "GET");
  const lignes = donnees as T[];
  return { lignes, total: Number(entetes.get("x-total") ?? lignes.length) };
}

/** Écriture que la base peut demander de confirmer (« À confirmer : … ») : la question est posée, puis l'écriture renvoyée
 *  avec `_confirme`. Rend null si l'on renonce. */
export async function ecrire<T>(
  url: string,
  methode: Methode,
  corps: Record<string, unknown>,
  confirmer: (question: string) => Promise<boolean>,
): Promise<T | null> {
  try {
    return await appeler<T>(url, methode, corps);
  } catch (e) {
    const question = e instanceof ErreurApi ? /^À confirmer : ([\s\S]*)$/.exec(e.message)?.[1] : undefined;
    if (question === undefined) throw e;
    return (await confirmer(question)) ? appeler<T>(url, methode, { ...corps, _confirme: true }) : null;
  }
}
