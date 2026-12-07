"""Réglage `commande_stupefiants_a_part` à « non » : stupéfiants et autres produits sur une même commande. Remis à « oui »
ensuite, une commande en préparation ne reçoit plus de stupéfiant avec le reste."""
from api import lire, ok, refuse
from cas._aide import lien

CODE = "PAR01"
TITRE = "Stupéfiants commandés avec le reste quand le réglage le permet (puis réglage remis)"
THEME = "Paramètres"
A_VOIR = ["Commande au grossiste (référence externe PAR01) : paracétamol et oxycodone sur la même commande, passée pendant que le réglage était à « non »"]


def construire(S):
    ok("/parametres", {"commande_stupefiants_a_part": "non"}, "PUT")
    try:
        crees = ok("/commandes", corps(S, ["MED-GRP:para500", "MED-GRP:oxycodone"]))
    finally:
        ok("/parametres", {"commande_stupefiants_a_part": "oui"}, "PUT")
    assert len(crees) == 1, crees
    ok(f"/e/commande/{crees[0]['id']}", {"reference_externe": CODE}, "PUT")
    return {"commande": crees[0]["id"], "_liens": [lien("commande", lire("commande", crees[0]["id"]))]}


def corps(S, cles, **plus):
    return {"magasin_id": S["mag"]["PIN:RES"]["id"], "etablissement_id": S["etab"]["PIN"]["id"], **plus, "lignes": [
        {"article_id": S["art"][k]["id"], "fournisseur_id": S["four"]["grossiste"]["id"], "nombre": 1} for k in cles]}


def verifier(S, R):
    assert sorted(l["article_id"] for l in ok(f"/commandes/{R['commande']}")["lignes"]) == \
        sorted(S["art"][k]["id"] for k in ("MED-GRP:para500", "MED-GRP:oxycodone"))
    assert {p["cle"]: p["valeur"] for p in ok("/parametres")}["commande_stupefiants_a_part"] == "oui", "réglage remis"
    # Réglage remis : deux commandes pour les mêmes articles, et une morphine ne rejoint pas la commande mixte.
    refuse("à part", "/commandes", corps(S, ["MED-GRP:morphine"], commande_id=R["commande"]))
