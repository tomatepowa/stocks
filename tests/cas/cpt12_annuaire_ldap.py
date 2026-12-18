"""Connexion avec le mot de passe du poste (LDAP), contre l'OpenLDAP de tests/annuaires."""
from api import ok
from cas._aide import page
from cas._comptes import Poste, fiche, livre, modifier_compte

CODE = "CPT12"
TITRE = "Connexion par LDAP : même identifiant et même mot de passe que l'annuaire ; mot de passe vide, inconnu et filtre forgé refusés ; retour au compte local"
THEME = "Comptes"
A_VOIR = ["Avec les annuaires d'essai (tests/annuaires) : cpt12, mot de passe « deux pansements secs »"]
MOT_DE_PASSE = "deux pansements secs"


def construire(S):
    r = {"_liens": [page("#comptes", "Comptes et profils")]}
    if ok("/session")["ldap"]:
        r["compte"] = ok("/comptes", {"identifiant": "cpt12", "nom": "Annuaire", "prenom": "CPT12", "origine": "ldap", "profils": [livre("Préparateur")]})
    return r


def verifier(S, R):
    if "compte" not in R:
        import pytest
        pytest.skip("pas d'annuaire LDAP d'essai (tests/annuaires/compose.yml)")
    assert R["compte"].get("mot_de_passe") is None, "aucun mot de passe ici"
    c, refus = fiche(R["compte"]["id"]), (401, "Identifiant ou mot de passe incorrect")

    def essai(identifiant, mot_de_passe):
        return Poste()("/session", {"identifiant": identifiant, "mot_de_passe": mot_de_passe})
    p = Poste().connecter("cpt12", MOT_DE_PASSE)
    assert p("/moi")[1]["origine"] == "ldap"
    assert p("/moi/mot_de_passe", {"ancien": MOT_DE_PASSE, "nouveau": "une autre phrase longue"}, "PUT")[0] == 400, "il se change dans l'annuaire"
    assert essai("cpt12", "pas le bon du tout") == refus
    assert essai("cpt12", "")[0] in (400, 401), "un mot de passe vide ouvrirait une session anonyme de l'annuaire"
    assert essai("cpt12-inconnue", MOT_DE_PASSE) == refus, "connue de l'annuaire, mais sans compte ici"
    assert essai("cpt1*", MOT_DE_PASSE) == refus and essai("cpt12)(uid=*", MOT_DE_PASSE) == refus

    # Le compte redevient local : l'annuaire n'y donne plus accès, ses sessions se ferment ; puis il y revient.
    assert modifier_compte(c, origine="local")[0] == 200
    assert p("/moi")[0] == 401 and essai("cpt12", MOT_DE_PASSE) == refus
    provisoire = ok(f"/comptes/{c['id']}/mot_de_passe", {})["mot_de_passe"]
    assert essai("cpt12", provisoire)[0] == 200
    assert modifier_compte(c, origine="ldap")[0] == 200
    assert essai("cpt12", provisoire) == refus
    Poste().connecter("cpt12", MOT_DE_PASSE)
