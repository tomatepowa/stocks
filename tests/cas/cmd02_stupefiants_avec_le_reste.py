"""Les stupéfiants se commandent avec le reste (réglage « Commander les stupéfiants à part » à non, par défaut) : une
seule commande chez le grossiste, les stupéfiants repérés ligne par ligne pour figurer à part sur le bon de commande."""
from api import lire, ok
from cas._aide import lien

CODE = "CMD02"
TITRE = "Morphine et paracétamol commandés ensemble au grossiste : une commande, la morphine à part sur le bon"
THEME = "Commandes"
A_VOIR = ["Commande en préparation chez le grossiste pour la Clinique du Nord : morphine et paracétamol, la morphine marquée « stup. »",
          "Une fois validée, son bon de commande : la morphine dans la section « Stupéfiants et assimilés — à part », quantité en toutes lettres"]


def construire(S):
    mag = S["mag"]["NOR:RES"]
    ctx = {"magasin_id": mag["id"], "etablissement_id": S["etab"]["NOR"]["id"]}
    lignes = [{"article_id": S["art"][f"MED-GRP:{c}"]["id"], "fournisseur_id": S["four"]["grossiste"]["id"],
               "conditionnement_id": S["prix"][f"MED-GRP:{c}:grossiste"]["conditionnement_id"], "nombre": 2}
              for c in ("morphine", "para500")]
    crees = ok("/commandes", {**ctx, "lignes": lignes})
    assert len(crees) == 1 and crees[0]["achat"] is None, crees
    return {"commande": crees[0]["id"], "lignes": lignes, "_liens": [lien("commande", lire("commande", crees[0]["id"]))]}


def verifier(S, R):
    assert {p["cle"]: p["valeur"] for p in ok("/parametres")}["commande_stupefiants_a_part"] == "non", "réglage par défaut"
    stup = {l["article_id"]: l["stupefiant"] for l in ok(f"/commandes/{R['commande']}")["lignes"]}
    assert stup == {S["art"]["MED-GRP:morphine"]["id"]: True, S["art"]["MED-GRP:para500"]["id"]: False}, stup
