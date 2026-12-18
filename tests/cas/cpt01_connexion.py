from cas._aide import page
from cas._comptes import Poste, compte

CODE = "CPT01"
TITRE = "Sans session, tout est refusé (401) ; même message que l'identifiant existe ou non ; un autre site ne peut rien demander"
THEME = "Comptes"
A_VOIR = ["Se déconnecter (en haut à droite) : la page de connexion ; un mauvais mot de passe et un identifiant inconnu donnent le même message"]


def construire(S):
    return {"compte": compte("cpt01", "Connexion", "CPT01"), "_liens": [page("#comptes", "Comptes et profils")]}


def verifier(S, R):
    for chemin in ("/moi", "/schema", "/parametres", "/comptes", "/openapi.json", "/e/article", "/e/inconnu"):
        assert Poste()(chemin) == (401, "Connectez-vous"), chemin
    assert Poste()("/e/article", {}) [0] == 401
    faux, inconnu = Poste(), Poste()
    refus = (401, "Identifiant ou mot de passe incorrect")
    assert faux("/session", {"identifiant": "cpt01", "mot_de_passe": "pas celui-là du tout"}) == refus
    assert inconnu("/session", {"identifiant": "cpt01-personne", "mot_de_passe": "pas celui-là du tout"}) == refus
    assert not list(faux.cookies)

    p = Poste().connecter(" CPT01 ")  # majuscules et espaces sans importance
    cookie = p.recus["Set-Cookie"]
    assert "HttpOnly" in cookie and "SameSite=Strict" in cookie, cookie
    statut, moi = p("/moi")
    assert statut == 200 and (moi["id"], moi["identifiant"], moi["droits"]) == (R["compte"]["id"], "cpt01", []), moi
    assert p.recus["Cache-Control"] == "no-store"
    # Une page d'un autre site ferait partir le cookie à l'insu de la personne.
    for entetes in ({"Origin": "https://ailleurs.example"}, {"Sec-Fetch-Site": "cross-site"}, {"Sec-Fetch-Site": "same-site"}):
        assert p("/session", methode="DELETE", **entetes)[0] == 403, entetes
    # La page de quelqu'un d'autre, restée ouverte dans un onglet : rien ne s'enregistre au nom du nouveau venu.
    assert p("/moi", **{"X-Compte": "999999"}) == (401, "Une autre personne s'est connectée sur ce poste")
    assert p("/moi", **{"X-Compte": str(moi["id"])})[0] == 200

    jeton = next(iter(p.cookies)).value
    assert p("/session", methode="DELETE")[0] == 200
    assert not list(p.cookies), "le cookie est effacé"
    nom = cookie.split("=")[0]
    assert Poste(Cookie=f"{nom}={jeton}")("/moi")[0] == 401, "et sa session ne vaut plus rien"
