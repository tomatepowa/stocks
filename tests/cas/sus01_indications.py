"""SUS01 : médicament en sus délivré : l'indication est choisie parmi celles de son UCD, pour l'activité de l'UF servie."""
from api import lire, ok, refuse
from cas._aide import PEREMPTION, page, recevoir, sortir

CODE = "SUS01"
TITRE = "En sus : indication du bévacizumab à la sortie (code de son UCD seulement) ; oubliée, elle se complète après coup sans toucher au mouvement"
THEME = "En sus"
A_VOIR = ["Sortie de « Bévacizumab (ZIRABEV) » vers la médecine des Pins : la ligne propose ses indications ; sans séjour ou sans indication, la relecture le dit",
          "Contrôler › Produits en sus délivrés : la délivrance « SUS01-B » est à compléter"]


def _avec(valeur):
    ok("/parametres", {"indication_en_sus": valeur}, "PUT")


def construire(S):
    a = S["art"]["MED-GRP:bevacizumab_zirabev"]["id"]
    recevoir(S, "PIN:RES", a, 60, S["prix"]["MED-GRP:bevacizumab_zirabev:0"]["fournisseur_id"], 172, f"{CODE}-BL", lot=f"{CODE}-L", peremption=PEREMPTION)
    code = next(i["code"] for i in ok(f"/indications?article_id={a}&uf_id={S['uf']['PIN:MED']['id']}")["indications"] if i["en_cours"])
    fait = sortir(S, "PIN:RES", "PIN:MED", a, 1, lot=f"{CODE}-L", sejour=f"{CODE}-A", indication=code)
    oubli = sortir(S, "PIN:RES", "PIN:MED", a, 1, lot=f"{CODE}-L", sejour=f"{CODE}-B")
    return {"a": a, "code": code, "fait": fait["id"], "oubli": oubli["id"], "_liens": [page("#en_sus?manquantes=oui", "Délivrances en sus à compléter")]}


def verifier(S, R):
    a, uf, mag = R["a"], S["uf"]["PIN:MED"]["id"], S["mag"]["PIN:RES"]["id"]
    d = ok(f"/indications?article_id={a}&uf_id={uf}")
    assert d["demander"] and not d["obligatoire"] and {"I999998", "I999999"} <= {i["code"] for i in d["indications"]}, d
    assert all(i["champ"] == "MCO" for i in d["indications"])
    # Rien à demander pour un médicament qui n'est pas en sus.
    assert not ok(f"/indications?article_id={S['art']['MED-GRP:para500']['id']}&uf_id={uf}")["demander"]
    assert lire("mouvement", R["fait"])["indication"] == R["code"]

    ligne = {"article_id": a, "quantite": 1, "magasin_source_id": mag, "lot": f"{CODE}-L"}
    bon = {"type": "sortie", "uf_id": uf, "sejour": f"{CODE}-C"}
    refuse("n'est pas celle de ce médicament", "/bon", {**bon, "lignes": [{**ligne, "indication": "I000001"}]})
    refuse("Code d'indication", "/bon", {**bon, "lignes": [{**ligne, "indication": "cancer"}]})
    _avec("obligatoire")
    try:
        refuse("séjour (ou IPP) et indication obligatoires", "/bon", {**bon, "lignes": [ligne]})
    finally:
        _avec("signaler")

    # Oubliée : signalée, puis complétée. Seul ce code change, et le journal le garde.
    # Une nouvelle sortie à chaque passage : celle de la base d'essai reste à compléter, pour l'écran.
    oubli = sortir(S, "PIN:RES", "PIN:MED", a, 1, lot=f"{CODE}-L", sejour=f"{CODE}-D")["id"]

    def manquantes():
        return {l["id"] for l in ok(f"/en_sus?magasin_id={mag}&manquantes=oui")["lignes"]}
    assert {R["oubli"], oubli} <= manquantes() and R["fait"] not in manquantes()
    avant = lire("mouvement", oubli)
    refuse("n'est pas celle de ce médicament", f"/mouvement/{oubli}/indication", {"indication": "I000001"}, "PUT")
    ok(f"/mouvement/{oubli}/indication", {"indication": R["code"]}, "PUT")
    apres = lire("mouvement", oubli)
    assert oubli not in manquantes()
    assert {k for k in apres if apres[k] != avant.get(k)} == {"indication"}, (avant, apres)
    assert ok(f"/journal/mouvement/{oubli}")[0]["operation"].startswith(("modif", "U", "u"))
