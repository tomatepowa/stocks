"""Classement (listes I, II, stupéfiants) réservé aux types de produits avec les champs médicament ; la famille d'un
article est de sa nature, et commune au groupe ou de son référentiel."""
from api import creer, lire, refuse
from cas._aide import lien

CODE = "ART10"
TITRE = "Listes I, II et stupéfiants réservées aux médicaments ; famille d'une autre nature ou d'un autre référentiel refusée"
THEME = "Articles"
A_VOIR = ["Famille « ART10 Pansements du SMR », propre au référentiel « DM du SMR et de la HAD »",
          "Article « ART10 Bande élastique adhésive » des DM des MCO : cette famille lui est refusée (autre référentiel), "
          "comme la famille Antalgiques (autre nature)",
          "Classer cet article en liste I, ou un article d'économat en stupéfiant, est refusé"]


def construire(S):
    fam = creer("famille", referentiel_id=S["ref"]["DM-SSR"]["id"], libelle=f"{CODE} Pansements du SMR", nature="dm", compte_comptable="602120")
    a = creer("article", referentiel_id=S["ref"]["DM-MCO"]["id"], nature="dm", designation=f"{CODE} Bande élastique adhésive 6 cm x 2,5 m",
              unite_stock="bande", famille_id=S["fam"]["dm:PANS"]["id"])
    return {"famille": fam["id"], "article": a["id"],
            "_liens": [lien("famille", lire("famille", fam["id"])), lien("article", lire("article", a["id"]))]}


def verifier(S, R):
    art = f"/e/article/{R['article']}"
    refuse("autre référentiel", art, {"famille_id": R["famille"]}, "PUT")
    refuse("pas de la même nature", art, {"famille_id": S["fam"]["medicament:ANTALG"]["id"]}, "PUT")
    refuse("champs médicament", art, {"liste": "liste_I"}, "PUT")
    refuse("champs médicament", "/e/article", {"referentiel_id": S["ref"]["ECO-GRP"]["id"], "nature": "economat",
                                               "designation": f"{CODE} refusé", "liste": "stupefiant"})
    a = lire("article", R["article"])
    assert a["famille_id"] == S["fam"]["dm:PANS"]["id"] and a["liste"] == "aucune", a
    # Une famille commune au groupe vaut pour tous les référentiels de sa nature.
    assert lire("article", S["art"]["DM-SSR:pansement"]["id"])["famille_id"] == S["fam"]["dm:PANS"]["id"]
