"""PUMP recalculé à chaque réception, par propriétaire, et gardé dans l'historique : chaque réception (ou cession reçue)
note le PUMP de l'établissement qui acquiert juste après elle ; une sortie ne le change pas."""
from api import creer, lire, lister, ok
from cas._aide import PEREMPTION, lien, recevoir, sql

CODE = "VAL01"
TITRE = "PUMP recalculé à chaque réception (deux prix), noté sur chaque réception, courbe du PUMP"
THEME = "Valorisation"
A_VOIR = ["« VAL01 Céfazoline 1 g poudre » aux Pins : 100 flacons à 2 €, puis 100 à 3 € : PUMP 2,50 €",
          "Fiche article, ligne de la Clinique des Pins : « PUMP 2,50 € » et sa courbe ; liste des PUMP : la même courbe"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament",
                famille_id=S["fam"]["medicament:SOLUTES"]["id"], designation=f"{CODE} Céfazoline 1 g poudre", unite_stock="flacon")
    gros = S["four"]["grossiste"]["id"]
    recevoir(S, "PIN:RES", art["id"], 100, gros, 2, f"{CODE} BL 1", lot=f"{CODE}-A", peremption=PEREMPTION)
    recevoir(S, "PIN:RES", art["id"], 100, gros, 3, f"{CODE} BL 2", lot=f"{CODE}-B", peremption=PEREMPTION)
    ok("/bon", {"type": "sortie", "uf_id": S["uf"]["PIN:MED"]["id"], "lignes": [
        {"article_id": art["id"], "quantite": 40, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-A",
         "peremption": PEREMPTION}]})
    return {"article": art["id"], "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    a, pin = R["article"], S["etab"]["PIN"]["id"]
    v = lister("valorisation", article_id=a, etablissement_id=pin)
    assert len(v) == 1 and float(v[0]["pump"]) == 2.5, v
    notes = sql(f"select type || ':' || coalesce(pump_apres::text, '-') from mouvement where article_id = {int(a)} order by id")
    assert notes.split() == ["reception:2.0000", "reception:2.5000", "sortie:-"], notes
    r = ok("/evolution/pump", {"jours": 7, "series": [{"article_id": a, "etablissement_id": pin}]})
    s = r["series"][0]
    assert float(s["actuel"]) == 2.5 and s["avant"] is None, s
    assert [(j, float(p)) for j, p in s["jours"]] == [(r["au"], 2.5)], "dernier PUMP de la journée"
