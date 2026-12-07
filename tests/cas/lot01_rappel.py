"""Rappel de lot : où il reste du stock, et chaque mouvement, dont les sorties par UF (moins ce qui a été rendu)."""
from api import ok
from cas._aide import PEREMPTION, lien, nouvel_article, page, recevoir, sortir

CODE = "LOT01"
TITRE = "Rappel du lot LOT01-R : 78 encore en stock (réserve et armoire), 25 délivrés à deux UF dont 3 rendus"
THEME = "Lots"
A_VOIR = ["Rappel de lot, lot LOT01-R : « LOT01 Ceftazidime 1 g poudre »",
          "Stock : 68 à la réserve des Pins, 10 dans l'armoire d'orthopédie",
          "Mouvements : réception, 15 à la médecine, 10 à l'orthopédie, 3 rendus par la médecine, transfert vers l'armoire"]


def construire(S):
    art = nouvel_article(S, CODE, "Ceftazidime 1 g poudre", "flacon")
    recevoir(S, "PIN:RES", art["id"], 100, S["four"]["grossiste"]["id"], 3, f"{CODE} BL", lot=f"{CODE}-R", peremption=PEREMPTION)
    sortir(S, "PIN:RES", "PIN:MED", art["id"], 15, f"{CODE}-R")
    sortir(S, "PIN:RES", "PIN:ORTHO", art["id"], 10, f"{CODE}-R")
    ok("/bon", {"type": "retour_service", "uf_id": S["uf"]["PIN:MED"]["id"], "magasin_destination_id": S["mag"]["PIN:RES"]["id"],
                "lignes": [{"article_id": art["id"], "quantite": 3, "lot": f"{CODE}-R"}]})
    ok("/bon", {"type": "transfert", "magasin_destination_id": S["mag"]["PIN:ARM-ORTHO"]["id"], "lignes": [
        {"article_id": art["id"], "quantite": 10, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-R"}]})
    return {"article": art["id"], "_liens": [lien("article", art), page("#rappel", "Rappel de lot")]}


def verifier(S, R):
    r = ok(f"/rappel?lot={CODE.lower()}-r")  # le n° se tape sans souci de casse
    assert len(r["lots"]) == 1, r["lots"]
    l = r["lots"][0]
    assert (l["article_id"], float(l["en_stock"]), float(l["delivre"]), l["peremption"]) == (R["article"], 78, 22, PEREMPTION), l
    stock = {s["magasin_id"]: float(s["quantite"]) for s in r["stock"]}
    assert stock == {S["mag"]["PIN:RES"]["id"]: 68, S["mag"]["PIN:ARM-ORTHO"]["id"]: 10}, stock
    types = [(m["type"], float(m["quantite"])) for m in r["mouvements"]]
    assert types == [("reception", 100), ("sortie", 15), ("sortie", 10), ("retour_service", 3), ("transfert", 10)], types
    uf = {m["uf"].split(" – ")[0] for m in r["mouvements"] if m["uf"]}
    assert uf == {S["uf"]["PIN:MED"]["code"], S["uf"]["PIN:ORTHO"]["code"]}, uf
