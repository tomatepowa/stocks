"""Le bloc commande seul, sans la pharmacie : l'arsenal de la Clinique du Sud prépare et valide ses commandes. Le colis arrive chez lui
ou à la pharmacie qui le remplit (la réserve du Nord, PUI centrale), selon la préférence de l'arsenal, à changer sur chaque commande.
Chaque ligne garde sa destination ; la pharmacie qui reçoit voit la commande et la transfère."""
from api import creer, lire, modifier, ok, refuse, stock
from cas._aide import PEREMPTION, lien
from cas._comptes import Poste, compte, livre

CODE = "CMD11"
TITRE = "Commandes de l'arsenal du Sud, préparées et validées par le bloc : l'une livrée sur place, l'autre à la pharmacie du Nord puis transférée"
THEME = "Commandes"
A_VOIR = ["Connecté par « cmd11 » (profil Bloc opératoire sur l'arsenal du Sud) : « Réapprovisionnement », « Livrer : sur place » ou « à la pharmacie »",
          "Commande livrée à la pharmacie : « livrée à Réserve…, pour Arsenal… » sur la fiche, et « Destination » sur son bon",
          "Réception de cette commande au Nord : le bouton « Transférer à Arsenal… » ouvre le bon déjà rempli"]


def construire(S):
    sud, ars, nor = S["etab"]["SUD"]["id"], S["mag"]["SUD:ARSENAL"]["id"], S["mag"]["NOR:RES"]["id"]
    four = creer("fournisseur", raison_sociale=f"{CODE} Fournisseur Test", type="fournisseur", delai_livraison=3)["id"]
    famille = S["art"]["DM-MCO:gants"]["famille_id"]

    def dm(nom, prix):
        a = creer("article", referentiel_id=S["ref"]["DM-MCO"]["id"], nature="dm", famille_id=famille, designation=f"{CODE} {nom}", unite_stock="unité")["id"]
        creer("article_fournisseur", article_id=a, fournisseur_id=four, rang=1, prix_unitaire_ht=prix, taux_tva=20)
        return a
    champ, trocart = dm("Champ stérile", 10), dm("Trocart", 20)

    compte("cmd11", "Bloc", "CMD11", livre("Bloc opératoire", "magasin", S["mag"]["SUD:ARSENAL"]))
    compte("cmd11-pharmacie", "Pharmacie", "CMD11", livre("Pharmacien", "magasin", S["mag"]["NOR:RES"]))
    bloc, pharmacie = Poste().connecter("cmd11"), Poste().connecter("cmd11-pharmacie")

    def commander(article, nombre, **plus):
        statut, r = bloc("/commandes", {"magasin_id": ars, "etablissement_id": sud, "valider": True,
                                        "lignes": [{"article_id": article, "fournisseur_id": four, "nombre": nombre}], **plus})
        assert statut == 201, r
        return r[0]["id"]
    sur_place, amont = commander(champ, 8), commander(trocart, 5, livraison_id=nor)

    def recevoir(poste, magasin, commande, article, quantite, prix, lot):
        statut, c = poste(f"/commandes/{commande}")
        assert statut == 200, c
        statut, r = poste("/reception", {"magasin_destination_id": magasin, "fournisseur_id": four, "document": f"{CODE} BL", "lignes": [
            {"article_id": article, "quantite": quantite, "prix_unitaire": prix, "lot": f"{CODE}-{lot}", "peremption": PEREMPTION,
             "commande_ligne_id": c["lignes"][0]["id"], "proprietaire_destination_id": sud}]})
        assert statut < 300, r
    recevoir(bloc, ars, sur_place, champ, 8, 10, "A")
    recevoir(pharmacie, nor, amont, trocart, 5, 20, "B")
    ok("/bon", {"type": "transfert", "magasin_destination_id": ars, "lignes": [
        {"article_id": trocart, "quantite": 3, "magasin_source_id": nor, "proprietaire_id": sud, "lot": f"{CODE}-B", "peremption": PEREMPTION}]})
    return {"four": four, "champ": champ, "trocart": trocart, "sur_place": sur_place, "amont": amont,
            "_liens": [lien("commande", lire("commande", sur_place)), lien("commande", lire("commande", amont)), lien("magasin", lire("magasin", ars))]}


