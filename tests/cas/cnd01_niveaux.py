"""Niveaux de conditionnement d'un produit : tapés en toutes lettres, un par niveau, emboîtés et recalculés."""
from api import creer, lire, modifier, ok, refuse
from cas._aide import lien

CODE = "CND01"
TITRE = "Boîte, carton, palette : un niveau chacun, emboîtés, recalculés quand la boîte change"
THEME = "Conditionnements"
A_VOIR = ["Produit Fabricant Test A : boîte de 10 gobelets → carton de 5 boîtes (50) → palette de 40 cartons (2 000)",
          "Produit Fabricant Test C : carton de 4 boîtes de 12 (48), la boîte glissée sous un carton créé d'abord à l'unité",
          "Délivrance réglée au niveau 1 : la boîte de 10"]


def construire(S):
    a = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:ENTR"]["id"],
              designation=f"{CODE} Gobelet plastique 20 cL", unite_stock="gobelet")
    boite = ok("/conditionnement", {"texte": "boîte de 10", "article_id": a["id"]})
    assert boite["niveau"] == 1 and float(boite["quantite"]) == 10, boite
    # La même description, écrite autrement, retrouve le même niveau.
    assert ok("/conditionnement", {"texte": "Boîte 10", "article_id": a["id"]})["id"] == boite["id"]
    assert ok("/conditionnement", {"texte": "10", "reference_id": boite["reference_id"]})["id"] == boite["id"], "un nombre seul : le premier niveau"
    pa = creer("reference", article_id=a["id"], laboratoire="Fabricant Test A")  # remplace le vierge
    carton = ok("/conditionnement", {"texte": "carton de 5", "reference_id": pa["id"]})
    assert carton["niveau"] == 2 and carton["contenu_id"] == boite["id"] and float(carton["quantite"]) == 50, carton
    assert carton["libelle"].startswith("Carton de 5 boîtes de 10"), carton["libelle"]
    assert ok("/conditionnement", {"texte": "carton de 5 boîtes de 10", "reference_id": pa["id"]})["id"] == carton["id"]
    # La boîte passe à 12 : le carton suit ; puis elle revient à 10.
    modifier("conditionnement", boite["id"], nombre=12)
    assert float(lire("conditionnement", carton["id"])["quantite"]) == 60, "le carton suit sa boîte"
    modifier("conditionnement", boite["id"], nombre=10)
    palette = ok("/conditionnement", {"texte": "palette de 40", "reference_id": pa["id"]})
    # Un produit sans boîte : carton d'unités, puis une boîte glissée dessous (le carton se compte alors en boîtes).
    pc = creer("reference", article_id=a["id"], laboratoire="Fabricant Test C")
    c3 = ok("/conditionnement", {"texte": "carton de 48", "reference_id": pc["id"]})
    assert float(c3["quantite"]) == 48 and c3["contenu_id"] is None, c3
    refuse("pas un nombre entier", "/conditionnement", {"texte": "boîte de 10", "reference_id": pc["id"]})
    b3 = ok("/conditionnement", {"texte": "boîte de 12", "reference_id": pc["id"]})
    modifier("article", a["id"], niveau_delivrance=1)
    return {"article": a["id"], "pa": pa["id"], "pc": pc["id"], "boite": boite["id"], "carton": carton["id"], "palette": palette["id"],
            "c3": c3["id"], "b3": b3["id"], "_liens": [lien("article", lire("article", a["id"]))]}


def verifier(S, R):
    assert float(lire("conditionnement", R["carton"])["quantite"]) == 50
    assert float(lire("conditionnement", R["palette"])["quantite"]) == 2000
    c3 = lire("conditionnement", R["c3"])
    assert float(c3["nombre"]) == 4 and float(c3["quantite"]) == 48 and c3["contenu_id"] == R["b3"], c3
    assert lire("article", R["article"])["conditionnement_delivrance_id"] == R["boite"], "niveau délivré chez le produit retenu"
    boite = lire("conditionnement", R["boite"])
    refuse("déjà", "/conditionnement", {"texte": "boîte de 12", "reference_id": R["pa"]})
    refuse("déjà ce niveau", "/e/conditionnement", {"reference_id": R["pa"], "forme_id": boite["forme_id"], "nombre": 30})
    refuse("Forme de conditionnement inconnue", "/conditionnement", {"texte": "bocal de 3", "reference_id": R["pa"]})
    refuse("Décrivez le conditionnement", "/conditionnement", {"texte": "boîte", "reference_id": R["pa"]})
