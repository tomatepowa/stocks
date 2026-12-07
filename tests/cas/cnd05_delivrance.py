"""Délivrance au niveau réglé sur l'article (`niveau_delivrance`), pris chez le produit qui sort : une sortie saisie en
nombre de boîtes compte la boîte de ce produit-là."""
from api import creer, lire, modifier, ok
from cas._aide import lien, nouvel_article, recevoir, sortir

CODE = "CND05"
TITRE = "Délivrance à la boîte : 2 boîtes du produit A = 20 compresses, 2 boîtes du produit B = 40"
THEME = "Conditionnements"
A_VOIR = ["« CND05 Compresse non tissée 7,5 x 7,5 cm » : produit Fabricant Test A en boîtes de 10, Fabricant Test B en boîtes de 20 ; délivrance au niveau 1",
          "Sorties vers la médecine : 2 boîtes du lot CND05-A (20), 2 boîtes du lot CND05-B (40)"]


def construire(S):
    art = nouvel_article(S, CODE, "Compresse non tissée 7,5 x 7,5 cm", "compresse", ref="DM-MCO", famille="dm:PANS")
    prods = {}
    for k, n in (("A", 10), ("B", 20)):
        p = prods[k] = creer("reference", article_id=art["id"], laboratoire=f"Fabricant Test {k}")
        ok("/conditionnement", {"texte": f"boîte de {n}", "reference_id": p["id"]})
        recevoir(S, "PIN:RES", art["id"], 100, S["four"]["dm"]["id"], 0.05, f"{CODE} BL", lot=f"{CODE}-{k}", reference_id=p["id"])
    modifier("article", art["id"], niveau_delivrance=1)
    m = {k: sortir(S, "PIN:RES", "PIN:MED", art["id"], None, f"{CODE}-{k}", nombre=2)["id"] for k in prods}
    return {"article": art["id"], "produits": {k: p["id"] for k, p in prods.items()}, "sorties": m,
            "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    for k, attendu in (("A", 20), ("B", 40)):
        m = lire("mouvement", R["sorties"][k])
        k_ = lire("conditionnement", m["conditionnement_id"])
        assert (float(m["quantite"]), float(m["contenance"]), m["reference_id"], k_["reference_id"]) == \
            (attendu, attendu / 2, R["produits"][k], R["produits"][k]), (k, m)
