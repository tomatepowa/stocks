import { expectTypeOf, test } from "vitest";
import type { Corps, Fiche, Reponse, Saisie } from "./types";

// Vérifié par `npm run types` : les formes sortent bien du Rust, sans « any » ni « never » en chemin.
test("les formes viennent de la description du serveur", () => {
  expectTypeOf<Reponse<"/api/schema">["entites"][number]["mode"]>().toEqualTypeOf<"normal" | "lecture" | "ajout">();
  expectTypeOf<Reponse<"/api/commandes", "post">>().not.toBeAny();
  expectTypeOf<Reponse<"/api/reception/lots">[number]["peremption"]>().toEqualTypeOf<string | null>();
  expectTypeOf<Reponse<"/api/rappel">>().toBeUnknown();
  expectTypeOf<NonNullable<Corps<"/api/reception">["lignes"]>[number]>().toHaveProperty("lot");
  expectTypeOf<Fiche<"article">["designation"]>().toEqualTypeOf<string>();
  expectTypeOf<Fiche<"article">["famille_id"]>().toEqualTypeOf<number | null>();
  expectTypeOf<Saisie<"article">>().not.toHaveProperty("code");
});
