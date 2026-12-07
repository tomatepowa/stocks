"""Une commande entière, reçue en deux colis, renvoyée au fournisseur d'un coup : un seul bon RTF dont chaque ligne
désigne la ligne reçue. Sans remplacement demandé, la commande reste terminée."""
from api import creer, lire, lister, ok
from cas._aide import PEREMPTION, lien

CODE = "CMD06"
TITRE = "Commande entière (deux articles, deux colis) renvoyée au fournisseur en un seul bon, sans remplacement"
THEME = "Commandes"
A_VOIR = ["Commande au grossiste de « CMD06 Sérum physiologique » et « CMD06 Eau pour préparation injectable », reçue en deux colis",
          "Un seul bon de retour (RTF) : chaque ligne renvoie sa ligne reçue ; stock à zéro ; la commande reste terminée"]


def construire(S):
    gros, res = S["four"]["grossiste"]["id"], S["mag"]["PIN:RES"]["id"]
    arts = []
    for nom in ("Sérum physiologique 0,9 % ampoule 10 mL", "Eau pour préparation injectable ampoule 10 mL"):
        a = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:SOLUTES"]["id"],
                  designation=f"{CODE} {nom}", unite_stock="ampoule")
        creer("article_fournisseur", article_id=a["id"], fournisseur_id=gros, rang=1, prix_unitaire_ht=0.2, taux_tva=2.1)
        arts.append(a["id"])
    cde = ok("/commandes", {"magasin_id": res, "etablissement_id": S["etab"]["PIN"]["id"], "valider": True, "lignes": [
        {"article_id": a, "fournisseur_id": gros, "nombre": 50} for a in arts]})[0]
    for i, l in enumerate(ok(f"/commandes/{cde['id']}")["lignes"]):
        ok("/reception", {"magasin_destination_id": res, "fournisseur_id": gros, "document": f"{CODE} BL {i + 1}", "lignes": [
            {"article_id": l["article_id"], "quantite": 50, "prix_unitaire": 0.2, "lot": f"{CODE}-{i + 1}", "peremption": PEREMPTION,
             "commande_ligne_id": l["id"]}]})
    recues = lister("mouvement", type="reception", commande_id=cde["id"])
    assert len(recues) == 2
    bon = ok("/bon", {"type": "retour_fournisseur", "fournisseur_id": gros, "motif": f"{CODE} : chaîne du froid rompue", "lignes": [
        {"article_id": m["article_id"], "quantite": m["quantite"], "lot": m["lot"], "peremption": m["peremption"], "retour_de_id": m["id"],
         "magasin_source_id": m["magasin_destination_id"], "proprietaire_id": m["proprietaire_destination_id"]} for m in recues]})
    return {"arts": arts, "commande": cde["id"], "bon": bon[0]["bon_id"],
            "_liens": [lien("commande", lire("commande", cde["id"])), lien("bon", lire("bon", bon[0]["bon_id"]))]}


def verifier(S, R):
    retours = lister("mouvement", bon_id=R["bon"])
    assert len(retours) == 2 and {m["type"] for m in retours} == {"retour_fournisseur"}, retours
    assert lire("bon", R["bon"])["code"].startswith("RTF")
    for a in R["arts"]:
        assert sum(float(s["quantite"]) for s in lister("stock", article_id=a)) == 0, "tout est renvoyé"
    c = ok(f"/commandes/{R['commande']}")
    assert c["statut"] == "terminee" and [(x["id"], x["articles"]) for x in c["retours"]] == [(R["bon"], 2)], (c["statut"], c["retours"])
    assert R["commande"] not in [x["id"] for x in ok("/commandes/attendues")], "sans remplacement : rien n'est attendu"
