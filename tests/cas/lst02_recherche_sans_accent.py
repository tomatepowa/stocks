"""Recherche avec ou sans accents : « parace » trouve autant que « paracé », partout (recherche des listes, case d'une
colonne, raccourcis, valeurs proposées, achats, référentiels, recherche faite à l'écran). « œ » se cherche « oe »."""
from api import ok, qs
from cas._aide import lien, nouvel_article, recevoir
from front import scenario

CODE = "LST02"
TITRE = "Recherche sans accents : « parace » = « paracé » = « PARACÉ », « coeur » trouve « cœur »"
THEME = "Listes"
A_VOIR = ["Articles, recherche « lst02 cefazoline » puis « lst02 CÉFAZ » : la même céfazoline",
          "Recherche « lst02 coeur » : l'article « Électrodes cœur » ; « lst02 electrode » aussi",
          "Stock, case « Désignation » = « cefazoline lst02 » : son lot"]


def construire(S):
    cefa = nouvel_article(S, CODE, "Céfazoline 1 g ampoule", "ampoule")
    coeur = nouvel_article(S, CODE, "Électrodes cœur adulte", "unité", ref="DM-MCO", famille="dm:PANS")
    recevoir(S, "PIN:RES", cefa["id"], 5, S["four"]["grossiste"]["id"], 1, f"{CODE} BL", lot=f"{CODE}-A", peremption="2030-03-31")
    return {"cefa": cefa["id"], "coeur": coeur["id"], "_liens": [lien("article", cefa), lien("article", coeur)]}


def ids(chemin, **filtres):
    return sorted(l["id"] for l in ok(chemin + qs(**filtres)))


def verifier(S, R):
    cefa, coeur = R["cefa"], R["coeur"]
    # Recherche d'une liste : avec ou sans accent, majuscules ou non.
    for q in ("lst02 cefazoline", "lst02 céfazoline", "LST02 CÉFAZ", "lst02 CEFAZ"):
        assert ids("/e/article", q=q) == [cefa], q
    for q in ("lst02 coeur", "lst02 cœur", "lst02 electrode", "lst02 ÉLECTRODE"):
        assert ids("/e/article", q=q) == [coeur], q
    # Case d'une colonne (contient, commence par), aussi sur une fiche liée.
    assert ids("/e/article", **{"%designation": "lst02 cefazo"}) == [cefa]
    assert ids("/e/article", **{"^designation": "lst02 electro"}) == [coeur]
    assert [l["lot"] for l in ok("/e/stock" + qs(**{"%article_id.designation": "cefazoline lst02"}))] == [f"{CODE}-A"]
    assert [l["lot"] for l in ok("/e/stock" + qs(**{"%article_id": "lst02 cefazoline"}))] == [f"{CODE}-A"]
    # Valeurs proposées d'une colonne.
    assert [v["valeur"] for v in ok("/e/article/valeurs/designation" + qs(q="lst02 electrodes coeur"))] == [f"{CODE} Électrodes cœur adulte"]
    # Achats (catalogue d'un magasin).
    mag, etab = S["mag"]["PIN:RES"]["id"], S["etab"]["PIN"]["id"]
    achats = lambda q: [l["id"] for l in ok(f"/achats?magasin_id={mag}&etablissement_id={etab}&catalogue=oui" + "&" + qs(q=q)[1:])["lignes"]]
    assert achats("LST02 Cefazoline") == achats("LST02 Céfazoline") == [cefa]
    # Référentiels officiels : autant de résultats sans accent qu'avec.
    officiel = lambda q: [l.get("cip13") for l in ok("/officiel/recherche" + qs(type="cip", q=q, limite=500))]
    assert officiel("parace") == officiel("paracé") == officiel("PARACÉ") and officiel("parace")
    # À l'écran : le texte comparé est plié de la même façon.
    assert scenario("""return [plier("Paracétamol"), plier("CŒUR"), plier("Ægle"), normaliser("Électrodes cœur")];""",
                    [("filtres.js", "plier"), ("app.js", "normaliser")]) == ["paracetamol", "coeur", "aegle", "electrodescoeur"]
