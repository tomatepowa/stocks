"""Registre des stupéfiants déduit des mouvements : entrées, sorties, solde après chaque ligne ; un mouvement entre deux
magasins de la PUI est interne et ne change pas le solde."""
import datetime

from api import creer, lire, ok
from cas._aide import PEREMPTION, lien, page, recevoir

CODE = "STU03"
TITRE = "Registre des Pins : réception de 50, sortie de 10 vers la médecine, solde 40"
THEME = "Stupéfiants"
A_VOIR = ["Registre des stupéfiants, PUI des Pins, « STU03 Midazolam 5 mg/mL ampoule » : entrée 50, sortie 10, solde 40"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:ANESTH"]["id"],
                designation=f"{CODE} Midazolam 5 mg/mL ampoule", unite_stock="ampoule", liste="assimile_stupefiant",
                lot_entree="obligatoire", peremption_entree="obligatoire", lot_sortie="obligatoire")
    recevoir(S, "PIN:RES", art["id"], 50, S["four"]["grossiste"]["id"], 0.6, f"{CODE} BL 1", lot=f"{CODE}-A", peremption=PEREMPTION)
    ok("/bon", {"type": "sortie", "uf_id": S["uf"]["PIN:MED"]["id"], "sejour": "IPP-TEST-003", "prescripteur": "Dr Test", "lignes": [
        {"article_id": art["id"], "quantite": 10, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "emplacement_source_id": S["emp"]["PIN:COFFRE"]["id"], "lot": f"{CODE}-A",
         "peremption": PEREMPTION}]})
    return {"article": art["id"], "_liens": [lien("article", lire("article", art["id"])), page("#registre", "Registre des stupéfiants")]}


def verifier(S, R):
    a = R["article"]
    jour = datetime.date.today()
    reg = ok(f"/registre?pui_id={S['pui']['PIN']['id']}&article_id={a}"
             f"&du={jour - datetime.timedelta(days=2)}&au={jour + datetime.timedelta(days=2)}")
    lignes = [l for l in reg["lignes"] if l["article_id"] == a]
    assert [(l["type"], float(l["entree"] or 0), float(l["sortie"] or 0), float(l["solde_apres"])) for l in lignes] == [
        ("reception", 50, 0, 50), ("sortie", 0, 10, 40)], lignes
    assert not any(l["hors_regle"] for l in lignes)
    assert lignes[1]["sejour"] == "IPP-TEST-003" and lignes[1]["prescripteur"] == "Dr Test"
