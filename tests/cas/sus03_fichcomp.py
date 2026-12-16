"""SUS03 : fichiers de facturation des médicaments en sus. Le même dossier de délivrances donne un FICHCOMP ou des lignes de
facture selon le secteur de l'établissement et l'activité de l'UF ; enregistrements comparés caractère par caractère aux
formats 2026 de l'ATIH."""
from api import creer, lire, lister, modifier, ok, refuse
from cas._aide import PEREMPTION, nouvel_article, page, recevoir, sortir

CODE = "SUS03"
TITRE = "FICHCOMP et lignes de facture : AMBISOME en HAD privée (type 11, n° de facture), ZIRABEV et accès dérogatoire en MCO, liste du SMR ; retour déduit, incomplet écarté"
THEME = "En sus"
A_VOIR = ["Contrôler › FICHCOMP et lignes de facture, à la pharmacie de la Garrigue, jusqu'à aujourd'hui : un FICHCOMP MCHL de 103 caractères ; le séjour 260002 attend son n° de facture",
          "Aux Pins (privé, MCO) : pas de FICHCOMP, des lignes pour la facture du séjour ; une demi-UCD fait une ligne à part, au coefficient 0,5"]

AMBISOME = "3400956240821"
FINESS = "000000000"  # volontairement impossible : aucun faux n° FINESS vraisemblable


def construire(S):
    for e in ("PIN", "OLI", "GAR"):
        modifier("etablissement", S["etab"][e]["id"], finess_pmsi=FINESS)
    # Un CIP n'appartient qu'à un article du référentiel : celui de SUS02 s'il est là.
    deja = [r for r in lister("reference", cip13=AMBISOME) if r["actif"]]
    if deja:
        ambisome = deja[0]["article_id"]
    else:
        ambisome = nouvel_article(S, CODE, "Amphotéricine B 50 mg poudre pour perfusion (AMBISOME)", "flacon", liste="liste_I")["id"]
        creer("reference", article_id=ambisome, cip13=AMBISOME)
    lot = {"lot": f"{CODE}-L", "peremption": PEREMPTION}
    for mag in ("GAR:RES", "OLI:RES"):
        recevoir(S, mag, ambisome, 20, S["four"]["grossiste"]["id"], 95, f"{CODE}-BL-{mag[:3]}", **lot)
    # HAD : 3 flacons puis 1, dont 1 rendu ; un autre séjour sans n° de facture.
    had = [sortir(S, "GAR:RES", "GAR:NORD", ambisome, q, lot=lot["lot"], sejour=s)["id"] for q, s in ((3, "260001"), (1, "260001"), (2, "260002"))]
    ok("/bon", {"type": "retour_service", "uf_id": S["uf"]["GAR:NORD"]["id"], "sejour": "260001",
                "lignes": [{"article_id": ambisome, "quantite": 1, "magasin_destination_id": S["mag"]["GAR:RES"]["id"], **lot}]})
    jour = lire("mouvement", had[0])["le"][:10]
    ok("/fichcomp/facture", {"etablissement_id": S["etab"]["GAR"]["id"], "sejour": "260001", "du": jour, "au": jour, "facture": "4521"}, "PUT")
    sortir(S, "OLI:RES", "OLI:SMR", ambisome, 1, lot=lot["lot"], sejour="SUS03S", indication="S001221")
    # MCO : le même produit en liste en sus, puis en accès dérogatoire ; une délivrance sans indication.
    zirabev = S["art"]["MED-GRP:bevacizumab_zirabev"]["id"]
    recevoir(S, "PIN:RES", zirabev, 20, S["prix"]["MED-GRP:bevacizumab_zirabev:0"]["fournisseur_id"], 160, f"{CODE}-BL", **lot)
    code = next(i["code"] for i in ok(f"/indications?article_id={zirabev}&uf_id={S['uf']['PIN:MED']['id']}")["indications"] if i["en_cours"])
    sortir(S, "PIN:RES", "PIN:MED", zirabev, 1.5, lot=lot["lot"], sejour="SUS03A", indication=code)
    sortir(S, "PIN:RES", "PIN:MED", zirabev, 1, lot=lot["lot"], sejour="SUS03A", indication="CBEVA01")
    oubli = sortir(S, "PIN:RES", "PIN:MED", zirabev, 1, lot=lot["lot"], sejour="SUS03B")["id"]
    return {"jour": jour, "code": code, "zirabev": zirabev, "oubli": oubli, "had": had, "ambisome": ambisome,
            "_liens": [page("#fichcomp", "FICHCOMP et lignes de facture")]}


