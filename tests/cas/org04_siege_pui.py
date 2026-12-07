"""Le siège d'une PUI est un établissement qu'elle dessert, et ne la quitte pas sans changement de siège."""
from api import lire, refuse
from cas._aide import lien

CODE = "ORG04"
TITRE = "Siège d'une PUI : desservi par elle, il ne quitte pas sa PUI sans changement de siège"
THEME = "Organisation"
A_VOIR = ["PUI centrale du Littoral : son siège est la Clinique du Nord",
          "Désigner la Clinique des Pins comme siège du Littoral est refusé : le Littoral ne la dessert pas",
          "Rattacher la Clinique du Nord à une autre PUI est refusé : elle est le siège de la sienne"]


def construire(S):
    return {"_liens": [lien("pui", S["pui"]["LIT"]), lien("etablissement", S["etab"]["NOR"])]}


def verifier(S, R):
    lit = S["pui"]["LIT"]["id"]
    refuse("desservi par cette PUI", f"/e/pui/{lit}", {"etablissement_siege_id": S["etab"]["PIN"]["id"]}, "PUT")
    refuse("siège de sa PUI", f"/e/etablissement/{S['etab']['NOR']['id']}", {"pui_id": S["pui"]["PIN"]["id"]}, "PUT")
    assert lire("pui", lit)["etablissement_siege_id"] == S["etab"]["NOR"]["id"]
