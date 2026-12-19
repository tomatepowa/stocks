"""Le bloc corrige un prix sur sa commande ; s'il le choisit, le prix passe aussi dans le tarif de son établissement, jamais dans celui du
groupe. Un gros écart se confirme. « Prix modifiés » les montre au pharmacien, pour information : qui, quand, ancien et nouveau prix, écart."""
from api import appeler, creer, lire, ok, refuse
from cas._aide import lien, page
from cas._comptes import Poste, compte, livre, profil

CODE = "PRX06"
TITRE = "Trois prix changés par le bloc des Pins : un sur la commande seulement (+5 %), deux aussi dans le tarif des Pins (+10 % et, confirmé, +50 %)"
THEME = "Tarifs"
A_VOIR = ["« Prix modifiés » (menu Commander), ce mois-ci : les trois lignes, par « prx06 », avec leur commande ; +50 % ressort, filtre « Gros écarts »",
          "« PRX06 Trocart » : 30 € pour la Clinique des Pins, toujours 20 € pour le groupe",
          "Connecté par « prx06 » : sous un prix changé, « aussi dans le tarif de… »"]


def construire(S):
    pin, ars = S["etab"]["PIN"]["id"], S["mag"]["PIN:ARSENAL"]["id"]
    four, autre = (creer("fournisseur", raison_sociale=f"{CODE} {n} Test", type="fournisseur", delai_livraison=3)["id"] for n in ("Fournisseur", "Autre"))
    arts = {}
    for nom, prix in (("Champ", 10), ("Lame", 10), ("Trocart", 20)):
        a = arts[nom] = creer("article", referentiel_id=S["ref"]["DM-MCO"]["id"], nature="dm", famille_id=S["art"]["DM-MCO:gants"]["famille_id"],
                              designation=f"{CODE} {nom}", unite_stock="unité")["id"]
        creer("article_fournisseur", article_id=a, fournisseur_id=four, rang=1, prix_unitaire_ht=prix, taux_tva=20)
        creer("article_fournisseur", article_id=a, fournisseur_id=autre, rang=2, prix_unitaire_ht=prix * 2, taux_tva=20)
    compte("prx06", "Bloc", "PRX06", livre("Bloc opératoire", "magasin", S["mag"]["PIN:ARSENAL"]))
    compte("prx06-sans", "Sans tarif", "PRX06", profil("Essai : commandes sans tarif", ["Ouvrir", "ArticlesLire", "StockLire", "PrixLire", "CommandesLire", "CommandesPreparer"]))
    bloc = Poste().connecter("prx06")
    corps = {"magasin_id": ars, "etablissement_id": pin, "valider": True, "lignes": [
        {"article_id": arts["Champ"], "fournisseur_id": four, "nombre": 10, "prix_unitaire": 10.5},
        {"article_id": arts["Lame"], "fournisseur_id": four, "nombre": 10, "prix_unitaire": 11, "au_tarif": True},
        {"article_id": arts["Trocart"], "fournisseur_id": four, "nombre": 2, "prix_unitaire": 30, "au_tarif": True}]}
    statut, r = bloc("/commandes", corps)
    assert statut == 400 and "confirmez" in r, r  # rien n'est enregistré
    corps["lignes"][2]["confirme"] = True
    statut, r = bloc("/commandes", corps)
    assert statut == 201, r
    return {"four": four, "arts": arts, "commande": r[0]["id"],
            "_liens": [page("#prix_modifie", "Prix modifiés"), lien("commande", lire("commande", r[0]["id"])), lien("article", lire("article", arts["Trocart"]))]}


def prix(article, four):
    return {p["etablissement_id"]: (float(p["prix_unitaire_ht"]), p["rang"]) for p in ok(f"/e/article_fournisseur?article_id={article}&fournisseur_id={four}")}


def verifier(S, R):
    pin, ars, four, arts = S["etab"]["PIN"]["id"], S["mag"]["PIN:ARSENAL"]["id"], R["four"], R["arts"]
    # Le tarif des Pins naît à côté de celui du groupe, au même rang ; celui du groupe ne bouge pas.
    assert [prix(arts[n], four) for n in ("Champ", "Lame", "Trocart")] == [{None: (10, 1)}, {None: (10, 1), pin: (11, 1)}, {None: (20, 1), pin: (30, 1)}]

    lignes = {x["article_id"]: x for x in ok(f"/e/prix_modifie?fournisseur_id={four}")}
    vu = {n: (lignes[a]["origine"], float(lignes[a]["ancien"]), float(lignes[a]["nouveau"]), float(lignes[a]["ecart"])) for n, a in arts.items()}
    assert vu == {"Champ": ("commande", 10, 10.5, 5), "Lame": ("tarif", 10, 11, 10), "Trocart": ("tarif", 20, 30, 50)}, vu
    for x in lignes.values():
        assert (x["commande_id"], x["magasin_id"], x["etablissement_id"]) == (R["commande"], ars, pin) and "PRX06" in x["utilisateur"], x
    assert [x["article_id"] for x in ok(f"/e/prix_modifie?fournisseur_id={four}&_gros=oui")] == [arts["Trocart"]]
    assert len(ok(f"/e/prix_modifie?fournisseur_id={four}&_service=oui")) == 3
    statut, _ = appeler("/e/prix_modifie", {"article_id": arts["Champ"], "nouveau": 1})
    assert statut >= 400, "rempli par la base seulement"
    # Le bloc des Pins voit les siens ; celui du Sud, non.
    assert len(Poste().connecter("prx06")(f"/e/prix_modifie?fournisseur_id={four}")[1]) == 3
    assert Poste().connecter("cmd11")(f"/e/prix_modifie?fournisseur_id={four}")[1] == []

    # Remise en préparation : le prix de la commande n'a plus cours ; validée de nouveau, il revient.
    bloc = Poste().connecter("prx06")
    assert bloc(f"/commandes/{R['commande']}/reprendre", {})[0] == 200
    try:
        assert {x["article_id"] for x in ok(f"/e/prix_modifie?fournisseur_id={four}")} == {arts["Lame"], arts["Trocart"]}
    finally:
        assert bloc(f"/commandes/{R['commande']}/valider", {})[0] == 200
    assert len(ok(f"/e/prix_modifie?fournisseur_id={four}")) == 3

    # Depuis une ligne : même règle ; sans le droit, le prix reste celui de la commande.
    ligne = next(x["id"] for x in ok(f"/commandes/{R['commande']}")["lignes"] if x["article_id"] == arts["Champ"])
    assert Poste().connecter("prx06-sans")(f"/commandes/ligne/{ligne}/tarif", {})[0] == 403
    refuse("Ligne de commande inconnue", "/commandes/ligne/0/tarif", {})
