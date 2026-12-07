"""Chaînes d'approvisionnement interdites : chacune est refusée à la saisie du magasin."""
from api import refuse
from cas._aide import lien

CODE = "ORG06"
TITRE = "Chaînes d'approvisionnement refusées : armoire source, boucle, autre PUI, économat d'un autre site"
THEME = "Organisation"
A_VOIR = ["Une armoire de service n'approvisionne aucun magasin",
          "La réserve du Nord ne peut pas s'approvisionner au dépôt du Sud, qu'elle approvisionne déjà (boucle)",
          "Un magasin des Pins ne s'approvisionne pas à la réserve du Nord (autre PUI)",
          "L'économat du Nord n'approvisionne pas une armoire du Sud"]


def construire(S):
    return {"_liens": [lien("magasin", S["mag"]["NOR:RES"]), lien("magasin", S["mag"]["SUD:RES"])]}


def verifier(S, R):
    m = S["mag"]
    refuse("armoire de service n'approvisionne pas", "/e/magasin", {
        "etablissement_id": S["etab"]["NOR"]["id"], "libelle": f"{CODE} Chariot", "type": "service", "role": "armoire",
        "uf_id": S["uf"]["NOR:MED"]["id"], "magasin_source_id": m["NOR:ARM-MED"]["id"]})
    refuse("l'un l'autre", f"/e/magasin/{m['NOR:RES']['id']}", {"magasin_source_id": m["SUD:RES"]["id"]}, "PUT")
    refuse("autre PUI", "/e/magasin", {
        "etablissement_id": S["etab"]["PIN"]["id"], "libelle": f"{CODE} Dépôt", "type": "pui", "role": "depot",
        "magasin_source_id": m["NOR:RES"]["id"]})
    refuse("que les magasins de son établissement", "/e/magasin", {
        "etablissement_id": S["etab"]["SUD"]["id"], "libelle": f"{CODE} Armoire", "type": "service", "role": "armoire",
        "uf_id": S["uf"]["SUD:MED"]["id"], "magasin_source_id": m["NOR:ECO"]["id"]})
