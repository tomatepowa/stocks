"""Réglage `commande_stupefiants_a_part` à « oui » : une commande contient soit des stupéfiants, soit d'autres produits.
Remis à « non » (défaut) ensuite."""
from api import lire, ok, refuse
from cas._aide import lien

CODE = "PAR01"
TITRE = "Stupéfiants commandés à part quand le réglage l'exige : deux commandes au grossiste (puis réglage remis)"
THEME = "Paramètres"
A_VOIR = ["Deux commandes chez le grossiste pour les Pins (référence externe PAR01) : l'une avec l'oxycodone seule, l'autre avec le paracétamol"]


def construire(S):
    ok("/parametres", {"commande_stupefiants_a_part": "oui"}, "PUT")
    try:
        crees = ok("/commandes", corps(S, ["MED-GRP:para500", "MED-GRP:oxycodone"]))
        assert len(crees) == 2, crees
        stup = next(c for c in crees if ok(f"/commandes/{c['id']}")["lignes"][0]["stupefiant"])
        # Pendant le réglage : de la morphine ne rejoint pas la commande de paracétamol.
        autre = next(c for c in crees if c is not stup)
        refuse("à part", "/commandes", corps(S, ["MED-GRP:morphine"], commande_id=autre["id"]))
    finally:
        ok("/parametres", {"commande_stupefiants_a_part": "non"}, "PUT")
    for c in crees:
        ok(f"/e/commande/{c['id']}", {"reference_externe": CODE}, "PUT")
    return {"commandes": [c["id"] for c in crees], "stup": stup["id"], "autre": autre["id"],
            "_liens": [lien("commande", lire("commande", c["id"])) for c in crees]}


def corps(S, cles, **plus):
    return {"magasin_id": S["mag"]["PIN:RES"]["id"], "etablissement_id": S["etab"]["PIN"]["id"], **plus, "lignes": [
        {"article_id": S["art"][k]["id"], "fournisseur_id": S["four"]["grossiste"]["id"], "nombre": 1} for k in cles]}


def verifier(S, R):
    for c in R["commandes"]:
        assert len(ok(f"/commandes/{c}")["lignes"]) == 1
    assert {p["cle"]: p["valeur"] for p in ok("/parametres")}["commande_stupefiants_a_part"] == "non", "réglage remis"