def verifier(S, R):
    sud, ars, nor = S["etab"]["SUD"]["id"], S["mag"]["SUD:ARSENAL"]["id"], S["mag"]["NOR:RES"]["id"]
    bloc, pharmacie = Poste().connecter("cmd11"), Poste().connecter("cmd11-pharmacie")

    # Validées par le bloc ; la destination est sur chaque ligne, où que le colis arrive.
    place, amont = (ok(f"/commandes/{R[k]}") for k in ("sur_place", "amont"))
    assert place["statut"] == amont["statut"] == "terminee"
    assert (place["magasin_id"], place["livraison_id"]) == (ars, ars) and (amont["magasin_id"], amont["livraison_id"]) == (ars, nor)
    assert {x["magasin_id"] for c in (place, amont) for x in c["lignes"]} == {ars}
    assert amont["livraison_etablissement"]["id"] == S["etab"]["NOR"]["id"], "le bon porte l'adresse de la pharmacie"
    assert stock(R["champ"], magasin_id=ars) == 8 and (stock(R["trocart"], magasin_id=ars), stock(R["trocart"], magasin_id=nor)) == (3, 2)

    # La pharmacie qui reçoit voit la commande livrée chez elle, pas l'autre ; le bloc voit les siennes, et ce qui en est arrivé.
    assert pharmacie(f"/commandes/{R['amont']}")[0] == 200 and pharmacie(f"/commandes/{R['sur_place']}")[0] == 404
    assert float(bloc(f"/commandes/{R['amont']}")[1]["lignes"][0]["recu"]) == 5
    livrees = {c["id"] for c in ok(f"/e/commande?_livree={nor}&fournisseur_id={R['four']}")}
    assert livrees == {R["amont"]} and {c["id"] for c in ok(f"/e/commande?_lieu={ars}&fournisseur_id={R['four']}")} == {R["sur_place"], R["amont"]}

    # Réapprovisionnement de l'arsenal : des DM seulement ; les 2 trocarts restés à la pharmacie sont en route.
    statut, r = bloc(f"/achats?magasin_id={ars}&etablissement_id={sud}&catalogue=oui&q={CODE}")
    lignes = {x["id"]: x for x in r["lignes"]}
    assert statut == 200 and set(lignes) == {R["champ"], R["trocart"]}, lignes
    assert (float(lignes[R["trocart"]]["en_commande"]), float(lignes[R["trocart"]]["en_route"]), float(lignes[R["champ"]]["en_route"])) == (2, 2, 0)
    assert {(x["magasin_id"], x["prefere"]) for x in r["livraisons"]} == {(ars, True), (nor, False)}
    assert ars in {m["id"] for m in ok("/e/magasin?_commande=oui&limit=500")} and S["mag"]["SUD:RES"]["id"] not in {m["id"] for m in ok("/e/magasin?_commande=oui&limit=500")}

    def commande(article, magasin=ars, etab=sud, fournisseur=R["four"], **plus):
        return {"magasin_id": magasin, "etablissement_id": etab, "lignes": [{"article_id": article, "fournisseur_id": fournisseur, "nombre": 1}], **plus}
    refuse("que des dispositifs médicaux", "/commandes", commande(S["art"]["MED-GRP:para500"]["id"]))
    refuse("ou à la pharmacie qui le remplit", "/commandes", commande(R["champ"], livraison_id=S["mag"]["PIN:RES"]["id"]))
    refuse("ou à la pharmacie qui le remplit", "/commandes", commande(R["champ"], magasin=nor, livraison_id=ars))
    assert bloc("/commandes", commande(R["champ"], magasin=nor))[0] == 403, "hors de son périmètre"

    # Préférence de l'arsenal : proposée d'office, changée sur la commande en préparation, figée ensuite.
    modifier("magasin", ars, livraison_commandes="pharmacie")
    essai = None
    try:
        essai = ok("/commandes", commande(R["champ"]))[0]["id"]
        assert lire("commande", essai)["livraison_id"] == nor
        statut, r = bloc(f"/e/commande/{essai}", {"livraison_id": ars}, "PUT")
        assert statut == 200 and r["livraison_id"] == ars, r
        ok(f"/commandes/{essai}/valider", {})
        refuse("lieu de livraison ne changent plus", f"/e/commande/{essai}", {"livraison_id": nor}, "PUT")
        ok(f"/commandes/{essai}/reprendre", {})
    finally:
        modifier("magasin", ars, livraison_commandes="ici")
        if essai:
            ok(f"/e/commande/{essai}", methode="DELETE")
