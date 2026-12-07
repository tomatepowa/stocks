"""Codes attribués par les compteurs, propres à chaque établissement ; jamais saisis, jamais modifiés."""
from api import appeler, creer, lire, lister, modifier
from cas._aide import lien

CODE = "ORG02"
TITRE = "Codes attribués par les compteurs de chaque établissement ; un code ne se saisit ni ne se modifie"
THEME = "Organisation"
A_VOIR = ["Magasins des Pins : PIN-MAG01, PIN-MAG02… ; du Nord : NOR-MAG01… (compteurs par établissement)",
          "Service « ORG02 Consultation externe » du SMR : code OLI-SRV…, bien qu'un code « SAISI » ait été envoyé",
          "Envoyer un code seul est refusé ; avec d'autres champs, il est ignoré : le code reste celui du compteur"]


def construire(S):
    srv = creer("service", etablissement_id=S["etab"]["OLI"]["id"], code="SAISI", libelle=f"{CODE} Consultation externe",
                type="soins")
    return {"service": srv["id"], "_liens": [lien("service", lire("service", srv["id"]))]}


def verifier(S, R):
    srv = lire("service", R["service"])
    assert srv["code"].startswith("OLI-SRV"), srv["code"]
    for k in ("PIN", "NOR", "SUD", "OLI", "GAR"):
        codes = [m["code"] for m in lister("magasin", etablissement_id=S["etab"][k]["id"])]
        assert codes and all(c.startswith(f"{k}-MAG") for c in codes), codes
    # Le code seul : refusé (aucun champ modifiable). Avec d'autres champs : ignoré, les autres s'appliquent.
    assert appeler(f"/e/service/{R['service']}", {"code": "AUTRE"}, "PUT")[0] == 400
    assert lire("service", R["service"])["code"] == srv["code"], "le code a changé"
    m = lire("magasin", S["mag"]["PIN:RES"]["id"])
    modifier("magasin", m["id"], code="AUTRE", libelle=m["libelle"])
    assert lire("magasin", m["id"])["code"] == m["code"], "le code a changé"
