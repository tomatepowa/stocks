// Ce que décrit `GET /api/schema` (src/schema.rs). Écrit à la main en attendant d'être généré depuis le Rust
// (docs/architecture_cible.md, étape 1) : n'y ajouter que ce qu'un écran lit.

export interface Entite {
  nom: string;
  libelle: string;
  pluriel: string;
  groupe: string;
  mode: "normal" | "lecture" | "ajout";
}

export interface Schema {
  entites: Entite[];
  /** Paramètres généraux : clé → valeur. */
  parametres: Record<string, string>;
}
