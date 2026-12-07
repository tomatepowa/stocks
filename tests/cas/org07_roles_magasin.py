"""Rôles de magasin paramétrables : les règles suivent les propriétés du rôle, jamais son code."""
from api import creer, lire, modifier, refuse
from cas._aide import lien

CODE = "ORG07"
TITRE = "Rôles de magasin paramétrables : chariot d'urgence, rôle retiré, propriétés qui s'appliquent"
THEME = "Organisation"
A_VOIR = ["Nouveau rôle « ORG07 Chariot d'urgence » (magasins de service), porté par un chariot de médecine aux Pins",
          "Le rôle a été rendu « sécurisé pour les stupéfiants » : le chariot l'est devenu d'office",
          "Rôle « ORG07 Rôle retiré » inactif : un nouveau magasin ne peut pas le prendre",
          "Le chariot d'urgence ne convient pas à un magasin de PUI, et le rôle ne peut plus exclure les magasins de service"]


def construire(S):
    chariot = creer("role_magasin", libelle=f"{CODE} Chariot d'urgence", pour_service=True)
    retire = creer("role_magasin", libelle=f"{CODE} Rôle retiré", pour_service=True, actif=False)
    mag = creer("magasin", etablissement_id=S["etab"]["PIN"]["id"], libelle=f"{CODE} Chariot d'urgence médecine", type="service",
                role=chariot["code"], uf_id=S["uf"]["PIN:MED"]["id"], magasin_source_id=S["mag"]["PIN:RES"]["id"])
    assert not mag["securise_stupefiants"]
    modifier("role_magasin", chariot["id"], securise_stupefiants=True)
    return {"chariot": chariot["id"], "retire": retire["id"], "magasin": mag["id"],
            "_liens": [lien("role_magasin", lire("role_magasin", chariot["id"])), lien("magasin", lire("magasin", mag["id"]))]}


def verifier(S, R):
    chariot, retire = lire("role_magasin", R["chariot"]), lire("role_magasin", R["retire"])
    assert lire("magasin", R["magasin"])["securise_stupefiants"], "le rôle sécurisé s'applique au chariot"
    pin = S["etab"]["PIN"]["id"]
    refuse("n'est plus actif", "/e/magasin", {"etablissement_id": pin, "libelle": f"{CODE} refus", "type": "service",
                                              "role": retire["code"], "uf_id": S["uf"]["PIN:MED"]["id"]})
    refuse("ne s'applique pas", "/e/magasin", {"etablissement_id": pin, "libelle": f"{CODE} refus", "type": "pui",
                                               "role": chariot["code"]})
    refuse("type coché", f"/e/role_magasin/{R['chariot']}", {"pour_service": False, "pour_pui": True}, "PUT")
