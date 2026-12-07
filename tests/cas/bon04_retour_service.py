"""Retour de service (RSV) : l'écran propose les lots délivrés au service et pas encore rendus ; la quantité rendue
revient en stock, au propriétaire de l'UF."""
from api import lire, lister, ok
from cas._aide import PEREMPTION, lien, lots_attendus, nouvel_article, recevoir, sortir

CODE = "BON04"
TITRE = "Retour de la médecine (RSV) : lots attendus (délivrés, pas encore rendus), 4 rendus du lot A"
THEME = "Bons"
A_VOIR = ["« BON04 Céfazoline 1 g poudre » : 10 du lot A et 6 du lot B délivrés à la médecine, puis 4 du lot A rendus (bon RSV)",
          "Retour d'un service, médecine : lots attendus A (6) et B (6)"]


def construire(S):
    art = nouvel_article(S, CODE, "Céfazoline 1 g poudre", "flacon")
    for lot in "AB":
        recevoir(S, "PIN:RES", art["id"], 20, S["four"]["grossiste"]["id"], 1.2, f"{CODE} BL", lot=f"{CODE}-{lot}", peremption=PEREMPTION)
    sortir(S, "PIN:RES", "PIN:MED", art["id"], 10, f"{CODE}-A")
    sortir(S, "PIN:RES", "PIN:MED", art["id"], 6, f"{CODE}-B")
    m = ok("/bon", {"type": "retour_service", "uf_id": S["uf"]["PIN:MED"]["id"], "magasin_destination_id": S["mag"]["PIN:RES"]["id"],
                    "lignes": [{"article_id": art["id"], "quantite": 4, "lot": f"{CODE}-A", "peremption": PEREMPTION}]})[0]
    return {"article": art["id"], "retour": m["id"], "bon": m["bon_id"], "_liens": [lien("bon", lire("bon", m["bon_id"]))]}


def verifier(S, R):
    b = lire("bon", R["bon"])
    assert b["code"].startswith("RSV") and b["uf_id"] == S["uf"]["PIN:MED"]["id"], b
    m = lire("mouvement", R["retour"])
    assert m["proprietaire_destination_id"] == S["etab"]["PIN"]["id"] and not m["cession"], m
    stock = {s["lot"]: float(s["quantite"]) for s in lister("stock", article_id=R["article"])}
    assert stock == {f"{CODE}-A": 14, f"{CODE}-B": 14}, stock
    attendus = lots_attendus("retour_service", R["article"], S["mag"]["PIN:RES"]["id"], S["uf"]["PIN:MED"]["id"])
    assert sorted(attendus) == [(f"{CODE}-A", 6), (f"{CODE}-B", 6)], attendus
    assert lots_attendus("retour_service", R["article"], S["mag"]["PIN:RES"]["id"], S["uf"]["PIN:ORTHO"]["id"]) == [], "rien délivré à l'orthopédie"
