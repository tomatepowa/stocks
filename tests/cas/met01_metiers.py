"""Métiers : pharmacie, économat, bloc opératoire, comptabilité, commissaire aux comptes. Chacun a son menu, ses types de
produits et ses lieux de travail ; ce n'est pas un droit (tout reste accessible). Un arsenal est un lieu à lui seul."""
from api import ok, qs
from cas._aide import page
from front import scenario

CODE = "MET01"
TITRE = "Métiers : menu, types de produits et lieux de travail de la pharmacie, de l'économat, du bloc, de la comptabilité"
THEME = "Paramètres"
A_VOIR = ["Barre du haut, liste des métiers : choisir « Bloc opératoire » ; le lieu propose les arsenaux, le menu garde de quoi commander, recevoir et poser",
          "Bloc : liste des articles ouverte sur « Métier : DM, DMI » (pastille à retirer d'un clic)",
          "« Comptabilité » : accueil limité au stock (périmés à déprécier) et aux cessions ; « Tout le menu » (☰) montre tout",
          "Réglages, « Métiers » : types de produits et rôles des magasins de chaque métier"]


def construire(S):
    return {"_liens": [page("#metier", "Métiers")]}


def verifier(S, R):
    metiers = {m["code"]: m for m in ok("/schema")["metiers"]}
    assert list(metiers) == ["tous", "pui", "economat", "bloc", "compta", "cac"]
    assert metiers["bloc"]["natures"] == ["dm", "dmi"] and metiers["bloc"]["roles"] == ["arsenal"]
    assert metiers["economat"]["natures"] == ["economat"] and metiers["cac"]["natures"] == [] and metiers["cac"]["menu"] == "comptabilite"
    # Rôles des magasins proposés sur la fiche d'un lieu de travail de métier.
    role = next(c for e in ok("/schema")["entites"] if e["nom"] == "metier_role" for c in e["champs"] if c["col"] == "role")
    assert ["arsenal", "Arsenal"] in role["extra"]

    # Listes ouvertes sur les types de produits du métier.
    natures = {a["nature"] for a in ok("/e/article" + qs(_natures="dm,dmi", limit=5000))}
    assert natures == {"dm", "dmi"}, natures
    assert {l["article_id"] for l in ok("/e/stock" + qs(_natures="economat", limit=5000))} <= \
        {a["id"] for a in ok("/e/article" + qs(nature="economat", limit=5000))}

    # Un arsenal est un lieu à lui seul : pas regroupé avec les armoires du site.
    arsenal = S["mag"]["PIN:ARSENAL"]["id"]
    assert [m["id"] for m in ok("/e/magasin" + qs(_lieu=arsenal))] == [arsenal]
    # La réserve de pharmacie garde son regroupement (et ses armoires).
    reserve = {m["id"] for m in ok("/e/magasin" + qs(_lieu=S["mag"]["PIN:RES"]["id"]))}
    assert {S["mag"]["PIN:RES"]["id"], arsenal, S["mag"]["PIN:ARM-MED"]["id"]} <= reserve

    # Menu du métier : pages gardées ou retirées ; un espace vidé disparaît.
    menus = scenario("""
      const tout = new Map([["Commander", [{ nom: "achats" }, { nom: "commande" }]], ["Stocker", [{ nom: "vue_stock" }, { nom: "inventaire" }]],
                            ["Contrôler", [{ nom: "registre" }, { nom: "valorisation" }]]]);
      const voir = (menu) => { etat.metier = { menu }; return Object.fromEntries([...groupesMetier(tout)].map(([g, l]) => [g, l.map((e) => e.nom)])); };
      return { complet: voir("complet"), bloc: voir("bloc"), economat: voir("economat"), compta: voir("comptabilite") };""",
                     [("etapes.js", "MENUS"), ("etapes.js", "groupesMetier")])
    assert menus["complet"]["Commander"] == ["achats", "commande"]
    assert menus["bloc"] == {"Commander": ["achats", "commande"], "Stocker": ["vue_stock", "inventaire"]}, menus["bloc"]
    assert menus["economat"]["Contrôler"] == ["valorisation"]
    assert menus["compta"] == {"Commander": ["commande"], "Stocker": ["vue_stock"], "Contrôler": ["valorisation"]}
