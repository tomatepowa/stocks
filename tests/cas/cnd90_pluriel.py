"""Anomalie : pluriel des unités en -eau (« rouleaus »)."""
from api import lire

CODE = "CND90"
TITRE = "Libellé des conditionnements : « colis de 48 rouleaux », pas « rouleaus »"
THEME = "Conditionnements"
ANOMALIE = "pluriel_fr ajoute un « s » aux mots en -eau, -au, -eu : « Colis de 48 rouleaus », « Carton de 20 rouleaus »."
A_VOIR = ["Papier toilette (économat du groupe) : boîte d'achat « Colis de 48 rouleaux »"]


def construire(S):
    return {}


def verifier(S, R):
    k = lire("conditionnement", S["prix"]["ECO-GRP:papier:0"]["conditionnement_id"])
    assert k["libelle"] == "Colis de 48 rouleaux", f"libellé : {k['libelle']}"
