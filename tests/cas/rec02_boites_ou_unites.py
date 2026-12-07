"""Réception en boîtes (nombre × contenance, prix de la boîte ramené à l'unité) ou directement en unités de stock."""
from api import lire, lister, ok
from cas._aide import PEREMPTION, lien

CODE = "REC02"
TITRE = "Furosémide reçu en boîtes (3 boîtes de 30 à 0,90 € la boîte = 90 comprimés à 0,03 €) et à l'unité (7 comprimés)"
THEME = "Réceptions"
A_VOIR = ["Réception « REC02 BL » : Furosémide 40 mg, ligne 1 en 3 boîtes de 30 (90 comprimés), ligne 2 en 7 comprimés",
          "Chaque ligne garde la contenance de sa boîte (30)"]


def construire(S):
    furo, prix = S["art"]["MED-GRP:furo40"], S["prix"]["MED-GRP:furo40:0"]
    lignes = ok("/reception", {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": prix["fournisseur_id"],
                               "document": f"{CODE} BL", "lignes": [
        {"article_id": furo["id"], "conditionnement_id": prix["conditionnement_id"], "nombre": 3, "prix_achat": 0.9,
         "lot": f"{CODE}-A", "peremption": PEREMPTION},
        {"article_id": furo["id"], "quantite": 7, "prix_unitaire": 0.03, "lot": f"{CODE}-A", "peremption": PEREMPTION}]})
    return {"reception": lignes[0]["reception_id"], "boite": prix["conditionnement_id"],
            "_liens": [lien("reception", lire("reception", lignes[0]["reception_id"]))]}


def verifier(S, R):
    boite = lire("conditionnement", R["boite"])
    assert float(boite["quantite"]) == 30, boite
    l1, l2 = sorted(lister("mouvement", reception_id=R["reception"]), key=lambda m: m["id"])
    assert (float(l1["nombre"]), float(l1["contenance"]), float(l1["quantite"]), float(l1["prix_unitaire"])) == (3, 30, 90, 0.03), l1
    assert l1["conditionnement_id"] == R["boite"]
    assert l2["nombre"] is None and l2["conditionnement_id"] is None and float(l2["quantite"]) == 7, l2
    stock = sum(float(s["quantite"]) for s in lister("stock", article_id=S["art"]["MED-GRP:furo40"]["id"], lot=f"{CODE}-A"))
    assert stock == 97, stock
