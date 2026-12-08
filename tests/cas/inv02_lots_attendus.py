"""Comptage d'un magasin : l'écran d'inventaire propose les lots en stock dans ce magasin, au premier périmé d'abord."""
from cas._aide import lien, lots_attendus, nouvel_article, recevoir

CODE = "INV02"
TITRE = "Inventaire de la pharmacie : les lots en stock sont proposés au premier périmé ; ceux d'un autre magasin non"
THEME = "Inventaires"
A_VOIR = ["Inventaire, pharmacie des Pins, « INV02 Atracurium 50 mg ampoule » (au frigo) : lots B (2028) puis A (2029) attendus ; le lot C, à la pharmacie du Nord, n'y est pas"]


def construire(S):
    art = nouvel_article(S, CODE, "Atracurium 50 mg ampoule", "ampoule", conservation="refrigere")
    gros = S["four"]["grossiste"]["id"]
    recevoir(S, "PIN:RES", art["id"], 10, gros, 2, f"{CODE} BL", lot=f"{CODE}-A", peremption="2029-06-30",
             emplacement_destination_id=S["emp"]["PIN:FRIGO"]["id"])
    recevoir(S, "PIN:RES", art["id"], 5, gros, 2, f"{CODE} BL", lot=f"{CODE}-B", peremption="2028-02-29",
             emplacement_destination_id=S["emp"]["PIN:FRIGO"]["id"])
    recevoir(S, "NOR:RES", art["id"], 3, gros, 2, f"{CODE} BL", lot=f"{CODE}-C", peremption="2028-01-31")
    return {"article": art["id"], "_liens": [lien("article", art)]}


def verifier(S, R):
    assert lots_attendus("inventaire", R["article"], S["mag"]["PIN:RES"]["id"]) == [(f"{CODE}-B", 5), (f"{CODE}-A", 10)]
    assert lots_attendus("inventaire", R["article"], S["mag"]["NOR:RES"]["id"]) == [(f"{CODE}-C", 3)]
