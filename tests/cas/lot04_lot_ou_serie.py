"""DMI livré tantôt en lot, tantôt en série : lot et série facultatifs sur l'article, mais l'un des deux au moins à chaque
ligne, à l'entrée et à la sortie (type « lot ou série »). « Sans objet » des deux côtés est refusé sur l'article."""
from api import ok, refuse
from cas._aide import PEREMPTION, lien

CODE = "LOT04"
TITRE = "DMI en lot ou en série : l'un des deux au moins à chaque ligne, à l'entrée comme à la sortie"
THEME = "Lots"
A_VOIR = ["Tige fémorale Lépine reçue au Nord : une ligne avec lot et série, une avec série seule, une avec lot seul",
          "Sans lot ni série, en réception comme en sortie : refusé"]


def construire(S):
    prix = S["prix"]["DMI-LIT:tige_lepine:0"]
    art = prix["article_id"]
    ok(f"/e/article/{art}", {"lot_entree": "facultatif", "lot_sortie": "facultatif",
                             "serie_entree": "facultatif", "serie_sortie": "facultatif"}, "PUT")
    lignes = [{"lot": f"{CODE}-L", "numero_serie": f"{CODE}-S1"}, {"numero_serie": f"{CODE}-S2"}, {"lot": f"{CODE}-L"}]
    ms = ok("/reception", reception(S, [{**l, "quantite": 1, "peremption": PEREMPTION} for l in lignes]))
    return {"article": art, "mouvements": [m["id"] for m in ms], "_liens": [lien("article", ok(f"/e/article/{art}"))]}


def reception(S, lignes):
    prix = S["prix"]["DMI-LIT:tige_lepine:0"]
    return {"magasin_destination_id": S["mag"]["NOR:RES"]["id"], "fournisseur_id": prix["fournisseur_id"], "document": f"{CODE} BL",
            "lignes": [{"article_id": prix["article_id"], "prix_unitaire": float(prix["prix_unitaire_ht"]), **l} for l in lignes]}


def sortie(S, art, **ligne):
    return {"type": "sortie", "uf_id": S["uf"]["NOR:BLOC"]["id"], "sejour": f"{CODE}-SEJ", "prescripteur": "Dr Essai", "lignes": [
        {"article_id": art, "quantite": 1, "magasin_source_id": S["mag"]["NOR:RES"]["id"], **ligne}]}


def verifier(S, R):
    assert len(R["mouvements"]) == 3, R
    refuse("lot ou n° de série obligatoire à l'entrée", "/reception", reception(S, [{"quantite": 1, "peremption": PEREMPTION}]))
    refuse("lot ou n° de série obligatoire à la sortie", "/bon", sortie(S, R["article"]))
    refuse("traçabilité de bout en bout", f"/e/article/{R['article']}", {"lot_sortie": "sans_objet", "serie_sortie": "sans_objet"}, "PUT")
