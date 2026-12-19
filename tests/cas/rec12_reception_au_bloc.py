"""Le bloc reçoit directement des fournisseurs, en achat, en dépôt ou en prêt : ce qui est reçu à l'arsenal y reste. Un profil
sans les prix ni les commandes, donné sur le seul arsenal, réceptionne et rend au fournisseur sans voir ni saisir un prix (le profil
« Bloc opératoire » livré, lui, commande et voit les prix : cas CMD11) ; une convention de dépôt peut porter sur l'arsenal, et celle de la pharmacie qui le remplit vaut toujours pour lui."""
import datetime

from api import creer, lire, modifier, ok, refuse, stock, un
from cas._aide import PEREMPTION, lien, nouvel_article, page
from cas._comptes import Poste, compte, profil

CODE = "REC12"
TITRE = "Réception directe à l'arsenal des Pins : un DM acheté, une vis sous la convention de l'arsenal, une plaque sous celle de la pharmacie, un kit prêté"
THEME = "Réceptions"
A_VOIR = ["Connecté par « rec12 » (profil d'essai « bloc sans les prix » sur l'arsenal) : « Réceptionner un colis », la ligne reste à l'arsenal, sans colonne de prix",
          "Convention REC12 de l'arsenal : 3 vis convenues, 2 en dépôt (une rendue)",
          "Fiche de l'arsenal : « Un autre magasin et les fournisseurs » ; l'armoire REC12, elle, ne reçoit que de la pharmacie",
          "Rôle « Arsenal » : « Reçoit des fournisseurs » est coché"]


def ligne(article, lot, quantite=1, **plus):
    return {"article_id": article, "quantite": quantite, "lot": f"{CODE}-{lot}", "peremption": PEREMPTION, **plus}


def construire(S):
    pin = S["etab"]["PIN"]["id"]
    res, ars = S["mag"]["PIN:RES"]["id"], S["mag"]["PIN:ARSENAL"]["id"]
    modele = S["art"]["DMI-PIN:stimulateur_biotronik"]
    four = S["prix"]["DMI-PIN:stimulateur_biotronik:0"]["fournisseur_id"]

    def dmi(nom, prix):
        a = int(creer("article", referentiel_id=S["ref"]["DMI-PIN"]["id"], nature="dmi", famille_id=modele["famille_id"],
                      designation=f"{CODE} {nom}", unite_stock="unité", lot_entree="obligatoire", lot_sortie="obligatoire",
                      serie_entree="sans_objet", serie_sortie="sans_objet", peremption_entree="obligatoire")["id"])
        creer("article_fournisseur", article_id=a, fournisseur_id=four, rang=1, prix_unitaire_ht=prix, taux_tva=20)
        return a

    vis, plaque, kit, sans_tarif = dmi("Vis d'essai", 40), dmi("Plaque d'essai", 300), dmi("Kit d'essai", 700), dmi("Clou sans tarif", None)
    champ = S["art"]["DM-MCO:gants"]
    dm = int(creer("article", referentiel_id=S["ref"]["DM-MCO"]["id"], nature="dm", famille_id=champ["famille_id"],
                   designation=f"{CODE} Champ opératoire", unite_stock="unité")["id"])
    creer("article_fournisseur", article_id=dm, fournisseur_id=four, rang=1, prix_unitaire_ht=2.5, taux_tva=20)

    def convention(magasin, article, quantite):
        c = creer("convention_depot", fournisseur_id=four, magasin_id=magasin, date_debut="2026-01-01", ordre_sortie="achat",
                  document=f"{CODE} contrat")
        creer("convention_depot_ligne", convention_id=c["id"], reference_id=un("reference", article_id=article)["id"], quantite=quantite)
        return c["id"]
    conv_ars, conv_res = convention(ars, vis, 3), convention(res, plaque, 2)

    sans_prix = profil("Essai : bloc sans les prix", ["Ouvrir", "ArticlesLire", "StockLire", "Receptionner", "RetournerFournisseur", "Delivrer", "Compter",
                                                      "PoserPret", "PatientsLire", "ReferentielsLire"])
    compte("rec12", "Bloc", "REC12", {"profil_id": sans_prix, "perimetre": "magasin", "perimetre_id": ars})
    p = Poste().connecter("rec12")

    def recevoir(lignes, **plus):
        statut, r = p("/reception", {"magasin_destination_id": ars, "fournisseur_id": four, "document": f"{CODE} BL", "lignes": lignes, **plus})
        assert statut < 300, r
        return r[0]
    achat = recevoir([ligne(dm, "DM", 10)])
    depot = recevoir([ligne(vis, "V", 3)])           # convention de l'arsenal
    amont = recevoir([ligne(plaque, "P")])           # convention de la pharmacie, que ce profil ne voit pas
    pret = recevoir([ligne(kit, "K")], regime="pret", intervention_le=(datetime.date.today() + datetime.timedelta(days=4)).isoformat())

    def rendre(article, lot, quantite, **plus):
        statut, r = p("/bon", {"type": "retour_fournisseur", "fournisseur_id": four, "motif": "Non conforme", "lignes": [
            {"article_id": article, "quantite": quantite, "magasin_source_id": ars, "lot": f"{CODE}-{lot}", **plus}]})
        assert statut < 300, r
        return r[0]["id"]
    rendus = [rendre(dm, "DM", 4, retour_de_id=achat["id"]), rendre(vis, "V", 1, regime="depot")]

    armoire = creer("magasin", etablissement_id=pin, libelle=f"{CODE} Armoire", role="armoire", uf_id=S["uf"]["PIN:BLOC"]["id"],
                    magasin_source_id=res, approvisionnement="les_deux")
    ferme = creer("magasin", etablissement_id=pin, libelle=f"{CODE} Arsenal rempli par la pharmacie", role="arsenal", uf_id=S["uf"]["PIN:BLOC"]["id"],
                  magasin_source_id=res, approvisionnement="magasin")
    return {"dm": dm, "vis": vis, "plaque": plaque, "kit": kit, "sans_tarif": sans_tarif, "four": four, "conv_ars": conv_ars, "conv_res": conv_res,
            "recus": {k: m["id"] for k, m in (("achat", achat), ("depot", depot), ("amont", amont), ("pret", pret))}, "rendus": rendus,
            "armoire": armoire["id"], "ferme": ferme["id"],
            "_liens": [lien("magasin", lire("magasin", ars)), lien("convention_depot", lire("convention_depot", conv_ars)), page("#role_magasin", "Rôles des magasins")]}


