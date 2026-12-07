"""Un lot n'a qu'une péremption. Le même n° de lot chez un autre fabricant du même article se distingue par son GTIN ;
en sortie, sans GTIN ni péremption, il faut préciser lequel."""
from api import lire, lister, ok, refuse
from cas._aide import lien

CODE = "REC06"
TITRE = "Un lot = une péremption ; le même n° chez BIOGARAN et DOLIPRANE se distingue par le GTIN (CIP)"
THEME = "Réceptions"
A_VOIR = ["Paracétamol 500 mg, lot REC06-X : 32 gélules BIOGARAN (péremption 30/06/2029) et 16 DOLIPRANE (31/12/2028), chacun son GTIN",
          "Recevoir REC06-X de BIOGARAN avec une autre péremption : refusé"]

BIOGARAN, DOLIPRANE = "3400932922277", "3400934507786"   # CIP 13 des deux produits du socle (tests/produits.py)


def corps(S, gtin, peremption, quantite=16):
    return {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} BL",
            "lignes": [{"article_id": S["art"]["MED-GRP:para500"]["id"], "quantite": quantite, "prix_unitaire": 0.02, "lot": f"{CODE}-X",
                        "gtin": gtin, "peremption": peremption}]}


def construire(S):
    a = ok("/reception", corps(S, BIOGARAN, "2029-06-30", 32))[0]
    b = ok("/reception", corps(S, DOLIPRANE, "2028-12-31"))[0]
    # Même lot BIOGARAN, sans redire la péremption : elle est reprise.
    c = ok("/reception", corps(S, BIOGARAN, None))[0]
    return {"a": a["id"], "b": b["id"], "c": c["id"], "_liens": [lien("article", S["art"]["MED-GRP:para500"])]}


def verifier(S, R):
    para = S["art"]["MED-GRP:para500"]["id"]
    lots = {l["gtin"]: (l["peremption"], l["reference_id"]) for l in lister("lot", article_id=para, lot=f"{CODE}-X")}
    assert set(lots) == {BIOGARAN, DOLIPRANE}, lots
    assert lots[BIOGARAN][0] == "2029-06-30" and lots[DOLIPRANE][0] == "2028-12-31", lots
    prod = {p["cip13"]: p["id"] for p in lister("reference", article_id=para)}
    assert lots[BIOGARAN][1] == prod[BIOGARAN] and lots[DOLIPRANE][1] == prod[DOLIPRANE], "chaque lot dit son produit"
    assert lire("mouvement", R["c"])["peremption"] == "2029-06-30", "péremption reprise du lot"
    refuse("ne peut pas être différente", "/reception", corps(S, BIOGARAN, "2030-01-31"))
    # Sortie sans GTIN ni péremption : lequel des deux ?
    refuse("plusieurs fabricants", "/bon", {"type": "sortie", "uf_id": S["uf"]["PIN:MED"]["id"], "lignes": [
        {"article_id": para, "quantite": 1, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-X"}]})
    stock = {s["peremption"]: float(s["quantite"]) for s in lister("stock", article_id=para, lot=f"{CODE}-X")}
    assert stock == {"2029-06-30": 48, "2028-12-31": 16}, stock
