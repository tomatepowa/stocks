"""Stupéfiant : n° de lot obligatoire à la sortie (réglage de l'article), et on ne sort pas plus que le lot n'en a."""
from api import creer, lire, ok, refuse, stock
from cas._aide import PEREMPTION, lien, recevoir

CODE = "STU04"
TITRE = "Stupéfiant : sortie sans n° de lot refusée ; plus que le stock du lot (8), refusé"
THEME = "Stupéfiants"
A_VOIR = ["« STU04 Fentanyl 50 µg/mL ampoule » au coffre de la pharmacie des Pins : une sortie sans lot est refusée"]


def TETE(S):
    return {"type": "sortie", "uf_id": S["uf"]["PIN:MED"]["id"], "sejour": "IPP-TEST-004", "prescripteur": "Dr Test"}


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:ANTALG"]["id"],
                designation=f"{CODE} Fentanyl 50 µg/mL ampoule", unite_stock="ampoule", liste="stupefiant",
                lot_entree="obligatoire", peremption_entree="obligatoire", lot_sortie="obligatoire")
    recevoir(S, "PIN:RES", art["id"], 10, S["four"]["grossiste"]["id"], 0.9, f"{CODE} BL 1", lot=f"{CODE}-A", peremption=PEREMPTION)
    ok("/bon", {**TETE(S), "lignes": [{"article_id": art["id"], "quantite": 2, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "emplacement_source_id": S["emp"]["PIN:COFFRE"]["id"],
                                        "lot": f"{CODE}-A", "peremption": PEREMPTION}]})
    return {"article": art["id"], "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    a = R["article"]
    tete = TETE(S)
    ligne = {"article_id": a, "quantite": 2, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "emplacement_source_id": S["emp"]["PIN:COFFRE"]["id"]}
    refuse("lot obligatoire à la sortie", "/bon", {**tete, "lignes": [ligne]})
    refuse("Stock insuffisant", "/bon", {**tete, "lignes": [{**ligne, "quantite": 9, "lot": f"{CODE}-A", "peremption": PEREMPTION}]})
    assert stock(a) == 8
