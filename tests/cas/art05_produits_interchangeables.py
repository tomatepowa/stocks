"""Deux produits interchangeables partagent le stock de leur article ; chaque lot garde le produit qui l'a fait entrer."""
from api import lire, lister, ok, refuse, stock
from cas._aide import PEREMPTION, lien

CODE = "ART05"
TITRE = "Deux produits interchangeables (BIOGARAN, DOLIPRANE) : un seul stock à l'article, et chaque lot dit son produit"
THEME = "Articles"
A_VOIR = ["Paracétamol 500 mg gélule, réserve des Pins : deux lots, ART05-BIO (PARACETAMOL BIOGARAN) et ART05-DOL (DOLIPRANE)",
          "Le stock de l'article les additionne (160 + 96 gélules), avec un seul PUMP pour la Clinique des Pins",
          "Fiche de chaque lot : le produit précis qui l'a fait entrer"]


def construire(S):
    art = S["art"]["MED-GRP:para500"]
    bio, dol = S["prod"]["MED-GRP:para500"][:2]
    rec = ok("/reception", {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": S["four"]["grossiste"]["id"],
                            "document": f"{CODE} BL", "lignes": [
                                {"article_id": art["id"], "reference_id": bio["id"], "quantite": 160, "prix_unitaire": 0.021,
                                 "lot": f"{CODE}-BIO", "peremption": PEREMPTION},
                                {"article_id": art["id"], "reference_id": dol["id"], "quantite": 96, "prix_unitaire": 0.025,
                                 "lot": f"{CODE}-DOL", "peremption": PEREMPTION}]})
    return {"article": art["id"], "bio": bio["id"], "dol": dol["id"], "reception": rec[0]["reception_id"],
            "_liens": [lien("article", art), lien("reception", lire("reception", rec[0]["reception_id"]))]}


def verifier(S, R):
    lots = {l["lot"]: l for l in lister("lot", article_id=R["article"]) if l["lot"].startswith(CODE)}
    assert lots[f"{CODE}-BIO"]["reference_id"] == R["bio"] and lots[f"{CODE}-DOL"]["reference_id"] == R["dol"], lots
    mag = S["mag"]["PIN:RES"]["id"]
    for lot, qte in ((f"{CODE}-BIO", 160), (f"{CODE}-DOL", 96)):
        assert stock(R["article"], magasin_id=mag, lot=lot) == qte, lot
    lignes = [s for s in lister("stock", article_id=R["article"], magasin_id=mag) if (s["lot"] or "").startswith(CODE)]
    assert {s["article_id"] for s in lignes} == {R["article"]}, "les deux produits comptent dans le stock du même article"
    pump = lister("valorisation", article_id=R["article"], etablissement_id=S["etab"]["PIN"]["id"])
    assert len(pump) == 1, f"un seul PUMP pour l'article aux Pins : {pump}"
    # Un produit d'un autre article ne se reçoit pas sous celui-ci.
    furo = S["prod"]["MED-GRP:furo40"][0]
    refuse("celui d'un autre article", "/reception", {
        "magasin_destination_id": mag, "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} refusé",
        "lignes": [{"article_id": R["article"], "reference_id": furo["id"], "quantite": 1, "prix_unitaire": 0.02,
                    "lot": f"{CODE}-X", "peremption": PEREMPTION}]})
