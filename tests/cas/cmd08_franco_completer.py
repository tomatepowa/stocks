"""Franco et minimum de commande à la préparation : le catalogue d'un fournisseur dit, pour chaque article, la place
jusqu'à son maxi (de quoi anticiper pour atteindre le franco) ; les commandes déjà en préparation pour le magasin sont
listées, et le panier les complète au lieu d'en ouvrir une autre chez le même fournisseur. Passées avec un autre
fournisseur, elles rejoignent l'achat groupé."""
from api import creer, lire, ok, refuse
from cas._aide import lien, recevoir

CODE = "CMD08"
TITRE = "Savon commandé à part chez le fournisseur hygiène, sous son minimum ; les gants complètent la même commande, passée avec une autre"
THEME = "Commandes"
A_VOIR = ["Préparation des commandes, économat des Pins, fournisseur hygiène : jauge du minimum (200 €) et bouton « Compléter » dans le bas de page",
          "« Compléter » : les gants (stock 30, maxi 60) proposés à anticiper, les sacs (au-dessus du maxi) non",
          "Achat groupé de CMD08 : la commande du savon et des gants (complétée) et celle des sacs"]


def construire(S):
    hyg, autre = S["four"]["hygiene"]["id"], S["four"]["dm"]["id"]
    mag, etab = S["mag"]["PIN:ECO"], S["etab"]["PIN"]
    ctx = {"magasin_id": mag["id"], "etablissement_id": etab["id"]}
    arts = {}
    for cle, nom, stock, four in [("savon", "Savon doux", 5, hyg), ("gants", "Gants de ménage", 30, hyg), ("sacs", "Sacs poubelle", 70, autre)]:
        a = arts[cle] = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat",
                              famille_id=S["fam"]["economat:HYG"]["id"], designation=f"{CODE} {nom}", unite_stock="paquet")
        creer("article_fournisseur", article_id=a["id"], fournisseur_id=four, rang=1, prix_unitaire_ht=2, taux_tva=20)
        creer("article_magasin", magasin_id=mag["id"], article_id=a["id"], stock_mini=10, point_commande=10, stock_maxi=60)
        recevoir(S, "PIN:ECO", a["id"], stock, four, 2, f"{CODE} BL")
    catalogue = {l["id"]: l for l in ok(f"/achats?magasin_id={mag['id']}&etablissement_id={etab['id']}&fournisseur_id={hyg}&catalogue=oui&q={CODE}")["lignes"]}
    # Savon seul : une commande en préparation, sous le minimum du fournisseur.
    prepa = ok("/commandes", {**ctx, "lignes": [{"article_id": arts["savon"]["id"], "fournisseur_id": hyg, "nombre": 55}]})[0]
    brouillons = ok(f"/achats?magasin_id={mag['id']}&etablissement_id={etab['id']}&q={CODE}")["brouillons"]
    # Gants chez le même fournisseur et sacs ailleurs, validés d'un coup : les gants complètent la commande du savon.
    crees = ok("/commandes", {**ctx, "valider": True, "ajouter": {str(hyg): prepa["id"]}, "lignes": [
        {"article_id": arts["gants"]["id"], "fournisseur_id": hyg, "nombre": 30},
        {"article_id": arts["sacs"]["id"], "fournisseur_id": autre, "nombre": 10}]})
    return {"arts": {k: a["id"] for k, a in arts.items()}, "catalogue": catalogue, "brouillons": brouillons, "prepa": prepa["id"],
            "crees": crees, "_liens": [lien("achat", lire("achat", crees[0]["achat_id"]))] + [lien("commande", lire("commande", c["id"])) for c in crees]}


def verifier(S, R):
    hyg = S["four"]["hygiene"]["id"]
    cat = {int(k): v for k, v in R["catalogue"].items()}
    savon, gants = R["arts"]["savon"], R["arts"]["gants"]
    # Fournisseur hygiène : savon à commander (55 jusqu'au maxi), gants au-dessus du point mais 30 de place, sacs absents.
    assert set(cat) == {savon, gants}, cat
    assert (float(cat[savon]["besoin"]), float(cat[savon]["place"])) == (55, 55), cat[savon]
    assert (float(cat[gants]["besoin"]), float(cat[gants]["place"]), float(cat[gants]["cible"])) == (0, 30, 60), cat[gants]
    assert all(o["minimum"] is not None for o in cat[savon]["offres"] if o["fournisseur_id"] == hyg), cat[savon]["offres"]
    b = next(x for x in R["brouillons"] if x["id"] == R["prepa"])
    assert b["fournisseur_id"] == hyg and float(b["montant"]) == 110 and b["lignes"] == 1, b
    # Deux commandes : celle du savon complétée par les gants (validée, dans l'achat groupé), et celle des sacs.
    crees = {c["id"]: c for c in R["crees"]}
    assert len(crees) == 2 and R["prepa"] in crees and len({c["achat_id"] for c in crees.values()}) == 1, crees
    c = ok(f"/commandes/{R['prepa']}")
    assert c["statut"] == "validee" and {l["article_id"]: float(l["quantite"]) for l in c["lignes"]} == {savon: 55, gants: 30}, c
    assert c["achat"]["id"] == crees[R["prepa"]]["achat_id"], c["achat"]
    # Une commande validée ne se complète plus ainsi ; ni celle d'un autre fournisseur.
    ctx = {"magasin_id": S["mag"]["PIN:ECO"]["id"], "etablissement_id": S["etab"]["PIN"]["id"]}
    ligne = [{"article_id": gants, "fournisseur_id": hyg, "nombre": 1}]
    refuse("plus en préparation", "/commandes", {**ctx, "ajouter": {str(hyg): R["prepa"]}, "lignes": ligne})
    sacs = next(i for i in crees if i != R["prepa"])
    refuse("introuvable", "/commandes", {**ctx, "ajouter": {str(hyg): sacs}, "lignes": ligne})
