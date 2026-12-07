"""Compte comptable d'un article dans un établissement : celui de l'article, sinon celui de sa famille, transcodé
pour l'entité juridique dont le plan comptable diffère. L'API ne l'expose pas encore (export comptable à venir) : lu
directement dans la base (`compte_comptable(article, établissement)`)."""
from api import creer, lire
from cas._aide import lien, sql

CODE = "ART12"
TITRE = "Compte comptable : celui de l'article, sinon celui de la famille, transcodé par entité juridique"
THEME = "Articles"
A_VOIR = ["SAS Cliniques du Littoral : le compte 602110 des médicaments y devient 6021101 (Nord et Sud)",
          "« ART12 Glucose 5 % poche 500 mL » (famille Solutés, 602110) : 602110 aux Pins, 6021101 au Nord et au Sud",
          "« ART12 Produit de contraste » (compte propre 602160) : 602160 partout, celui de sa famille ne compte pas"]


def construire(S):
    t = creer("compte_entite", entite_juridique_id=S["ej"]["LIT"]["id"], compte_groupe="602110", compte_local="6021101")
    fam = S["fam"]["medicament:SOLUTES"]["id"]
    glucose = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=fam,
                    designation=f"{CODE} Glucose 5 % poche 500 mL", unite_stock="poche")
    contraste = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=fam,
                      designation=f"{CODE} Produit de contraste iodé flacon 100 mL", unite_stock="flacon", compte_comptable="602160")
    return {"glucose": glucose["id"], "contraste": contraste["id"],
            "_liens": [lien("article", lire("article", glucose["id"])), lien("article", lire("article", contraste["id"])),
                       lien("entite_juridique", S["ej"]["LIT"], f"{S['ej']['LIT']['code']} SAS Cliniques du Littoral (comptes transcodés)")]}


def compte(article, etab):
    return sql(f"select compte_comptable({int(article)}, {int(etab)})")


def verifier(S, R):
    attendu = {"glucose": {"PIN": "602110", "NOR": "6021101", "SUD": "6021101", "OLI": "602110"},
               "contraste": {"PIN": "602160", "NOR": "602160", "SUD": "602160", "OLI": "602160"}}
    for art, par_etab in attendu.items():
        for e, c in par_etab.items():
            assert compte(R[art], S["etab"][e]["id"]) == c, f"{art} à {e} : {compte(R[art], S['etab'][e]['id'])} au lieu de {c}"
