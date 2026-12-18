"""Colis refusés en même temps, plus nombreux que les connexions du serveur à la base (16) : chacun reçoit son motif. Chaque refus
demandait une deuxième connexion en gardant la première ; seize refus ensemble s'attendaient les uns les autres, et le serveur ne
répondait plus à personne."""
import json
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from api import BASE, stock
from cas._aide import nouvel_article

CODE = "REC11"
TITRE = "Colis refusés en même temps : chacun reçoit son motif, le serveur continue de répondre"
THEME = "Réceptions"
A_VOIR = ["« REC11 Chlorure de sodium 0,9 % » : aucun stock, aucune réception (tous les colis ont été refusés)"]
ENSEMBLE = 40


def construire(S):
    return {"article": nouvel_article(S, CODE, "Chlorure de sodium 0,9 %", "poche")["id"]}


def refus(corps):
    """Statut et message d'une réception refusée ; un serveur bloqué ne répond pas dans le délai."""
    req = urllib.request.Request(BASE + "/reception", data=json.dumps(corps).encode("utf-8"), headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))["erreur"]


def verifier(S, R):
    corps = {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} BL",
             "lignes": [{"article_id": R["article"], "quantite": 0, "prix_unitaire": 1, "lot": f"{CODE}-A", "peremption": "2029-06-30"}]}
    with ThreadPoolExecutor(ENSEMBLE) as ensemble:
        for statut, message in ensemble.map(refus, [corps] * ENSEMBLE):
            assert statut == 400 and message.startswith("Ligne 1 (") and f"{CODE} Chlorure de sodium" in message, (statut, message)
            assert message.endswith("Rien n'a été enregistré."), message
    assert stock(R["article"]) == 0
