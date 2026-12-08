"""DMI suivi de bout en bout : reçu avec lot et n° de série, posé (sortie nominative au bloc, n° de série obligatoire),
puis retrouvé par le rappel du lot, avec le séjour du patient."""
from api import ok, refuse
from cas._aide import PEREMPTION, lien, page

CODE = "LOT03"
TITRE = "Tige fémorale du Nord : reçue (lot et série), posée au bloc pour un séjour, retrouvée au rappel du lot"
THEME = "Lots"
A_VOIR = ["Rappel du lot LOT03-L : tige fémorale PROTHEOS, série LOT03-S1 posée au bloc du Nord (séjour LOT03-SEJ-7), LOT03-S2 encore en stock"]


def construire(S):
    prix = S["prix"]["DMI-LIT:tige_protheos:0"]
    art = prix["article_id"]
    ok("/reception", {"magasin_destination_id": S["mag"]["NOR:RES"]["id"], "fournisseur_id": prix["fournisseur_id"], "document": f"{CODE} BL",
                      "lignes": [{"article_id": art, "quantite": 1, "prix_unitaire": float(prix["prix_unitaire_ht"]), "lot": f"{CODE}-L",
                                  "numero_serie": f"{CODE}-S{i}", "peremption": PEREMPTION} for i in (1, 2)]})
    m = ok("/bon", sortie(S, art, numero_serie=f"{CODE}-S1"))[0]
    return {"article": art, "sortie": m["id"], "_liens": [lien("bon", ok(f"/e/bon/{m['bon_id']}")), page("#rappel", "Rappel de lot")]}


def sortie(S, art, **ligne):
    return {"type": "sortie", "uf_id": S["uf"]["NOR:BLOC"]["id"], "sejour": f"{CODE}-SEJ-7", "prescripteur": "Dr Essai", "lignes": [
        {"article_id": art, "quantite": 1, "magasin_source_id": S["mag"]["NOR:RES"]["id"], "lot": f"{CODE}-L", **ligne}]}


def verifier(S, R):
    refuse("série obligatoire à la sortie", "/bon", sortie(S, R["article"]))
    r = ok(f"/rappel?lot={CODE}-L")
    assert [s["numero_serie"] for s in r["stock"]] == [f"{CODE}-S2"], r["stock"]
    poses = [m for m in r["mouvements"] if m["type"] == "sortie"]
    assert [(m["numero_serie"], m["sejour"]) for m in poses] == [(f"{CODE}-S1", f"{CODE}-SEJ-7")], poses
    assert poses[0]["uf"].startswith(S["uf"]["NOR:BLOC"]["code"]), poses[0]["uf"]
