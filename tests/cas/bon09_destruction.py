"""Destruction (DES) : motif obligatoire ; un lot périmé se détruit."""
from api import lire, lister, ok, refuse
from cas._aide import lien, nouvel_article, recevoir

CODE = "BON09"
TITRE = "Destruction (DES) d'un lot périmé : refusée sans motif, acceptée avec « Périmé »"
THEME = "Bons"
A_VOIR = ["« BON09 Amoxicilline 500 mg gélule » : lot BON09-P (périmé le 31/01/2026), 12 détruits (bon DES, motif « Périmé »)"]


def construire(S):
    art = nouvel_article(S, CODE, "Amoxicilline 500 mg gélule", "gélule")
    recevoir(S, "PIN:RES", art["id"], 12, S["four"]["grossiste"]["id"], 0.1, f"{CODE} BL", lot=f"{CODE}-P", peremption="2026-01-31")
    m = ok("/bon", corps(S, art["id"], motif="Périmé"))[0]
    return {"article": art["id"], "mouvement": m["id"], "bon": m["bon_id"], "_liens": [lien("bon", lire("bon", m["bon_id"]))]}


def corps(S, article, **bon):
    return {"type": "destruction", **bon, "lignes": [
        {"article_id": article, "quantite": 12, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-P"}]}


def verifier(S, R):
    assert lire("bon", R["bon"])["code"].startswith("DES")
    assert lire("mouvement", R["mouvement"])["motif"] == "Périmé"
    assert sum(float(s["quantite"]) for s in lister("stock", article_id=R["article"])) == 0
    refuse("Motif obligatoire", "/bon", corps(S, R["article"]))
    refuse("Motif obligatoire", "/bon", corps(S, R["article"], motif="  "))
