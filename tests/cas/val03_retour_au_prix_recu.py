"""Retour au fournisseur selon les règles comptables (coût moyen unitaire pondéré) : réduction d'achat, il sort au prix
de la réception qu'il renvoie (l'avoir du fournisseur) et le PUMP est recalculé sans elle. Sans réception désignée, il
sort au PUMP, qui ne change pas."""
from api import creer, lire, lister, ok
from cas._aide import PEREMPTION, lien, recevoir, sql

CODE = "VAL03"
TITRE = "Retour au fournisseur au prix reçu : 100 à 2 €, 100 à 4 € (PUMP 3 €), 50 renvoyés de la seconde à 4 € : PUMP 2,67 €"
THEME = "Valorisation"
A_VOIR = ["« VAL03 Amoxicilline 1 g poudre » aux Pins : retour RTF de 50 flacons valorisé 4 € ; PUMP 2,67 € et sa courbe",
          "« VAL03 Cefoxitine 1 g poudre » : retour sans réception désignée, valorisé au PUMP (3 €), qui ne change pas"]


def construire(S):
    gros, res = S["four"]["grossiste"]["id"], S["mag"]["PIN:RES"]["id"]
    R = {"_liens": []}
    for cle, nom, lie in [("lie", "Amoxicilline 1 g poudre", True), ("libre", "Cefoxitine 1 g poudre", False)]:
        art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament",
                    famille_id=S["fam"]["medicament:SOLUTES"]["id"], designation=f"{CODE} {nom}", unite_stock="flacon")
        recevoir(S, "PIN:RES", art["id"], 100, gros, 2, f"{CODE} BL 1 {cle}", lot=f"{CODE}-A", peremption=PEREMPTION)
        m = recevoir(S, "PIN:RES", art["id"], 100, gros, 4, f"{CODE} BL 2 {cle}", lot=f"{CODE}-B", peremption=PEREMPTION)
        ligne = {"article_id": art["id"], "quantite": 50, "magasin_source_id": res, "lot": f"{CODE}-B", "peremption": PEREMPTION}
        if lie:
            ligne["retour_de_id"] = m["id"]
        r = ok("/bon", {"type": "retour_fournisseur", "fournisseur_id": gros, "motif": "Colis abîmé", "lignes": [ligne]})[0]
        R[cle] = {"article": art["id"], "retour": r["id"]}
        R["_liens"].append(lien("article", lire("article", art["id"])))
    return R


def verifier(S, R):
    pin = S["etab"]["PIN"]["id"]
    for cle, valeur_attendue, pump_attendu, note in [("lie", 4.0, 2.6667, "2.6667"), ("libre", 3.0, 3.0, "")]:
        a, retour = R[cle]["article"], int(R[cle]["retour"])
        valeur, pump_apres = sql(f"select valeur_unitaire || '|' || coalesce(pump_apres::text, '') from mouvement where id = {retour}").split("|")
        pump = float(lister("valorisation", article_id=a, etablissement_id=pin)[0]["pump"])
        assert float(valeur) == valeur_attendue, f"{cle} : retour valorisé {valeur} €, attendu {valeur_attendue} €"
        assert pump == pump_attendu, f"{cle} : PUMP {pump} €, attendu {pump_attendu} €"
        assert pump_apres == note, f"{cle} : PUMP noté sur le retour {pump_apres!r}"
    # Courbe du PUMP : le retour y figure (dernier PUMP de la journée).
    s = ok("/evolution/pump", {"jours": 7, "series": [{"article_id": R["lie"]["article"], "etablissement_id": pin}]})["series"][0]
    assert float(s["jours"][-1][1]) == 2.6667, s
