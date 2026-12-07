"""Prix propre à un établissement, à côté du prix du groupe : l'établissement qui a négocié le sien le voit en
commande ; les autres gardent celui du groupe."""
from api import creer, lire, ok
from cas._aide import lien

CODE = "PRX02"
TITRE = "Prix propre aux Pins (1,80 €) à côté du prix du groupe (2,00 €) : chacun commande au sien"
THEME = "Tarifs"
A_VOIR = ["« PRX02 Liquide vaisselle, flacon 1 L » chez Fournisseur hygiène Test : 2,00 € pour le groupe, 1,80 € « pour Clinique des Pins »",
          "Préparation des commandes : 1,80 € aux Pins, 2,00 € au Nord"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:ENTR"]["id"],
                designation=f"{CODE} Liquide vaisselle, flacon 1 L", unite_stock="flacon")
    hyg = S["four"]["hygiene"]["id"]
    groupe = creer("article_fournisseur", article_id=art["id"], fournisseur_id=hyg, rang=1, prix_unitaire_ht=2.0, taux_tva=20)
    pin = creer("article_fournisseur", article_id=art["id"], fournisseur_id=hyg, etablissement_id=S["etab"]["PIN"]["id"], rang=1,
                prix_unitaire_ht=1.8, taux_tva=20)
    return {"article": art["id"], "groupe": groupe["id"], "pin": pin["id"], "_liens": [lien("article", lire("article", art["id"]))]}


def offre(S, etab, article):
    l = ok(f"/achats?magasin_id={S['mag'][etab + ':ECO']['id']}&etablissement_id={S['etab'][etab]['id']}&catalogue=oui&q={CODE}")["lignes"]
    ligne = next(x for x in l if x["id"] == article)
    return [(float(o["prix"]), o["tarif_commun"], o["tarif_id"]) for o in ligne["offres"]]


def verifier(S, R):
    assert lire("article_fournisseur", R["groupe"])["rang"] == 1, "deux portées : chacune garde son principal"
    assert offre(S, "PIN", R["article"]) == [(1.8, False, R["pin"])], offre(S, "PIN", R["article"])
    assert offre(S, "NOR", R["article"]) == [(2.0, True, R["groupe"])], offre(S, "NOR", R["article"])
    # Liste des tarifs du fournisseur : les deux, celui des Pins nommé.
    t = {x["id"]: x for x in ok(f"/tarifs?fournisseur_id={S['four']['hygiene']['id']}") if x["article_id"] == R["article"]}
    assert t[R["groupe"]]["pour"] is None and t[R["pin"]]["pour"] == "Clinique des Pins", t
