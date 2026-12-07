"""Retour au fournisseur valorisé au prix de la réception qu'il renvoie (c'est ce que le fournisseur rembourse), et
PUMP recalculé sans elle."""
from api import creer, lire, lister, ok
from cas._aide import PEREMPTION, lien, recevoir, sql

CODE = "VAL03"
TITRE = "Retour au fournisseur au prix reçu : 100 à 2 €, 100 à 4 € (PUMP 3 €), 50 renvoyés de la seconde à 4 € (PUMP 2,67 €)"
THEME = "Valorisation"
ANOMALIE = ("Un retour au fournisseur est valorisé au PUMP (3 €), pas au prix de la réception qu'il renvoie (4 €), et le PUMP "
            "n'est pas recalculé : la valeur du stock restant (150 × 3 € = 450 €) ne correspond plus à ce qui a été payé "
            "(200 + 400 − 200 = 400 €). Règle à valider avant correction.")
A_VOIR = ["« VAL03 Amoxicilline 1 g poudre » aux Pins : retour RTF de 50 flacons valorisé 4 €, PUMP 2,67 €"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:SOLUTES"]["id"],
                designation=f"{CODE} Amoxicilline 1 g poudre", unite_stock="flacon")
    gros = S["four"]["grossiste"]["id"]
    recevoir(S, "PIN:RES", art["id"], 100, gros, 2, f"{CODE} BL 1", lot=f"{CODE}-A", peremption=PEREMPTION)
    m = recevoir(S, "PIN:RES", art["id"], 100, gros, 4, f"{CODE} BL 2", lot=f"{CODE}-B", peremption=PEREMPTION)
    r = ok("/bon", {"type": "retour_fournisseur", "fournisseur_id": gros, "motif": "Colis abîmé", "lignes": [
        {"article_id": art["id"], "quantite": 50, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-B",
         "peremption": PEREMPTION, "retour_de_id": m["id"]}]})[0]
    return {"article": art["id"], "retour": r["id"], "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    a = R["article"]
    valeur = float(sql(f"select valeur_unitaire from mouvement where id = {int(R['retour'])}"))
    pump = float(lister("valorisation", article_id=a, etablissement_id=S["etab"]["PIN"]["id"])[0]["pump"])
    assert valeur == 4.0, f"retour valorisé {valeur} €, attendu au prix reçu (4 €)"
    assert round(pump, 2) == 2.67, f"PUMP {pump} €, attendu (200 + 400 − 200) / 150 = 2,67 €"