def verifier(S, R):
    jour = R["jour"]
    jma = jour[8:] + jour[5:7] + jour[:4]

    def produire(etab, **plus):
        return ok(f"/fichcomp?etablissement_id={S['etab'][etab]['id']}&du={jour}&au={jour}" + "".join(f"&{k}={v}" for k, v in plus.items()))

    def lignes(d, activite, type_, sejour):
        f = next(x for x in d["fichiers"] if (x["activite"], x["type"]) == (activite, type_))
        assert f["contenu"].endswith("\r\n")
        l = f["contenu"].split("\r\n")[:-1]
        assert len(l) == f["lignes"] and {len(x) for x in l} == {f["longueur"]}, f
        return [x for x in l if sejour in x[11:31]]

    def en_public(etab):
        return modifier("etablissement", S["etab"][etab]["id"], secteur_financement="ex_dg")

    def en_prive(etab):
        return modifier("etablissement", S["etab"][etab]["id"], secteur_financement="ex_oqn")

    # HAD privée, type 11 : n° d'entrée et de facture, 3 + 1 − 1 flacons à 95 € HT, soit 96,995 € TTC l'un.
    d = produire("GAR")
    assert lignes(d, "HAD", "11", "000260001") == [f"{FINESS}11000260001000004521{jma}3400892182612  00000030000000290985" + " " * 31], d
    assert lignes(d, "HAD", "11", "000260002") == []
    assert any(x["id"] == R["had"][2] and x["motifs"] == ["n° de facture manquant"] for x in d["ecartees"]), d["ecartees"]
    assert {(s["sejour"], s["facture"]) for s in d["sejours"]} >= {("260001", "4521"), ("260002", "")}
    refuse("N° de facture", "/fichcomp/facture", {"etablissement_id": S["etab"]["GAR"]["id"], "sejour": "260002", "du": jour, "au": jour, "facture": "F-12"}, "PUT")
    refuse("période", f"/fichcomp?etablissement_id={S['etab']['GAR']['id']}&du=2026-02-01&au=2026-01-01")

    # MCO et SMR privés : pas de FICHCOMP, des lignes pour la facture. Une demi-UCD à part ; prix du lot délivré (160 € HT).
    d = produire("PIN")
    assert not d["fichiers"]
    csv = [x.split(";") for x in d["facture"]["contenu"].split("\r\n") if ";SUS03A;" in x]
    assert sorted((x[5], x[7], x[8], x[9], x[10], x[11]) for x in csv) == sorted([
        ("9000025", R["code"], "1,0000", "163,36", "1", "163,36"), ("9000025", R["code"], "0,5000", "163,36", "1", "81,68"),
        ("9000025", "CBEVA01", "1,0000", "163,36", "1", "163,36")]), csv
    assert any(x["id"] == R["oubli"] and x["motifs"] == ["indication manquante"] for x in d["ecartees"])
    assert not produire("OLI")["fichiers"]

    # Les mêmes délivrances dans un établissement public : FICHCOMP de 105 caractères en MCO et en HAD, 104 en SMR.
    try:
        for e in ("PIN", "OLI", "GAR"):
            en_public(e)
        d = produire("PIN")
        assert d["facture"] is None
        assert lignes(d, "MCO", "06", "SUS03A") == [f"{FINESS}06SUS03A              {jma}3400890000253  00000015000000245040 {R['code']}" + " " * 23], d
        assert lignes(d, "MCO", "09", "SUS03A") == [f"{FINESS}09SUS03A              {jma}3400890000253  00000010000000163360 CBEVA01" + " " * 23], d
        assert next(f for f in d["fichiers"] if f["type"] == "06")["longueur"] == 105
        d = produire("OLI")
        assert lignes(d, "SMR", "19", "SUS03S") == [f"{FINESS}19SUS03S              {jma}3400892182612  00000010000000096995S001221" + " " * 23], d
        assert next(f for f in d["fichiers"] if f["type"] == "19")["longueur"] == 104
        d = produire("GAR", regroupement="sejour")
        assert lignes(d, "HAD", "11", "260001") == [f"{FINESS}11260001              {jma}3400892182612  00000030000000290985" + " " * 31], d
    finally:
        for e in ("PIN", "OLI", "GAR"):
            en_prive(e)

    # Sortie : les accès dérogatoires de l'UCD se proposent ; un code qui n'est pas le sien est refusé.
    i = ok(f"/indications?article_id={R['zirabev']}&uf_id={S['uf']['PIN:MED']['id']}")
    assert {"CBEVA01", "RBEVA01", "RBEVA02"} == {x["code"] for x in i["derogatoires"]}, i["derogatoires"]
    refuse("accès dérogatoires", f"/mouvement/{R['oubli']}/indication", {"indication": "NCICL04"}, "PUT")
