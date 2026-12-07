"""Produit dangereux de l'économat : notion à part du médicament « à risque ». Pictogrammes CLP rangés (SGH01 à SGH09),
fiche de données de sécurité ; refusé aux types de produits hors économat."""
from api import creer, lire, lister, refuse
from cas._aide import lien

CODE = "ART15"
TITRE = "Produit dangereux de l'économat : pictogrammes de danger et FDS ; refusé aux médicaments et aux DM"
THEME = "Articles"
A_VOIR = ["« ART15 Détergent désinfectant chloré, bidon 5 L » : produit dangereux, pictogrammes SGH05 (corrosif) et SGH09 "
          "(environnement), lien vers sa FDS",
          "Les pictogrammes tapés « sgh9 sgh05 » ont été rangés en « SGH05, SGH09 »",
          "« Produit dangereux » n'apparaît pas sur la fiche d'un médicament ou d'un DM, et y est refusé"]

FDS = "https://fournisseur-test.example/fds/ART15-detergent-chlore.pdf"
MESSAGE = "ne concerne que les types de produits de l'économat"


def construire(S):
    a = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:ENTR"]["id"],
              designation=f"{CODE} Détergent désinfectant chloré, bidon 5 L", unite_stock="bidon", pictogrammes="sgh9 sgh05", fds=FDS)
    simple = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:HYG"]["id"],
                   designation=f"{CODE} Essuie-tout, rouleau", unite_stock="rouleau")
    return {"article": a["id"], "simple": simple["id"],
            "_liens": [lien("article", lire("article", a["id"])), lien("article", lire("article", simple["id"]))]}


def verifier(S, R):
    a = lire("article", R["article"])
    assert (a["produit_dangereux"], a["pictogrammes"], a["fds"]) == (True, "SGH05, SGH09", FDS), a
    assert not a["a_risque"], "dangereux n'est pas « à risque »"
    assert not lire("article", R["simple"])["produit_dangereux"]
    refuse("pictogramme de danger inconnu", f"/e/article/{R['simple']}", {"pictogrammes": "SGH12"}, "PUT")
    # Hors économat : refusé, au médicament comme au DM.
    for cle in ("MED-GRP:kcl", "DM-MCO:gants"):
        refuse(MESSAGE, f"/e/article/{S['art'][cle]['id']}", {"produit_dangereux": True}, "PUT")
        refuse(MESSAGE, f"/e/article/{S['art'][cle]['id']}", {"pictogrammes": "SGH07"}, "PUT")
    # Un type d'économat qui a des produits dangereux ne passe pas au circuit pharmacie.
    eco = lister("nature", code="economat")[0]
    refuse(MESSAGE, f"/e/nature/{eco['id']}", {"circuit": "pharmacie"}, "PUT")
