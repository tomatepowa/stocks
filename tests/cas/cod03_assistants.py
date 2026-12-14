"""Assistants de création d'après les référentiels (#creer) : la proposition d'article tirée de la BDPM (désignation
DCI, dosage, forme ; voie ; présentations), d'EUDAMED (fabricant, référence, classe, IUD-ID) ou de la LPP (fabricant
d'une ligne de marque) ; la création en une fois de l'article, de ses produits et de ses codes-barres, référencé dans
l'établissement ; tout ou rien ; un code déjà porté dans le référentiel est refusé."""
from api import lire, lister, ok, refuse
from cas._aide import lien, page

CODE = "COD03"
TITRE = "Assistants de création : article, produits et codes-barres d'après la BDPM, EUDAMED et la LPP, en une fois"
THEME = "Codes"
A_VOIR = ["Page « Créer depuis les référentiels », Médicament : « paracetamol teva » propose « Paracétamol 500 mg gélule »,"
          " chaque champ avec sa source, et signale l'article MED000001 de même composition",
          "Onglet DM, DMI : « 5801010G » ouvre les compresses PHARMAMENTIS d'EUDAMED (classe I, stérile)",
          "Code inconnu scanné en réception : « Créer l'article… » ouvre l'assistant par-dessus, puis le code est relu",
          "Liste des articles : bouton « Créer depuis les référentiels »"]

CIP_TEVA = "3400921941784"       # PARACETAMOL TEVA 500 mg, gélule, plaquette de 16
DI_COMPRESSES = "18000246054941"  # PHARMAMENTIS Compresse stese in garza sterili (EUDAMED)
LPP_PROTHEOS = "8136319"          # HANCHE, TIGE STANDARD… ,PROTHEOS


def construire(S):
    med = ok(f"/assistant/medicament?cip13={CIP_TEVA}")
    a = med["article"]
    pin = S["etab"]["PIN"]["id"]
    r = ok("/assistant/creer", {"articles": [{
        "article": {**a, "designation": f"{CODE} {a['designation']}", "referentiel_id": S["ref"]["MED-GRP"]["id"], "nature": "medicament"},
        "produits": [{"reference": {"cip13": CIP_TEVA}}], "etablissement_id": pin}]})["articles"]
    e = ok(f"/assistant/dispositif?di={DI_COMPRESSES}")["dispositif"]
    dm = ok("/assistant/creer", {"articles": [{
        "article": {"designation": f"{CODE} Compresses stériles", "referentiel_id": S["ref"]["DM-MCO"]["id"], "nature": "dm",
                    "classe_dm": e["classe_dm"], "sterile": e["sterile"]},
        "produits": [{"reference": {"laboratoire": e["fabricant"], "reference_fabricant": e["reference_fabricant"]},
                      "codes_barres": [{"type": "gtin", "valeur": e["primary_di"]}]}], "etablissement_id": pin}]})["articles"]
    l = ok(f"/assistant/dispositif?lpp={LPP_PROTHEOS}")
    dmi = ok("/assistant/creer", {"articles": [{
        "article": {"designation": f"{CODE} Tige de hanche cimentée", "referentiel_id": S["ref"]["DMI-PIN"]["id"], "nature": "dmi"},
        "produits": [{"reference": {"laboratoire": l["fabricant"], "lpp": LPP_PROTHEOS}}]}]})["articles"]
    return {"med": r[0]["id"], "dm": dm[0]["id"], "dmi": dmi[0]["id"],
            "_liens": [lien("article", lire("article", x[0]["id"])) for x in (r, dm, dmi)]
            + [page("#creer?type=medicament&q=paracetamol%20teva", "Assistant médicament : paracétamol Teva")]}


