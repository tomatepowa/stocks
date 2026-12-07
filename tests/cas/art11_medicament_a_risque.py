"""Médicaments à risque : la liste de la PUI (sur l'article), complétée service par service (le chlorure de potassium
concentré n'est à risque qu'en médecine et au SMR). Posés par le socle ; le cas les vérifie."""
from api import lire, lister, refuse
from cas._aide import lien

CODE = "ART11"
TITRE = "Médicament à risque : liste de la PUI, et par service (chlorure de potassium en médecine et au SMR)"
THEME = "Articles"
A_VOIR = ["Énoxaparine, insuline, morphine : cochés « À risque (liste de la PUI) »",
          "Chlorure de potassium 10 % : pas sur la liste de la PUI, mais à risque en médecine polyvalente (Pins, Nord, Sud) et au SMR",
          "Pas en chirurgie orthopédique ni à la HAD"]

SERVICES_KCL = ["PIN:MED", "NOR:MED", "SUD:MED", "OLI:SMR"]


def construire(S):
    kcl = S["art"]["MED-GRP:kcl"]
    return {"_liens": [lien("article", kcl), lien("article", S["art"]["MED-GRP:enox4000"])]}


def verifier(S, R):
    for cle in ("enox4000", "insuline", "morphine"):
        assert lire("article", S["art"][f"MED-GRP:{cle}"]["id"])["a_risque"], f"{cle} : liste de la PUI"
    kcl = lire("article", S["art"]["MED-GRP:kcl"]["id"])
    assert not kcl["a_risque"], "le chlorure de potassium n'est pas sur la liste de la PUI"
    services = {r["service_id"] for r in lister("risque_service", article_id=kcl["id"])}
    assert services == {S["srv"][s]["id"] for s in SERVICES_KCL}, services
    assert S["srv"]["PIN:ORTHO"]["id"] not in services
    refuse("existe déjà", "/e/risque_service", {"article_id": kcl["id"], "service_id": S["srv"]["PIN:MED"]["id"]})
    # Un DMI propre aux Pins n'est à risque dans aucun service du Nord : le Nord ne l'utilise pas.
    dmi = S["art"]["DMI-PIN:stimulateur_biotronik"]
    refuse("n'utilise pas le référentiel", "/e/risque_service", {"article_id": dmi["id"], "service_id": S["srv"]["NOR:BLOC"]["id"]})
