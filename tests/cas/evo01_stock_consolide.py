"""Évolution du stock consolidé de tout le groupe : toutes les PUI additionnées ; un transfert d'un établissement à
l'autre ne compte ni en entrée ni en sortie pour le groupe, mais compte pour chacun des deux."""
from api import creer, lire, ok
from cas._aide import PEREMPTION, lien, recevoir

CODE = "EVO01"
TITRE = "Stock consolidé de tout le groupe : courbe de toutes les PUI, transferts internes neutres"
THEME = "Évolution du stock"
A_VOIR = ["Fiche de « EVO01 Amoxicilline 1 g comprimé », bloc « Établissements et magasins » : ligne « Tout le groupe » en tête, "
          "160 comprimés (100 aux Pins, 40 au Nord, 20 au Sud), sa courbe et la valeur du stock",
          "Courbe du groupe : entrées 160 aujourd'hui, aucune sortie (le transfert du Nord au Sud reste dans le groupe)"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament",
                famille_id=S["fam"]["medicament:SOLUTES"]["id"], designation=f"{CODE} Amoxicilline 1 g comprimé", unite_stock="comprimé")
    gros = S["four"]["grossiste"]["id"]
    recevoir(S, "PIN:RES", art["id"], 100, gros, 0.10, f"{CODE} BL Pins", lot=f"{CODE}-A", peremption=PEREMPTION)
    recevoir(S, "NOR:RES", art["id"], 60, gros, 0.12, f"{CODE} BL Nord", lot=f"{CODE}-B", peremption=PEREMPTION)
    ok("/bon", {"type": "transfert", "magasin_destination_id": S["mag"]["SUD:RES"]["id"], "lignes": [
        {"article_id": art["id"], "quantite": 20, "magasin_source_id": S["mag"]["NOR:RES"]["id"], "lot": f"{CODE}-B",
         "peremption": PEREMPTION}]})
    return {"article": art["id"], "_liens": [lien("article", lire("article", art["id"]))]}


def courbe(**serie):
    r = ok("/evolution", {"jours": 7, "series": [serie]})
    s = r["series"][0]
    aujourdhui = {j: (float(e), float(x)) for j, e, x in s["jours"]}.get(r["au"], (0.0, 0.0))
    return float(s["stock"]), aujourdhui


def verifier(S, R):
    a = R["article"]
    assert courbe(article_id=a) == (160, (160, 0)), f"groupe : {courbe(article_id=a)}"
    nord = courbe(article_id=a, etablissement_id=S["etab"]["NOR"]["id"])
    assert nord == (40, (60, 20)), f"Nord : {nord}"
    sud = courbe(article_id=a, etablissement_id=S["etab"]["SUD"]["id"])
    assert sud == (20, (20, 0)), f"Sud : {sud}"
