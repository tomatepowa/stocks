"""Le contrôle de contrat.py voit bien les écarts : sans cela, des types faux passeraient inaperçus."""
import pytest

import contrat
from api import RACINE

LOT = {"lot": "A", "peremption": None, "gtin": None, "produit": None, "ici": 1.5, "ailleurs": 0, "recu_le": None, "du_fournisseur": True}
LOTS = "/api/reception/lots?article_id=1"


def verifier(adresse, methode, corps, statut, reponse):
    contrat.verifier(RACINE, adresse, methode, corps, statut, reponse)


def test_appels_conformes(etat):
    verifier(LOTS, "GET", None, 200, [LOT])
    verifier("/api/commandes/attendues", "GET", None, 200, [])
    verifier("/api/e/article?%designation=x&~famille_id=3", "GET", None, 200, [])


@pytest.mark.parametrize("quoi, appel", {
    "il manque peremption": (LOTS, "GET", None, 200, [{k: v for k, v in LOT.items() if k != "peremption"}]),
    "[0].ici : number attendu": (LOTS, "GET", None, 200, [LOT | {"ici": "1.5"}]),
    "array attendu": (LOTS, "GET", None, 200, LOT),
    "statut 201 non décrit": (LOTS, "GET", None, 201, [LOT]),
    "paramètres inconnus : artcle_id": ("/api/reception/lots?artcle_id=1", "GET", None, 200, []),
    "champs inconnus : lignes[0].lott": ("/api/reception", "POST", {"lignes": [{"lott": "A"}]}, 200, []),
    "route absente": ("/api/nouveau", "GET", None, 200, []),
    "il manque": ("/api/e/article/1", "GET", None, 200, {"id": 1}),
}.items())
def test_ecarts_vus(etat, quoi, appel):
    with pytest.raises(contrat.Ecart) as e:
        verifier(*appel)
    assert quoi in str(e.value)
