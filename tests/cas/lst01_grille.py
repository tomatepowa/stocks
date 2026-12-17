"""La grille des listes : colonnes des fiches liées, tri et filtres de chaque colonne (contient, valeur, bornes, vide),
tels que les cases de l'en-tête les demandent. Les filtres portent sur toutes les fiches, pas sur celles affichées."""
import datetime

from api import ok, qs, refuse
from cas._aide import lien, nouvel_article, page, recevoir
from front import scenario

CODE = "LST01"
TITRE = "Listes : chaque colonne se trie et se filtre, y compris celles des fiches liées ; « 2030 », « >10 », « vide »"
THEME = "Listes"
A_VOIR = ["Stock, case « Désignation » = « lst01 ampoule » : la céfazoline seule ; « Quantité » = « >10 » : le lot LST01-B seul",
          "« Péremption » = « 2030 » ou « 03/2030 » : le lot LST01-A ; un texte illisible rougit la case, la liste ne bouge pas",
          "« Colonnes » : ajouter la famille de l'article, changer l'ordre, remettre celles d'origine"]


def construire(S):
    four = S["four"]["grossiste"]["id"]
    cefa, vanco = nouvel_article(S, CODE, "Céfazoline 1 g ampoule", "ampoule"), nouvel_article(S, CODE, "Vancomycine 500 mg flacon", "flacon")
    recevoir(S, "PIN:RES", cefa["id"], 5, four, 1, f"{CODE} BL", lot=f"{CODE}-A", peremption="2030-03-31")
    recevoir(S, "PIN:RES", cefa["id"], 20, four, 1, f"{CODE} BL", lot=f"{CODE}-B", peremption="2031-01-31")
    recevoir(S, "PIN:RES", vanco["id"], 10, four, 1, f"{CODE} BL", lot=f"{CODE}-C", peremption="2032-06-30")
    return {"cefa": cefa["id"], "vanco": vanco["id"], "_liens": [lien("article", cefa), page("#stock?%25lot=LST01", "Stock du cas")]}


def lots(**filtres):
    return [l["lot"] for l in ok("/e/stock" + qs(**{"%lot": CODE, **{k: v for k, v in filtres.items()}}))]


def bornes(genre, *textes):
    """Ce que l'écran envoie au serveur pour un texte tapé dans la case d'une date ou d'un nombre."""
    return scenario(f"return {list(textes)!r}.map((t) => lireBornes({{ genre: '{genre}' }}, t));",
                    [("grille.js", n) for n in ("jourUtc", "lirePeriode", "lireBornes")], prelude='const NOMBRES = ["decimal", "entier"], DATES = ["date", "horodatage"];')


def verifier(S, R):
    a, b, c = (f"{CODE}-{x}" for x in "ABC")
    # Tri sur une colonne de la fiche liée, dans les deux sens ; la colonne demandée est rendue avec la ligne.
    assert lots(tri="article_id.designation")[-1] == c and lots(tri="-article_id.designation")[0] == c
    assert lots(tri="quantite") == [a, c, b]
    l = ok("/e/stock" + qs(**{"%lot": a, "_cols": "article_id.designation,article_id.famille_id"}))[0]
    assert l["article_id.designation"].startswith(CODE) and l["_l_article_id.famille_id"], l
    # Contient : chaque mot, dans n'importe quel ordre ; sur un lien, dans l'étiquette de la fiche liée.
    assert set(lots(**{"%article_id.designation": "ampoule lst01"})) == {a, b}
    assert lots(**{"%article_id": "vancomycine"}) == [c]
    assert len(lots(**{"article_id.nature": "medicament"})) == 3 and lots(**{"article_id.nature": "dmi"}) == []
    # Bornes.
    assert lots(**{":quantite": ">10"}) == [b] and lots(**{":quantite": "=5"}) == [a]
    assert lots(**{":peremption": ">=2030-01-01 <2031-01-01"}) == [a]
    assert len(lots(**{":numero_serie": "vide"})) == 3 and lots(**{":peremption": "vide"}) == []
    refuse("illisible", "/e/stock" + qs(**{":peremption": ">=2030-02-31"}))
    refuse("illisible", "/e/stock" + qs(**{":quantite": ">1 or true"}))
    # Ce qu'on tape.
    an = datetime.date.today().year
    assert bornes("date", "2030", "03/2030", "31/03/2030", "31/02/2030", "vide", "bientôt") == [
        ">=2030-01-01 <2031-01-01", ">=2030-03-01 <2030-04-01", ">=2030-03-31 <2030-04-01", None, "vide", None]
    assert bornes("date", "15/12") == [f">={an}-12-15 <{an}-12-16"]
    assert bornes("decimal", ">10", "10..20", "1 000,5", "dix") == [">10", ">=10 <=20", "=1000.5", None]
