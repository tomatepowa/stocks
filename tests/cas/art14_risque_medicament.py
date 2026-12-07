"""« À risque » est une notion de médicament : refusée aux articles d'économat et aux DM, sur la fiche comme par
service. Un produit dangereux de l'économat relève d'une autre notion."""
from api import creer, lire, lister, refuse
from cas._aide import lien

CODE = "ART14"
TITRE = "« À risque » réservé aux médicaments : refusé à un article d'économat ou à un DM, sur la fiche comme par service"
THEME = "Articles"
A_VOIR = ["Article « ART14 Détergent chloré, bidon 5 L » de l'économat : le cocher « à risque » est refusé",
          "Le déclarer à risque en médecine polyvalente des Pins est refusé aussi, comme pour les gants d'examen (DM)",
          "Un type qui a des médicaments à risque par service ne perd pas ses champs médicament",
          "« ART14 Chlorure de potassium » à risque en médecine des Pins : le passer à l'économat est refusé"]

MESSAGE = "ne concerne que les médicaments"


def construire(S):
    a = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:ENTR"]["id"],
              designation=f"{CODE} Détergent chloré, bidon 5 L", unite_stock="bidon")
    k = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:ANTALG"]["id"],
              designation=f"{CODE} Chlorure de potassium 10 % ampoule", unite_stock="ampoule")
    creer("risque_service", article_id=k["id"], service_id=S["srv"]["PIN:MED"]["id"], motif="Électrolyte concentré")
    return {"article": a["id"], "kcl": k["id"],
            "_liens": [lien("article", lire("article", a["id"])), lien("article", lire("article", k["id"]))]}


def verifier(S, R):
    med = S["srv"]["PIN:MED"]["id"]
    refuse(MESSAGE, f"/e/article/{R['article']}", {"a_risque": True}, "PUT")
    refuse(MESSAGE, "/e/article", {"referentiel_id": S["ref"]["ECO-GRP"]["id"], "nature": "economat",
                                   "designation": f"{CODE} refusé", "a_risque": True})
    refuse(MESSAGE, "/e/risque_service", {"article_id": R["article"], "service_id": med})
    refuse(MESSAGE, "/e/risque_service", {"article_id": S["art"]["DM-MCO:gants"]["id"], "service_id": med})
    assert not lire("article", R["article"])["a_risque"]
    assert lister("risque_service", article_id=R["article"]) == []
    # Les médicaments ont des articles à risque par service (chlorure de potassium) : le type garde ses champs médicament.
    nature = lister("nature", code="medicament")[0]
    refuse("retirez-les d'abord", f"/e/nature/{nature['id']}", {"champs_medicament": False}, "PUT")
    # Un article à risque dans des services ne change pas de type pour un type sans les champs médicament.
    refuse(MESSAGE, f"/e/article/{R['kcl']}", {"nature": "economat", "famille_id": S["fam"]["economat:ENTR"]["id"]}, "PUT")
    assert lire("article", R["kcl"])["nature"] == "medicament"
