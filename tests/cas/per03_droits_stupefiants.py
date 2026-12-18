"""Droits sensibles des stupéfiants : vérifiés sur le mouvement lui-même, en plus du droit de réceptionner, délivrer ou détruire."""
from api import creer
from cas._aide import PEREMPTION, lien
from cas._comptes import Poste, compte, livre, profil

CODE = "PER03"
TITRE = "Stupéfiants : les manier, les détruire et passer outre une règle ont chacun leur droit, quel que soit l'écran"
THEME = "Périmètre"
A_VOIR = ["« PER03 Morphine » : reçue hors du coffre par le pharmacien seulement"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:ANTALG"]["id"],
                designation=f"{CODE} Morphine 10 mg comprimé", unite_stock="comprimé", liste="stupefiant",
                lot_entree="obligatoire", peremption_entree="obligatoire", lot_sortie="obligatoire")
    ici = ("pui", S["pui"]["LIT"])
    compte("per03-magasinier", "Magasinier", "PER03", livre("Magasinier", *ici))
    compte("per03-preparateur", "Préparateur", "PER03", livre("Préparateur", *ici))
    compte("per03-pharmacien", "Pharmacien", "PER03", livre("Pharmacien", *ici))
    compte("per03-detruit", "Détruit", "PER03", {"profil_id": profil("PER03 détruire", ["Ouvrir", "ArticlesLire", "StockLire", "Detruire", "StupefiantsManier"])})
    return {"art": art, "_liens": [lien("article", art)]}


def verifier(S, R):
    magasinier, preparateur, pharmacien, detruit = (Poste().connecter(f"per03-{x}") for x in ("magasinier", "preparateur", "pharmacien", "detruit"))
    res = S["mag"]["NOR:RES"]["id"]

    def entree(**plus):
        return {"magasin_destination_id": res, "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} BL", "motif": "Coffre en travaux",
                "lignes": [{"article_id": R["art"]["id"], "quantite": 10, "prix_unitaire": 1, "lot": "S", "peremption": PEREMPTION, **plus}]}
    hors_coffre = {"emplacement_destination_id": S["emp"]["NOR:RES:1"]["id"]}
    for p, plus, droit in ((magasinier, {}, "recevoir, délivrer ou déplacer des stupéfiants"), (preparateur, hors_coffre, "passer outre une règle des stupéfiants")):
        statut, r = p("/reception", entree(**plus))
        assert statut == 403 and (f"Vous n'avez pas le droit de : {droit}" in r), r
    statut, r = pharmacien("/reception", entree(**hors_coffre))
    assert statut < 300, r
    bon = {"type": "destruction", "motif": "Périmé", "lignes": [{"article_id": R["art"]["id"], "quantite": 1, "magasin_source_id": res, "lot": "S",
                                                                    "emplacement_source_id": hors_coffre["emplacement_destination_id"]}]}
    statut, r = detruit("/bon", bon)
    assert statut == 403 and ("Vous n'avez pas le droit de : détruire des stupéfiants" in r), r
    statut, r = pharmacien("/bon", bon)
    assert statut < 300, r
