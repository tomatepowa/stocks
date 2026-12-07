"""Livret par établissement : un article du référentiel commun peut être hors livret dans un seul site."""
from api import lire, lister, modifier, un
from cas._aide import lien

CODE = "ART03"
TITRE = "Article commun hors livret dans un seul établissement (HAD), au livret ailleurs"
THEME = "Articles"
A_VOIR = ["Ramette de papier A4 : hors livret à la HAD de la Garrigue, au livret aux Pins, au Nord et au Sud",
          "Les listes de choix de la HAD ne la proposent plus ; celles des Pins, si",
          "L'article-site ne porte que le livret, le code et le libellé locaux (pas de traçabilité ni de famille)"]


def construire(S):
    art = S["art"]["ECO-GRP:ramette"]
    site = un("article_site", article_id=art["id"], etablissement_id=S["etab"]["GAR"]["id"])
    modifier("article_site", site["id"], au_livret=False, observations=f"{CODE} : la HAD commande son papier ailleurs")
    return {"article": art["id"], "site": site["id"], "_liens": [lien("article", art), lien("article_site", site, "Article-site à la HAD")]}


def verifier(S, R):
    code = S["art"]["ECO-GRP:ramette"]["code"]
    assert lister("article", _livret_lieu=S["mag"]["GAR:ECO"]["id"], code=code) == [], "hors livret à la HAD"
    assert len(lister("article", _livret_lieu=S["mag"]["PIN:ECO"]["id"], code=code)) == 1, "au livret aux Pins"
    site = lire("article_site", R["site"])
    for col in ("lot_entree", "famille_id", "conditionnement_achat_id", "compte_comptable"):
        assert col not in site, f"l'article-site ne porte pas {col}"