def verifier(S, R):
    res, ars, four = S["mag"]["PIN:RES"]["id"], S["mag"]["PIN:ARSENAL"]["id"], R["four"]
    # D'office : l'arsenal du socle est créé sans rien dire de son approvisionnement.
    assert lire("magasin", ars)["approvisionnement"] == "les_deux"
    assert lire("magasin", R["armoire"])["approvisionnement"] == lire("magasin", R["ferme"])["approvisionnement"] == "magasin"

    # Reçu à l'arsenal, resté à l'arsenal ; prix : le tarif, sans que le bloc l'ait saisi ; régime : celui de la convention.
    recus = {k: lire("mouvement", i) for k, i in R["recus"].items()}
    assert {m["magasin_destination_id"] for m in recus.values()} == {ars}
    assert {k: m["regime"] for k, m in recus.items()} == {"achat": "propre", "depot": "depot", "amont": "depot", "pret": "pret"}
    assert float(recus["achat"]["prix_unitaire"]) == 2.5 and recus["depot"]["prix_unitaire"] is None
    assert [stock(R[a], magasin_id=ars) for a in ("dm", "vis", "plaque", "kit")] == [6, 2, 1, 1]
    assert [stock(R[a], magasin_id=res) for a in ("dm", "vis", "plaque", "kit")] == [0, 0, 0, 0]
    assert [lire("mouvement", i)["type"] for i in R["rendus"]] == ["retour_fournisseur"] * 2

    # Chaque convention compte son dépôt : la vis pour l'arsenal, la plaque pour la pharmacie qui le remplit.
    vis = un("suivi_depot", article_id=R["vis"])
    assert (vis["magasin_id"], vis["convention_id"], float(vis["depot"]), float(vis["ecart"])) == (ars, R["conv_ars"], 2, -1), vis
    plaque = un("suivi_depot", article_id=R["plaque"], convention_id=R["conv_res"])
    assert plaque["magasin_id"] == res and float(plaque["depot_armoires"]) == 1 and float(plaque["ecart"]) == -1, plaque

    # Ce que l'écran du bloc propose ; rien d'un magasin hors de son périmètre.
    p = Poste().connecter("rec12")
    assert {"Receptionner", "RetournerFournisseur"} <= set(p("/moi")[1]["droits"]) and "PrixLire" not in p("/moi")[1]["droits"]
    conv = {c["article_id"]: c for c in p(f"/conventions?magasin_id={ars}&fournisseur_id={four}")[1]}
    assert float(conv[R["vis"]]["depot"]) == 2 and float(conv[R["plaque"]]["convenu"]) == 2, conv
    assert p(f"/conventions?magasin_id={res}&fournisseur_id={four}")[1] == []
    assert ars in {m["id"] for m in ok("/e/magasin?_recoit=oui&limit=500")} and R["armoire"] not in {m["id"] for m in ok("/e/magasin?_recoit=oui&limit=500")}
    recoivent = {m["id"] for m in ok(f"/e/magasin?_reception={R['dm']}&etablissement_id={S['etab']['PIN']['id']}&limit=100")}
    assert {res, ars} <= recoivent and not {R["armoire"], R["ferme"]} & recoivent, recoivent
    # Commandes de la pharmacie : l'arsenal n'en est pas un lieu de livraison (les siennes : cas CMD11).
    assert ars not in {m["id"] for m in ok("/e/magasin?_livrable=oui&limit=500")}

    def colis(magasin, article, **plus):
        return {"magasin_destination_id": magasin, "fournisseur_id": four, "regime": "propre", "lignes": [ligne(article, "X", **plus)]}
    statut, r = p("/reception", colis(res, R["dm"]))
    assert statut == 403 and "Hors de votre périmètre" in r, r
    statut, r = p("/reception", colis(ars, R["sans_tarif"]))
    assert statut == 400 and "aucun tarif" in r, r
    refuse("indique le prix", "/reception", colis(ars, R["dm"]))  # qui voit les prix les saisit
    for ferme in (R["armoire"], R["ferme"]):
        refuse("est approvisionné par", "/reception", colis(ferme, R["dm"], prix_unitaire=2.5))
    refuse("se reçoit à la pharmacie", "/reception", colis(ars, S["art"]["MED-GRP:para500"]["id"], prix_unitaire=1))

    # Le rôle décide de ses magasins : permis puis retiré, ils suivent.
    role = lire("magasin", R["armoire"])["role"]
    r = un("role_magasin", code=role)
    modifier("role_magasin", r["id"], recoit_fournisseurs=True)
    try:
        assert lire("magasin", R["armoire"])["approvisionnement"] == "les_deux"
    finally:
        modifier("role_magasin", r["id"], recoit_fournisseurs=False)
    assert lire("magasin", R["armoire"])["approvisionnement"] == "magasin"
