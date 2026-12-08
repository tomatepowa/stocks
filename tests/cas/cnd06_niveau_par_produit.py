"""Le niveau appartient au conditionnement du produit, pas à sa forme : une boîte est au niveau 1 chez l'un, au niveau 2
chez l'autre (boîte de 10 sachets). Un plus petit glisse sous celui qui tient sa place ; déplacé, un niveau garde ce
qu'il contient en unités de stock."""
from api import creer, lire, modifier, ok, refuse
from cas._aide import lien

CODE = "CND06"
TITRE = "Sachet au niveau 1, boîte au niveau 2 : le niveau se choisit produit par produit"
THEME = "Conditionnements"
A_VOIR = ["« CND06 Poudre d'essai » (unité de stock : sachet) : produit Fabricant Test A, sachet de 1 → boîte de 10 sachets → carton de 12 boîtes",
          "Produit Fabricant Test B : boîte de 20 créée d'abord, puis un étui de 5 glissé dessous (boîte de 4 étuis de 5)",
          "Produit Fabricant Test C : boîte de 30 déplacée au niveau 2 (elle contient toujours 30 sachets), puis un sachet de 3 posé au niveau 1"]


def construire(S):
    a = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:ENTR"]["id"],
              designation=f"{CODE} Poudre d'essai", unite_stock="sachet")
    # Produit A : décrit en entier ; la boîte, qui contient des sachets, monte au niveau 2.
    pa = creer("reference", article_id=a["id"], laboratoire="Fabricant Test A")
    boite = ok("/conditionnement", {"texte": "boîte de 10 sachets de 1", "reference_id": pa["id"]})
    sachet = lire("conditionnement", boite["contenu_id"])
    assert (sachet["niveau"], boite["niveau"], float(boite["quantite"])) == (1, 2, 10), (sachet, boite)
    assert ok("/conditionnement", {"texte": "boîte de 10", "reference_id": pa["id"]})["id"] == boite["id"], "retrouvée à son niveau"
    carton = ok("/conditionnement", {"texte": "carton de 12", "reference_id": pa["id"]})
    assert (carton["niveau"], carton["contenu_id"], float(carton["quantite"])) == (3, boite["id"], 120), carton
    refuse("trois niveaux", "/conditionnement", {"texte": "palette de 40", "reference_id": pa["id"]})
    # Produit B : la boîte d'abord, puis un étui plus petit, qui glisse dessous.
    pb = creer("reference", article_id=a["id"], laboratoire="Fabricant Test B")
    b20 = ok("/conditionnement", {"texte": "boîte de 20", "reference_id": pb["id"]})
    etui = ok("/conditionnement", {"texte": "étui de 5", "reference_id": pb["id"]})
    refuse("déjà ce niveau", "/conditionnement", {"texte": "paquet de 3", "reference_id": pb["id"]})
    # Produit C : le niveau se choisit sur la fiche ; déplacée, la boîte garde ses 30 sachets.
    pc = creer("reference", article_id=a["id"], laboratoire="Fabricant Test C")
    b30 = ok("/conditionnement", {"texte": "boîte de 30", "reference_id": pc["id"]})
    modifier("conditionnement", b30["id"], niveau=2)
    s3 = creer("conditionnement", reference_id=pc["id"], forme_id=sachet["forme_id"], nombre=3, niveau=1)
    return {"article": a["id"], "pa": pa["id"], "pb": pb["id"], "pc": pc["id"], "sachet": sachet["id"], "boite": boite["id"],
            "carton": carton["id"], "b20": b20["id"], "etui": etui["id"], "b30": b30["id"], "s3": s3["id"],
            "_liens": [lien("article", lire("article", a["id"]))]}


def verifier(S, R):
    etui, b20 = lire("conditionnement", R["etui"]), lire("conditionnement", R["b20"])
    assert (etui["niveau"], b20["niveau"], b20["contenu_id"], float(b20["nombre"]), float(b20["quantite"])) == \
        (1, 2, R["etui"], 4, 20), b20
    assert b20["libelle"].startswith("Boîte de 4 étuis de 5"), b20["libelle"]
    b30 = lire("conditionnement", R["b30"])
    assert (b30["niveau"], b30["contenu_id"], float(b30["nombre"]), float(b30["quantite"])) == (2, R["s3"], 10, 30), b30
    # Une place prise par plus grand, ou par la même forme : refusé.
    refuse("déjà ce niveau", "/e/conditionnement", {"reference_id": R["pc"], "forme_id": b30["forme_id"], "nombre": 50, "niveau": 1})
    refuse("déjà ce niveau", "/e/conditionnement", {"reference_id": R["pc"], "forme_id": lire("conditionnement", R["carton"])["forme_id"],
                                                    "nombre": 60, "niveau": 2})
