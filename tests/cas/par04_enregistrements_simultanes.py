"""Réglages enregistrés par plus de postes à la fois que le serveur n'a de connexions à la base (16) :
chacun aboutit. La réponse se lisait sur une deuxième connexion sans avoir rendu la première : le serveur se bloquait."""
import json
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from api import BASE, ok
from cas._aide import page

CODE = "PAR04"
TITRE = "Réglages enregistrés en même temps : chacun aboutit, le serveur continue de répondre"
THEME = "Paramètres"
A_VOIR = ["Paramètres : la page s'enregistre normalement"]
ENSEMBLE = 40


def construire(S):
    return {"_liens": [page("#parametres", "Paramètres")]}


def enregistrer(corps):
    """Statut ; un serveur bloqué ne répond pas dans le délai."""
    req = urllib.request.Request(BASE + "/parametres", data=json.dumps(corps).encode("utf-8"), method="PUT",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        r.read()
        return r.status


def verifier(S, R):
    valeur = next(p["valeur"] for p in ok("/parametres") if p["cle"] == "alerte_conservation")  # réenregistrée telle quelle
    with ThreadPoolExecutor(ENSEMBLE) as ensemble:
        assert set(ensemble.map(enregistrer, [{"alerte_conservation": valeur}] * ENSEMBLE)) == {200}
