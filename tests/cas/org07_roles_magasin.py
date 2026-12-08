"""Rôles de magasin paramétrables : le rôle dit le type du magasin (un seul choix à faire) ; les règles de rangement
(frigo, coffre) suivent les emplacements spéciaux, jamais le rôle."""
from api import creer, lire, refuse
from cas._aide import lien

CODE = "ORG07"
TITRE = "Rôles de magasin paramétrables : le rôle donne le type ; chariot d'urgence, rôle retiré, type figé"
THEME = "Organisation"
A_VOIR = ["Nouveau rôle « ORG07 Chariot d'urgence » (armoire de service), porté par un chariot de médecine aux Pins : son type "
          "« Armoire de service » vient du rôle, il est approvisionné par la pharmacie",
          "Rôle « ORG07 Rôle retiré » inactif : un nouveau magasin ne peut pas le prendre",
          "Le chariot d'urgence ne peut plus changer de type, et un chariot sans magasin amont est refusé"]


def construire(S):
    chariot = creer("role_magasin", libelle=f"{CODE} Chariot d'urgence", type="service")
    retire = creer("role_magasin", libelle=f"{CODE} Rôle retiré", type="service", actif=False)
    mag = creer("magasin", etablissement_id=S["etab"]["PIN"]["id"], libelle=f"{CODE} Chariot d'urgence médecine",
                role=chariot["code"], uf_id=S["uf"]["PIN:MED"]["id"], magasin_source_id=S["mag"]["PIN:RES"]["id"])
    return {"chariot": chariot["id"], "retire": retire["id"], "magasin": mag["id"],
            "_liens": [lien("role_magasin", lire("role_magasin", chariot["id"])), lien("magasin", lire("magasin", mag["id"]))]}


def verifier(S, R):
    chariot, retire = lire("role_magasin", R["chariot"]), lire("role_magasin", R["retire"])
    mag = lire("magasin", R["magasin"])
    assert mag["type"] == "service" and mag["approvisionnement"] == "magasin", mag
    pin = S["etab"]["PIN"]["id"]
    # Le type envoyé est ignoré : c'est le rôle qui le donne.
    assert lire("magasin", S["mag"]["PIN:RES"]["id"])["type"] == "pui"
    refuse("n'est plus actif", "/e/magasin", {"etablissement_id": pin, "libelle": f"{CODE} refus", "role": retire["code"],
                                              "uf_id": S["uf"]["PIN:MED"]["id"], "magasin_source_id": S["mag"]["PIN:RES"]["id"]})
    refuse("Indiquez le magasin qui approvisionne", "/e/magasin", {"etablissement_id": pin, "libelle": f"{CODE} refus",
                                                                  "role": chariot["code"], "uf_id": S["uf"]["PIN:MED"]["id"]})
    refuse("Choisissez le rôle", "/e/magasin", {"etablissement_id": pin, "libelle": f"{CODE} refus", "type": "pui"})
    refuse("son type ne change plus", f"/e/role_magasin/{R['chariot']}", {"type": "pui"}, "PUT")
