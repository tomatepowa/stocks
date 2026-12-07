"""Commandes passées d'un coup chez plusieurs fournisseurs : un achat groupé (ACH…) les rassemble. Une commande validée
attend d'être envoyée au fournisseur (« Marquer envoyée ») ; remise en préparation, elle redevient à envoyer. Réglage
« Suivre l'envoi » à non : validée vaut envoyée."""
from api import appeler, lire, lister, ok, refuse
from cas._aide import PEREMPTION, lien

CODE = "CMD07"
TITRE = "Furosémide au grossiste et paracétamol au laboratoire, commandés d'un clic : un achat groupé, deux bons à envoyer"
THEME = "Commandes"
A_VOIR = ["Achat groupé des Pins : deux commandes validées, celle du grossiste envoyée et reçue en partie, celle du laboratoire encore à envoyer",
          "Frise de la commande du grossiste : En préparation → Commandée → Envoyée → Livraison ; sur sa réception, la même frise (« ce colis »)",
          "Accueil « À faire » : la commande du laboratoire compte dans les bons de commande à envoyer",
          "Une commande passée seule n'a pas d'achat groupé"]


def construire(S):
    mag, etab = S["mag"]["PIN:RES"], S["etab"]["PIN"]
    ctx = {"magasin_id": mag["id"], "etablissement_id": etab["id"]}
    furo, para = S["art"]["MED-GRP:furo40"], S["art"]["MED-GRP:para500"]
    p_furo, p_para = S["prix"]["MED-GRP:furo40:grossiste"], S["prix"]["MED-GRP:para500:0"]

    def ligne(art, prix, nombre):
        return {"article_id": art["id"], "fournisseur_id": prix["fournisseur_id"], "conditionnement_id": prix["conditionnement_id"], "nombre": nombre}

    # Deux fournisseurs d'un coup, validées : un achat groupé commun, aucune encore envoyée.
    crees = ok("/commandes", {**ctx, "valider": True, "lignes": [ligne(furo, p_furo, 2), ligne(para, p_para, 3)]})
    assert len(crees) == 2 and len({c["achat"] for c in crees}) == 1 and crees[0]["achat"].startswith("ACH"), crees
    assert all(c["statut"] == "validee" for c in crees), crees
    achat = ok(f"/achat/{crees[0]['achat_id']}")
    assert {c["id"] for c in achat["commandes"]} == {c["id"] for c in crees}, achat
    assert all(c["envoyee_le"] is None for c in achat["commandes"]), achat
    gros = next(c for c in crees if lire("commande", c["id"])["fournisseur_id"] == p_furo["fournisseur_id"])
    labo = next(c for c in crees if c is not gros)

    # Envoi : une fois ; « pas encore envoyée » la remet à envoyer ; remise en préparation, elle repart de zéro.
    ok(f"/commandes/{gros['id']}/envoyer", {})
    refuse("a changé", f"/commandes/{gros['id']}/envoyer", {})
    ok(f"/commandes/{gros['id']}/pas_envoyee", {})
    ok(f"/commandes/{gros['id']}/envoyer", {})
    ok(f"/commandes/{labo['id']}/envoyer", {})
    ok(f"/commandes/{labo['id']}/reprendre", {})
    assert lire("commande", labo["id"])["envoyee_le"] is None, "remise en préparation : plus envoyée"
    refuse("a changé", f"/commandes/{labo['id']}/envoyer", {})  # en préparation : rien à envoyer
    ok(f"/commandes/{labo['id']}/valider", {})

    # Une boîte du furosémide reçue : la commande, envoyée, est reçue en partie ; elle ne redevient plus « à envoyer ».
    l = next(x for x in ok(f"/commandes/{gros['id']}")["lignes"])
    rec = ok("/reception", {"magasin_destination_id": mag["id"], "fournisseur_id": p_furo["fournisseur_id"], "document": f"{CODE} BL",
                            "lignes": [{"article_id": l["article_id"], "quantite": l["contenance"], "prix_unitaire": l["prix_unitaire"] or 1,
                                        "lot": f"{CODE}-A", "peremption": PEREMPTION, "commande_ligne_id": l["id"]}]})
    refuse("a changé", f"/commandes/{gros['id']}/pas_envoyee", {})

    # Une seule commande : pas d'achat groupé.
    seule = ok("/commandes", {**ctx, "lignes": [ligne(para, p_para, 1)]})
    assert len(seule) == 1 and seule[0]["achat"] is None, seule
    ok(f"/e/commande/{seule[0]['id']}", methode="DELETE")

    # Envoi non suivi : la validation vaut envoi.
    ok("/parametres", {"commande_suivre_envoi": "non"}, "PUT")
    try:
        directe = ok("/commandes", {**ctx, "valider": True, "lignes": [ligne(para, p_para, 1)]})[0]
        assert lire("commande", directe["id"])["envoyee_le"], "validée vaut envoyée"
        ok(f"/commandes/{directe['id']}/annuler", {})
    finally:
        ok("/parametres", {"commande_suivre_envoi": "oui"}, "PUT")

    a = lire("achat", crees[0]["achat_id"])
    return {"achat": a["id"], "gros": gros["id"], "labo": labo["id"], "reception": rec[0]["reception_id"],
            "_liens": [lien("achat", a), lien("commande", lire("commande", gros["id"])), lien("commande", lire("commande", labo["id"]))]}


def verifier(S, R):
    a = ok(f"/achat/{R['achat']}")
    etats = {c["id"]: c for c in a["commandes"]}
    assert etats[R["gros"]]["statut"] == "partielle" and etats[R["gros"]]["envoyee_le"], etats
    assert etats[R["labo"]]["statut"] == "validee" and etats[R["labo"]]["envoyee_le"] is None, etats
    assert lire("achat", R["achat"])["a_envoyer"] == 1
    # Bons à envoyer (accueil) : la commande du laboratoire, pas celle du grossiste.
    a_envoyer = {c["id"] for c in lister("commande", _a_envoyer="oui")}
    assert R["labo"] in a_envoyer and R["gros"] not in a_envoyer, a_envoyer
    # La chaîne des documents part de l'achat groupé, jusqu'à la réception.
    ch = ok(f"/chaine/reception/{R['reception']}")
    assert [x["id"] for x in ch["achats"]] == [R["achat"]] and R["gros"] in [c["id"] for c in ch["commandes"]], ch
    assert ok(f"/commandes/{R['gros']}")["achat"]["id"] == R["achat"]
    # Un achat groupé ne se saisit ni ne se modifie ; une commande n'en change pas.
    refuse("calculé", "/e/achat", {"magasin_id": S["mag"]["PIN:RES"]["id"]})
    assert appeler(f"/e/achat/{R['achat']}", {"magasin_id": S["mag"]["PIN:RES"]["id"]}, "PUT")[0] >= 400
    assert appeler(f"/e/achat/{R['achat']}", methode="DELETE")[0] >= 400
    refuse("a changé", f"/commandes/{R['gros']}/pas_envoyee", {})
