"""Ce que la base fait confirmer avant de ranger un produit sous un article : un produit que la BDPM ne dit pas
équivalent, une autre unité. Une fois confirmé, le produit est accepté et l'unité de stock de l'article ne change pas.

Le cas a son propre référentiel (utilisé par aucun établissement) : il y reprend des CIP déjà portés par les articles
du référentiel des médicaments, ce que l'unicité des codes par référentiel interdirait ailleurs."""
from api import creer, lire, lister, refuse
from cas._aide import lien

CODE = "ART06"
TITRE = "Ce qui se confirme : un produit que la BDPM ne dit pas équivalent (autre sel), une autre unité (sachet / gélule)"
THEME = "Articles"
A_VOIR = ["Référentiel « ART06 Essais de confirmation », utilisé par aucun établissement",
          "Morphine : RENAUDIN (chlorhydrate) puis LAVOISIER (sulfate), accepté après la question « d'après la BDPM, … n'est pas équivalent »",
          "Paracétamol : gélule BIOGARAN puis DOLIPRANE sachet, accepté après la question « se compte en sachet » ; l'article reste compté en gélules"]

RENAUDIN, LAVOISIER = "3400936901988", "3400935620699"
BIOGARAN, DOLIPRANE_SACHET = "3400932922277", "3400932331536"


def construire(S):
    ref = creer("referentiel", libelle=f"{CODE} Essais de confirmation", abrege=CODE, pui_gestionnaire_id=S["pui"]["PIN"]["id"])
    fam = S["fam"]["medicament:ANTALG"]["id"]
    morphine = creer("article", referentiel_id=ref["id"], nature="medicament", famille_id=fam, designation=f"{CODE} Morphine 1 mg/mL ampoule",
                     unite_stock="ampoule", liste="stupefiant", lot_entree="obligatoire", lot_sortie="obligatoire")
    creer("reference", article_id=morphine["id"], cip13=RENAUDIN)
    refuse("n'est pas équivalent", "/e/reference", {"article_id": morphine["id"], "cip13": LAVOISIER})
    creer("reference", article_id=morphine["id"], cip13=LAVOISIER, _confirme=True)

    para = creer("article", referentiel_id=ref["id"], nature="medicament", famille_id=fam, designation=f"{CODE} Paracétamol 500 mg gélule",
                 unite_stock="gélule", lot_entree="obligatoire")
    creer("reference", article_id=para["id"], cip13=BIOGARAN)
    refuse("se compte en « sachet", "/e/reference", {"article_id": para["id"], "cip13": DOLIPRANE_SACHET})
    creer("reference", article_id=para["id"], cip13=DOLIPRANE_SACHET, _confirme=True)
    return {"referentiel": ref["id"], "morphine": morphine["id"], "para": para["id"],
            "_liens": [lien("referentiel", lire("referentiel", ref["id"])), lien("article", lire("article", morphine["id"])),
                       lien("article", lire("article", para["id"]))]}


def verifier(S, R):
    assert [r["cip13"] for r in lister("reference", article_id=R["morphine"])] == [RENAUDIN, LAVOISIER]
    assert [r["cip13"] for r in lister("reference", article_id=R["para"])] == [BIOGARAN, DOLIPRANE_SACHET]
    assert lire("article", R["para"])["unite_stock"] == "gélule", "l'unité de stock de l'article ne change pas"
    assert lister("etablissement_referentiel", referentiel_id=R["referentiel"]) == [], "référentiel d'essai utilisé par personne"
