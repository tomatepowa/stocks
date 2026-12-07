"""Déplacement (DEP) d'un emplacement à un autre du même magasin : le propriétaire ne change pas, la valeur non plus."""
from api import lire, lister, ok, refuse
from cas._aide import PEREMPTION, lien, nouvel_article, recevoir

CODE = "BON06"
TITRE = "Déplacement (DEP) de l'allée A à l'allée B de la réserve : même magasin, même propriétaire"
THEME = "Bons"
A_VOIR = ["« BON06 Héparine sodique flacon » : 30 reçus allée A, étagère 1 ; 12 déplacés vers l'allée B (bon DEP)"]


def construire(S):
    art = nouvel_article(S, CODE, "Héparine sodique flacon", "flacon")
    recevoir(S, "PIN:RES", art["id"], 30, S["four"]["grossiste"]["id"], 2.5, f"{CODE} BL", lot=f"{CODE}-A", peremption=PEREMPTION,
             emplacement_destination_id=S["emp"]["PIN:RES:1"]["id"])
    m = ok("/bon", corps(S, art["id"], 12))[0]
    return {"article": art["id"], "mouvement": m["id"], "bon": m["bon_id"], "_liens": [lien("bon", lire("bon", m["bon_id"]))]}


def corps(S, article, quantite, **ligne):
    res = S["mag"]["PIN:RES"]["id"]
    return {"type": "deplacement", "lignes": [{"article_id": article, "quantite": quantite, "magasin_source_id": res, "lot": f"{CODE}-A",
                                               "emplacement_source_id": S["emp"]["PIN:RES:1"]["id"], "magasin_destination_id": res,
                                               "emplacement_destination_id": S["emp"]["PIN:RES:3"]["id"], **ligne}]}


def verifier(S, R):
    assert lire("bon", R["bon"])["code"].startswith("DEP")
    m = lire("mouvement", R["mouvement"])
    assert m["proprietaire_id"] == m["proprietaire_destination_id"] == S["etab"]["PIN"]["id"] and not m["cession"], m
    stock = {s["emplacement_id"]: float(s["quantite"]) for s in lister("stock", article_id=R["article"])}
    assert stock == {S["emp"]["PIN:RES:1"]["id"]: 18, S["emp"]["PIN:RES:3"]["id"]: 12}, stock
    refuse("ne change pas de propriétaire", "/bon", corps(S, R["article"], 1, proprietaire_destination_id=S["etab"]["NOR"]["id"]))
    refuse("reste dans le même magasin", "/bon", corps(S, R["article"], 1, magasin_destination_id=S["mag"]["PIN:FRIGO"]["id"],
                                                     emplacement_destination_id=None))
