"""La PUI centrale du Littoral commande pour la Clinique du Sud : livrée à la réserve du Nord (tête de chaîne), la
marchandise y appartient au Sud, puis part au dépôt du Sud par un transfert. Le dépôt ne commande pas lui-même."""
from api import creer, lire, lister, ok, refuse
from cas._aide import PEREMPTION, lien

CODE = "CMD05"
TITRE = "Commande de la PUI centrale pour le Sud : livrée au Nord, propriété du Sud, puis transférée au dépôt du Sud"
THEME = "Commandes"
A_VOIR = ["Commande de la Clinique du Sud livrée à la réserve du Nord : « CMD05 Glucose 10 % poche 250 mL », 40 poches",
          "Stock : reçu au Nord au nom du Sud, puis 30 transférés au dépôt du Sud (bon TRF) ; 10 restent au Nord, toujours au Sud",
          "Commander directement pour le dépôt du Sud est refusé (il est approvisionné par le Nord)"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:SOLUTES"]["id"],
                designation=f"{CODE} Glucose 10 % poche 250 mL", unite_stock="poche")
    gros = S["four"]["grossiste"]["id"]
    creer("article_fournisseur", article_id=art["id"], fournisseur_id=gros, rang=1, prix_unitaire_ht=1.6, taux_tva=2.1)
    sud, nor_res = S["etab"]["SUD"]["id"], S["mag"]["NOR:RES"]["id"]
    cde = ok("/commandes", {"magasin_id": nor_res, "etablissement_id": sud, "valider": True, "lignes": [
        {"article_id": art["id"], "fournisseur_id": gros, "nombre": 40}]})[0]
    ligne = ok(f"/commandes/{cde['id']}")["lignes"][0]
    m = ok("/reception", {"magasin_destination_id": nor_res, "fournisseur_id": gros, "document": f"{CODE} BL", "lignes": [
        {"article_id": art["id"], "quantite": 40, "prix_unitaire": 1.6, "lot": f"{CODE}-A", "peremption": PEREMPTION,
         "commande_ligne_id": ligne["id"], "proprietaire_destination_id": sud}]})[0]
    t = ok("/bon", {"type": "transfert", "magasin_destination_id": S["mag"]["SUD:RES"]["id"], "lignes": [
        {"article_id": art["id"], "quantite": 30, "magasin_source_id": nor_res, "proprietaire_id": sud, "lot": f"{CODE}-A",
         "peremption": PEREMPTION}]})[0]
    return {"article": art["id"], "commande": cde["id"], "reception": m["id"], "transfert": t["id"],
            "_liens": [lien("commande", lire("commande", cde["id"])), lien("bon", lire("bon", t["bon_id"]))]}


def verifier(S, R):
    sud, nor = S["etab"]["SUD"]["id"], S["etab"]["NOR"]["id"]
    c = ok(f"/commandes/{R['commande']}")
    assert c["statut"] == "terminee" and c["etablissement_id"] == sud, c
    assert lire("mouvement", R["reception"])["proprietaire_destination_id"] == sud
    stock = {(s["magasin_id"], s["proprietaire_id"]): float(s["quantite"]) for s in lister("stock", article_id=R["article"]) if float(s["quantite"])}
    assert stock == {(S["mag"]["NOR:RES"]["id"], sud): 10, (S["mag"]["SUD:RES"]["id"], sud): 30}, stock
    t = lire("mouvement", R["transfert"])
    assert not t["cession"] and t["proprietaire_destination_id"] == sud, "même propriétaire : pas une cession"
    refuse("ne reçoit pas des fournisseurs", "/commandes", {"magasin_id": S["mag"]["SUD:RES"]["id"], "etablissement_id": sud, "lignes": [
        {"article_id": R["article"], "fournisseur_id": S["four"]["grossiste"]["id"], "nombre": 1}]})
    # Le Nord n'est pas le propriétaire : ce qui reste au Nord ne compte pas dans son stock.
    assert not [s for s in lister("stock", article_id=R["article"], proprietaire_id=nor) if float(s["quantite"])]
