"""Connexion d'un outil ou des tests au serveur, avec un compte : ensuite, chaque `urllib.request.urlopen` porte sa session.

Le compte est donné par les variables STOCKS_COMPTE et STOCKS_MOT_DE_PASSE, sinon demandé. Un programme qui travaille seul
(collecteur) n'a pas de compte, mais un jeton : voir collecteur.py.
"""
import getpass
import http.cookiejar
import json
import os
import sys
import urllib.error
import urllib.request

_cookies = http.cookiejar.CookieJar()  # un cookie ne part que vers le serveur qui l'a donné


def se_connecter(racine, identifiant=None, mot_de_passe=None):
    """Ouvre la session ; `racine` : adresse du serveur, sans /api."""
    identifiant = identifiant or os.environ.get("STOCKS_COMPTE")
    mot_de_passe = mot_de_passe or os.environ.get("STOCKS_MOT_DE_PASSE")
    if not (identifiant and mot_de_passe):
        if not sys.stdin.isatty():
            raise SystemExit("Compte attendu : variables STOCKS_COMPTE et STOCKS_MOT_DE_PASSE")
        identifiant = identifiant or input(f"Identifiant sur {racine} : ")
        mot_de_passe = getpass.getpass("Mot de passe : ")
    urllib.request.install_opener(urllib.request.build_opener(urllib.request.HTTPCookieProcessor(_cookies)))
    corps = json.dumps({"identifiant": identifiant, "mot_de_passe": mot_de_passe}).encode("utf-8")
    req = urllib.request.Request(racine + "/api/session", data=corps, headers={"Content-Type": "application/json"})
    try:
        urllib.request.urlopen(req, timeout=60).close()
    except urllib.error.HTTPError as e:
        raise SystemExit(f"Connexion de « {identifiant} » à {racine} : {json.loads(e.read()).get('erreur')}") from e


def cookie(racine):
    """En-tête Cookie de la session, pour un appel qui ne passe pas par urllib."""
    req = urllib.request.Request(racine + "/api/moi")
    _cookies.add_cookie_header(req)
    return req.get_header("Cookie", "")
