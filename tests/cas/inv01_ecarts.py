"""Inventaire : un bon INV dont chaque ligne est un écart en plus ou en moins ; motif obligatoire."""
from api import lire, lister, ok, refuse
from cas._aide import PEREMPTION, lien, nouvel_article, recevoir

CODE = "INV01"
TITRE = "Inventaire de la réserve : lot A compté 18 (−2), lot B compté 12 (+2), un seul bon INV"
THEME = "Inventaires"
A_VOIR = ["« INV01 Ciprofloxacine 500 mg comprimé » : bon INV, motif « Inventaire annuel » ; lot A −2, lot B +2"]


def construire(S):
    art = nouvel_article(S, CODE, "Ciprofloxacine 500 mg comprimé", "comprimé")
    for lot, q in (("A", 20), ("B", 10)):
        recevoir(S, "PIN:RES", art["id"], q, S["four"]["grossiste"]["id"], 0.15, f"{CODE} BL", lot=f"{CODE}-{lot}", peremption=PEREMPTION)
    lignes = ok("/bon", corps(S, art["id"], motif="Inventaire annuel"))
    return {"article": art["id"], "bon": lignes[0]["bon_id"], "_liens": [lien("bon", lire("bon", lignes[0]["bon_id"]))]}


def corps(S, article, **bon):
    res = S["mag"]["PIN:RES"]["id"]
    return {"type": "inventaire", **bon, "lignes": [
        {"type": "inventaire_moins", "article_id": article, "quantite": 2, "magasin_source_id": res, "lot": f"{CODE}-A"},
        {"type": "inventaire_plus", "article_id": article, "quantite": 2, "magasin_destination_id": res, "lot": f"{CODE}-B"}]}


def verifier(S, R):
    assert lire("bon", R["bon"])["code"].startswith("INV")
    lignes = lister("mouvement", bon_id=R["bon"])
    assert sorted(m["type"] for m in lignes) == ["inventaire_moins", "inventaire_plus"] and {m["motif"] for m in lignes} == {"Inventaire annuel"}
    stock = {s["lot"]: float(s["quantite"]) for s in lister("stock", article_id=R["article"])}
    assert stock == {f"{CODE}-A": 18, f"{CODE}-B": 12}, stock
    refuse("Motif obligatoire", "/bon", corps(S, R["article"]))
    c = corps(S, R["article"], motif="Essai")
    del c["lignes"][0]["type"]
    refuse("sans son sens", "/bon", c)
