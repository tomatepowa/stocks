"""Une référence n'appartient qu'à un article : elle ne change pas d'article, et un code officiel déjà porté dans le
référentiel (par un autre article ou une autre référence du même) est refusé."""
from api import creer, lire, refuse
from cas._aide import lien

CODE = "ART08"
TITRE = "Une référence ne change pas d'article ; un code déjà porté dans le référentiel est refusé"
THEME = "Articles"
A_VOIR = ["Article « ART08 Paracétamol 500 mg gélule (doublon) » : son produit reste vierge",
          "Lui donner le CIP de PARACETAMOL BIOGARAN est refusé : le code est porté par le Paracétamol 500 mg gélule du groupe",
          "Déplacer le produit DOLIPRANE vers cet article est refusé : une référence ne change pas d'article"]

BIOGARAN = "3400932922277"


def construire(S):
    a = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:ANTALG"]["id"],
              designation=f"{CODE} Paracétamol 500 mg gélule (doublon)", unite_stock="gélule")
    return {"article": a["id"], "_liens": [lien("article", lire("article", a["id"]))]}


def verifier(S, R):
    para = S["art"]["MED-GRP:para500"]
    bio, dol = S["prod"]["MED-GRP:para500"][:2]
    refuse("déjà porté par l'article", "/e/reference", {"article_id": R["article"], "cip13": BIOGARAN, "_confirme": True})
    refuse("déjà celui de la référence", "/e/reference", {"article_id": para["id"], "cip13": BIOGARAN, "_confirme": True})
    refuse("ne change pas d'article", f"/e/reference/{dol['id']}", {"article_id": R["article"]}, "PUT")
    assert lire("reference", dol["id"])["article_id"] == para["id"]
    assert lire("reference", bio["id"])["cip13"] == BIOGARAN
