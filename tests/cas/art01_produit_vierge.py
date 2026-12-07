"""Un article naît avec un produit vierge ; le premier produit précis le remplace, avec ses prix et ses boîtes."""
from api import creer, lire, lister, ok, refuse
from cas._aide import lien

CODE = "ART01"
TITRE = "Article créé vierge, puis remplacé par le premier produit précis"
THEME = "Articles"
A_VOIR = ["La fiche article montre deux produits : Fabricant Test A (retenu, rang 1) et Fabricant Test B (rang 2)",
          "Le carton de 12 et le prix du fournisseur d'hygiène sont passés du produit vierge au produit A",
          "Boîte d'achat de l'article : le carton de 12 (celui du prix principal)"]


def construire(S):
    a = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:HYG"]["id"],
              designation=f"{CODE} Gel hydroalcoolique, flacon 500 mL", unite_stock="flacon")
    refs = lister("reference", article_id=a["id"])
    assert len(refs) == 1 and refs[0]["laboratoire"] is None and refs[0]["rang"] == 1, f"produit vierge attendu : {refs}"
    vierge = refs[0]
    carton = ok("/conditionnement", {"texte": "carton de 12", "article_id": a["id"]})
    assert carton["reference_id"] == vierge["id"], "le conditionnement va au produit vierge"
    prix = creer("article_fournisseur", article_id=a["id"], fournisseur_id=S["four"]["hygiene"]["id"], conditionnement_id=carton["id"],
                 rang=1, prix_unitaire_ht=38.4, taux_tva=20)
    assert prix["reference_id"] == vierge["id"]
    pa = creer("reference", article_id=a["id"], laboratoire="Fabricant Test A")
    pb = creer("reference", article_id=a["id"], laboratoire="Fabricant Test B")
    return {"article": a["id"], "vierge": vierge["id"], "pa": pa["id"], "pb": pb["id"], "carton": carton["id"], "prix": prix["id"],
            "_liens": [lien("article", lire("article", a["id"]))]}


def verifier(S, R):
    refs = lister("reference", article_id=R["article"])
    assert [(x["id"], x["rang"]) for x in refs] == [(R["pa"], 1), (R["pb"], 2)], f"produits : {refs}"
    assert R["vierge"] not in [x["id"] for x in refs], "le produit vierge a disparu"
    assert lire("conditionnement", R["carton"])["reference_id"] == R["pa"]
    assert lire("article_fournisseur", R["prix"])["reference_id"] == R["pa"]
    assert lire("article", R["article"])["conditionnement_achat_id"] == R["carton"], "boîte d'achat = celle du prix principal"
    # Le carton du produit A ne se vend pas avec le produit B.
    refuse("autre produit", "/e/article_fournisseur", {"reference_id": R["pb"], "fournisseur_id": S["four"]["hygiene"]["id"],
                                                       "conditionnement_id": R["carton"], "rang": 2, "prix_unitaire_ht": 30})
