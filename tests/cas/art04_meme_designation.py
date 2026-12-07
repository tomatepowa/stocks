"""Une même désignation dans deux référentiels donne deux articles distincts, chacun chez les établissements qui
utilisent son référentiel."""
from api import creer, lire, lister, refuse
from cas._aide import lien

CODE = "ART04"
TITRE = "Même désignation dans les DM des MCO et les DM du SMR : deux articles distincts, chacun chez ses établissements"
THEME = "Articles"
A_VOIR = ["Deux articles « ART04 Bande de crêpe 10 cm x 4 m », codes différents : l'un dans « DM des MCO », l'autre dans « DM du SMR et de la HAD »",
          "Le premier a ses articles-sites aux Pins, au Nord et au Sud ; le second au SMR des Oliviers et à la HAD",
          "Les listes de choix des Pins ne proposent que le premier, celles du SMR que le second",
          "Même chose pour le pansement hydrocellulaire du socle, avec le même code LPP dans les deux référentiels"]

DESIGNATION = f"{CODE} Bande de crêpe 10 cm x 4 m"
SITES = {"DM-MCO": ["PIN", "NOR", "SUD"], "DM-SSR": ["OLI", "GAR"]}


def construire(S):
    R = {"_liens": []}
    for ref, etabs in SITES.items():
        a = creer("article", referentiel_id=S["ref"][ref]["id"], nature="dm", famille_id=S["fam"]["dm:PANS"]["id"],
                  designation=DESIGNATION, unite_stock="bande", classe_dm="I")
        for e in etabs:
            creer("article_site", article_id=a["id"], etablissement_id=S["etab"][e]["id"])
        R[ref] = a["id"]
        R["_liens"].append(lien("article", lire("article", a["id"]), f"{a['code']} – {DESIGNATION} · {ref}"))
    return R


def verifier(S, R):
    mco, ssr = lire("article", R["DM-MCO"]), lire("article", R["DM-SSR"])
    assert mco["id"] != ssr["id"] and mco["code"] != ssr["code"], "deux articles distincts"
    assert mco["designation"] == ssr["designation"] == DESIGNATION
    for ref, etabs in SITES.items():
        sites = {s["etablissement_id"] for s in lister("article_site", article_id=R[ref])}
        assert sites == {S["etab"][e]["id"] for e in etabs}, f"{ref} : articles-sites {sites}"
        for e in S["etab"]:
            utilisable = [a["id"] for a in lister("article", _utilisable_par=S["etab"][e]["id"], designation=DESIGNATION)]
            assert (R[ref] in utilisable) == (e in etabs), f"{ref} utilisable par {e} : {utilisable}"
    refuse("n'utilise pas le référentiel", "/e/article_site", {"article_id": R["DM-SSR"], "etablissement_id": S["etab"]["PIN"]["id"]})
    # Le pansement du socle : deux articles, le même code LPP dans chacun des deux référentiels.
    p1, p2 = S["art"]["DM-MCO:pansement"], S["art"]["DM-SSR:pansement"]
    assert p1["id"] != p2["id"] and p1["designation"] == p2["designation"]
    lpp = [{r["lpp"] for r in lister("reference", article_id=a["id"])} for a in (p1, p2)]
    assert lpp[0] == lpp[1] == {"1306400"}, lpp
