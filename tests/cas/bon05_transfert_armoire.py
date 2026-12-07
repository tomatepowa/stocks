"""Transfert (TRF) de la réserve vers une armoire de service. La réserve voit les armoires qu'elle approvisionne
(magasin d'approvisionnement) passées sous leur seuil ; celle d'un autre site ne les voit pas."""
from api import creer, lire, lister, ok
from cas._aide import PEREMPTION, lien, nouvel_article, recevoir

CODE = "BON05"
TITRE = "Armoire de médecine sous son seuil, signalée à la réserve qui l'approvisionne ; remplie par un transfert TRF"
THEME = "Bons"
A_VOIR = ["« BON05 Lidocaïne 1 % ampoule » : seuil 10 dans l'armoire de médecine des Pins, signalée « à remplir » à la réserve des Pins",
          "Transfert TRF de 20 ampoules de la réserve vers l'armoire : elle n'est plus à remplir"]


def construire(S):
    art = nouvel_article(S, CODE, "Lidocaïne 1 % ampoule", "ampoule")
    recevoir(S, "PIN:RES", art["id"], 50, S["four"]["grossiste"]["id"], 0.4, f"{CODE} BL", lot=f"{CODE}-A", peremption=PEREMPTION)
    seuil = creer("article_magasin", magasin_id=S["mag"]["PIN:ARM-MED"]["id"], article_id=art["id"], stock_mini=10, stock_maxi=20)
    avant = a_remplir(S, "PIN:RES", art["id"])
    m = ok("/bon", {"type": "transfert", "magasin_destination_id": S["mag"]["PIN:ARM-MED"]["id"], "lignes": [
        {"article_id": art["id"], "quantite": 20, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-A"}]})[0]
    return {"article": art["id"], "seuil": seuil["id"], "avant": avant, "transfert": m["id"], "bon": m["bon_id"],
            "_liens": [lien("bon", lire("bon", m["bon_id"]))]}


def a_remplir(S, lieu, article):
    return [x["id"] for x in lister("article_magasin", _a_remplir=S["mag"][lieu]["id"], article_id=article)]


def verifier(S, R):
    assert R["avant"] == [R["seuil"]], R["avant"]
    assert lire("bon", R["bon"])["code"].startswith("TRF")
    m = lire("mouvement", R["transfert"])
    assert m["proprietaire_destination_id"] == m["proprietaire_id"] == S["etab"]["PIN"]["id"] and not m["cession"], m
    stock = {s["magasin_id"]: float(s["quantite"]) for s in lister("stock", article_id=R["article"])}
    assert stock == {S["mag"]["PIN:RES"]["id"]: 30, S["mag"]["PIN:ARM-MED"]["id"]: 20}, stock
    assert a_remplir(S, "PIN:RES", R["article"]) == [], "armoire remplie"
    assert a_remplir(S, "NOR:RES", R["article"]) == [], "le Nord n'approvisionne pas cette armoire"
