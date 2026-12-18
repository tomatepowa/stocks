"""Connexion par la page de l'annuaire (OIDC), contre le faux fournisseur de tests/annuaires."""
import re
import urllib.error
import urllib.parse
import urllib.request

from api import BASE, RACINE, appeler, ok
from cas._aide import page
from cas._comptes import Poste, livre

CODE = "CPT11"
TITRE = "Connexion par l'annuaire (OIDC) : compte créé ici d'avance, relié à la personne et non à son nom ; un inconnu, un compte local et un retour forgé sont refusés"
THEME = "Comptes"
A_VOIR = ["Avec les annuaires d'essai (tests/annuaires) : « Se connecter avec le compte d'essai », puis cpt11"]


def construire(S):
    r = {"_liens": [page("#comptes", "Comptes et profils")]}
    if ok("/session")["oidc"]:
        r["compte"] = ok("/comptes", {"identifiant": "cpt11", "nom": "Annuaire", "prenom": "CPT11", "origine": "oidc", "profils": [livre("Pharmacien")]})
    return r


class SansSuivre(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


def aller(poste, adresse):
    """Une étape du navigateur : rend l'adresse où il est renvoyé."""
    ouvreur = urllib.request.build_opener(SansSuivre, urllib.request.HTTPCookieProcessor(poste.cookies))
    try:
        ouvreur.open(adresse, timeout=30)
    except urllib.error.HTTPError as e:
        assert e.code in (302, 303), f"{adresse} : {e.code}"
        poste.recus = e.headers
        return urllib.parse.urljoin(adresse, e.headers["Location"])
    raise AssertionError(f"{adresse} : pas de renvoi")


def revenir(poste, identifiant, fenetre=""):
    """Part vers l'annuaire, s'y identifie, et rend l'adresse du retour, pas encore suivie."""
    chez_lui = aller(poste, f"{BASE}/session/oidc{fenetre}")
    demande = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(chez_lui).query))
    assert demande["prompt"] == "login" and demande["code_challenge_method"] == "S256" and demande["state"] != demande["nonce"]
    return aller(poste, f"{chez_lui}&{urllib.parse.urlencode({'identifiant': identifiant})}")


def verifier(S, R):
    if "compte" not in R:
        import pytest
        pytest.skip("pas d'annuaire OIDC d'essai (tests/annuaires/compose.yml)")
    assert R["compte"].get("mot_de_passe") is None, "aucun mot de passe ici"
    p = Poste()
    assert aller(p, revenir(p, "CPT11")) == f"{RACINE}/"
    cookies = p.recus.get_all("Set-Cookie")
    assert any("SameSite=Strict" in c and "HttpOnly" in c for c in cookies), cookies
    statut, moi = p("/moi")
    assert statut == 200 and (moi["identifiant"], moi["origine"], moi["mot_de_passe_provisoire"]) == ("cpt11", "oidc", False) and "Delivrer" in moi["droits"]
    fenetre = Poste()
    assert aller(fenetre, revenir(fenetre, "CPT11", "?fenetre=oui")) == f"{RACINE}/connecte.html"

    # Reliée à la personne : son identifiant change dans l'annuaire, son compte reste ; quelqu'un d'autre qui reprend « cpt11 » n'y entre pas.
    p = Poste()
    assert aller(p, revenir(p, "CPT11>mariee")) == f"{RACINE}/" and p("/moi")[1]["identifiant"] == "cpt11"
    for autre in ("autre>cpt11", "cpt11-inconnu", "essai"):  # « essai » est un compte local : l'annuaire n'y donne pas accès
        p = Poste()
        assert aller(p, revenir(p, autre)) == f"{RACINE}/?refus=inconnu", autre
        assert p("/moi")[0] == 401
    # Le lien de retour de quelqu'un d'autre, ou le sien avec un autre état : refusé ; un code ne sert qu'une fois.
    p, retour = Poste(), revenir(Poste(), "CPT11")
    assert aller(p, retour) == f"{RACINE}/?refus=abandon"
    p = Poste()
    retour = revenir(p, "CPT11")
    assert aller(p, re.sub("state=[^&]*", "state=x", retour)) == f"{RACINE}/?refus=abandon"
    assert p("/moi")[0] == 401

    # Pas de mot de passe tenu ici : ni connexion directe, ni mot de passe provisoire.
    assert Poste()("/session", {"identifiant": "cpt11", "mot_de_passe": "peu importe lequel"})[0] == 401
    assert appeler(f"/comptes/{R['compte']['id']}/mot_de_passe", {})[0] == 404
