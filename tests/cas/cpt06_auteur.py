from api import ok, lire
from cas._aide import PEREMPTION, lien, nouvel_article, sql
from cas._comptes import Poste, compte, profil

CODE = "CPT06"
TITRE = "Journal, mouvements, réceptions et bons portent le nom de la personne connectée"
THEME = "Comptes"
A_VOIR = ["Article « CPT06 » : l'historique et les mouvements sont au nom de « Camille CPT06 (cpt06) », plus du « poste local »"]

AUTEUR = "Camille CPT06 (cpt06)"


def construire(S):
    droits = ["Ouvrir", "ArticlesLire", "ArticlesGerer", "StockLire", "PrixLire", "Receptionner", "Delivrer", "ReglagesGerer"]
    compte("cpt06", "CPT06", "Camille", profil("CPT06 saisie", droits))
    p, art = Poste().connecter("cpt06"), nouvel_article(S, CODE, "Sérum", "flacon")

    def faire(chemin, corps, methode=None):
        statut, r = p(chemin, corps, methode)
        assert statut < 300, r
        return r
    faire(f"/e/article/{art['id']}", {"designation": f"{CODE} Sérum physiologique"}, "PUT")
    entree = faire("/reception", {"magasin_destination_id": S["mag"]["PIN:RES"]["id"], "fournisseur_id": S["prix"]["MED-GRP:para500:0"]["fournisseur_id"], "document": f"BL-{CODE}",
                                  "lignes": [{"article_id": art["id"], "quantite": 10, "prix_unitaire": 1, "lot": f"{CODE}-L", "peremption": PEREMPTION}]})[0]
    sortie = faire("/bon", {"type": "sortie", "uf_id": S["uf"]["PIN:MED"]["id"],
                            "lignes": [{"article_id": art["id"], "quantite": 2, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-L"}]})[0]
    # Une écriture sans transaction à elle porte le même nom.
    faire("/parametres", {"fenetres_par_dessus_max": "3"}, "PUT")
    return {"art": art, "entree": entree["id"], "sortie": sortie["id"], "_liens": [lien("article", art)]}


def verifier(S, R):
    journal = ok(f"/journal/article/{R['art']['id']}")
    assert next(j for j in journal if j["operation"] == "modification")["utilisateur"] == AUTEUR, journal
    assert next(j for j in journal if j["operation"] == "création")["utilisateur"] != AUTEUR
    entree, sortie = lire("mouvement", R["entree"]), lire("mouvement", R["sortie"])
    assert entree["utilisateur"] == sortie["utilisateur"] == AUTEUR
    assert lire("reception", entree["reception_id"])["utilisateur"] == lire("bon", sortie["bon_id"])["utilisateur"] == AUTEUR
    assert sql("select count(*) from journal where utilisateur = 'poste local'") == "0"
