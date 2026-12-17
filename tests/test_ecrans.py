"""Chaque écran lit sans erreur ce que la base d'essai contient : recherches, codes, commandes, tarifs, rapports,
listes de chaque fichier. Lecture seule."""
import urllib.request

import pytest

from api import RACINE, lister, ok


def _contexte(S):
    para = S["art"]["MED-GRP:para500"]
    mag = S["mag"]["PIN:RES"]
    return dict(a=para["id"], m=mag["id"], e=mag["etablissement_id"], cb=lister("code_barre", article_id=para["id"])[0]["valeur"],
                f=S["prix"]["MED-GRP:para500:0"]["fournisseur_id"])


ECRANS = {
    "recherche d'article par texte": "/e/article?q=parac",
    "recherche d'article par code-barres": "/e/article?q={cb}",
    "codes : trouver un code lu": "/codes/trouver?code={cb}",
    "codes unifiés": "/codes_unifies?article_id={a}",
    "classe ATC de l'article": "/officiel/article/{a}",
    "équivalents BDPM de l'article": "/officiel/equivalents?article_id={a}",
    "recherche officielle CIP": "/officiel/recherche?type=cip&q=paracetamol",
    "recherche officielle LPP": "/officiel/recherche?type=lpp&q=hanche",
    "sociétés des référentiels": "/officiel/societes?limite=50",
    "versions des référentiels": "/officiel",
    "mises à jour des référentiels": "/collecte",
    "achats : besoins": "/achats?magasin_id={m}&etablissement_id={e}",
    "achats : catalogue": "/achats?magasin_id={m}&etablissement_id={e}&catalogue=oui",
    "achats : jours imposés": "/achats?magasin_id={m}&etablissement_id={e}&jours=30&periode=30",
    "articles en rupture": "/ruptures?magasin_id={m}&etablissement_id={e}&sans_stock=oui&tous=oui",
    "commandes attendues": "/commandes/attendues",
    "tarifs d'un fournisseur": "/tarifs?fournisseur_id={f}",
    "tarifs à vérifier": "/tarifs?ecarts=oui&magasin_id={m}",
    "vue du stock": "/vue_stock?magasin_id={m}",
    "rappel de lot": "/rappel?lot=CMD01-B",
    "registre des stupéfiants": "/registre?du=2020-01-01&au=2099-12-31&etablissement_id={e}",
    "cessions": "/cessions?du=2020-01-01&au=2099-12-31",
    "produits en sus délivrés": "/en_sus?magasin_id={m}",
    "FICHCOMP et lignes de facture": "/fichcomp?etablissement_id={e}&du=2020-01-01&au=2099-12-31",
    "échanges avec le dossier patient": "/echanges",
    "messages HL7": "/echanges/messages",
    "séjours proposés à une sortie": "/sejours?magasin_id={m}&q=dpi",
    "évolution de la valeur": "/evolution/valeur?etablissement_id={e}",
    "schéma des fiches": "/schema",
    "paramètres": "/parametres",
}


@pytest.fixture(scope="module")
def contexte(etat):
    return _contexte(etat["S"])


@pytest.mark.parametrize("nom", list(ECRANS))
def test_ecran(contexte, nom):
    ok(ECRANS[nom].format(**contexte))


def test_recherche_par_code_barres(etat):
    para = etat["S"]["art"]["MED-GRP:para500"]
    cb = lister("code_barre", article_id=para["id"])[0]["valeur"]
    assert para["id"] in [x["id"] for x in ok(f"/e/article?q={cb}")], "le code-barres retrouve l'article"


def test_evolution(etat):
    S = etat["S"]
    ok("/evolution", {"series": [{"article_id": S["art"]["MED-GRP:furo40"]["id"], "magasin_id": S["mag"]["PIN:RES"]["id"]}], "jours": 90})


def test_listes_de_chaque_fichier(etat):
    """Toutes les listes de l'API générique, telles que les écrans les ouvrent."""
    for e in ok("/schema")["entites"]:
        ok(f"/e/{e['nom']}?limit=20")


def test_page_accueil():
    with urllib.request.urlopen(RACINE + "/", timeout=30) as r:
        assert r.status == 200 and b"<script" in r.read()


def test_filtre_sauf(etat):
    """« Sauf » est le complément du filtre, aussi sur un lien déduit (conditionnement de délivrance)."""
    tous = {x["id"] for x in lister("article", limit=5000)}
    for col in ("famille_id", "sterile", "lot_entree", "conditionnement_delivrance_id"):
        valeur = next(str(x[col]).lower() if isinstance(x[col], bool) else x[col]
                      for x in lister("article", limit=5000) if x.get(col) is not None)
        avec = {x["id"] for x in lister("article", limit=5000, **{col: valeur})}
        sauf = {x["id"] for x in lister("article", limit=5000, **{f"!{col}": valeur})}
        assert avec and not avec & sauf and avec | sauf == tous, col
