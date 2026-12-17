"""Transfert vers un autre site : le magasin d'arrivée proposé est celui par défaut de l'établissement ; le bon se remplit d'après
une réception entière (ce qui en reste en stock) ou la dotation d'une UF de ce site (web/selection.js)."""
from api import creer, lire, lister, modifier, ok
from cas._aide import PEREMPTION, lien, nouvel_article, page
from front import scenario

CODE = "BON15"
TITRE = "Transfert vers un autre site : magasin par défaut proposé, réception ou dotation reprise en entier"
THEME = "Bons"
A_VOIR = ["Transfert depuis la PUI du Littoral, établissement « Clinique du Sud » : le dépôt du Sud se propose",
          "« Sélection… » : la réception « BON15 BL » et la dotation de la médecine du Sud se cochent, en entier ou ligne par ligne"]


def construire(S):
    a, b = (nouvel_article(S, CODE, n, "ampoule")["id"] for n in ("Glucose 30 % ampoule", "Atropine 0,5 mg ampoule"))
    recue = ok("/reception", {"magasin_destination_id": S["mag"]["NOR:RES"]["id"], "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} BL", "lignes": [
        {"article_id": x, "quantite": q, "prix_unitaire": 1, "lot": f"{CODE}-{x}", "peremption": PEREMPTION} for x, q in ((a, 40), (b, 30))]})
    uf = S["uf"]["SUD:MED"]["id"]
    for x, q in ((a, 8), (b, 5)):
        creer("dotation", uf_id=uf, article_id=x, quantite=q)
    # 10 du premier article sont déjà partis au dépôt du Sud.
    ok("/bon", {"type": "transfert", "magasin_destination_id": S["mag"]["SUD:RES"]["id"], "motif": f"{CODE} premier envoi", "lignes": [
        {"article_id": a, "quantite": 10, "magasin_source_id": S["mag"]["NOR:RES"]["id"], "lot": f"{CODE}-{a}"}]})
    return {"a": a, "b": b, "reception": recue[0]["reception_id"], "uf": uf,
            "_liens": [lien("reception", lire("reception", recue[0]["reception_id"])), page("#preparer?type=transfert", "Transférer")]}


def defaut(etab, type_):
    return [m["id"] for m in lister("magasin", etablissement_id=etab, actif="true", _defaut_site=type_)]


def verifier(S, R):
    nor, sud, depot = S["etab"]["NOR"]["id"], S["etab"]["SUD"]["id"], S["mag"]["SUD:RES"]["id"]
    res = S["mag"]["NOR:RES"]["id"]
    # Un magasin par site et par circuit.
    assert defaut(sud, "pui") == [depot] and defaut(nor, "pui") == [res]
    assert defaut(sud, "economat") == [S["mag"]["SUD:ECO"]["id"]]
    # Il se désigne sur la fiche du magasin ; une armoire de service ne peut pas l'être.
    armoire = S["mag"]["PIN:ARM-MED"]["id"]
    modifier("magasin", depot, par_defaut=True)
    modifier("magasin", armoire, par_defaut=True)
    try:
        assert lire("magasin", depot)["par_defaut"] and not lire("magasin", armoire)["par_defaut"]
    finally:
        modifier("magasin", depot, par_defaut=False)

    # UF dont la pharmacie sert la dotation ; l'économat n'en sert pas.
    def en_dotation(lieu):
        return [u["id"] for u in lister("uf", _en_dotation=S["mag"][lieu]["id"], etablissement_id=sud)]
    assert R["uf"] in en_dotation("NOR:RES") and en_dotation("NOR:ECO") == []

    # Ce que le transfert reprend de la réception : le stock restant de ses lots, pas les 10 déjà partis au Sud.
    reste = scenario(f"""etat.lieux = [{{ id: {res}, magasins: new Set([{res}]) }}];
      const recues = await api("/api/e/mouvement?type=reception&reception_id={R['reception']}"), r = {{}};
      for (const a of [{R['a']}, {R['b']}]) r[a] = limiterAuRecu(recues.filter((m) => m.article_id === a), await api(`/api/e/stock?article_id=${{a}}`)).map((l) => [l.magasin_id, l.quantite]);
      return r;""", [("etapes.js", "lieuDuMagasin"), ("preparer.js", "cleRecue"), ("preparer.js", "resteRecu"), ("preparer.js", "limiterAuRecu")])
    assert reste == {str(R["a"]): [[res, 30]], str(R["b"]): [[res, 30]]}, reste

    # Compléter au maximum : le périmé ne compte pas, un article déjà complet est omis.
    manque = scenario("""return aCompleter([{ article_id: 1, stock_maxi: 20 }, { article_id: 2, stock_maxi: 5 }],
      [{ article_id: 1, quantite: 6, peremption: "2999-01-01" }, { article_id: 1, quantite: 9, peremption: "2001-01-01" }, { article_id: 2, quantite: 5, peremption: null }]);""",
                      [("preparer.js", "aCompleter")])
    assert manque == [{"article_id": 1, "reste": 6, "quantite": 14}], manque
