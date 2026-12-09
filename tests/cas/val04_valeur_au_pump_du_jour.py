"""Valeur passée du stock : chaque date est valorisée au PUMP qu'avait alors le propriétaire, pas au PUMP actuel.
Les mouvements sont antidatés directement en base (comme `outils/historique_test.sql`) : l'API date au jour même."""
from api import creer, lire, ok
from cas._aide import PEREMPTION, lien, sql

CODE = "VAL04"
TITRE = "Valeur du stock dans le temps, au PUMP de chaque date (réceptions antidatées à 1 € puis 2 €)"
THEME = "Valorisation"
A_VOIR = ["« VAL04 Héparine 5000 UI ampoule », réserve des Pins : 100 ampoules à 1 € il y a 20 jours, 100 à 2 € il y a "
          "10 jours, 50 sorties il y a 5 jours",
          "Vue du stock, courbe de valeur de la réserve sur un mois : +100 € il y a 20 jours, +200 € il y a 10 jours "
          "(stock revalorisé à 1,50 €), −75 € il y a 5 jours",
          "Courbe du PUMP de l'article aux Pins : 1 € puis 1,50 €"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament",
                famille_id=S["fam"]["medicament:SOLUTES"]["id"], designation=f"{CODE} Héparine 5000 UI ampoule", unite_stock="ampoule")
    a, mag, gros, uf = int(art["id"]), int(S["mag"]["PIN:RES"]["id"]), int(S["four"]["grossiste"]["id"]), int(S["uf"]["PIN:MED"]["id"])
    for jours, prix in ((20, 1), (10, 2)):
        sql(f"insert into mouvement (type, le, article_id, quantite, magasin_destination_id, fournisseur_id, prix_unitaire, lot, peremption) "
            f"values ('reception', current_date - {jours} + time '10:00', {a}, 100, {mag}, {gros}, {prix}, '{CODE}-A', '{PEREMPTION}')")
    sql(f"insert into mouvement (type, le, article_id, quantite, magasin_source_id, uf_id, lot, peremption) "
        f"values ('sortie', current_date - 5 + time '10:00', {a}, 50, {mag}, {uf}, '{CODE}-A', '{PEREMPTION}')")
    return {"article": a, "_liens": [lien("article", lire("article", a))]}


def valeurs(S, jours=30):
    """Valeur de la réserve des Pins à chaque point (0 : aujourd'hui), comme la calcule la vue du stock."""
    r = ok(f"/evolution/valeur?jours={jours}")
    assert r["pas"] == 1
    m = next(x for x in r["magasins"] if x["magasin_id"] == S["mag"]["PIN:RES"]["id"])
    var = {int(t): float(v) for t, v in m["variations"]}
    points, v = [], float(m["valeur"])
    for t in range(jours + 1):
        points.append(v)
        v -= var.get(t, 0)
    return points


def verifier(S, R):
    # Une requête directe compte les jours comme l'API (sinon, entre minuit et une heure, la veille pour l'une).
    assert sql("show timezone") == "Europe/Paris", "fuseau de la base (réglé dans 001_schema.sql)"
    p = valeurs(S)
    # Les autres cas ne bougent la réserve qu'aujourd'hui : avant, seuls les mouvements de ce cas la font varier.
    assert round(p[10] - p[21], 4) == 300, f"il y a 10 jours : 200 ampoules au PUMP de 1,50 € (et non 100 € de plus) : {p[10] - p[21]}"
    assert round(p[20] - p[21], 4) == 100, f"il y a 20 jours : 100 ampoules à 1 € : {p[20] - p[21]}"
    assert round(p[5] - p[10], 4) == -75, f"il y a 5 jours : 50 ampoules sorties à 1,50 € : {p[5] - p[10]}"
    r = ok("/evolution/pump", {"jours": 30, "series": [{"article_id": R["article"], "etablissement_id": S["etab"]["PIN"]["id"]}]})
    s = r["series"][0]
    assert [float(x) for _, x in s["jours"]] == [1, 1.5] and float(s["actuel"]) == 1.5, s
