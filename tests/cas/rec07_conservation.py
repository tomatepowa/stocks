"""Article réfrigéré rangé hors du frigo (ou ambiant mis au frigo) : la saisie reste possible, l'écran prévient
(alerte de conservation, réglage `alerte_conservation`)."""
from api import lire, lister, ok
from cas._aide import PEREMPTION, lien
from front import executer

CODE = "REC07"
TITRE = "Rocuronium (frigo) reçu à la réserve : accepté, avec l'alerte « À garder au réfrigérateur »"
THEME = "Réceptions"
A_VOIR = ["Rocuronium, lot REC07-A, reçu dans la réserve de la pharmacie des Pins (pas un frigo) : accepté",
          "En le rangeant sur une étagère : « À garder au réfrigérateur : … n'est pas un frigo » ; au frigo de la pharmacie : rien",
          "Du paracétamol vers le frigo : « À température ambiante : … est un frigo »"]


def construire(S):
    roc, prix = S["art"]["MED-GRP:rocuronium"], S["prix"]["MED-GRP:rocuronium:0"]
    m = ok("/reception", {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": prix["fournisseur_id"], "document": f"{CODE} BL",
                          "lignes": [{"article_id": roc["id"], "quantite": 10, "prix_unitaire": 2.9, "lot": f"{CODE}-A", "peremption": PEREMPTION}]})[0]
    return {"reception": m["reception_id"], "_liens": [lien("reception", lire("reception", m["reception_id"]))]}


def alerte(S, cle, mag, emp=None):
    return executer("preparer.js", "alerteConservation", lire("article", S["art"][cle]["id"]), S["mag"][mag]["id"],
                    S["emp"][emp]["id"] if emp else None)


def verifier(S, R):
    roc = S["art"]["MED-GRP:rocuronium"]["id"]
    assert sum(float(s["quantite"]) for s in lister("stock", article_id=roc, magasin_id=S["mag"]["PIN:RES"]["id"], lot=f"{CODE}-A")) == 10
    res, frigo = S["mag"]["PIN:RES"]["code"], S["emp"]["PIN:FRIGO"]["code"]
    # Le froid est une propriété de l'emplacement : la pharmacie sans emplacement n'est pas un frigo, son frigo l'est.
    assert alerte(S, "MED-GRP:rocuronium", "PIN:RES") == f"À garder au réfrigérateur : {res} n'est pas un frigo"
    assert alerte(S, "MED-GRP:rocuronium", "PIN:RES", "PIN:RES:1") == f"À garder au réfrigérateur : {S['emp']['PIN:RES:1']['code']} n'est pas un frigo"
    assert alerte(S, "MED-GRP:rocuronium", "PIN:RES", "PIN:FRIGO") == ""
    assert alerte(S, "MED-GRP:para500", "PIN:RES", "PIN:FRIGO") == f"À température ambiante : {frigo} est un frigo"
    assert alerte(S, "MED-GRP:para500", "PIN:RES") == ""
    # À la réception, le frigo de la pharmacie est l'emplacement proposé pour le rocuronium, pas pour le paracétamol.
    emps = lister("emplacement", magasin_id=S["mag"]["PIN:RES"]["id"], actif="true")
    assert executer("parametres.js", "emplacementDedie", lire("article", roc), emps)["id"] == S["emp"]["PIN:FRIGO"]["id"]
    assert executer("parametres.js", "emplacementDedie", lire("article", S["art"]["MED-GRP:para500"]["id"]), emps) is None
