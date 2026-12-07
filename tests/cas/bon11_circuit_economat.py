"""Circuit de l'économat : reçu au magasin de l'économat, sorti vers les UF de son établissement, sans lot ; un économat
n'en sert pas un autre établissement."""
from api import lire, lister, ok, refuse
from cas._aide import lien, nouvel_article, recevoir, sortir

CODE = "BON11"
TITRE = "Économat des Pins : reçu, puis sorti vers la médecine et la logistique ; le Nord n'est pas servi"
THEME = "Bons"
A_VOIR = ["« BON11 Gobelets carton 25 cL » : 500 reçus à l'économat des Pins, 100 sortis vers la médecine, 50 vers la logistique (bons SOR)"]


def construire(S):
    art = nouvel_article(S, CODE, "Gobelets carton 25 cL", "gobelet", ref="ECO-GRP", famille="economat:ENTR")
    recevoir(S, "PIN:ECO", art["id"], 500, S["four"]["hygiene"]["id"], 0.03, f"{CODE} BL")
    a = sortir(S, "PIN:ECO", "PIN:MED", art["id"], 100)
    b = sortir(S, "PIN:ECO", "PIN:LOG", art["id"], 50)
    return {"article": art["id"], "bons": [a["bon_id"], b["bon_id"]], "_liens": [lien("article", art)]}


def verifier(S, R):
    assert all(lire("bon", b)["code"].startswith("SOR") for b in R["bons"])
    assert [float(s["quantite"]) for s in lister("stock", article_id=R["article"])] == [350]
    refuse("ne dessert pas", "/bon", {"type": "sortie", "uf_id": S["uf"]["NOR:LOG"]["id"], "lignes": [
        {"article_id": R["article"], "quantite": 1, "magasin_source_id": S["mag"]["PIN:ECO"]["id"]}]})
    # Pas de traçabilité à l'économat : la sortie sans lot passe (déjà faite), le PUMP est tenu quand même.
    assert float(lister("valorisation", article_id=R["article"])[0]["pump"]) == 0.03
    assert not ok(f"/e/lot?article_id={R['article']}")
