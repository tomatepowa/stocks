"""Besoin d'après la consommation : un article sans seuil se commande quand son stock (avec ce qui est commandé) ne
couvre plus le délai de livraison et la sécurité ; on commande de quoi couvrir délai + jours à couvrir + sécurité. La
consommation moyenne se compte sur la période réglée, ramenée à l'ancienneté de l'article (au moins 7 jours) : sorties
vers les UF, moins les retours de service. Jours à couvrir : ceux imposés à l'écran, sinon l'article dans le magasin,
le fournisseur, le réglage général. Un article qui a des seuils garde les seuils, sauf méthode « consommation »."""
from api import creer, lire, ok
from cas._aide import lien, nouvel_article, recevoir, sortir

CODE = "CMD09"
TITRE = "Essuie-mains : 70 consommés en une semaine (10 par jour), 30 en stock ; délai 2 j, 14 j à couvrir, sécurité 7 j → 200 proposés"
THEME = "Commandes"
A_VOIR = ["Réapprovisionnement, économat des Pins, en tapant CMD09 :",
          "« CMD09 Essuie-mains » : 10 par jour, couverture 3 j (rouge), 200 proposés chez « CMD09 Fournisseur Test »",
          "« Commander pour 30 jours » : la proposition passe à 360",
          "« CMD09 Gel hydroalcoolique » : a des seuils (stock 40, point de commande 20) → pas proposé malgré sa consommation"]


def construire(S):
    mag, etab = S["mag"]["PIN:ECO"], S["etab"]["PIN"]
    four = creer("fournisseur", raison_sociale=f"{CODE} Fournisseur Test", type="fournisseur", delai_livraison=2, couverture_jours=14)
    arts = {}
    for cle, nom in [("essuie", "Essuie-mains"), ("gel", "Gel hydroalcoolique")]:
        a = arts[cle] = nouvel_article(S, CODE, nom, "paquet", ref="ECO-GRP", famille="economat:HYG")
        creer("article_fournisseur", article_id=a["id"], fournisseur_id=four["id"], rang=1, prix_unitaire_ht=1, taux_tva=20)
        recevoir(S, "PIN:ECO", a["id"], 100, four["id"], 1, f"{CODE} BL")
    # 80 sortis, 10 rendus par le service : 70 consommés.
    sortir(S, "PIN:ECO", "PIN:MED", arts["essuie"]["id"], 50)
    sortir(S, "PIN:ECO", "PIN:LOG", arts["essuie"]["id"], 30)
    ok("/bon", {"type": "retour_service", "uf_id": S["uf"]["PIN:MED"]["id"], "lignes": [
        {"article_id": arts["essuie"]["id"], "quantite": 10, "magasin_destination_id": mag["id"]}]})
    # Le gel : seuils posés, 60 consommés, 40 en stock au-dessus du point de commande.
    creer("article_magasin", magasin_id=mag["id"], article_id=arts["gel"]["id"], stock_mini=10, point_commande=20, stock_maxi=80)
    sortir(S, "PIN:ECO", "PIN:MED", arts["gel"]["id"], 60)
    return {"arts": {k: a["id"] for k, a in arts.items()}, "fournisseur": four["id"],
            "_liens": [lien("article", lire("article", a["id"])) for a in arts.values()] + [lien("fournisseur", four)]}


def plan(S, plus=""):
    r = ok(f"/achats?magasin_id={S['mag']['PIN:ECO']['id']}&etablissement_id={S['etab']['PIN']['id']}&q={CODE}&catalogue=oui{plus}")
    return r, {l["id"]: l for l in r["lignes"]}


def verifier(S, R):
    essuie, gel = R["arts"]["essuie"], R["arts"]["gel"]
    r, l = plan(S)
    assert r["regle"]["periode"] == 90 and r["regle"]["securite"] == 7, r["regle"]
    e = l[essuie]
    assert e["methode"] == "consommation" and e["jours_conso"] == 7 and float(e["conso_jour"]) == 10, e
    assert (float(e["stock"]), float(e["couverture"]), e["delai"], e["couverture_visee"]) == (30, 3, 2, 14), e
    # Déclenché sous 10 × (2 + 7) = 90 ; besoin 10 × (2 + 14 + 7) − 30 = 200.
    assert (float(e["declenche"]), float(e["besoin"])) == (90, 200), e
    assert e["offres"][0]["fournisseur_id"] == R["fournisseur"] and e["offres"][0]["delai"] == 2 and e["offres"][0]["couverture"] == 14, e["offres"]
    # Jours imposés à l'écran : 10 × (2 + 30 + 7) − 30 = 360.
    _, l30 = plan(S, "&jours=30")
    assert float(l30[essuie]["besoin"]) == 360 and l30[essuie]["couverture_visee"] == 30, l30[essuie]
    # Jours imposés : tout ce qui ne les tient pas est proposé (déclenché à la cible), jusqu'à 5 ans ; au-delà, ignorés.
    _, l900 = plan(S, "&jours=900")
    e900 = l900[essuie]
    assert e900["couverture_visee"] == 900 and float(e900["declenche"]) == float(e900["cible"]) == 9090 and float(e900["besoin"]) == 9060, e900
    _, l2000 = plan(S, "&jours=2000")
    assert l2000[essuie]["couverture_visee"] == 14, l2000[essuie]
    # Le gel garde ses seuils : 40 en stock, au-dessus du point de commande (20), pas de besoin ; place jusqu'au maxi.
    g = l[gel]
    assert g["methode"] == "seuils" and float(g["conso_jour"]) == round(60 / 7, 3) and float(g["besoin"]) == 0 and float(g["place"]) == 40, g
    # Sans le catalogue : seul l'essuie-mains est à commander.
    b = ok(f"/achats?magasin_id={S['mag']['PIN:ECO']['id']}&etablissement_id={S['etab']['PIN']['id']}&q={CODE}")
    assert [x["id"] for x in b["lignes"]] == [essuie], b["lignes"]
