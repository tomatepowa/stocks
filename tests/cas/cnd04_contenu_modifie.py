"""Le contenu d'une boîte se modifie (le fournisseur passe de 10 à 12) : les commandes validées et les mouvements déjà
enregistrés gardent la contenance qu'ils ont utilisée ; les suivants prennent la nouvelle."""
from api import creer, lire, lister, modifier, ok
from cas._aide import lien, nouvel_article, recevoir

CODE = "CND04"
TITRE = "Boîte passée de 10 à 12 : la commande et la réception d'avant gardent 10, la réception d'après compte 12"
THEME = "Conditionnements"
A_VOIR = ["« CND04 Éponges lavettes » : boîte de 12 aujourd'hui ; commande validée de 3 boîtes de 10 (30), "
          "réception CND04 BL 1 de 2 boîtes de 10 (20), réception CND04 BL 2 d'une boîte de 12"]


def construire(S):
    art = nouvel_article(S, CODE, "Éponges lavettes", "éponge", ref="ECO-GRP", famille="economat:ENTR")
    boite = ok("/conditionnement", {"texte": "boîte de 10", "article_id": art["id"]})
    hyg = S["four"]["hygiene"]["id"]
    creer("article_fournisseur", article_id=art["id"], fournisseur_id=hyg, rang=1, conditionnement_id=boite["id"], prix_unitaire_ht=5, taux_tva=20)
    cde = ok("/commandes", {"magasin_id": S["mag"]["PIN:ECO"]["id"], "etablissement_id": S["etab"]["PIN"]["id"], "valider": True, "lignes": [
        {"article_id": art["id"], "fournisseur_id": hyg, "conditionnement_id": boite["id"], "nombre": 3}]})[0]
    avant = recevoir(S, "PIN:ECO", art["id"], None, hyg, None, f"{CODE} BL 1", conditionnement_id=boite["id"], nombre=2, prix_achat=5)
    modifier("conditionnement", boite["id"], nombre=12)
    apres = recevoir(S, "PIN:ECO", art["id"], None, hyg, None, f"{CODE} BL 2", conditionnement_id=boite["id"], nombre=1, prix_achat=6)
    return {"article": art["id"], "boite": boite["id"], "commande": cde["id"], "avant": avant["id"], "apres": apres["id"],
            "_liens": [lien("article", lire("article", art["id"])), lien("commande", lire("commande", cde["id"]))]}


def verifier(S, R):
    assert float(lire("conditionnement", R["boite"])["quantite"]) == 12
    l = ok(f"/commandes/{R['commande']}")["lignes"][0]
    assert (float(l["contenance"]), float(l["quantite"])) == (10, 30), l
    a, b = lire("mouvement", R["avant"]), lire("mouvement", R["apres"])
    assert (float(a["contenance"]), float(a["quantite"]), float(a["prix_unitaire"])) == (10, 20, 0.5), a
    assert (float(b["contenance"]), float(b["quantite"]), float(b["prix_unitaire"])) == (12, 12, 0.5), b
    assert sum(float(s["quantite"]) for s in lister("stock", article_id=R["article"])) == 32
