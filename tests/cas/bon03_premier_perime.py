"""Préparation d'un bon : les lots sont pris au premier périmé (un lot périmé n'est pas pris d'office) ; plus que le
stock d'un lot est refusé par la base."""
from api import lister, refuse
from cas._aide import lien, lots_proposes, nouvel_article, recevoir, sortir

CODE = "BON03"
TITRE = "Lots pris au premier périmé (le périmé laissé de côté) ; stock insuffisant refusé"
THEME = "Bons"
A_VOIR = ["« BON03 Métronidazole 500 mg comprimé » : lots A (2029), B (2028), C (périmé en 2026)",
          "Préparer une sortie de 15 : l'écran prend 10 du lot B puis 5 du lot A ; le lot C, périmé, n'est pas pris",
          "Sortir 20 du lot A (il en reste 5) : refusé, disponible 5"]

LOTS = {"A": "2029-06-30", "B": "2028-03-31", "C": "2026-01-31"}


def construire(S):
    art = nouvel_article(S, CODE, "Métronidazole 500 mg comprimé", "comprimé")
    for lot, per in LOTS.items():
        recevoir(S, "PIN:RES", art["id"], 10, S["four"]["grossiste"]["id"], 0.2, f"{CODE} BL {lot}", lot=f"{CODE}-{lot}", peremption=per)
    res = S["mag"]["PIN:RES"]["id"]
    propose = lots_proposes("sortie", art["id"], res, 15, S["etab"]["PIN"]["id"])
    for lot, q in propose:  # la sortie suit ce que l'écran propose
        sortir(S, "PIN:RES", "PIN:MED", art["id"], q, lot)
    return {"article": art["id"], "propose": propose, "_liens": [lien("article", art)]}


def verifier(S, R):
    assert [tuple(x) for x in R["propose"]] == [(f"{CODE}-B", 10), (f"{CODE}-A", 5)], R["propose"]
    stock = {s["lot"]: float(s["quantite"]) for s in lister("stock", article_id=R["article"])}
    assert stock == {f"{CODE}-A": 5, f"{CODE}-C": 10}, stock
    res = S["mag"]["PIN:RES"]["id"]
    assert lots_proposes("sortie", R["article"], res, 8) == [(f"{CODE}-A", 5)], "le périmé n'est jamais pris d'office"
    assert lots_proposes("destruction", R["article"], res, 12) == [(f"{CODE}-C", 10), (f"{CODE}-A", 2)], "une destruction prend le périmé"
    refuse("disponible : 5", "/bon", {"type": "sortie", "uf_id": S["uf"]["PIN:MED"]["id"], "lignes": [
        {"article_id": R["article"], "quantite": 20, "magasin_source_id": res, "lot": f"{CODE}-A"}]})
