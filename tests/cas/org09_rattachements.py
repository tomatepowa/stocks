"""Rattachements croisés refusés : pôle, service ou UF d'un autre établissement."""
from api import lister, refuse
from cas._aide import lien

CODE = "ORG09"
TITRE = "Service, UF ou pôle d'un autre établissement : refusé"
THEME = "Organisation"
A_VOIR = ["Un service du Nord ne peut pas entrer dans un pôle de la Clinique des Pins (le Nord n'a pas de pôles)",
          "Une UF du Nord ne peut pas dépendre du service de médecine des Pins",
          "Une armoire du Nord ne peut pas servir l'UF de médecine des Pins"]


def construire(S):
    return {"_liens": [lien("etablissement", S["etab"]["PIN"]), lien("etablissement", S["etab"]["NOR"])]}


def verifier(S, R):
    nor = S["etab"]["NOR"]["id"]
    pole = lister("pole", etablissement_id=S["etab"]["PIN"]["id"])[0]
    refuse("pôle choisi appartient à un autre établissement", "/e/service",
           {"etablissement_id": nor, "libelle": f"{CODE} Service", "type": "soins", "pole_id": pole["id"]})
    refuse("service choisi appartient à un autre établissement", "/e/uf",
           {"etablissement_id": nor, "service_id": S["srv"]["PIN:MED"]["id"], "libelle": f"{CODE} UF", "activite": "MCO"})
    refuse("UF choisie appartient à un autre établissement", "/e/magasin",
           {"etablissement_id": nor, "libelle": f"{CODE} Armoire", "type": "service", "role": "armoire",
            "uf_id": S["uf"]["PIN:MED"]["id"], "magasin_source_id": S["mag"]["NOR:RES"]["id"]})
