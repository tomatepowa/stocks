"""Emplacements spéciaux : frigo, congélateur, coffre des stupéfiants, réserve des DMI sont des emplacements d'un magasin,
plus des magasins. Un stupéfiant reçu à la pharmacie va d'office au coffre ; une pharmacie sans coffre ne reçoit pas de
stupéfiant ; ranger au frigo est un changement d'emplacement (bon DEP), pas un transfert. La liste des magasins s'ouvre sur
le lieu de travail, la fiche résume le magasin."""
from api import creer, lire, lister, ok, refuse, stock
from cas._aide import PEREMPTION, lien, recevoir

CODE = "ORG12"
TITRE = "Emplacements spéciaux : stupéfiant rangé d'office au coffre de la pharmacie, frigo atteint par un déplacement"
THEME = "Organisation"
A_VOIR = ["Pharmacie des Pins : un seul magasin, avec ses emplacements Frigo, Coffre et Réserve des DMI (fiche, « En bref »)",
          "« ORG12 Méthadone 40 mg gélule » reçue à la pharmacie sans emplacement : rangée au coffre",
          "« ORG12 Insuline 100 UI/mL flacon » reçue sur une étagère puis déplacée au frigo : un bon DEP, même magasin",
          "Liste des magasins depuis le lieu « PUI Clinique des Pins » : seulement la pharmacie des Pins et ses armoires"]


def construire(S):
    gros = S["four"]["grossiste"]["id"]
    stup = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:ANTALG"]["id"],
                 designation=f"{CODE} Méthadone 40 mg gélule", unite_stock="gélule", liste="stupefiant",
                 lot_entree="obligatoire", peremption_entree="obligatoire", lot_sortie="obligatoire")
    recevoir(S, "PIN:RES", stup["id"], 14, gros, 0.5, f"{CODE} BL 1", lot=f"{CODE}-S", peremption=PEREMPTION)
    froid = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:SOLUTES"]["id"],
                  designation=f"{CODE} Insuline 100 UI/mL flacon", unite_stock="flacon", conservation="refrigere",
                  lot_entree="obligatoire", peremption_entree="obligatoire")
    recevoir(S, "PIN:RES", froid["id"], 6, gros, 9.5, f"{CODE} BL 2", lot=f"{CODE}-F", peremption=PEREMPTION,
             emplacement_destination_id=S["emp"]["PIN:RES:1"]["id"])
    res = S["mag"]["PIN:RES"]["id"]
    dep = ok("/bon", {"type": "deplacement", "lignes": [{"article_id": froid["id"], "quantite": 6, "magasin_source_id": res,
                                                        "emplacement_source_id": S["emp"]["PIN:RES:1"]["id"], "magasin_destination_id": res,
                                                        "emplacement_destination_id": S["emp"]["PIN:FRIGO"]["id"],
                                                        "lot": f"{CODE}-F", "peremption": PEREMPTION}]})[0]
    return {"stup": stup["id"], "froid": froid["id"], "bon": dep["bon_id"],
            "_liens": [lien("magasin", lire("magasin", res)), lien("article", lire("article", stup["id"])),
                       lien("bon", lire("bon", dep["bon_id"]))]}


def verifier(S, R):
    res = S["mag"]["PIN:RES"]
    # Rangé d'office au coffre, seul emplacement sécurisé de la pharmacie.
    assert stock(R["stup"], emplacement_id=S["emp"]["PIN:COFFRE"]["id"]) == 14
    # Ranger au frigo : un déplacement dans le même magasin.
    assert lire("bon", R["bon"])["code"].startswith("DEP")
    assert stock(R["froid"], emplacement_id=S["emp"]["PIN:FRIGO"]["id"]) == 6 and stock(R["froid"]) == 6
    # Les magasins proposés pour un stupéfiant : seulement ceux qui ont un coffre (pas l'économat, pas un dépôt sans coffre).
    proposes = {m["id"] for m in ok(f"/e/magasin?_reception={R['stup']}&limit=200")}
    assert res["id"] in proposes and S["mag"]["PIN:ECO"]["id"] not in proposes, proposes
    nouveau = creer("magasin", etablissement_id=S["etab"]["PIN"]["id"], libelle=f"{CODE} Dépôt sans coffre", role="reserve")
    assert nouveau["id"] not in {m["id"] for m in ok(f"/e/magasin?_reception={R['stup']}&limit=200")}
    refuse("choisissez un emplacement sécurisé", "/reception", {"magasin_destination_id": nouveau["id"], "fournisseur_id": S["four"]["grossiste"]["id"],
           "document": f"{CODE} BL 3", "lignes": [{"article_id": R["stup"], "quantite": 1, "prix_unitaire": 0.5, "lot": f"{CODE}-S", "peremption": PEREMPTION}]})
    # Un coffre ajouté au nouveau magasin : il peut recevoir.
    creer("emplacement", magasin_id=nouveau["id"], libelle="Coffre", type="coffre")
    assert nouveau["id"] in {m["id"] for m in ok(f"/e/magasin?_reception={R['stup']}&limit=200")}
    # Liste des magasins sur le lieu « pharmacie des Pins » : la pharmacie, son nouveau dépôt et ses armoires, rien d'un autre site.
    lieu = {m["id"]: m for m in ok(f"/e/magasin?_lieu={res['id']}&limit=200")}
    assert res["id"] in lieu and S["mag"]["PIN:ARM-MED"]["id"] in lieu, lieu.keys()
    assert all(m["etablissement_id"] == S["etab"]["PIN"]["id"] and m["type"] != "economat" for m in lieu.values()), lieu
    assert "Frigo" in lieu[res["id"]]["speciaux"] and "Coffre" in lieu[res["id"]]["speciaux"], lieu[res["id"]]["speciaux"]
    # La fiche résume le magasin.
    s = ok(f"/magasin/{res['id']}/synthese")
    assert s["articles"] >= 2 and {x["type"] for x in s["emplacements"]} >= {"frigo", "coffre", "dmi"}, s
    coffre = next(x for x in s["emplacements"] if x["id"] == S["emp"]["PIN:COFFRE"]["id"])
    assert coffre["articles"] >= 1, coffre
    assert lister("type_emplacement", code="congelateur")[0]["conservation"] == "congele"
