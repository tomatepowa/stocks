"""Niveau commandé : le conditionnement du tarif est proposé, mais la boîte (N1) comme le carton (N2) du produit se
commandent. Le prix est celui de ce niveau si le fournisseur en a un, sinon le même à l'unité de stock."""
import front
from api import creer, lire, modifier, ok, refuse
from cas._aide import lien

CODE = "CMD10"
TITRE = "Lingettes commandées à la boîte ou au carton, chez un fournisseur qui a un prix au carton et un autre qui n'en a pas"
THEME = "Commandes"
A_VOIR = ["Réapprovisionnement, économat des Pins, recherche « CMD10 » : sous le fournisseur, choix entre N1 (boîte de 10), N2 (carton de 6 boîtes) et N3 (palette de 4 cartons)",
          "Passer de N1 à N2 garde la quantité en unités de stock (arrondie au carton) et prend le prix au carton",
          "Commandes CMD10 : une en préparation (niveau à changer sur la ligne), une reçue en cartons"]


def construire(S):
    hyg, autre = S["four"]["hygiene"]["id"], S["four"]["dm"]["id"]
    mag, etab = S["mag"]["PIN:ECO"], S["etab"]["PIN"]
    ctx = {"magasin_id": mag["id"], "etablissement_id": etab["id"]}
    a = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:HYG"]["id"],
              designation=f"{CODE} Lingettes", unite_stock="lingette")
    boite = ok("/conditionnement", {"texte": "boîte de 10", "article_id": a["id"]})
    carton = ok("/conditionnement", {"texte": "carton de 6", "article_id": a["id"]})
    assert (boite["niveau"], carton["niveau"], float(carton["quantite"])) == (1, 2, 60), (boite, carton)
    palette = ok("/conditionnement", {"texte": "palette de 4", "article_id": a["id"]})
    assert (palette["niveau"], float(palette["quantite"])) == (3, 240), palette
    creer("article_fournisseur", article_id=a["id"], fournisseur_id=hyg, rang=1, conditionnement_id=boite["id"], prix_unitaire_ht=2,
          reference_fournisseur="CMD10-B", taux_tva=20)
    creer("article_fournisseur", article_id=a["id"], fournisseur_id=hyg, rang=2, conditionnement_id=carton["id"], prix_unitaire_ht=1.5,
          reference_fournisseur="CMD10-C", taux_tva=20)
    creer("article_fournisseur", article_id=a["id"], fournisseur_id=autre, rang=3, conditionnement_id=boite["id"], prix_unitaire_ht=3, taux_tva=20)

    def commander(four, *lignes, **plus):
        return ok("/commandes", {**ctx, **plus, "lignes": [{"article_id": a["id"], "fournisseur_id": four, "conditionnement_id": k["id"],
                                                             "nombre": n} for k, n in lignes]})[0]["id"]

    def ligne(cde):
        l = ok(f"/commandes/{cde}")["lignes"][0]
        return l, (l["conditionnement_id"], float(l["nombre"]), float(l["quantite"]), float(l["prix_unitaire"]), l["reference"])

    # Deux cartons, au prix du carton ; reçus en cartons.
    recue = commander(hyg, (carton, 2), valider=True)
    l, vu = ligne(recue)
    assert vu == (carton["id"], 2, 120, 1.5, "CMD10-C") and float(l["tarif"]) == 1.5, l
    ok("/reception", {"magasin_destination_id": mag["id"], "fournisseur_id": hyg, "document": f"{CODE} BL", "lignes": [
        {"article_id": a["id"], "conditionnement_id": carton["id"], "nombre": 2, "prix_unitaire": 1.5, "commande_ligne_id": l["id"]}]})
    assert ok(f"/commandes/{recue}")["statut"] == "terminee"
    assert a["id"] not in [x["article_id"] for x in ok(f"/tarifs?fournisseur_id={hyg}&ecarts=oui")], "payé au tarif du carton : aucun écart"

    # En préparation : le niveau change sur la ligne, le tarif et la référence suivent.
    prepa = commander(hyg, (boite, 12))
    l, vu = ligne(prepa)
    assert vu == (boite["id"], 12, 120, 2, "CMD10-B") and [n["niveau"] for n in l["niveaux"]] == [1, 2, 3], l
    modifier("commande_ligne", l["id"], conditionnement_id=carton["id"], nombre=2)
    assert ligne(prepa)[1] == (carton["id"], 2, 120, 1.5, "CMD10-C"), ligne(prepa)
    # Cinq boîtes de plus : comptées ensemble dans le plus petit niveau, et un carton ajouté à des boîtes aussi.
    commander(hyg, (boite, 5), commande_id=prepa)
    assert ligne(prepa)[1][:3] == (boite["id"], 17, 170), ligne(prepa)
    commander(hyg, (carton, 1), commande_id=prepa)
    assert ligne(prepa)[1][:3] == (boite["id"], 23, 230), ligne(prepa)
    # Un prix négocié ne bouge pas en changeant de niveau.
    modifier("commande_ligne", l["id"], prix_unitaire=1.8)
    modifier("commande_ligne", l["id"], conditionnement_id=carton["id"], nombre=4)
    assert ligne(prepa)[1][:4] == (carton["id"], 4, 240, 1.8), ligne(prepa)
    # Troisième niveau : mêmes 240 lingettes en une palette ; puis remise en cartons.
    modifier("commande_ligne", l["id"], conditionnement_id=palette["id"], nombre=1)
    assert ligne(prepa)[1][:4] == (palette["id"], 1, 240, 1.8), ligne(prepa)
    modifier("commande_ligne", l["id"], conditionnement_id=carton["id"], nombre=4)
    return {"palette": palette["id"], "article": a["id"], "boite": boite["id"], "carton": carton["id"], "recue": recue, "ligne_recue": ok(f"/commandes/{recue}")["lignes"][0]["id"],
            "_liens": [lien("commande", lire("commande", c)) for c in (prepa, recue)]}


