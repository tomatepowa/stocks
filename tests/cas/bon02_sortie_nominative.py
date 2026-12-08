"""Sortie nominative obligatoire pour les DMI (réglage du type) : séjour ou IPP saisi à la main."""
from api import lire, lister, ok, refuse
from cas._aide import PEREMPTION, lien

CODE = "BON02"
TITRE = "DMI posé au bloc : sortie refusée sans séjour, acceptée avec le séjour du patient"
THEME = "Bons"
A_VOIR = ["Tête fémorale Stryker, n° de série BON02-S1 : sortie vers le bloc des Pins, séjour BON02-SEJ-1"]


def construire(S):
    prix = S["prix"]["DMI-PIN:tete_stryker:0"]
    ok("/reception", {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": prix["fournisseur_id"], "document": f"{CODE} BL",
                      "lignes": [{"article_id": prix["article_id"], "quantite": 1, "prix_unitaire": float(prix["prix_unitaire_ht"]),
                                  "lot": f"{CODE}-L", "numero_serie": f"{CODE}-S{i}", "peremption": PEREMPTION} for i in (1, 2)]})
    m = ok("/bon", corps(S, f"{CODE}-S1", sejour=f"{CODE}-SEJ-1"))[0]
    return {"article": prix["article_id"], "bon": m["bon_id"], "_liens": [lien("bon", lire("bon", m["bon_id"]))]}


def corps(S, serie, **bon):
    prix = S["prix"]["DMI-PIN:tete_stryker:0"]
    return {"type": "sortie", "uf_id": S["uf"]["PIN:BLOC"]["id"], "prescripteur": "Dr Essai", **bon, "lignes": [
        {"article_id": prix["article_id"], "quantite": 1, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-L", "numero_serie": serie}]}


def verifier(S, R):
    assert lire("bon", R["bon"])["sejour"] == f"{CODE}-SEJ-1"
    refuse("Sortie nominative obligatoire", "/bon", corps(S, f"{CODE}-S2"))
    refuse("Sortie nominative obligatoire", "/bon", corps(S, f"{CODE}-S2", sejour="  "))
    assert [s["numero_serie"] for s in lister("stock", article_id=R["article"], lot=f"{CODE}-L") if float(s["quantite"])] == [f"{CODE}-S2"]
