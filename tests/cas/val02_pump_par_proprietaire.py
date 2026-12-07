"""Un PUMP par propriétaire du stock : les Pins et le Nord achètent le même article à des prix différents, chacun garde
le sien ; le dépôt du Sud, servi par le Nord (même PUI), l'acquiert au PUMP du Nord, puis le Nord rachète plus cher
sans changer celui du Sud."""
from api import creer, lire, lister, ok
from cas._aide import PEREMPTION, lien, recevoir

CODE = "VAL02"
TITRE = "Un PUMP par propriétaire : Pins 2 €, Nord 3 € puis 4 €, Sud 3 € (cédé au PUMP du Nord)"
THEME = "Valorisation"
A_VOIR = ["« VAL02 Ceftriaxone 1 g poudre » : liste des PUMP, une ligne par établissement",
          "Pins 2,00 € ; Nord 4,00 € ; Sud 3,00 €"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:SOLUTES"]["id"],
                designation=f"{CODE} Ceftriaxone 1 g poudre", unite_stock="flacon")
    gros = S["four"]["grossiste"]["id"]
    recevoir(S, "PIN:RES", art["id"], 100, gros, 2, f"{CODE} BL PIN", lot=f"{CODE}-P", peremption=PEREMPTION)
    recevoir(S, "NOR:RES", art["id"], 100, gros, 3, f"{CODE} BL NOR 1", lot=f"{CODE}-N1", peremption=PEREMPTION)
    # Cession au Sud : le stock du dépôt devient le sien (sans précision, il resterait au Nord).
    ok("/bon", {"type": "transfert", "magasin_destination_id": S["mag"]["SUD:RES"]["id"],
                "proprietaire_destination_id": S["etab"]["SUD"]["id"], "lignes": [
        {"article_id": art["id"], "quantite": 40, "magasin_source_id": S["mag"]["NOR:RES"]["id"], "lot": f"{CODE}-N1",
         "peremption": PEREMPTION}]})
    # Le Nord a encore 60 à 3 € ; il en reçoit 60 à 5 € : PUMP 4 €.
    recevoir(S, "NOR:RES", art["id"], 60, gros, 5, f"{CODE} BL NOR 2", lot=f"{CODE}-N2", peremption=PEREMPTION)
    return {"article": art["id"], "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    a = R["article"]
    pump = {v["etablissement_id"]: float(v["pump"]) for v in lister("valorisation", article_id=a)}
    attendu = {S["etab"]["PIN"]["id"]: 2.0, S["etab"]["NOR"]["id"]: 4.0, S["etab"]["SUD"]["id"]: 3.0}
    assert pump == attendu, pump
