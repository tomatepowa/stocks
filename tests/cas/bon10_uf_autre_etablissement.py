"""Une sortie ne va qu'à une UF d'un établissement que le magasin dessert : des Pins vers le Nord, refusé ; de la PUI
centrale du Littoral vers le Sud, accepté (cession, voir BON08)."""
from api import refuse
from cas._aide import PEREMPTION, nouvel_article, recevoir

CODE = "BON10"
TITRE = "Sortie de la réserve des Pins vers une UF du Nord : refusée"
THEME = "Bons"
A_VOIR = ["« BON10 Gentamicine 80 mg ampoule » : sortir vers la médecine du Nord depuis la réserve des Pins est refusé ; "
          "la liste des UF ne propose que celles des Pins"]


def construire(S):
    art = nouvel_article(S, CODE, "Gentamicine 80 mg ampoule", "ampoule")
    recevoir(S, "PIN:RES", art["id"], 10, S["four"]["grossiste"]["id"], 0.8, f"{CODE} BL", lot=f"{CODE}-A", peremption=PEREMPTION)
    return {"article": art["id"]}


def verifier(S, R):
    from api import ok
    refuse("ne dessert pas", "/bon", {"type": "sortie", "uf_id": S["uf"]["NOR:MED"]["id"], "lignes": [
        {"article_id": R["article"], "quantite": 1, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-A"}]})
    ufs = {u["etablissement_id"] for u in ok(f"/e/uf?_admis_magasin={S['mag']['PIN:RES']['id']}&limit=500")}
    assert ufs == {S["etab"]["PIN"]["id"]}, ufs
    ufs = {u["etablissement_id"] for u in ok(f"/e/uf?_admis_magasin={S['mag']['NOR:RES']['id']}&limit=500")}
    assert ufs == {S["etab"]["NOR"]["id"], S["etab"]["SUD"]["id"]}, ufs
