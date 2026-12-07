"""Chaque circuit a ses magasins : l'économat ne se reçoit pas dans un magasin de PUI, ni un médicament à l'économat
ou dans une armoire de service."""
from api import refuse
from cas._aide import PEREMPTION

CODE = "REC04"
TITRE = "Bon magasin : économat refusé à la PUI, médicament refusé à l'économat et dans une armoire"
THEME = "Réceptions"
A_VOIR = ["Réceptionner du papier toilette dans la réserve de la pharmacie des Pins : refusé",
          "Réceptionner du paracétamol à l'économat ou dans l'armoire de médecine : refusé"]


def construire(S):
    return {}


def corps(S, mag, cle, **ligne):
    return {"magasin_destination_id": S["mag"][mag]["id"], "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} BL",
            "lignes": [{"article_id": S["art"][cle]["id"], "quantite": 1, "prix_unitaire": 1, **ligne}]}


def verifier(S, R):
    refuse("se reçoit dans un magasin d'économat", "/reception", corps(S, "PIN:RES", "ECO-GRP:papier"))
    para = {"lot": f"{CODE}-A", "peremption": PEREMPTION}
    refuse("se reçoit dans un magasin de PUI", "/reception", corps(S, "PIN:ECO", "MED-GRP:para500", **para))
    refuse("approvisionné par", "/reception", corps(S, "PIN:ARM-MED", "MED-GRP:para500", **para))
