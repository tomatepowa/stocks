"""Article à deux produits, chacun avec sa « Boîte de 10 ampoules » : en sortie et en retour, le lot dit le produit. La boîte ne se
propose qu'une fois, chaque lot reçoit celle de son produit, et la base refuse la boîte d'un autre (`web/preparer.js`, 017)."""
from api import creer, lister, ok, refuse
from cas._aide import nouvel_article
from front import json, scenario

CODE = "BON16"
TITRE = "Sortie d'un article à deux produits : le lot pris dit le produit, la boîte proposée une seule fois"
THEME = "Bons"
A_VOIR = ["Préparer une sortie de « BON16 Solution injectable » depuis la réserve des Pins : une seule « Boîte de 10 ampoules » est proposée",
          "Demander 3 boîtes : 2 viennent du lot BON16-A (Labo A), 1 du lot BON16-B (Labo B) ; chaque lot affiche son produit"]
FRONT = [("preparer.js", n) for n in ("alerteConservation", "chargerIndications", "chargerStockBon", "perime", "prisDOffice", "repartirBon", "produitDuLot",
                                      "produitLigne", "memeConditionnement", "unitesProposees", "uniteProposee", "conditionnementDuLot", "prendreProduit")]


def construire(S):
    a = nouvel_article(S, CODE, "Solution injectable", "ampoule")["id"]
    formes = lister("forme_conditionnement")
    forme = next(f for f in formes if f["libelle"] == "Boîte")["id"]
    prods, boites = [], []
    for i, labo in enumerate("AB"):
        p = creer("reference", article_id=a, designation=f"{CODE} Produit {labo}", laboratoire=f"{CODE} Labo {labo}", rang=i + 1)["id"]
        prods.append(p)
        boites.append(creer("conditionnement", reference_id=p, forme_id=forme, niveau=1, nombre=10)["id"])
    carton = creer("conditionnement", reference_id=prods[1], forme_id=next(f for f in formes if f["libelle"] == "Carton")["id"], niveau=2, nombre=5)["id"]
    res = S["mag"]["PIN:RES"]["id"]
    ok("/reception", {"magasin_destination_id": res, "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} BL",
                      "lignes": [{"article_id": a, "reference_id": prods[i], "conditionnement_id": boites[i], "nombre": n, "prix_achat": 20,
                                  "lot": f"{CODE}-{l}", "peremption": per} for i, l, n, per in ((0, "A", 2, "2029-01-31"), (1, "B", 10, "2029-06-30"))]})
    uf = S["uf"]["PIN:MED"]["id"]
    sortie = ok("/bon", {"type": "sortie", "uf_id": uf, "lignes": [{"article_id": a, "conditionnement_id": boites[1], "nombre": 2, "magasin_source_id": res, "lot": f"{CODE}-B"}]})[0]
    retour = ok("/bon", {"type": "retour_service", "uf_id": uf, "magasin_destination_id": res, "lignes": [{"article_id": a, "quantite": 5, "lot": f"{CODE}-B", "peremption": "2029-06-30"}]})[0]
    return {"article": a, "prods": prods, "boites": boites, "carton": carton, "uf": uf, "sorti": sortie["reference_id"], "rendu": retour["reference_id"]}


def verifier(S, R):
    a, (pa, pb), (ka, kb), res = R["article"], R["prods"], R["boites"], S["mag"]["PIN:RES"]["id"]
    assert (R["sorti"], R["rendu"]) == (pb, pb), R
    # La boîte d'un produit ne sort pas, et ne revient pas, avec le lot d'un autre ; le produit désigné non plus.
    for genre, plus in (("sortie", {"magasin_source_id": res}), ("retour_service", {"peremption": "2029-06-30"})):
        tete = {"type": genre, "uf_id": R["uf"], **({"magasin_destination_id": res} if genre == "retour_service" else {})}
        for faux in ({"conditionnement_id": ka, "nombre": 1}, {"reference_id": pa, "quantite": 10}):
            refuse(f"Le lot {CODE}-B est du produit", "/bon", {**tete, "lignes": [{"article_id": a, "lot": f"{CODE}-B", **faux, **plus}]})
    r = scenario(f"""
      const form = {{ _type: "sortie", _etab: null, elements: {{ depuis: {{ value: "{res}" }} }} }};
      const [conds, connus] = await Promise.all(["conditionnement", "lot"].map((f) => api(`/api/e/${{f}}?article_id={a}&limit=1000`)));
      const tr = {{ _p: {{ article: await api("/api/e/article/{a}"), conds, connus }}, _q: 30 }};
      await chargerStockBon(form, tr);
      const prises = () => repartirBon(form, tr).prises.map((p) => [p.l.lot, p.q, (conditionnementDuLot(conds, {ka}, produitLigne(tr, p.l)) || {{}}).id]);
      const sortie = {{ unites: unitesProposees(conds).length, copie: uniteProposee(conds, {kb}).id === uniteProposee(conds, {ka}).id, demandees: prises(),
        cartonPourA: conditionnementDuLot(conds, {R["carton"]}, {pa}), sansProduit: conditionnementDuLot(conds, {ka}, null) }};
      tr._q = 0;
      sortie.manque = prendreProduit(form, tr, {pb}, 10);
      sortie.scan = prises();
      sortie.trop = prendreProduit(form, tr, {pa}, 1000) > 0 && prises().length;
      Object.assign(tr._p, {{ lots: null, produitLu: {pb} }});
      tr._q = 10;
      sortie.retape = prises();
      return sortie;""", FRONT, prelude="const quantiteBon = (tr) => tr._q, $ = () => ({});")
    b = [[f"{CODE}-B", 10, kb]]
    assert r == {"unites": 2, "copie": True, "demandees": [[f"{CODE}-A", 20, ka], *b], "cartonPourA": None, "sansProduit": None,
                 "manque": 0, "scan": b, "trop": 1, "retape": b}, r
