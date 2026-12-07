"""Unité de stock, nature et référentiel d'un article : libres tant qu'il n'a ni commande ni mouvement, figés ensuite."""
from api import creer, lire, modifier, ok, refuse
from cas._aide import lien

CODE = "ART09"
TITRE = "Unité de stock, nature et référentiel figés après la première commande ou le premier mouvement"
THEME = "Articles"
A_VOIR = ["« ART09 Essuie-mains pliés en Z, paquet » : une commande en préparation à l'économat des Pins ; son unité ne change plus",
          "« ART09 Sacs à déchets 30 L, rouleau » : reçu à l'économat des Pins ; son unité, sa nature et son référentiel ne changent plus",
          "Avant cela, l'unité de stock se modifiait librement"]


def nouvel_article(S, designation, unite, conditionnement, prix):
    a = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", designation=designation, unite_stock=unite)
    # Libre tant que rien ne l'utilise.
    modifier("article", a["id"], unite_stock="unité")
    modifier("article", a["id"], unite_stock=unite)
    k = ok("/conditionnement", {"texte": conditionnement, "article_id": a["id"]})
    p = creer("article_fournisseur", article_id=a["id"], fournisseur_id=S["four"]["hygiene"]["id"], conditionnement_id=k["id"],
              rang=1, prix_unitaire_ht=prix, taux_tva=20)
    return a, p


def construire(S):
    mag, etab = S["mag"]["PIN:ECO"]["id"], S["etab"]["PIN"]["id"]
    essuie, p = nouvel_article(S, f"{CODE} Essuie-mains pliés en Z, paquet", "paquet", "carton de 20", 24.0)
    cde = ok("/commandes", {"magasin_id": mag, "etablissement_id": etab, "lignes": [
        {"article_id": essuie["id"], "fournisseur_id": p["fournisseur_id"], "conditionnement_id": p["conditionnement_id"], "nombre": 2}]})[0]
    sacs, _ = nouvel_article(S, f"{CODE} Sacs à déchets 30 L, rouleau", "rouleau", "carton de 50", 40.0)
    ok("/reception", {"magasin_destination_id": mag, "fournisseur_id": S["four"]["hygiene"]["id"], "document": f"{CODE} BL",
                      "lignes": [{"article_id": sacs["id"], "quantite": 10, "prix_unitaire": 0.8}]})
    return {"essuie": essuie["id"], "sacs": sacs["id"], "commande": cde["id"],
            "_liens": [lien("article", lire("article", essuie["id"])), lien("article", lire("article", sacs["id"])),
                       lien("commande", lire("commande", cde["id"]))]}


def verifier(S, R):
    fige = "ne changent plus"
    refuse(fige, f"/e/article/{R['essuie']}", {"unite_stock": "liasse"}, "PUT")
    for champs in ({"unite_stock": "unité"}, {"nature": "dm"}, {"referentiel_id": S["ref"]["ECO-OLI"]["id"]}):
        refuse(fige, f"/e/article/{R['sacs']}", champs, "PUT")
    a = lire("article", R["sacs"])
    assert (a["unite_stock"], a["nature"], a["referentiel_id"]) == ("rouleau", "economat", S["ref"]["ECO-GRP"]["id"]), a
    assert lire("article", R["essuie"])["unite_stock"] == "paquet"
