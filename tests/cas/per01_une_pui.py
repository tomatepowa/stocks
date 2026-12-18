"""Un préparateur dont le profil est donné sur la PUI des Pins : il n'y voit, et n'y écrit, que ce qui la concerne."""
from api import ok, stock
from cas._aide import lien, nouvel_article, page, recevoir
from cas._comptes import Poste, compte, livre

CODE = "PER01"
TITRE = "Profil donné sur une PUI : stock, mouvements, commandes et réceptions des autres absents ; y écrire est refusé ; un transfert vers eux reste possible"
THEME = "Périmètre"
A_VOIR = ["Comptes et profils : « per01 » est Préparateur sur la PUI des Pins", "Connecté par « per01 », le stock du Nord n'apparaît nulle part"]


def construire(S):
    art, f = nouvel_article(S, CODE, "Glucose", "flacon"), S["four"]["grossiste"]["id"]
    ici = recevoir(S, "PIN:RES", art["id"], 10, f, 1, f"{CODE} Pins", lot="P", peremption="2029-06-30")
    la = recevoir(S, "NOR:RES", art["id"], 20, f, 3, f"{CODE} Nord", lot="N", peremption="2029-06-30")
    compte("per01", "Pins", "PER01", livre("Préparateur", "pui", S["pui"]["PIN"]))
    compte("per01-gerant", "Gérant Pins", "PER01", livre("Pharmacien gérant", "pui", S["pui"]["PIN"]), livre("Cadre de service"))
    return {"art": art, "ici": ici, "la": la, "_liens": [lien("article", art), page("#comptes", "Comptes et profils")]}


def verifier(S, R):
    p, gerant, a, ici, la = Poste().connecter("per01"), Poste().connecter("per01-gerant"), R["art"]["id"], R["ici"], R["la"]
    pins, nord, hors = S["mag"]["PIN:RES"]["id"], S["mag"]["NOR:RES"]["id"], "Hors de votre périmètre"
    assert nord not in p("/moi")[1]["magasins"] and pins in p("/moi")[1]["magasins"] and ok("/moi")["magasins"] is None

    # Lire : les siens seulement, par les listes, les fiches, les rapports et l'historique.
    siens = set(p("/moi")[1]["magasins"])
    assert {s["magasin_id"] for s in p(f"/e/stock?article_id={a}")[1]} == {pins}
    for m in p("/e/mouvement")[1]:
        assert {m["magasin_source_id"], m["magasin_destination_id"]} & siens, m
    assert {c["magasin_id"] for c in p("/e/commande")[1]} <= siens and {s["magasin_id"] for s in p("/vue_stock")[1]} <= siens
    assert p(f"/e/reception/{ici['reception_id']}")[0] == 200 and p(f"/e/reception/{la['reception_id']}")[0] == 404
    assert p(f"/journal/reception/{ici['reception_id']}")[0] == 200 and p(f"/journal/reception/{la['reception_id']}")[0] == 404
    assert [x["lot"] for x in p("/rappel?lot=N")[1]["mouvements"]] == []
    serie = {"series": [{"article_id": a}]}
    assert p("/evolution", serie)[1]["series"][0]["stock"] == stock(a, magasin_id=pins)
    # Les articles, le livret et la structure sont à tout le groupe.
    assert p(f"/e/article/{a}")[0] == p(f"/e/magasin/{nord}")[0] == 200

    # Écrire : chez soi.
    def entree(mag):
        return {"magasin_destination_id": mag, "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} essai",
                "lignes": [{"article_id": a, "quantite": 1, "prix_unitaire": 1, "lot": "P", "peremption": "2029-06-30"}]}

    def bon(genre, mag, **champs):
        return {"type": genre, **champs, "lignes": [{"article_id": a, "quantite": 1, "magasin_source_id": mag, "lot": "P" if mag == pins else "N"}]}
    assert p("/reception", entree(pins))[0] < 300
    statut, r = p("/reception", entree(nord))
    assert statut == 403 and hors in r, r
    uf = S["uf"]["NOR:MED"]["id"]
    avant = stock(a, magasin_id=nord)
    statut, r = p("/bon", bon("sortie", nord, uf_id=uf))
    assert statut >= 400 and stock(a, magasin_id=nord) == avant, r
    # Vers un autre site : la marchandise part de chez soi, et y entre.
    statut, r = p("/bon", bon("transfert", pins, magasin_destination_id=nord))
    assert statut < 300, r
    assert stock(a, magasin_id=nord) == avant + 1
    r = p(f"/registre?pui_id={S['pui']['LIT']['id']}&du=2026-01-01&au=2030-01-01")
    assert r[0] == 403 and hors in r[1]
    assert p(f"/registre?pui_id={S['pui']['PIN']['id']}&du=2026-01-01&au=2030-01-01")[0] == 200

    # Le gérant d'une PUI règle la sienne ; ce qui est commun au groupe demande un profil donné partout.
    droits = gerant("/moi")[1]["droits"]
    assert "PuiRegler" in droits and "ArticlesGerer" not in droits
    assert gerant(f"/e/article/{a}", {"observations": "x"}, "PUT") == (403, "Vous n'avez pas le droit de : gérer les articles")
    tel = {"pharmacien_gerant": S["pui"]["PIN"]["pharmacien_gerant"]}
    assert gerant(f"/e/pui/{S['pui']['PIN']['id']}", tel, "PUT")[0] == 200 and gerant(f"/e/pui/{S['pui']['LIT']['id']}", tel, "PUT")[0] in (403, 404)
    # Un autre profil donné partout (cadre de service) montre tout le stock, mais n'y laisse pas écrire.
    assert gerant("/moi")[1]["magasins"] is None and {s["magasin_id"] for s in gerant(f"/e/stock?article_id={a}")[1]} == {pins, nord}
    assert gerant("/bon", bon("sortie", nord, uf_id=uf))[0] >= 400
    # Les prix du groupe se lisent ; ils ne se changent pas depuis un seul site.
    prix = S["prix"]["MED-GRP:para500:0"]
    assert gerant(f"/e/article_fournisseur/{prix['id']}")[0] == 200
    assert gerant(f"/e/article_fournisseur/{prix['id']}", {"rang": prix["rang"]}, "PUT")[0] in (403, 404)
