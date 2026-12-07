"""Un GTIN par niveau de conditionnement : un second GTIN actif sur la même boîte doit être refusé. Essayé à la
construction, sur un article d'un référentiel à part."""
from api import appeler, creer, lire, lister, refuse
from cas._aide import lien

CODE = "CND91"
TITRE = "Un GTIN par niveau : un second GTIN sur la boîte de 2 seringues est refusé"
THEME = "Conditionnements"
A_VOIR = ["« CND91 Énoxaparine 4 000 UI seringue » (référentiel CND91) : la boîte de 2 a le CIP 3400936468665 comme code-barres ; "
          "y ajouter un second GTIN est refusé"]


def construire(S):
    ref = creer("referentiel", abrege=CODE, libelle=f"{CODE} Essais de codes-barres")
    art = creer("article", referentiel_id=ref["id"], nature="medicament", famille_id=S["fam"]["medicament:HEMATO"]["id"],
                designation=f"{CODE} Énoxaparine 4 000 UI seringue", unite_stock="seringue")
    p = creer("reference", article_id=art["id"], cip13="3400936468665")   # LOVENOX, 2 seringues (tests/produits.py)
    boite = lister("code_barre", reference_id=p["id"], origine="bdpm")[0]["conditionnement_id"]
    # GTIN réel (LOVENOX, 10 seringues), posé à tort sur la boîte de 2.
    statut, r = appeler("/e/code_barre", {"reference_id": p["id"], "type": "gtin", "valeur": "3400930154069", "conditionnement_id": boite})
    return {"article": art["id"], "statut": statut, "reponse": str(r), "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    assert R["statut"] >= 400 and "déjà un GTIN : 3400936468665" in R["reponse"], R
    produit = lister("reference", article_id=R["article"])[0]
    boite = lister("code_barre", reference_id=produit["id"])[0]
    refuse("déjà un GTIN", "/e/code_barre", {"reference_id": produit["id"], "type": "gtin", "valeur": "3400930154069",
                                              "conditionnement_id": boite["conditionnement_id"]})
    # Un autre type de code (IUD-ID) ou un autre niveau ne sont pas concernés : vérifié par CND01 et COD01.
