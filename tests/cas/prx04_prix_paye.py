"""Un prix saisi en commande ou en réception ne change jamais le tarif. Le prix payé différent apparaît dans « payés à
un autre prix » jusqu'à ce que le tarif soit changé ou gardé."""
from api import creer, lire, ok
from cas._aide import lien, recevoir

CODE = "PRX04"
TITRE = "Prix saisi en commande (2,30 €) et en réception (2,40 €) : le tarif (2,00 €) ne change pas, l'écart est signalé"
THEME = "Tarifs"
A_VOIR = ["« PRX04 Gel hydroalcoolique 500 mL » : tarif 2,00 € chez Fournisseur hygiène Test, inchangé",
          "Commande à 2,30 €, réception PRX04 BL à 2,40 €",
          "Tarifs des fournisseurs, « payés à un autre prix » : 2,40 € payé, tarif 2,00 €"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:HYG"]["id"],
                designation=f"{CODE} Gel hydroalcoolique 500 mL", unite_stock="flacon")
    hyg = S["four"]["hygiene"]["id"]
    t = creer("article_fournisseur", article_id=art["id"], fournisseur_id=hyg, rang=1, prix_unitaire_ht=2.0, taux_tva=20)
    cde = ok("/commandes", {"magasin_id": S["mag"]["PIN:ECO"]["id"], "etablissement_id": S["etab"]["PIN"]["id"], "lignes": [
        {"article_id": art["id"], "fournisseur_id": hyg, "nombre": 100, "prix_unitaire": 2.3}]})[0]
    ok(f"/commandes/{cde['id']}/valider", {})
    ligne = ok(f"/commandes/{cde['id']}")["lignes"][0]
    m = recevoir(S, "PIN:ECO", art["id"], 100, hyg, 2.4, f"{CODE} BL", commande_ligne_id=ligne["id"])
    return {"article": art["id"], "tarif": t["id"], "ligne": ligne["id"], "reception": m["reception_id"],
            "_liens": [lien("article", lire("article", art["id"])), lien("commande", lire("commande", cde["id"]))]}


def verifier(S, R):
    assert float(lire("article_fournisseur", R["tarif"])["prix_unitaire_ht"]) == 2.0, "le tarif ne suit pas les prix saisis"
    assert float(lire("commande_ligne", R["ligne"])["prix_unitaire"]) == 2.3
    ecarts = {x["id"]: x for x in ok(f"/tarifs?ecarts=oui&fournisseur_id={S['four']['hygiene']['id']}")}
    assert R["tarif"] in ecarts, "le prix payé différent est signalé"
    e = ecarts[R["tarif"]]
    assert float(e["paye"]) == 2.4 and float(e["prix"]) == 2.0 and e["reception"] == lire("reception", R["reception"])["code"], e
    assert ok(f"/tarifs?ecarts=oui&compte=oui&magasin_id={S['mag']['PIN:ECO']['id']}")["total"] >= 1
    # Reçu aux Pins seulement : rien à vérifier dans les magasins du Nord.
    assert R["tarif"] not in [x["id"] for x in ok(f"/tarifs?ecarts=oui&magasin_id={S['mag']['NOR:ECO']['id']}")]
