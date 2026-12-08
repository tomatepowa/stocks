"""Traçabilité à l'entrée, selon l'article (et son type) : lot et péremption obligatoires ; n° de série d'un DMI, une
seule unité, jamais deux fois en stock."""
from api import lire, lister, ok, refuse
from cas._aide import PEREMPTION, lien

CODE = "REC05"
TITRE = "Traçabilité à l'entrée : lot et péremption obligatoires, n° de série du DMI en quantité 1, jamais deux fois"
THEME = "Réceptions"
A_VOIR = ["Tête fémorale Stryker reçue à la réserve des DMI des Pins : n° de série REC05-S1, lot REC05-L",
          "Sans lot, sans péremption, sans n° de série, à 2 unités pour un n° de série, ou le même n° une seconde fois : refusé"]


def construire(S):
    m = ok("/reception", dmi(S, numero_serie=f"{CODE}-S1"))[0]
    return {"mouvement": m["id"], "_liens": [lien("reception", lire("reception", m["reception_id"]))]}


def dmi(S, quantite=1, **ligne):
    prix = S["prix"]["DMI-PIN:tete_stryker:0"]
    l = {"article_id": prix["article_id"], "quantite": quantite, "prix_unitaire": float(prix["prix_unitaire_ht"]),
         "lot": f"{CODE}-L", "peremption": PEREMPTION, **ligne}
    return {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": prix["fournisseur_id"], "document": f"{CODE} BL",
            "lignes": [{k: v for k, v in l.items() if v is not None}]}


def verifier(S, R):
    m = lire("mouvement", R["mouvement"])
    assert m["numero_serie"] == f"{CODE}-S1" and float(m["quantite"]) == 1
    assert [float(s["quantite"]) for s in lister("stock", numero_serie=f"{CODE}-S1")] == [1]
    refuse("série obligatoire", "/reception", dmi(S))
    refuse("lot obligatoire", "/reception", dmi(S, numero_serie=f"{CODE}-S2", lot=None))
    # Lot nouveau (un lot connu reprend sa péremption).
    refuse("péremption obligatoire", "/reception", dmi(S, numero_serie=f"{CODE}-S2", lot=f"{CODE}-L2", peremption=None))
    refuse("quantité 1", "/reception", dmi(S, 2, numero_serie=f"{CODE}-S2"))
    refuse("déjà en stock", "/reception", dmi(S, numero_serie=f"{CODE}-S1"))
    # Médicament : lot et péremption obligatoires (réglage de l'article).
    para = S["art"]["MED-GRP:para500"]
    corps = {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} BL"}
    refuse("lot obligatoire", "/reception", {**corps, "lignes": [{"article_id": para["id"], "quantite": 16, "prix_unitaire": 0.02, "peremption": PEREMPTION}]})
    refuse("péremption obligatoire", "/reception", {**corps, "lignes": [{"article_id": para["id"], "quantite": 16, "prix_unitaire": 0.02, "lot": f"{CODE}-P"}]})
