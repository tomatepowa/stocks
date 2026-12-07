"""Un établissement ne change de PUI qu'une fois son stock pharmaceutique vidé ; ses magasins suivent."""
from api import creer, lire, modifier, ok, refuse
from cas._aide import PEREMPTION, lien, recevoir

CODE = "ORG03"
TITRE = "Changer de PUI : refusé tant que l'établissement a du stock pharmaceutique, accepté une fois vidé"
THEME = "Organisation"
A_VOIR = ["Centre de dialyse ORG03 : d'abord desservi par la PUI du Littoral, rattaché ensuite à la PUI de la Garrigue",
          "Lot ORG03-A reçu puis détruit (bon DES) pour pouvoir changer de PUI ; lot ORG03-B reçu après le changement",
          "Son dépôt a suivi : il dépend désormais de la PUI de la Garrigue",
          "Revenir au Littoral est refusé : le lot ORG03-B est en stock"]


def construire(S):
    etab = creer("etablissement", entite_juridique_id=S["ej"]["LIT"]["id"], raison_sociale=f"{CODE} Centre de dialyse du Littoral",
                 nom_usuel=f"{CODE} Centre de dialyse", commune="Ville-Test-Littoral", pui_id=S["pui"]["LIT"]["id"])
    creer("etablissement_referentiel", etablissement_id=etab["id"], nature="medicament", referentiel_id=S["ref"]["MED-GRP"]["id"])
    mag = creer("magasin", etablissement_id=etab["id"], libelle=f"{CODE} Dépôt de dialyse", type="pui", role="reserve")
    para, prix = S["art"]["MED-GRP:para500"], S["prix"]["MED-GRP:para500:0"]

    def entree(lot):
        return recevoir(S, mag["id"], para["id"], 100, prix["fournisseur_id"], 0.021, f"{CODE} BL", lot=lot, peremption=PEREMPTION)

    m = entree(f"{CODE}-A")
    refuse("stock pharmaceutique", f"/e/etablissement/{etab['id']}", {"pui_id": S["pui"]["GAR"]["id"]}, "PUT")
    ok("/bon", {"type": "destruction", "motif": f"{CODE} : vidé avant le changement de PUI", "lignes": [
        {"article_id": para["id"], "quantite": 100, "magasin_source_id": mag["id"], "lot": m["lot"], "peremption": m["peremption"]}]})
    modifier("etablissement", etab["id"], pui_id=S["pui"]["GAR"]["id"])
    entree(f"{CODE}-B")
    return {"etab": etab["id"], "magasin": mag["id"],
            "_liens": [lien("etablissement", lire("etablissement", etab["id"])), lien("magasin", lire("magasin", mag["id"]))]}


def verifier(S, R):
    gar = S["pui"]["GAR"]["id"]
    assert lire("etablissement", R["etab"])["pui_id"] == gar
    assert lire("magasin", R["magasin"])["pui_id"] == gar, "le dépôt a suivi son établissement"
    refuse("stock pharmaceutique", f"/e/etablissement/{R['etab']}", {"pui_id": S["pui"]["LIT"]["id"]}, "PUT")
