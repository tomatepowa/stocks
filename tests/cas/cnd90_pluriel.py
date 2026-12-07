"""Pluriel des unités en -eau, -au, -eu : « rouleaux », pas « rouleaus »."""
from api import lire

CODE = "CND90"
TITRE = "Libellé des conditionnements : « colis de 48 rouleaux », pas « rouleaus »"
THEME = "Conditionnements"
A_VOIR = ["Papier toilette (économat du groupe) : boîte d'achat « Colis de 48 rouleaux »"]


def construire(S):
    return {}


def verifier(S, R):
    k = lire("conditionnement", S["prix"]["ECO-GRP:papier:0"]["conditionnement_id"])
    assert k["libelle"] == "Colis de 48 rouleaux", f"libellé : {k['libelle']}"
