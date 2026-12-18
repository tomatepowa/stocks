from api import appeler, ok
from cas._aide import page
from cas._comptes import Poste, compte, fiche

CODE = "CPT10"
TITRE = "Plus personne ne peut entrer : la commande du serveur rétablit un compte, avec tous les droits et un mot de passe provisoire"
THEME = "Comptes"
A_VOIR = ["docker compose exec serveur stocks --compte-secours cpt10 : mot de passe provisoire, à changer à la première connexion"]


def construire(S):
    return {"compte": compte("cpt10", "Secours", "CPT10"), "_liens": [page("#comptes", "Comptes et profils")]}


def verifier(S, R):
    import base
    c = fiche(R["compte"]["id"])
    assert appeler(f"/comptes/{c['id']}", {"nom": "Secours", "prenom": "CPT10", "actif": False, "profils": []}, "PUT")[0] == 200
    try:
        ecrit = base.commande("--compte-secours", "cpt10")
        p = Poste().connecter("cpt10", ecrit.rsplit(" ", 1)[1])
        assert p("/moi")[1]["mot_de_passe_provisoire"]
        assert p("/moi/mot_de_passe", {"ancien": ecrit.rsplit(" ", 1)[1], "nouveau": "les clefs du grand coffre"}, "PUT")[0] == 200
        assert p("/comptes")[0] == 200
        assert next(h for h in ok("/comptes/historique") if h["objet"] == "CPT10 Secours (cpt10)")["utilisateur"] != "commande du serveur"
        assert any(h["utilisateur"] == "commande du serveur" for h in ok("/comptes/historique"))
    finally:
        compte("cpt10", "Secours", "CPT10")
