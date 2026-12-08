"""Contrôle souple des stupéfiants (PUI centrale du Littoral) : on passe outre avec un motif ; le mouvement est marqué
« hors règle » et le reste au registre. Sans motif, c'est refusé."""
import datetime

from api import creer, lire, ok, refuse
from cas._aide import PEREMPTION, lien, page

CODE = "STU02"
TITRE = "Contrôle souple (Littoral) : stupéfiant hors coffre accepté avec un motif, marqué « hors règle » au registre"
THEME = "Stupéfiants"
A_VOIR = ["« STU02 Oxycodone 10 mg comprimé » rangée sur une étagère de la pharmacie du Nord, motif « Coffre en travaux »",
          "Registre de la PUI centrale du Littoral : la réception est marquée « hors règle », avec son motif"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:ANTALG"]["id"],
                designation=f"{CODE} Oxycodone 10 mg comprimé", unite_stock="comprimé", liste="stupefiant",
                lot_entree="obligatoire", peremption_entree="obligatoire", lot_sortie="obligatoire")
    corps = {"magasin_destination_id": S["mag"]["NOR:RES"]["id"], "fournisseur_id": S["four"]["grossiste"]["id"],
             "document": f"{CODE} BL 1", "lignes": [{"article_id": art["id"], "quantite": 28, "prix_unitaire": 0.4,
                                                     "lot": f"{CODE}-A", "peremption": PEREMPTION,
                                                     "emplacement_destination_id": S["emp"]["NOR:RES:1"]["id"]}]}
    refus = refuse("indiquez un motif", "/reception", corps)
    ok("/reception", {**corps, "motif": "Coffre en travaux"})
    return {"article": art["id"], "refus": str(refus),
            "_liens": [lien("article", lire("article", art["id"])), page("#registre", "Registre des stupéfiants")]}


def verifier(S, R):
    a = R["article"]
    assert "contrôle souple" in R["refus"], R["refus"]
    jour = datetime.date.today()
    reg = ok(f"/registre?pui_id={S['pui']['LIT']['id']}&article_id={a}"
             f"&du={jour - datetime.timedelta(days=2)}&au={jour + datetime.timedelta(days=2)}")
    lignes = [l for l in reg["lignes"] if l["article_id"] == a]
    assert len(lignes) == 1, lignes
    l = lignes[0]
    assert l["hors_regle"] and l["motif"] == "Coffre en travaux", l
    assert float(l["entree"]) == 28 and float(l["solde_apres"]) == 28, l
