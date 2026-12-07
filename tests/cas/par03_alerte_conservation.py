"""Réglage `alerte_conservation` à « non » : plus d'alerte quand un article réfrigéré va hors du frigo. Le réglage est
changé le temps de la vérification, puis remis."""
from api import lire, ok
from cas._aide import page
from front import executer

CODE = "PAR03"
TITRE = "Alerte de conservation coupée : le rocuronium vers la réserve ne déclenche plus d'alerte (puis réglage remis)"
THEME = "Paramètres"
A_VOIR = ["Paramètres, « Alerte de conservation » : à « non », transférer du rocuronium vers la réserve ne montre plus d'alerte"]


def construire(S):
    return {"_liens": [page("#parametres", "Paramètres")]}


def alerte(S):
    return executer("preparer.js", "alerteConservation", lire("article", S["art"]["MED-GRP:rocuronium"]["id"]), S["mag"]["PIN:RES"]["id"])


def verifier(S, R):
    assert alerte(S) != "", "alerte active par défaut"
    ok("/parametres", {"alerte_conservation": "non"}, "PUT")
    try:
        coupee = alerte(S)
    finally:
        ok("/parametres", {"alerte_conservation": "oui"}, "PUT")
    assert coupee == "", coupee
    assert alerte(S) != "", "réglage remis"
