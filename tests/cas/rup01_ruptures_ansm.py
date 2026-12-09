"""Ruptures, tensions et arrêts publiés par l'ANSM (fichier de disponibilité de la BDPM) : la vue « Articles en
rupture » d'un magasin montre les articles qu'il gère et dont un produit est touché, avec la fiche de l'ANSM, le stock,
la consommation et le nombre de jours qu'il tient, et les articles du livret que la BDPM dit équivalents. Le plan de
réapprovisionnement porte la même information, sur l'article et sur le produit de chaque fournisseur."""
from api import ok
from cas._aide import PEREMPTION, lien, page, recevoir, sortir

CODE = "RUP01"
TITRE = "Furosémide 40 mg en tension d'approvisionnement (ANSM) : signalé dans les ruptures de la Clinique des Pins et au réapprovisionnement"
THEME = "Commandes"
A_VOIR = ["Articles en rupture, réserve des Pins : « Furosémide 40 mg comprimé » en tension (lien vers la fiche de l'ANSM), ses jours de stock",
          "Réapprovisionnement : la même pastille « Tension d'approvisionnement » sur l'article et sur le prix du grossiste"]


def construire(S):
    furo = S["art"]["MED-GRP:furo40"]
    # Son propre lot, pour ne pas toucher aux lots des autres cas : 30 reçus, 10 sortis.
    recevoir(S, "PIN:RES", furo["id"], 30, S["four"]["grossiste"]["id"], 0.03, f"{CODE} BL", lot=f"{CODE}-A", peremption=PEREMPTION)
    sortir(S, "PIN:RES", "PIN:MED", furo["id"], 10, f"{CODE}-A")
    return {"article": furo["id"], "_liens": [page("#ruptures", "Articles en rupture"), lien("article", furo)]}


def verifier(S, R):
    mag, etab = S["mag"]["PIN:RES"]["id"], S["etab"]["PIN"]["id"]
    r = ok(f"/ruptures?magasin_id={mag}&etablissement_id={etab}&tous=oui")
    assert r["imports"].get("ref_disponibilite"), r["imports"]
    l = next(x for x in r["lignes"] if x["id"] == R["article"])
    d = l["disponibilite"]
    assert d["statut"] == 2 and d["libelle"].startswith("Tension") and d["lien"].startswith("https://ansm.sante.fr/"), d
    assert d["touches"] == d["produits"] == 1 and not l["manque"], l
    assert [p["disponibilite"]["statut"] for p in l["produits"]] == [2], l["produits"]
    # Une tension n'est pas une rupture : aucun article sans fiche ANSM n'apparaît sans « sans_stock ».
    assert all(x["disponibilite"] for x in r["lignes"]), r["lignes"]
    # Le plan de réapprovisionnement porte la fiche sur l'article et sur le produit de chaque fournisseur.
    a = ok(f"/achats?magasin_id={mag}&etablissement_id={etab}&catalogue=oui&q=Furos")
    p = next(x for x in a["lignes"] if x["id"] == R["article"])
    assert p["disponibilite"]["statut"] == 2 and all(o["disponibilite"]["statut"] == 2 for o in p["offres"]), p
