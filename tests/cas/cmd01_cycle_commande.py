"""Cycle complet d'une commande fournisseur : préparation, validation, lignes figées, réception partielle, retour avec
remplacement, reliquat soldé, retour sans remplacement, réception soldée d'un coup."""
from api import appeler, lire, lister, modifier, ok, refuse
from cas._aide import lien

CODE = "CMD01"
TITRE = "Commande au grossiste : validée, reçue en deux fois, un retour remplacé, le reliquat soldé"
THEME = "Commandes"
A_VOIR = ["Deux commandes créées d'un coup (une par fournisseur) ; celle du laboratoire, restée en préparation, a été supprimée",
          "Commande du grossiste : furosémide reçu en deux lots (CMD01-A renvoyé puis remplacé, CMD01-B), reliquat soldé",
          "Chlorure de potassium : reçu en partie, le reste soldé en même temps que la réception",
          "Sur la commande : les retours au fournisseur et ce qu'ils ont fait au reste à livrer"]

PEREMPTION = "2029-06-30"


def construire(S):
    mag = S["mag"]["PIN:RES"]
    ctx = {"magasin_id": mag["id"], "etablissement_id": S["etab"]["PIN"]["id"]}
    gros = S["four"]["grossiste"]["id"]
    furo, kcl, para = S["art"]["MED-GRP:furo40"], S["art"]["MED-GRP:kcl"], S["art"]["MED-GRP:para500"]

    def ligne(art, prix, nombre):
        return {"article_id": art["id"], "fournisseur_id": prix["fournisseur_id"], "conditionnement_id": prix["conditionnement_id"],
                "nombre": nombre}

    crees = ok("/commandes", {**ctx, "lignes": [ligne(furo, S["prix"]["MED-GRP:furo40:grossiste"], 4),
                                                ligne(kcl, S["prix"]["MED-GRP:kcl:grossiste"], "2"),
                                                ligne(para, S["prix"]["MED-GRP:para500:0"], 1)]})
    assert len(crees) == 2 and all(c["statut"] == "brouillon" for c in crees), crees
    cde = next(c for c in crees if c["lignes"] == 2)
    autre = next(c for c in crees if c["lignes"] == 1)
    assert lire("commande", cde["id"])["fournisseur_id"] == gros

    # Compléter une commande en préparation : la quantité s'ajoute à la ligne.
    ok("/commandes", {"commande_id": cde["id"], "lignes": [ligne(furo, S["prix"]["MED-GRP:furo40:grossiste"], 1)]})
    d = ok(f"/commandes/{cde['id']}")
    l1 = next(l for l in d["lignes"] if l["article_id"] == furo["id"])
    l2 = next(l for l in d["lignes"] if l["article_id"] == kcl["id"])
    assert float(l1["nombre"]) == 5 and float(l1["quantite"]) == 150, l1

    def recevoir(l, quantite, lot, **plus):
        return {"magasin_destination_id": mag["id"], "fournisseur_id": gros, "document": f"{CODE} BL",
                "lignes": [{"article_id": l["article_id"], "quantite": quantite, "prix_unitaire": l["prix_unitaire"] or 1,
                            "lot": lot, "peremption": PEREMPTION, "commande_ligne_id": l["id"], **plus}]}

    refuse("pas validée", "/reception", recevoir(l1, 1, f"{CODE}-A"))
    ok(f"/commandes/{cde['id']}/valider", {})
    refuse("ne changent plus", f"/e/commande_ligne/{l1['id']}", {"nombre": 9}, "PUT")
    # Remise en préparation possible tant que rien n'est reçu, puis de nouveau validée.
    ok(f"/commandes/{cde['id']}/reprendre", {})
    ok(f"/commandes/{cde['id']}/valider", {})

    # Le contenu d'une boîte peut changer : la commande validée garde celui qu'elle a utilisé.
    k = lire("conditionnement", l1["conditionnement_id"])
    modifier("conditionnement", k["id"], nombre=float(k["nombre"]) + 5)
    assert lire("commande_ligne", l1["id"])["contenance"] == l1["contenance"], "contenance figée à la validation"
    modifier("conditionnement", k["id"], nombre=float(k["nombre"]))

    # Première livraison : une boîte, du lot A.
    r1 = ok("/reception", recevoir(l1, l1["contenance"], f"{CODE}-A"))
    d = ok(f"/commandes/{cde['id']}")
    assert d["statut"] == "partielle", d["statut"]
    refuse("soldez plutôt", f"/commandes/{cde['id']}/annuler", {})

    # Renvoyé au fournisseur, lié à la ligne : on attend son remplacement, la commande redevient « validée ».
    m = r1[0]
    ok("/bon", {"type": "retour_fournisseur", "fournisseur_id": gros, "motif": f"{CODE} : boîte abîmée", "lignes": [
        {"article_id": m["article_id"], "quantite": m["quantite"], "lot": m["lot"], "peremption": m["peremption"], "retour_de_id": m["id"],
         "magasin_source_id": m["magasin_destination_id"], "emplacement_source_id": m["emplacement_destination_id"],
         "proprietaire_id": m["proprietaire_destination_id"], "commande_ligne_id": l1["id"]}]})
    assert ok(f"/commandes/{cde['id']}")["statut"] == "validee"

    # Deuxième livraison : toute la ligne, lot B ; puis le reste du chlorure de potassium soldé avec sa réception.
    ok("/reception", recevoir(l1, l1["quantite"], f"{CODE}-B"))
    ok("/reception", {**recevoir(l2, l2["contenance"], f"{CODE}-K"), "solder": [l2["id"]]})
    d = ok(f"/commandes/{cde['id']}")
    assert d["statut"] == "terminee", d["statut"]

    # Une commande en préparation se supprime, lignes comprises.
    ok(f"/e/commande/{autre['id']}", methode="DELETE")
    return {"commande": cde["id"], "supprimee": autre["id"], "l1": l1["id"], "l2": l2["id"], "furo": furo["id"],
            "_liens": [lien("commande", lire("commande", cde["id"]))]}


