"""Médicament en sus : la facturation (FICHCOMP) se fait à l'UCD délivrée, donc une seule UCD par article, même
confirmée. Deux biosimilaires font deux articles ; un princeps qui n'est pas en sus ne rejoint pas un article en sus.

Les deux UCD sur un même article s'essaient dans un référentiel propre au cas (le référentiel des médicaments a déjà
un article par UCD, et un code n'y appartient qu'à un article)."""
from api import creer, lire, lister, refuse
from cas._aide import lien

CODE = "ART07"
TITRE = "En sus : deux UCD sur un article refusées (MVASI + ZIRABEV), un princeps non en sus (AVASTIN) refusé sur l'article ZIRABEV"
THEME = "Articles"
A_VOIR = ["Article « ART07 Bévacizumab 100 mg/4 mL (MVASI) » : le seul produit MVASI ; ajouter ZIRABEV est refusé, même confirmé",
          "Article Bévacizumab (ZIRABEV) du socle : ajouter AVASTIN (non en sus) est refusé",
          "Dans le référentiel des médicaments, MVASI et ZIRABEV sont deux articles"]

MVASI, ZIRABEV, AVASTIN = "3400955066194", "3400955062387", "3400956620074"


def construire(S):
    ref = creer("referentiel", libelle=f"{CODE} Essais en sus", abrege=CODE, pui_gestionnaire_id=S["pui"]["PIN"]["id"])
    a = creer("article", referentiel_id=ref["id"], nature="medicament", famille_id=S["fam"]["medicament:ONCO"]["id"],
              designation=f"{CODE} Bévacizumab 100 mg/4 mL (MVASI)", unite_stock="flacon", liste="liste_I", conservation="refrigere",
              lot_entree="obligatoire", peremption_entree="obligatoire")
    creer("reference", article_id=a["id"], cip13=MVASI)
    return {"article": a["id"], "_liens": [lien("article", lire("article", a["id"])), lien("article", S["art"]["MED-GRP:bevacizumab_zirabev"])]}


def verifier(S, R):
    assert [r["cip13"] for r in lister("reference", article_id=R["article"])] == [MVASI]
    for confirme in (None, True):
        refuse("une seule UCD par article", "/e/reference", {"article_id": R["article"], "cip13": ZIRABEV, "_confirme": confirme})
    zirabev = S["art"]["MED-GRP:bevacizumab_zirabev"]
    refuse("une seule UCD par article", "/e/reference", {"article_id": zirabev["id"], "cip13": AVASTIN, "_confirme": True})
    # Dans le référentiel des médicaments : un article par UCD.
    ucd = [{r["ucd7"] for r in lister("reference", article_id=S["art"][f"MED-GRP:{k}"]["id"])}
           for k in ("bevacizumab_mvasi", "bevacizumab_zirabev")]
    assert len(ucd[0]) == len(ucd[1]) == 1 and ucd[0] != ucd[1], ucd