def verifier(S, R):
    # Recherche : une ligne par spécialité ; un CIP la retrouve.
    l = ok("/assistant/medicaments?q=paracetamol%20teva")
    assert [x["cis"] for x in l] == ["60091086"], l
    assert [x["cis"] for x in ok(f"/assistant/medicaments?q={CIP_TEVA}")] == ["60091086"]
    # La DCI de l'UCD suffit, même absente du nom de la spécialité (AVASTIN) ; les mots cherchés se cumulent.
    assert "60391646" in [x["cis"] for x in ok("/assistant/medicaments?q=bevacizumab")]
    assert ok("/assistant/medicaments?q=bevacizumab%20teva") == []

    # Proposition : désignation DCI, dosage, forme ; chaque champ avec sa source ; classement et prescription d'après les
    # conditions de délivrance de la BDPM (cas COD04).
    m = ok(f"/assistant/medicament?cis=60091086")
    a = m["article"]
    assert (a["designation"], a["dci"], a["dosage"], a["forme"], a["voie_administration"]) == \
        ("Paracétamol 500 mg gélule", "Paracétamol", "500 mg", "gélule", "orale"), a
    assert set(m["sources"]) == set(a), m["sources"]
    assert (a["liste"], a["prescription_restreinte"]) == ("aucune", "aucune"), a
    # Le paracétamol Biogaran du socle a la même composition et la même forme : signalé avant de créer un doublon.
    para = S["art"]["MED-GRP:para500"]["id"]
    assert any(x["id"] == para and x["niveau"] == "composition" for x in m["apparentes"]), m["apparentes"]
    # La présentation porte maintenant l'article créé.
    p = next(x for x in m["presentations"] if x["cip13"] == CIP_TEVA)
    assert [x["id"] for x in p["deja"]] == [R["med"]], p

    # Le médicament créé : unité et produit d'après la BDPM, boîte et code-barres posés par la base, référencé aux Pins.
    art = lire("article", R["med"])
    assert (art["unite_stock"], art["nature"], art["lot_entree"]) == ("gélule", "medicament", lire_nature("medicament")["lot_entree"]), art
    prod = lister("reference", article_id=R["med"])
    assert [(x["cip13"], x["laboratoire"]) for x in prod] == [(CIP_TEVA, "TEVA SANTE")], prod
    assert [b["valeur"] for b in lister("code_barre", article_id=R["med"])] == [CIP_TEVA]
    assert lister("article_site", article_id=R["med"], etablissement_id=S["etab"]["PIN"]["id"]), "référencé aux Pins"

    # DM d'EUDAMED : fabricant, référence, classe, stérile, IUD-ID en code-barres.
    dm = lire("article", R["dm"])
    assert (dm["classe_dm"], dm["sterile"]) == ("I", True), dm
    p = lister("reference", article_id=R["dm"])[0]
    assert (p["reference_fabricant"], p["laboratoire"]) == ("5801010G", "FARMACEUTICI-MEDICAZIONE-ARTICOLI CHIRURGICI FARMAC-ZABBAN SPA"), p
    assert [b["valeur"] for b in lister("code_barre", article_id=R["dm"])] == [DI_COMPRESSES]
    assert [x["id"] for x in ok(f"/assistant/dispositif?di={DI_COMPRESSES}")["dispositif"]["deja"]] == [R["dm"]]

    # LPP : le fabricant d'une ligne de marque ; le DMI prend la traçabilité de bout en bout de son type.
    l = ok(f"/assistant/dispositif?lpp={LPP_PROTHEOS}")
    assert (l["fabricant"], l["lpp"]["titre"]) == ("PROTHEOS", "3"), l
    assert R["dmi"] in [x["id"] for x in l["deja"]]
    dmi = lire("article", R["dmi"])
    assert dmi["lot_entree"] == "obligatoire" or dmi["serie_entree"] == "obligatoire", dmi
    assert lister("reference", article_id=R["dmi"])[0]["lpp"] == LPP_PROTHEOS

    # Tout ou rien : le second article porte un CIP déjà présent dans le référentiel, le premier n'est pas créé non plus.
    ref = S["ref"]["MED-GRP"]["id"]
    refuse("déjà porté", "/assistant/creer", {"articles": [
        {"article": {"designation": f"{CODE} jamais créé", "referentiel_id": ref, "nature": "medicament"}, "produits": []},
        {"article": {"designation": f"{CODE} doublon", "referentiel_id": ref, "nature": "medicament"},
         "produits": [{"reference": {"cip13": CIP_TEVA}}]}]})
    assert not [x for x in lister("article", referentiel_id=ref, limit=5000) if x["designation"] == f"{CODE} jamais créé"]
    refuse("Aucun article", "/assistant/creer", {"articles": []})


def lire_nature(code):
    return next(n for n in ok("/schema")["natures"] if n["code"] == code)
