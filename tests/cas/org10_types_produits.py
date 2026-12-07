"""Types de produits paramétrables : un nouveau type, son référentiel, ses articles ; un réglage durci est refusé
tant que ses articles ne le suivent pas."""
from api import creer, lire, refuse
from cas._aide import lien

CODE = "ORG10"
TITRE = "Type de produit « Diététique » ajouté ; une traçabilité imposée est refusée tant que ses articles ne la respectent pas"
THEME = "Organisation"
A_VOIR = ["Type « ORG10 Diététique » (circuit pharmacie), avec son référentiel utilisé par la Clinique des Pins",
          "Article « ORG10 Complément nutritionnel oral » de ce type, sans lot obligatoire",
          "Imposer au type une traçabilité de bout en bout (lot ou série) est refusé : l'article ne la respecte pas"]


def construire(S):
    nat = creer("nature", libelle=f"{CODE} Diététique", sigle="Diét.", circuit="pharmacie", unite_stock="bouteille",
                lot_entree="facultatif", peremption_entree="obligatoire")
    ref = creer("referentiel", libelle=f"{CODE} Diététique", abrege="DIET", pui_gestionnaire_id=S["pui"]["PIN"]["id"])
    creer("etablissement_referentiel", etablissement_id=S["etab"]["PIN"]["id"], nature=nat["code"], referentiel_id=ref["id"])
    art = creer("article", referentiel_id=ref["id"], nature=nat["code"], designation=f"{CODE} Complément nutritionnel oral 200 ml",
                lot_entree="facultatif", peremption_entree="obligatoire")
    return {"nature": nat["id"], "article": art["id"],
            "_liens": [lien("nature", lire("nature", nat["id"])), lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    nat, art = lire("nature", R["nature"]), lire("article", R["article"])
    assert art["nature"] == nat["code"] and art["unite_stock"] == "bouteille", art
    refuse("ne respectent pas ce réglage", f"/e/nature/{R['nature']}", {"tracabilite_minimale": "lot_ou_serie"}, "PUT")
