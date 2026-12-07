"""Besoins à commander : un article au point de commande est proposé jusqu'au maxi, moins ce qui est déjà en commande ;
un article au-dessus de son point de commande n'est pas proposé."""
from api import creer, lire, ok
from cas._aide import lien, recevoir

CODE = "CMD03"
TITRE = "Besoins : stock 15, point de commande 20, maxi 60 → 45 proposés ; 5 déjà commandés → 40"
THEME = "Commandes"
A_VOIR = ["Préparation des commandes, économat des Pins, en tapant CMD03 :",
          "« CMD03 Lingettes désinfectantes » : stock 15, en commande 5, besoin 40 (jusqu'au maxi de 60)",
          "« CMD03 Essuie-tout » : stock 30 au-dessus du point de commande (20), pas proposé"]


def construire(S):
    hyg = S["four"]["hygiene"]["id"]
    mag, etab = S["mag"]["PIN:ECO"], S["etab"]["PIN"]
    arts = {}
    for cle, nom, stock in [("lingettes", "Lingettes désinfectantes", 15), ("essuie", "Essuie-tout", 30)]:
        a = arts[cle] = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat",
                              famille_id=S["fam"]["economat:HYG"]["id"], designation=f"{CODE} {nom}", unite_stock="paquet")
        creer("article_fournisseur", article_id=a["id"], fournisseur_id=hyg, rang=1, prix_unitaire_ht=1.5, taux_tva=20)
        creer("article_magasin", magasin_id=mag["id"], article_id=a["id"], stock_mini=10, point_commande=20, stock_maxi=60)
        recevoir(S, "PIN:ECO", a["id"], stock, hyg, 1.5, f"{CODE} BL")
    avant = besoins(S)
    cde = ok("/commandes", {"magasin_id": mag["id"], "etablissement_id": etab["id"], "lignes": [
        {"article_id": arts["lingettes"]["id"], "fournisseur_id": hyg, "nombre": 5}]})[0]
    return {"arts": {k: a["id"] for k, a in arts.items()}, "avant": avant, "commande": cde["id"],
            "_liens": [lien("article", lire("article", a["id"])) for a in arts.values()] + [lien("commande", lire("commande", cde["id"]))]}


def besoins(S):
    r = ok(f"/achats?magasin_id={S['mag']['PIN:ECO']['id']}&etablissement_id={S['etab']['PIN']['id']}&q={CODE}")
    return {l["id"]: {k: float(l[k] or 0) for k in ("stock", "en_commande", "point", "maxi", "besoin")} for l in r["lignes"]}


def verifier(S, R):
    lin, ess = R["arts"]["lingettes"], R["arts"]["essuie"]
    avant = {int(k): v for k, v in R["avant"].items()}
    assert list(avant) == [lin], f"seules les lingettes sont sous le point de commande : {avant}"
    assert avant[lin] == {"stock": 15, "en_commande": 0, "point": 20, "maxi": 60, "besoin": 45}, avant
    apres = besoins(S)
    assert list(apres) == [lin] and apres[lin]["en_commande"] == 5 and apres[lin]["besoin"] == 40, apres
    # Le catalogue montre aussi l'essuie-tout, sans besoin.
    tout = ok(f"/achats?magasin_id={S['mag']['PIN:ECO']['id']}&etablissement_id={S['etab']['PIN']['id']}&q={CODE}&catalogue=oui")["lignes"]
    assert {l["id"]: float(l["besoin"]) for l in tout} == {lin: 40, ess: 0}, tout
