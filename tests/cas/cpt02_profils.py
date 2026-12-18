from api import appeler, ok
from cas._aide import page
from cas._comptes import AUCUN_PRIX, LECTURE_SEULE, Poste, compte, profil

CODE = "CPT02"
TITRE = "Un profil est une liste de droits : lecture seule et aucun prix ; sans le droit, 403 qui le nomme ; plusieurs profils s'ajoutent"
THEME = "Comptes"
A_VOIR = ["Comptes et profils : les profils d'essai « Lecture seule » et « Aucun prix », leurs droits par domaine"]


def construire(S):
    lecture, sans_prix = profil("Lecture seule (essai)", LECTURE_SEULE), profil("Aucun prix (essai)", AUCUN_PRIX)
    compte("cpt02-lecture", "Lecture", "CPT02", lecture)
    compte("cpt02-sansprix", "Sans Prix", "CPT02", sans_prix)
    compte("cpt02-deux", "Deux Profils", "CPT02", lecture, sans_prix)
    return {"profil": sans_prix, "_liens": [page("#comptes", "Comptes et profils")]}


def verifier(S, R):
    art = S["art"]["MED-GRP:para500"]["id"]
    lecture, sans_prix, deux = (Poste().connecter(f"cpt02-{x}") for x in ("lecture", "sansprix", "deux"))
    assert set(lecture("/moi")[1]["droits"]) == set(LECTURE_SEULE)
    assert set(deux("/moi")[1]["droits"]) == set(LECTURE_SEULE) | set(AUCUN_PRIX)

    assert lecture(f"/e/article/{art}")[0] == 200 and lecture("/e/article_fournisseur?limit=1")[0] == 200
    assert lecture("/e/article", {}) == (403, "Vous n'avez pas le droit de : gérer les articles")
    assert lecture("/parametres", {"alerte_peremption_mois": 4}, "PUT") == (403, "Vous n'avez pas le droit de : changer les réglages")
    assert lecture("/bon", {"type": "sortie", "lignes": [{"article_id": art}]}) == (403, "Vous n'avez pas le droit de : délivrer")
    assert lecture("/comptes")[0] == lecture("/profils")[0] == 403

    for chemin in ("/e/article_fournisseur", f"/tarifs?fournisseur_id={S['prix']['MED-GRP:para500:0']['fournisseur_id']}"):
        assert sans_prix(chemin) == (403, "Vous n'avez pas le droit de : consulter les prix d'achat"), chemin
        assert deux(chemin)[0] == 200, chemin

    # Le profil livré comprend tout droit du serveur, présent et à venir ; il ne se modifie pas.
    tous = next(p for p in ok("/profils") if p["tous_droits"])
    noms = {d["droit"] for x in ok("/droits") for d in x["droits"]}
    assert tous["libelle"] == "Tous les droits" and set(ok("/moi")["droits"]) == noms
    for corps, methode in (({"libelle": "Autre", "droits": []}, "PUT"), (None, "DELETE")):
        assert "ne se modifie pas" in appeler(f"/profils/{tous['id']}", corps, methode)[1]
    assert "attribué à des comptes" in appeler(f"/profils/{R['profil']}", methode="DELETE")[1]
