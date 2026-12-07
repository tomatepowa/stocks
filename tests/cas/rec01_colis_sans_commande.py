"""Colis reçu sans commande : un numéro REC attribué par la base, le n° du bon de livraison, un prix par ligne. Une
réception saisie comme simple mouvement reçoit aussi son numéro."""
from api import creer, lire, lister, ok, refuse
from cas._aide import PEREMPTION, lien

CODE = "REC01"
TITRE = "Colis sans commande : numéro REC, bon de livraison, deux lignes et leur prix"
THEME = "Réceptions"
A_VOIR = ["Réception « REC01 BL 4521 » au grossiste : « REC01 Povidone iodée flacon » (12 à 2,35 €) et « REC01 Vaseline tube » (20 à 1,10 €)",
          "Une réception saisie ligne par ligne a aussi son numéro REC"]


def construire(S):
    gros = S["four"]["grossiste"]["id"]
    arts = [creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:SOLUTES"]["id"],
                  designation=f"{CODE} {nom}", unite_stock=u) for nom, u in [("Povidone iodée flacon", "flacon"), ("Vaseline tube", "tube")]]
    lignes = ok("/reception", {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": gros, "document": f"{CODE} BL 4521",
                               "lignes": [{"article_id": arts[0]["id"], "quantite": 12, "prix_unitaire": 2.35, "lot": f"{CODE}-A", "peremption": PEREMPTION},
                                          {"article_id": arts[1]["id"], "quantite": 20, "prix_unitaire": 1.1, "lot": f"{CODE}-B", "peremption": PEREMPTION}]})
    seul = creer("mouvement", type="reception", article_id=arts[1]["id"], quantite=5, prix_unitaire=1.1, fournisseur_id=gros,
                 magasin_destination_id=S["mag"]["PIN:RES"]["id"], lot=f"{CODE}-C", peremption=PEREMPTION, document=f"{CODE} BL 4522")
    return {"arts": [a["id"] for a in arts], "reception": lignes[0]["reception_id"], "seul": seul["reception_id"],
            "_liens": [lien("reception", lire("reception", lignes[0]["reception_id"]))]}


def verifier(S, R):
    r = lire("reception", R["reception"])
    assert r["code"].startswith("REC") and r["document"] == f"{CODE} BL 4521", r
    assert r["fournisseur_id"] == S["four"]["grossiste"]["id"] and r["etablissement_id"] == S["etab"]["PIN"]["id"], r
    lignes = sorted(lister("mouvement", reception_id=R["reception"]), key=lambda m: m["id"])
    assert [(m["article_id"], float(m["quantite"]), float(m["prix_unitaire"])) for m in lignes] == \
        [(R["arts"][0], 12, 2.35), (R["arts"][1], 20, 1.1)], lignes
    seul = lire("reception", R["seul"])
    assert seul["code"].startswith("REC") and seul["code"] != r["code"] and seul["document"] == f"{CODE} BL 4522", seul
    # Sans prix, ou sans fournisseur : refusé, rien n'est enregistré.
    corps = {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} refus",
             "lignes": [{"article_id": R["arts"][0], "quantite": 1, "prix_unitaire": 2.35, "lot": f"{CODE}-A"},
                        {"article_id": R["arts"][1], "quantite": 1, "lot": f"{CODE}-B"}]}
    refuse("Ligne 2", "/reception", corps)
    refuse("fournisseur", "/reception", {**corps, "fournisseur_id": None})
    assert not lister("reception", document=f"{CODE} refus")
