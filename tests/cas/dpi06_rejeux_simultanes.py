"""Messages sortants en erreur, rejoués par plus de postes à la fois que le serveur n'a de connexions à la base (16) : chacun a sa
réponse. Le rejeu gardait sa connexion pendant que l'envoi en demandait d'autres : le serveur se bloquait."""
import json
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from api import BASE
from cas._aide import page, sql

CODE = "DPI06"
TITRE = "Messages rejoués en même temps : chacun a sa réponse, le serveur continue de répondre"
THEME = "Dossier patient"
A_VOIR = ["Échanges avec le dossier patient : la page s'ouvre, aucun message de DPI06 n'y reste"]
ENSEMBLE = 40


def construire(S):
    return {"_liens": [page("#echanges", "Échanges")]}


def rejouer(message):
    """Réponse du rejeu ; un serveur bloqué ne répond pas dans le délai."""
    req = urllib.request.Request(BASE + "/echanges/rejouer", data=json.dumps({"id": int(message)}).encode("utf-8"),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


def verifier(S, R):
    # Messages sans connexion : remis en file, jamais envoyés nulle part. Effacés à la fin.
    messages = sql("with m as (insert into message_hl7 (sens, type, identifiant, statut, contenu) select 'sortant', 'DFT^P03', 'DPI06', 'erreur', '' "
                   f"from generate_series(1, {ENSEMBLE}) returning id) select string_agg(id::text, ',') from m").split("\n")[0].split(",")
    try:
        with ThreadPoolExecutor(ENSEMBLE) as ensemble:
            for rendu in ensemble.map(rejouer, messages):
                assert rendu == {"traites": 0, "erreurs": 1}, rendu
    finally:
        sql("delete from message_hl7 where identifiant = 'DPI06'")