def verifier(S, R):
    d = ok(f"/commandes/{R['commande']}")
    assert d["statut"] == "terminee", d["statut"]
    l1 = next(l for l in d["lignes"] if l["id"] == R["l1"])
    l2 = next(l for l in d["lignes"] if l["id"] == R["l2"])
    assert float(l1["recu"]) == float(l1["quantite"]) and float(l1["reste"]) == 0, l1
    assert l2["soldee"] and float(l2["recu"]) == float(l2["contenance"]) and float(l2["reste"]) == 0, l2
    assert len(d["retours"]) == 1, d["retours"]
    # Liste des lignes de commande : reçue entière, ou soldée (« n'arrivera pas ») même si le reste à livrer vaut 0.
    suivi = {l["id"]: l["suivi"] for l in lister("commande_ligne", commande_id=R["commande"])}
    assert suivi == {R["l1"]: "recue", R["l2"]: "soldee"}, suivi
    assert R["l2"] in [l["id"] for l in lister("commande_ligne", suivi="soldee")]
    assert R["commande"] not in [c["id"] for c in ok("/commandes/attendues")]
    assert appeler(f"/e/commande/{R['supprimee']}")[0] == 404, "la commande en préparation a été supprimée"
    # Stock : le lot A renvoyé, le lot B entier, le K reçu (une boîte).
    stock = {s["lot"]: float(s["quantite"]) for s in lister("stock", magasin_id=S["mag"]["PIN:RES"]["id"]) if (s["lot"] or "").startswith(CODE)}
    assert stock.get(f"{CODE}-A", 0) == 0 and stock[f"{CODE}-B"] == float(l1["quantite"]) and stock[f"{CODE}-K"] == float(l2["contenance"]), stock
    # Ce qui est figé le reste.
    refuse("ne changent plus", f"/e/commande_ligne/{R['l1']}", {"nombre": 9}, "PUT")
    refuse("soldez la ligne", f"/e/commande_ligne/{R['l1']}", methode="DELETE")
    refuse("annulez-la", f"/e/commande/{R['commande']}", methode="DELETE")
    refuse("ne changent plus", f"/e/article/{R['furo']}", {"unite_stock": "essai"}, "PUT")
    m = lister("mouvement", type="reception", commande_id=R["commande"])[0]
    refuse("ne se modifient pas", f"/e/mouvement/{m['id']}", {"quantite": 1}, "PUT")
