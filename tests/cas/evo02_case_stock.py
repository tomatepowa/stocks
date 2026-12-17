"""Fiche article : la case « En stock » (le lieu de travail) et les lignes des produits comptent la même chose ; les produits,
et ce qui n'a pas de produit (stock sans lot), font toujours le total, dans le lieu comme dans le groupe."""
from api import creer, lire, lister
from cas._aide import PEREMPTION, lien, nouvel_article, recevoir
from front import executer

CODE = "EVO02"
TITRE = "Fiche article : la case « En stock » est la somme des produits, dans le lieu et dans le groupe"
THEME = "Évolution du stock"
A_VOIR = ["Fiche de « EVO02 Gants d'essai », économat des Pins : case « En stock » à 37, « groupe 77 »",
          "Produits : Fabricant Test A 20 (groupe 60), Fabricant Test B 10, « Produit non identifié » 7 (reçus sans lot) : 37 (groupe 77)"]


def construire(S):
    a = nouvel_article(S, CODE, "Gants d'essai", "gant", ref="ECO-GRP", famille="economat:ENTR",
                       lot_entree="facultatif", peremption_entree="facultatif", lot_sortie="facultatif", peremption_sortie="facultatif")
    pa = creer("reference", article_id=a["id"], laboratoire="Fabricant Test A")
    pb = creer("reference", article_id=a["id"], laboratoire="Fabricant Test B")
    four = S["four"]["hygiene"]["id"]
    recevoir(S, "PIN:ECO", a["id"], 20, four, 0.1, f"{CODE} BL 1", reference_id=pa["id"], lot=f"{CODE}-A", peremption=PEREMPTION)
    recevoir(S, "PIN:ECO", a["id"], 10, four, 0.1, f"{CODE} BL 2", reference_id=pb["id"], lot=f"{CODE}-B", peremption=PEREMPTION)
    recevoir(S, "PIN:ECO", a["id"], 7, four, 0.1, f"{CODE} BL 3", reference_id=pa["id"])
    recevoir(S, "NOR:ECO", a["id"], 40, four, 0.1, f"{CODE} BL 4", reference_id=pa["id"], lot=f"{CODE}-A", peremption=PEREMPTION)
    return {"article": a["id"], "pa": pa["id"], "pb": pb["id"], "_liens": [lien("article", lire("article", a["id"]))]}


def verifier(S, R):
    a, pa, pb, pins = R["article"], str(R["pa"]), str(R["pb"]), [S["mag"]["PIN:ECO"]["id"]]
    stock, lots, refs = (lister(e, article_id=a) for e in ("stock", "lot", "reference"))
    r = executer("article.js", "repartirStock", stock, lots, refs, pins)
    assert r["total"] == {"ici": 37, "groupe": 77}, r
    assert r["parProduit"] == {pa: {"ici": 20, "groupe": 60}, pb: {"ici": 10, "groupe": 10}}, r
    assert r["sansProduit"] == {"ici": 7, "groupe": 7}, r
    # Un seul produit : tout est à lui, même sans lot.
    r = executer("article.js", "repartirStock", stock, lots, refs[:1], pins)
    assert r["parProduit"] == {str(refs[0]["id"]): {"ici": 37, "groupe": 77}} and r["sansProduit"]["groupe"] == 0, r
    # Même n° de lot chez deux produits : la péremption les départage, sinon aucun des deux n'est affirmé.
    ligne = {"magasin_id": pins[0], "lot": "X", "peremption": "2020-01-31", "quantite": "5"}
    memes = [{"lot": "X", "reference_id": R["pa"], "peremption": "2020-01-31"}, {"lot": "X", "reference_id": R["pb"], "peremption": "2031-01-31"}]
    r = executer("article.js", "repartirStock", [ligne], memes, refs, pins)
    assert r["parProduit"] == {pa: {"ici": 5, "groupe": 5}} and r["perimesIci"] == 5, r
    memes[1]["peremption"] = "2020-01-31"
    r = executer("article.js", "repartirStock", [ligne], memes, refs, pins)
    assert r["parProduit"] == {} and r["sansProduit"] == {"ici": 5, "groupe": 5}, r
