"""Contrôle strict des stupéfiants (PUI des Pins) : un stupéfiant ne va que dans un coffre (emplacement sécurisé), sans dérogation
possible, même avec un motif ; la sortie exige séjour et prescripteur."""
from api import creer, lire, ok, refuse, stock
from cas._aide import PEREMPTION, lien, recevoir

CODE = "STU01"
TITRE = "Contrôle strict (Pins) : stupéfiant hors coffre refusé, même avec un motif ; sortie sans séjour refusée"
THEME = "Stupéfiants"
A_VOIR = ["« STU01 Morphine 10 mg/mL ampoule » : reçue à la pharmacie des Pins (rangée d'office au coffre), refusée sur une étagère",
          "Sortie vers la médecine polyvalente sans séjour ni prescripteur : refusée (contrôle strict)"]


def sortie(S, a):
    return {"type": "sortie", "uf_id": S["uf"]["PIN:MED"]["id"], "lignes": [
        {"article_id": a, "quantite": 2, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "emplacement_source_id": S["emp"]["PIN:COFFRE"]["id"], "lot": f"{CODE}-A", "peremption": PEREMPTION}]}


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:ANTALG"]["id"],
                designation=f"{CODE} Morphine 10 mg/mL ampoule", unite_stock="ampoule", liste="stupefiant",
                lot_entree="obligatoire", peremption_entree="obligatoire", lot_sortie="obligatoire")
    recevoir(S, "PIN:RES", art["id"], 20, S["four"]["grossiste"]["id"], 1.2, f"{CODE} BL 1", lot=f"{CODE}-A", peremption=PEREMPTION)
    ok("/bon", {**sortie(S, art["id"]), "sejour": "IPP-TEST-001", "prescripteur": "Dr Test"})
    return {"article": art["id"], "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    a, gros = R["article"], S["four"]["grossiste"]["id"]
    assert stock(a, emplacement_id=S["emp"]["PIN:COFFRE"]["id"]) == 18
    # Rangé sur une étagère de la pharmacie, hors du coffre.
    ligne = {"article_id": a, "quantite": 5, "prix_unitaire": 1.2, "lot": f"{CODE}-B", "peremption": PEREMPTION,
             "emplacement_destination_id": S["emp"]["PIN:RES:1"]["id"]}
    refuse("contrôle strict", "/reception", {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": gros,
                                            "document": f"{CODE} BL 2", "lignes": [ligne]})
    refuse("contrôle strict", "/reception", {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": gros,
                                            "document": f"{CODE} BL 2", "motif": "Coffre plein", "lignes": [ligne]})
    refuse("séjour (ou IPP) et prescripteur obligatoires", "/bon", sortie(S, a))
    refuse("contrôle strict", "/bon", {**sortie(S, a), "motif": "Urgence"})
    assert stock(a) == 18
