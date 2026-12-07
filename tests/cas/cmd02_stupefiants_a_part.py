"""Les stupéfiants se commandent à part (réglage « Commander les stupéfiants à part »)."""
from api import lire, ok, refuse
from cas._aide import lien

CODE = "CMD02"
TITRE = "Morphine et paracétamol commandés ensemble au grossiste : deux commandes, les stupéfiants à part"
THEME = "Commandes"
A_VOIR = ["Deux commandes en préparation chez le grossiste pour la Clinique du Nord : l'une avec la morphine seule, l'autre avec le paracétamol",
          "Ajouter du paracétamol à la commande de morphine est refusé"]


def construire(S):
    mag = S["mag"]["NOR:RES"]
    ctx = {"magasin_id": mag["id"], "etablissement_id": S["etab"]["NOR"]["id"]}
    lignes = [{"article_id": S["art"][f"MED-GRP:{c}"]["id"], "fournisseur_id": S["four"]["grossiste"]["id"],
               "conditionnement_id": S["prix"][f"MED-GRP:{c}:grossiste"]["conditionnement_id"], "nombre": 2}
              for c in ("morphine", "para500")]
    crees = ok("/commandes", {**ctx, "lignes": lignes})
    assert len(crees) == 2, crees
    stup = next(c for c in crees if ok(f"/commandes/{c['id']}")["lignes"][0]["article_id"] == lignes[0]["article_id"])
    return {"commandes": [c["id"] for c in crees], "stup": stup["id"], "lignes": lignes,
            "_liens": [lien("commande", lire("commande", c["id"])) for c in crees]}


def verifier(S, R):
    for c in R["commandes"]:
        assert len(ok(f"/commandes/{c}")["lignes"]) == 1
    refuse("à part", "/commandes", {"commande_id": R["stup"], "lignes": [R["lignes"][1]]})
