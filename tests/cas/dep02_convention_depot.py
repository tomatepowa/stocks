"""Stock hybride encadré : le même produit est acheté et en dépôt au même endroit. La convention de dépôt dit ce que le fournisseur
laisse (quantité par produit), donne le régime d'un colis qui n'en indique pas, et l'ordre de sortie quand rien ne dit lequel sort
(l'achat d'abord, sauf convention contraire). Le besoin de commande ne compte que le stock acheté."""
from api import appeler, creer, lire, ok, refuse, un
from cas._aide import PEREMPTION, lien, page

CODE = "DEP02"
TITRE = "Convention de dépôt aux Pins : tige convenue à 4, une de moins ; achetée et en dépôt au même endroit, l'achat sort d'abord"
THEME = "Valorisation"
A_VOIR = ["Convention DEP02 : deux produits, l'écart de chacun (la tige à compléter de 1)",
          "Fiche article de la tige, « Achat et dépôt » : 1 acheté, 2 en dépôt à la réserve, 1 à l'arsenal, 4 convenus",
          "« Stocks hybrides » : la tige y est, avec la date de son dernier achat",
          "Réception d'un colis de ce fournisseur : le dépôt est proposé d'office",
          "Commander la tige : « en dépôt chez … : 3 sur 4 convenus »"]


def construire(S):
    modele = S["art"]["DMI-PIN:stimulateur_biotronik"]
    four = S["prix"]["DMI-PIN:stimulateur_biotronik:0"]["fournisseur_id"]
    mag, ars, bloc = S["mag"]["PIN:RES"]["id"], S["mag"]["PIN:ARSENAL"]["id"], S["uf"]["PIN:BLOC"]["id"]

    def article(nom):
        a = creer("article", referentiel_id=S["ref"]["DMI-PIN"]["id"], nature="dmi", famille_id=modele["famille_id"],
                  designation=f"{CODE} {nom}", unite_stock="unité", lot_entree="obligatoire", lot_sortie="obligatoire",
                  serie_entree="sans_objet", serie_sortie="sans_objet", peremption_entree="obligatoire")
        creer("article_fournisseur", article_id=int(a["id"]), fournisseur_id=four, rang=1, prix_unitaire_ht=500, taux_tva=20)
        return int(a["id"]), int(un("reference", article_id=a["id"])["id"])

    (tige, p_tige), (cupule, p_cupule) = article("Tige d'essai"), article("Cupule d'essai")
    conv = creer("convention_depot", fournisseur_id=four, magasin_id=mag, date_debut="2026-01-01", ordre_sortie="achat",
                 document=f"{CODE} contrat")
    creer("convention_depot_ligne", convention_id=conv["id"], reference_id=p_tige, quantite=4)
    l_cupule = creer("convention_depot_ligne", convention_id=conv["id"], reference_id=p_cupule, quantite=2)

    # La convention de l'an dernier, finie : elle ne peut pas être prolongée sur celle-ci.
    ancienne = creer("convention_depot", fournisseur_id=four, magasin_id=mag, date_debut="2025-01-01", date_fin="2025-12-31",
                     document=f"{CODE} ancien contrat")
    creer("convention_depot_ligne", convention_id=ancienne["id"], reference_id=p_tige, quantite=6)

    def ligne(a, quantite, **plus):
        return {"article_id": a, "quantite": quantite, "lot": f"{CODE}-L", "peremption": PEREMPTION, **plus}

    def colis(lignes, **tete):
        return ok("/reception", {"magasin_destination_id": mag, "fournisseur_id": four, "document": f"{CODE} BL", "lignes": lignes, **tete})

    def sortir(quantite, **plus):
        return ok("/bon", {"type": "sortie", "uf_id": bloc, "sejour": f"{CODE}-SEJ", "prescripteur": "Dr Essai",
                           "lignes": [{"article_id": tige, "quantite": quantite, "magasin_source_id": mag, "lot": f"{CODE}-L", **plus}]})[0]

    # Le régime n'est pas dit : tout est sous convention, donc en dépôt. L'achat reste possible, dit explicitement.
    depot = colis([ligne(tige, 4), ligne(cupule, 2)])
    colis([ligne(tige, 2, prix_unitaire=400)], regime="propre")
    ok("/bon", {"type": "transfert", "magasin_destination_id": ars, "lignes": [
        {"article_id": tige, "quantite": 1, "magasin_source_id": mag, "lot": f"{CODE}-L", "regime": "depot", "deposant_id": four}]})
    achat = sortir(1)                       # rien de précisé : l'achat
    pose = sortir(1, regime="depot")        # le dépôt, choisi à l'écran
    return {"tige": tige, "cupule": cupule, "p_tige": p_tige, "p_cupule": p_cupule, "fournisseur": four, "convention": conv["id"], "ancienne": ancienne["id"],
            "ligne_cupule": l_cupule["id"], "depot": depot[0]["reception_id"], "achat": achat["id"], "pose": pose["id"],
            "_liens": [lien("convention_depot", lire("convention_depot", conv["id"])), lien("article", lire("article", tige)),
                       page("#suivi_depot?hybride=true", "Stocks hybrides")]}


