"""Un seul fournisseur principal (rang 1) par portée : le groupe, ou un établissement. En désigner un autre fait passer
l'ancien au rang 2 ; un prix propre à un établissement ne touche pas au principal du groupe."""
from api import creer, lire, lister, modifier
from cas._aide import lien

CODE = "PRX01"
TITRE = "Un seul fournisseur principal par portée : en désigner un autre fait passer l'ancien au rang 2"
THEME = "Tarifs"
A_VOIR = ["« PRX01 Essuie-mains papier, paquet » : Fournisseur DM Test principal (rang 1), Fournisseur hygiène Test passé au rang 2",
          "Prix propre aux Pins chez le Grossiste-répartiteur Test, principal pour les Pins seulement : celui du groupe reste au rang 1",
          "Le produit seul suffit à créer le prix : l'article s'en déduit, et l'ancien principal recule quand même"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:HYG"]["id"],
                designation=f"{CODE} Essuie-mains papier, paquet", unite_stock="paquet")
    four = S["four"]
    hyg = creer("article_fournisseur", article_id=art["id"], fournisseur_id=four["hygiene"]["id"], rang=1, prix_unitaire_ht=1.2, taux_tva=20)
    # Nouveau principal du groupe, désigné par son seul produit : l'ancien passe au rang 2.
    produit = lister("reference", article_id=art["id"])[0]
    dm = creer("article_fournisseur", reference_id=produit["id"], fournisseur_id=four["dm"]["id"], rang=1, prix_unitaire_ht=1.15, taux_tva=20)
    # Principal propre aux Pins : une autre portée.
    pin = creer("article_fournisseur", article_id=art["id"], fournisseur_id=four["grossiste"]["id"], etablissement_id=S["etab"]["PIN"]["id"],
                rang=1, prix_unitaire_ht=1.1, taux_tva=20)
    # Un second prix propre aux Pins, désigné principal à son tour : le précédent recule, celui du groupe ne bouge pas.
    pin2 = creer("article_fournisseur", article_id=art["id"], fournisseur_id=four["hygiene"]["id"], etablissement_id=S["etab"]["PIN"]["id"],
                 rang=3, prix_unitaire_ht=1.05, taux_tva=20)
    modifier("article_fournisseur", pin2["id"], rang=1)
    return {"article": art["id"], "hyg": hyg["id"], "dm": dm["id"], "pin": pin["id"], "pin2": pin2["id"],
            "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    rang = {k: lire("article_fournisseur", R[k])["rang"] for k in ("hyg", "dm", "pin", "pin2")}
    assert rang == {"hyg": 2, "dm": 1, "pin": 2, "pin2": 1}, rang
    assert lire("article_fournisseur", R["dm"])["article_id"] == R["article"], "article déduit du produit"
    principaux = [(f["etablissement_id"], f["id"]) for f in lister("article_fournisseur", article_id=R["article"]) if f["rang"] == 1 and f["actif"]]
    assert sorted(principaux, key=str) == sorted([(None, R["dm"]), (S["etab"]["PIN"]["id"], R["pin2"])], key=str), principaux
