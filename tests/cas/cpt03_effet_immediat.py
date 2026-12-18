from api import ok
from cas._aide import page
from cas._comptes import AUCUN_PRIX, MOT_DE_PASSE, Poste, compte, fiche, modifier_compte, profil

CODE = "CPT03"
TITRE = "Désactiver un compte, changer ses profils ou son mot de passe vaut aussitôt pour ses sessions ouvertes"
THEME = "Comptes"
A_VOIR = ["Comptes et profils : désactiver un compte connecté ailleurs ; sa page redemande aussitôt le mot de passe"]


def construire(S):
    return {"compte": compte("cpt03", "Immédiat", "CPT03", profil("CPT03 stock", ["Ouvrir", "StockLire"])), "_liens": [page("#comptes", "Comptes et profils")]}


def verifier(S, R):
    c, p = fiche(R["compte"]["id"]), Poste().connecter("cpt03")
    avant = [{"profil_id": x} for x in c["profils"]]
    assert p("/e/stock?limit=1")[0] == 200
    try:
        # Profils.
        assert modifier_compte(c, profils=[])[0] == 200
        assert p("/e/stock?limit=1")[0] == 403 and p("/moi")[1]["droits"] == []
        assert modifier_compte(c, profils=avant)[0] == 200
        assert p("/e/stock?limit=1")[0] == 200
        # Compte désactivé, ou arrivé à sa date de fin : réactivé, il ne retrouve pas ses sessions.
        for champs in ({"actif": False}, {"fin_le": "2020-01-31"}):
            assert modifier_compte(c, **champs)[0] == 200
            assert p("/e/stock?limit=1")[0] == 401, champs
            assert Poste()("/session", {"identifiant": "cpt03", "mot_de_passe": MOT_DE_PASSE}) == (401, "Identifiant ou mot de passe incorrect"), champs
            assert modifier_compte(c, actif=True, fin_le=None)[0] == 200
            assert p("/moi")[0] == 401
            p.connecter("cpt03")
        # Mot de passe changé par la personne : la session d'où elle le change reste, les autres se ferment.
        ailleurs, autre = Poste().connecter("cpt03"), "dix flacons sur la table"
        assert p("/moi/mot_de_passe", {"ancien": "pas celui-là", "nouveau": autre}, "PUT") == (400, "Le mot de passe actuel n'est pas le bon")
        for trop_simple, pourquoi in (("court", "trop court"), ("Pharmacie2026!", "facile à deviner"), ("cpt03 est connecté", "votre nom ou votre identifiant")):
            statut, r = p("/moi/mot_de_passe", {"ancien": MOT_DE_PASSE, "nouveau": trop_simple}, "PUT")
            assert statut == 400 and pourquoi in r, r
        assert p("/moi/mot_de_passe", {"ancien": MOT_DE_PASSE, "nouveau": autre}, "PUT")[0] == 200
        assert p("/moi")[0] == 200 and ailleurs("/moi")[0] == 401
        # Mot de passe oublié : le provisoire ferme tout, et ne sert qu'à en choisir un autre.
        provisoire = ok(f"/comptes/{c['id']}/mot_de_passe", {})["mot_de_passe"]
        assert p("/moi")[0] == 401
        p.connecter("cpt03", provisoire)
        assert p("/moi")[1]["mot_de_passe_provisoire"] and p("/moi")[1]["droits"] == []
        assert p("/e/stock?limit=1") == (403, "Choisissez d'abord votre mot de passe : celui-ci est provisoire")
    finally:
        compte("cpt03", "Immédiat", "CPT03", *c["profils"])