def verifier(S, R):
    mag, ars, etab = S["mag"]["PIN:RES"]["id"], S["mag"]["PIN:ARSENAL"]["id"], S["etab"]["PIN"]["id"]
    four, tige = R["fournisseur"], R["tige"]
    assert lire("reception", R["depot"])["regime"] == "depot"
    achat, pose = lire("mouvement", R["achat"]), lire("mouvement", R["pose"])
    assert achat["regime"] == "propre" and float(achat["valeur_unitaire"]) == 400, achat
    assert pose["regime"] == "depot" and float(pose["valeur_unitaire"]) == 500 and pose["deposant_id"] == four, pose

    # Suivi : 1 acheté, 2 en dépôt ici et 1 à l'arsenal (même convention), 4 convenus ; cupule conforme.
    suivi = {(s["article_id"], s["magasin_id"]): s for s in ok(f"/e/suivi_depot?fournisseur_id={four}&limit=500")}
    t = suivi[tige, mag]
    assert [float(t[k]) for k in ("achat", "depot", "depot_armoires", "convenu", "ecart")] == [1, 2, 1, 4, -1], t
    assert t["etat"] == "a_completer" and t["hybride"] and t["dernier_achat"][:10] >= "2026-01-01" and t["ordre_sortie"] == "achat", t
    assert suivi[R["cupule"], mag]["etat"] == "conforme" and not suivi[R["cupule"], mag]["hybride"]
    assert float(suivi[tige, ars]["depot"]) == 1 and suivi[tige, ars]["convenu"] is None and suivi[tige, ars]["etat"] == "en_armoire"
    assert [s["article_id"] for s in ok(f"/e/suivi_depot?hybride=true&article_id={tige}")] == [tige]

    # Rang de sortie proposé à l'écran : l'achat, puis le dépôt.
    rangs = {s["regime"]: s["rang_sortie"] for s in ok(f"/e/stock?article_id={tige}&magasin_id={mag}")}
    assert rangs == {"propre": 2, "depot": 3}, rangs

    # Réception : ce que l'écran propose ; un colis mêlé sans régime est refusé.
    conv = {c["article_id"]: c for c in ok(f"/conventions?magasin_id={mag}&fournisseur_id={four}")}
    assert float(conv[tige]["convenu"]) == 4 and float(conv[tige]["depot"]) == 3, conv
    assert tige in {c["article_id"] for c in ok(f"/conventions?magasin_id={ars}&fournisseur_id={four}")}, "l'arsenal suit la pharmacie"
    autre = S["art"]["DMI-PIN:stimulateur_biotronik"]["id"]
    refuse("mêle des produits", "/reception", {"magasin_destination_id": mag, "fournisseur_id": four, "lignes": [
        {"article_id": a, "quantite": 1, "lot": f"{CODE}-X", "peremption": PEREMPTION} for a in (tige, autre)]})

    # Besoin : le stock acheté seulement (1, pas 3) ; les poses de dépôt ne sont pas une consommation ; l'avertissement y est.
    l = next(x for x in ok(f"/achats?magasin_id={mag}&etablissement_id={etab}&catalogue=oui&q={CODE}")["lignes"] if x["id"] == tige)
    assert float(l["stock"]) == 1 and float(l["sorties"]) == 1, l
    assert [(float(d["depot"]), float(d["convenu"])) for d in l["depots"]] == [(3, 4)], l["depots"]

    # Refus : le même produit sous deux conventions ; un type qui ne se met pas en dépôt ; une quantité nulle ; fin avant début.
    refuse("déjà sous la convention", f"/e/convention_depot/{R['ancienne']}", {"date_fin": None}, "PUT")
    refuse("existe déjà", "/e/convention_depot_ligne", {"convention_id": R["convention"], "reference_id": R["p_tige"], "quantite": 1})
    eco = next(x for x in S["art"].values() if x["nature"] == "economat")
    refuse("ne se reçoit pas en dépôt", "/e/convention_depot_ligne",
           {"convention_id": R["convention"], "reference_id": un("reference", article_id=eco["id"])["id"], "quantite": 1})
    refuse("supérieur à zéro", f"/e/convention_depot_ligne/{R['ligne_cupule']}", {"quantite": 0}, "PUT")
    refuse("finit avant", f"/e/convention_depot/{R['convention']}", {"date_fin": "2025-12-31"}, "PUT")
    refuse("encore en dépôt", f"/e/convention_depot/{R['convention']}", {"magasin_id": ars}, "PUT")
    # Le suivi se lit, il ne s'écrit pas.
    statut, _ = appeler("/e/suivi_depot", {"magasin_id": mag, "reference_id": R["p_tige"], "depot": 9})
    assert statut >= 400
