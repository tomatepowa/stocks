"""Un DMI n'admet qu'un produit précis (réglage du type DMI) : le deuxième est refusé."""
from api import creer, lire, lister, refuse
from cas._aide import lien

CODE = "ART02"
TITRE = "DMI : un seul produit précis par article, le deuxième est refusé"
THEME = "Articles"
A_VOIR = ["L'article DMI de la Clinique des Pins n'a qu'un produit : la tige PROTHEOS (code LPP réel)",
          "Ajouter la tige du GROUPE LEPINE au même article est refusé : un DMI = une référence"]


def construire(S):
    lpp, fab, _ = "8136319", "PROTHEOS", None
    a = creer("article", referentiel_id=S["ref"]["DMI-PIN"]["id"], nature="dmi", famille_id=S["fam"]["dmi:HANCHE"]["id"],
              designation=f"{CODE} Tige fémorale standard PROTHEOS", unite_stock="unité", classe_dm="III", sterile=True,
              lot_entree="obligatoire", lot_sortie="obligatoire", serie_entree="obligatoire", serie_sortie="obligatoire")
    p = creer("reference", article_id=a["id"], lpp=lpp, laboratoire=fab)
    return {"article": a["id"], "produit": p["id"], "_liens": [lien("article", lire("article", a["id"]))]}


def verifier(S, R):
    assert [x["id"] for x in lister("reference", article_id=R["article"])] == [R["produit"]], "le produit précis a remplacé le vierge"
    refuse("n'admet qu'une référence", "/e/reference", {"article_id": R["article"], "lpp": "8154270", "laboratoire": "GROUPE LEPINE"})
