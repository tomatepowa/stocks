"""Cession entre deux PUI (des Pins au SMR des Oliviers) : la marchandise change de propriétaire, valorisée au PUMP de
celui qui cède ; elle figure au rapport des cessions (entités juridiques différentes)."""
import datetime

from api import lire, lister, ok
from cas._aide import PEREMPTION, lien, nouvel_article, page, recevoir

CODE = "BON07"
TITRE = "Cession des Pins aux Oliviers : 5 flacons au PUMP des Pins (2 €), au rapport des cessions"
THEME = "Bons"
A_VOIR = ["« BON07 Vancomycine 500 mg poudre » : reçue aux Pins à 1 € puis 3 € (PUMP 2 €), 5 flacons cédés à la réserve des Oliviers",
          "Rapport des cessions : Clinique des Pins → SMR des Oliviers, 10,00 €, entités juridiques différentes",
          "PUMP des Oliviers : 2,00 €"]


def construire(S):
    art = nouvel_article(S, CODE, "Vancomycine 500 mg poudre", "flacon")
    gros = S["four"]["grossiste"]["id"]
    recevoir(S, "PIN:RES", art["id"], 10, gros, 1, f"{CODE} BL 1", lot=f"{CODE}-A", peremption=PEREMPTION)
    recevoir(S, "PIN:RES", art["id"], 10, gros, 3, f"{CODE} BL 2", lot=f"{CODE}-A", peremption=PEREMPTION)
    m = ok("/bon", {"type": "transfert", "magasin_destination_id": S["mag"]["OLI:RES"]["id"], "lignes": [
        {"article_id": art["id"], "quantite": 5, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-A"}]})[0]
    return {"article": art["id"], "cession": m["id"], "bon": m["bon_id"],
            "_liens": [lien("bon", lire("bon", m["bon_id"])), page("#cessions", "Rapport des cessions")]}


def verifier(S, R):
    pin, oli = S["etab"]["PIN"]["id"], S["etab"]["OLI"]["id"]
    m = lire("mouvement", R["cession"])
    assert m["cession"] and (m["proprietaire_id"], m["proprietaire_destination_id"]) == (pin, oli), m
    assert float(m["valeur_unitaire"]) == 2, m["valeur_unitaire"]
    pump = {v["etablissement_id"]: float(v["pump"]) for v in lister("valorisation", article_id=R["article"])}
    assert pump == {pin: 2, oli: 2}, pump
    jour = datetime.date.today()
    r = ok(f"/cessions?du={jour - datetime.timedelta(days=1)}&au={jour + datetime.timedelta(days=1)}&etablissement_id={oli}")
    lignes = [l for l in r["lignes"] if l["id"] == R["cession"]]
    assert len(lignes) == 1 and float(lignes[0]["montant"]) == 10 and lignes[0]["meme_ej"] is False, lignes
    assert lignes[0]["cedant"].endswith("Clinique des Pins") and lignes[0]["cessionnaire"].endswith("SMR des Oliviers"), lignes[0]
    synthese = [s for s in r["synthese"] if s["cedant"].endswith("Clinique des Pins") and s["cessionnaire"].endswith("SMR des Oliviers")]
    assert len(synthese) == 1 and float(synthese[0]["montant"]) >= 10, synthese
