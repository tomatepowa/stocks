"""Magasin partagé : l'économat du Nord garde aussi du stock du Sud. Le propriétaire se précise à la réception, et
en sortie quand le même article appartient aux deux."""
from api import creer, lire, lister, refuse
from cas._aide import lien, recevoir

CODE = "ORG05"
TITRE = "Magasin partagé : l'économat du Nord garde du stock du Sud ; le propriétaire se précise"
THEME = "Organisation"
A_VOIR = ["Économat du Nord partagé avec la Clinique du Sud (fiche magasin, « Partagé avec »)",
          "Papier toilette reçu en deux lignes (document ORG05 BL) : 48 au Nord, 96 au Sud, dans le même magasin",
          "Sortir ce papier sans dire à qui il appartient est refusé : précisez le propriétaire",
          "L'économat des Pins, non partagé, refuse de garder du stock du Sud"]


def construire(S):
    mag = S["mag"]["NOR:ECO"]
    partage = creer("magasin_partage", magasin_id=mag["id"], etablissement_id=S["etab"]["SUD"]["id"],
                    motif=f"{CODE} : économat commun aux deux cliniques")
    papier, prix = S["art"]["ECO-GRP:papier"], S["prix"]["ECO-GRP:papier:0"]
    recevoir(S, "NOR:ECO", papier["id"], 48, prix["fournisseur_id"], 0.28, f"{CODE} BL")
    recevoir(S, "NOR:ECO", papier["id"], 96, prix["fournisseur_id"], 0.28, f"{CODE} BL",
             proprietaire_destination_id=S["etab"]["SUD"]["id"])
    return {"partage": partage["id"], "papier": papier["id"], "_liens": [lien("magasin", lire("magasin", mag["id"]))]}


def verifier(S, R):
    mag, papier = S["mag"]["NOR:ECO"]["id"], R["papier"]
    proprio = {s["proprietaire_id"]: float(s["quantite"]) for s in lister("stock", magasin_id=mag, article_id=papier)}
    assert proprio == {S["etab"]["NOR"]["id"]: 48, S["etab"]["SUD"]["id"]: 96}, proprio
    refuse("précisez le propriétaire", "/bon", {"type": "sortie", "uf_id": S["uf"]["NOR:LOG"]["id"], "lignes": [
        {"article_id": papier, "quantite": 1, "magasin_source_id": mag}]})
    prix = S["prix"]["ECO-GRP:papier:0"]
    refuse("ne garde pas de stock pour", "/reception", {
        "magasin_destination_id": S["mag"]["PIN:ECO"]["id"], "fournisseur_id": prix["fournisseur_id"], "document": f"{CODE} refus",
        "lignes": [{"article_id": papier, "quantite": 1, "prix_unitaire": 0.28, "proprietaire_destination_id": S["etab"]["SUD"]["id"]}]})
