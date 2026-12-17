"""Réception d'un article qui a deux produits vendus par deux fournisseurs, chacun avec sa « boîte de 10 » : la ligne dit quel produit
arrive, ne propose que ses conditionnements, et signale un produit que le fournisseur du colis ne vend pas (`web/reception.js`)."""
from api import creer, lister, ok, refuse
from cas._aide import PEREMPTION, nouvel_article
from front import json, scenario

CODE = "REC10"
TITRE = "Deux produits du même article, deux fournisseurs : produit choisi sur la ligne, fournisseur du colis jamais changé tout seul"
THEME = "Réceptions"
A_VOIR = ["Réceptionner un colis de « REC10 Solution injectable » à la réserve des Pins : le produit « REC10 Labo A » est choisi, vendu par le "
          "fournisseur du colis ; une seule « Boîte de 10 ampoules » est proposée",
          "Choisir « REC10 Labo B » : la ligne dit que ce fournisseur n'a pas de tarif pour lui et propose « Passer le colis chez … »"]


def construire(S):
    a = nouvel_article(S, CODE, "Solution injectable", "ampoule")["id"]
    forme = next(f for f in lister("forme_conditionnement") if f["libelle"] == "Boîte")["id"]
    fours = [S["four"]["grossiste"]["id"], S["four"]["hygiene"]["id"]]
    prods, boites = [], []
    for i, labo in enumerate("AB"):
        p = creer("reference", article_id=a, designation=f"{CODE} Produit {labo}", laboratoire=f"{CODE} Labo {labo}", rang=i + 1)["id"]
        k = creer("conditionnement", reference_id=p, forme_id=forme, niveau=1, nombre=10)["id"]
        creer("article_fournisseur", reference_id=p, article_id=a, fournisseur_id=fours[i], conditionnement_id=k, prix_unitaire_ht=2 + i, rang=i + 1)
        prods.append(p)
        boites.append(k)
    # Le produit du second fournisseur, livré par le premier (dépannage) : accepté, et gardé tel quel.
    m = ok("/reception", {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": fours[0], "document": f"{CODE} BL",
                          "lignes": [{"article_id": a, "reference_id": prods[1], "conditionnement_id": boites[1], "nombre": 1, "prix_achat": 30,
                                      "lot": f"{CODE}-B", "peremption": PEREMPTION}]})[0]
    return {"article": a, "prods": prods, "boites": boites, "fours": fours, "recu": m["reference_id"]}


def verifier(S, R):
    (pa, pb), (ka, kb), (fa, fb) = R["prods"], R["boites"], R["fours"]
    assert R["recu"] == pb, R
    r = scenario(f"""
      const [pa, pb, ka, kb, fa, fb] = {json.dumps([pa, pb, ka, kb, fa, fb])}, u = "article_id={R['article']}&limit=50";
      const [t, p, k] = await Promise.all([api("/api/e/article_fournisseur?actif=true&" + u), api("/api/e/reference?actif=true&" + u), api("/api/e/conditionnement?" + u)]);
      return {{ sans: produitReception(p, t, "", ""), duB: produitReception(p, t, String(fb), ""), voulu: produitReception(p, t, String(fa), pb),
        boite: conditionnementDuProduit(k, String(pb), String(ka)), memeBoite: conditionnementDuProduit(k, String(pa), String(ka)),
        prixA: Number(tarifReception(t, pa, fa).prix_unitaire_ht), horsTarif: tarifReception(t, pb, fa) || null,
        vendeurs: vendeursProduit(t, pb).map((v) => v.id) }};""",
        [("reception.js", n) for n in ("tarifReception", "produitReception", "conditionnementDuProduit", "vendeursProduit")])
    assert r == {"sans": str(pa), "duB": str(pb), "voulu": str(pb), "boite": kb, "memeBoite": str(ka), "prixA": 2, "horsTarif": None, "vendeurs": [fb]}, r
    # La boîte d'un produit ne se reçoit pas sous un autre.
    refuse("autre produit", "/reception", {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": fa, "document": f"{CODE} refus",
           "lignes": [{"article_id": R["article"], "reference_id": pa, "conditionnement_id": kb, "nombre": 1, "prix_achat": 20, "lot": "X", "peremption": PEREMPTION}]})
