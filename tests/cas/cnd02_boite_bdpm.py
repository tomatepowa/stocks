"""Boîte des médicaments déduite de la BDPM : le premier niveau du produit vient de la présentation de son CIP, qui en
devient le code-barres (origine « bdpm ») ; deux boîtes du même médicament (furosémide 30 et 90) sont deux produits de
l'article, chacun sa boîte. Dans un référentiel à part, pour ne pas toucher au furosémide du groupe."""
from api import creer, lire, lister, ok
from cas._aide import lien

CODE = "CND02"
TITRE = "Boîtes de la BDPM : furosémide Arrow, boîte de 30 et boîte de 90, chacune avec son CIP comme code-barres"
THEME = "Conditionnements"
A_VOIR = ["Référentiel « CND02 Essais de boîtes », « CND02 Furosémide 40 mg comprimé » : deux produits FUROSEMIDE ARROW",
          "Boîte de 30 (CIP 3400936476769) et boîte de 90 (CIP 3400937394383), code-barres « = CIP », contenu marqué « BDPM »"]

BOITES = {"3400936476769": 30, "3400937394383": 90}   # FUROSEMIDE ARROW 40 mg (tests/produits.py)


def construire(S):
    ref = creer("referentiel", abrege=CODE, libelle=f"{CODE} Essais de boîtes")
    art = creer("article", referentiel_id=ref["id"], nature="medicament", famille_id=S["fam"]["medicament:CARDIO"]["id"],
                designation=f"{CODE} Furosémide 40 mg comprimé", unite_stock="comprimé")
    prods = [creer("reference", article_id=art["id"], cip13=cip)["id"] for cip in BOITES]
    return {"article": art["id"], "produits": prods, "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    prods = lister("reference", article_id=R["article"])
    assert sorted(p["id"] for p in prods) == sorted(R["produits"]), "deux produits, le vierge remplacé par le premier"
    for p in prods:
        k = lister("conditionnement", reference_id=p["id"])
        assert len(k) == 1 and k[0]["niveau"] == 1 and float(k[0]["quantite"]) == BOITES[p["cip13"]], k
        cb = lister("code_barre", reference_id=p["id"])
        assert [(c["valeur"], c["origine"], c["conditionnement_id"]) for c in cb] == [(p["cip13"], "bdpm", k[0]["id"])], cb
    # Le code-barres de la boîte de 90 retrouve l'article, et dit qu'il compte 90 comprimés.
    t = [x for x in ok("/codes/trouver?code=3400937394383") if x["id"] == R["article"]]
    assert len(t) == 1 and float(t[0]["quantite"]) == 90, t
