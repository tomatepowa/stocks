"""Une commande validée, rien reçu, s'annule ; une commande annulée ne se rouvre pas, ne se reçoit pas, ne s'efface
pas, et n'est plus attendue."""
from api import creer, lire, ok, refuse
from cas._aide import PEREMPTION, lien

CODE = "CMD04"
TITRE = "Commande validée puis annulée sans réception ; une commande annulée ne se rouvre pas"
THEME = "Commandes"
A_VOIR = ["Commande au grossiste de « CMD04 Ringer lactate poche 500 mL » (référence externe CMD04) : annulée, plus dans les livraisons attendues"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:SOLUTES"]["id"],
                designation=f"{CODE} Ringer lactate poche 500 mL", unite_stock="poche")
    gros = S["four"]["grossiste"]["id"]
    creer("article_fournisseur", article_id=art["id"], fournisseur_id=gros, rang=1, prix_unitaire_ht=1.3, taux_tva=2.1)
    cde = ok("/commandes", {"magasin_id": S["mag"]["PIN:RES"]["id"], "etablissement_id": S["etab"]["PIN"]["id"], "lignes": [
        {"article_id": art["id"], "fournisseur_id": gros, "nombre": 20}]})[0]
    ok(f"/e/commande/{cde['id']}", {"reference_externe": CODE}, "PUT")
    ok(f"/commandes/{cde['id']}/valider", {})
    assert cde["id"] in [c["id"] for c in ok("/commandes/attendues")]
    ok(f"/commandes/{cde['id']}/annuler", {})
    return {"article": art["id"], "commande": cde["id"], "ligne": ok(f"/commandes/{cde['id']}")["lignes"][0]["id"],
            "_liens": [lien("commande", lire("commande", cde["id"]))]}


def verifier(S, R):
    c = lire("commande", R["commande"])
    assert c["statut"] == "annulee", c["statut"]
    assert R["commande"] not in [x["id"] for x in ok("/commandes/attendues")]
    refuse("ne se rouvre pas", f"/commandes/{R['commande']}/reprendre", {})
    refuse("changé entre-temps", f"/commandes/{R['commande']}/valider", {})
    refuse("annulez-la", f"/e/commande/{R['commande']}", methode="DELETE")
    refuse("n'est pas validée", "/reception", {
        "magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} BL",
        "lignes": [{"article_id": R["article"], "quantite": 20, "prix_unitaire": 1.3, "lot": f"{CODE}-A", "peremption": PEREMPTION,
                    "commande_ligne_id": R["ligne"]}]})