def verifier(S, R):
    r = ok(f"/achats?magasin_id={S['mag']['PIN:ECO']['id']}&etablissement_id={S['etab']['PIN']['id']}&catalogue=oui&q={CODE}")
    offres = {o["fournisseur_id"]: o for l in r["lignes"] if l["id"] == R["article"] for o in l["offres"]}
    hyg, autre = offres[S["four"]["hygiene"]["id"]], offres[S["four"]["dm"]["id"]]
    assert hyg["conditionnement_id"] == R["boite"], "le conditionnement du prix est proposé"
    niveaux = lambda o: [(n["conditionnement_id"], n["niveau"], float(n["contenance"]), float(n["prix"])) for n in o["niveaux"]]
    assert niveaux(hyg) == [(R["boite"], 1, 10, 2), (R["carton"], 2, 60, 1.5), (R["palette"], 3, 240, 2)], hyg["niveaux"]
    assert niveaux(autre) == [(R["boite"], 1, 10, 3), (R["carton"], 2, 60, 3), (R["palette"], 3, 240, 3)], autre["niveaux"]
    # À l'écran : l'offre passe au carton, 13 boîtes deviennent 3 cartons ; un niveau inconnu ne change rien.
    o, n, meme = front.scenario(
        f"const o = {front.json.dumps(hyg)}; const k = offreAuNiveau(o, {R['carton']}); return [k, auNiveau(13 * 10, k), offreAuNiveau(o, 0)];",
        [("achats.js", "auNiveau"), ("achats.js", "offreAuNiveau")])
    assert (o["conditionnement_id"], o["reference"], o["fournisseur_id"], n) == (R["carton"], "CMD10-C", hyg["fournisseur_id"], 3), (o, n)
    assert meme["conditionnement_id"] == R["boite"]
    refuse("ne changent plus", f"/e/commande_ligne/{R['ligne_recue']}", {"conditionnement_id": R["boite"]}, "PUT")
