"""Deux organisations côte à côte : PUI propre (Pins) et PUI centrale multi-sites (Littoral : Nord siège, Sud desservi).
Le cas ne crée rien : il vérifie la structure du socle et les filiations que les écrans affichent."""
from api import lire, lister, un
from cas._aide import lien

CODE = "ORG01"
TITRE = "PUI propre ou PUI centrale : magasins du siège, dépôts du Sud approvisionnés par le Nord"
THEME = "Organisation"
A_VOIR = ["PUI centrale du Littoral : siège à la Clinique du Nord, dessert aussi la Clinique du Sud",
          "Magasins de la Clinique du Sud : dépôts de la PUI du Littoral, approvisionnés par les magasins du Nord",
          "PUI des Pins : magasins propres, sans magasin d'approvisionnement",
          "Chaque fiche magasin affiche son établissement, sa PUI et son magasin d'approvisionnement"]


def construire(S):
    return {"_liens": [lien("pui", S["pui"]["LIT"]), lien("pui", S["pui"]["PIN"]),
                       lien("magasin", S["mag"]["SUD:RES"], "Dépôt du Sud, approvisionné par le Nord")]}


def verifier(S, R):
    lit, pin = lire("pui", S["pui"]["LIT"]["id"]), lire("pui", S["pui"]["PIN"]["id"])
    assert lit["etablissement_siege_id"] == S["etab"]["NOR"]["id"] and lit["cadre"] == "multi_sites", lit
    assert pin["etablissement_siege_id"] == S["etab"]["PIN"]["id"] and pin["cadre"] == "propre", pin
    assert {e["code"] for e in lister("etablissement", pui_id=lit["id"])} == {S["etab"]["NOR"]["code"], S["etab"]["SUD"]["code"]}

    for m in ("RES", "FRIGO", "COFFRE", "DMI"):
        sud, nord = un("magasin", code=S["mag"][f"SUD:{m}"]["code"]), S["mag"][f"NOR:{m}"]
        assert sud["pui_id"] == lit["id"] and sud["magasin_source_id"] == nord["id"], sud
        # Filiations affichées dans les listes : établissement, PUI et magasin d'approvisionnement, avec leurs codes.
        assert "Clinique du Sud" in sud["_l_etablissement_id"] and "Littoral" in sud["_l_pui_id"], sud
        assert sud["_l_magasin_source_id"].startswith(nord["code"]), sud
    for m in ("RES", "FRIGO", "COFFRE", "DMI"):
        assert lire("magasin", S["mag"][f"PIN:{m}"]["id"])["magasin_source_id"] is None
    # Armoires : de la PUI de leur établissement ; économat : d'aucune PUI.
    assert lire("magasin", S["mag"]["SUD:ARM-MED"]["id"])["pui_id"] == lit["id"]
    assert lire("magasin", S["mag"]["PIN:ARM-MED"]["id"])["pui_id"] == pin["id"]
    assert lire("magasin", S["mag"]["SUD:ECO"]["id"])["pui_id"] is None
