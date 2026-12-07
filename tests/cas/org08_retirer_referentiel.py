"""Un établissement ne cesse d'utiliser un référentiel qu'une fois son stock de ce référentiel écoulé."""
from api import creer, ok, refuse, un
from cas._aide import PEREMPTION, lien, recevoir

CODE = "ORG08"
TITRE = "Retirer un référentiel à un établissement : refusé s'il en reste du stock, accepté sinon"
THEME = "Organisation"
A_VOIR = ["HAD de la Garrigue : pansements des DM du SMR et de la HAD reçus (lot ORG08-P)",
          "Lui retirer les « DM du SMR et de la HAD » est refusé : il en reste du stock",
          "Les « DM des MCO », ajoutés puis retirés aussitôt (aucun stock) : la HAD ne les utilise pas"]


def construire(S):
    pans, prix = S["art"]["DM-SSR:pansement"], S["prix"]["DM-SSR:pansement:0"]
    recevoir(S, "GAR:RES", pans["id"], 10, prix["fournisseur_id"], 1.9, f"{CODE} BL", lot=f"{CODE}-P", peremption=PEREMPTION)
    gar = S["etab"]["GAR"]["id"]
    lien_mco = creer("etablissement_referentiel", etablissement_id=gar, nature="dm", referentiel_id=S["ref"]["DM-MCO"]["id"])
    ok(f"/e/etablissement_referentiel/{lien_mco['id']}", methode="DELETE")
    return {"_liens": [lien("etablissement", S["etab"]["GAR"]), lien("referentiel", S["ref"]["DM-SSR"])]}


def verifier(S, R):
    gar = S["etab"]["GAR"]["id"]
    l = un("etablissement_referentiel", etablissement_id=gar, nature="dm", referentiel_id=S["ref"]["DM-SSR"]["id"])
    refuse("reste du stock", f"/e/etablissement_referentiel/{l['id']}", methode="DELETE")
    assert not [x for x in ok(f"/e/etablissement_referentiel?etablissement_id={gar}&nature=dm")
                if x["referentiel_id"] == S["ref"]["DM-MCO"]["id"]], "les DM des MCO ont été retirés"
