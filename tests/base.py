"""Base d'essai : remise à zéro, extrait des référentiels officiels, socle du groupe, puis chaque cas d'usage.

Usage : python -I -X utf8 tests/base.py [--sans-vider] [--cas=CMD01,ART02]

  --sans-vider  garde la base telle quelle (sinon : schéma effacé, serveur relancé, migrations rejouées) ;
  --cas=…       ne construit que ces cas (les autres sont ignorés).

La remise à zéro passe par docker compose (services `db` et `serveur` de docker-compose.yml). Adresse de l'API :
variable STOCKS_API (défaut http://127.0.0.1:8090).

Ce qui a été créé est noté dans tests/.etat/base.json (lu par les tests) et web/cas_essai.json (page « Cas d'essai »).
"""
import gzip
import json
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path

ICI = Path(__file__).resolve().parent
RACINE = ICI.parent
sys.path.insert(0, str(ICI))  # python -I n'ajoute pas le dossier du script

import api  # noqa: E402
import cas  # noqa: E402
import socle  # noqa: E402

ETAT = ICI / ".etat" / "base.json"
PAGE = RACINE / "web" / "cas_essai.json"


def compose(*args, entree=None):
    return subprocess.run(["docker", "compose", *args], cwd=RACINE, input=entree, capture_output=True, check=True)


def attendre_serveur(delai=180):
    fin = time.time() + delai
    while time.time() < fin:
        try:
            urllib.request.urlopen(api.BASE + "/moi", timeout=5).close()
            return
        except urllib.error.HTTPError as e:
            if e.code == 401:  # il répond : personne n'est encore connecté
                return
            time.sleep(1)
        except Exception:
            time.sleep(1)
    raise SystemExit(f"Le serveur ne répond pas sur {api.RACINE}")


def vider():
    """Schéma effacé puis recréé par les migrations, au redémarrage du serveur."""
    compose("stop", "serveur")
    compose("exec", "-T", "db", "psql", "-U", "stocks", "-d", "stocks", "-v", "ON_ERROR_STOP=1", "-q",
            "-c", "drop schema public cascade; create schema public;")
    compose("start", "serveur")
    attendre_serveur()
    commande("--compte-secours", api.COMPTE, "--mot-de-passe-lu", entree=api.MOT_DE_PASSE)
    api.se_connecter()


def commande(*args, entree=""):
    """Commande du serveur (`stocks --…`), dans son conteneur ; rend ce qu'elle écrit."""
    return compose("exec", "-T", "serveur", "stocks", *args, entree=(entree + "\n").encode("utf-8")).stdout.decode("utf-8").strip()


def importer_referentiels():
    for f in sorted((ICI / "referentiels").glob("*.json.gz")):
        corps = json.load(gzip.open(f, "rt", encoding="utf-8"))
        api.ok("/officiel/import", corps)


def charger(seulement=None):
    t0 = time.time()
    S = socle.charger()
    print(f"Socle chargé en {time.time() - t0:.0f} s")
    R, erreurs = {}, {}
    for m in cas.tous():
        if seulement and m.CODE not in seulement:
            continue
        t = time.time()
        try:
            R[m.CODE] = m.construire(S) or {}
            print(f"  {m.CODE}  {m.TITRE}  ({time.time() - t:.1f} s)")
        except Exception as e:  # le cas est noté en échec ; les autres se construisent quand même
            erreurs[m.CODE] = "".join(traceback.format_exception_only(e)).strip()
            print(f"  {m.CODE}  ÉCHEC de la construction : {erreurs[m.CODE]}")
            traceback.print_exc()
    ETAT.parent.mkdir(exist_ok=True)
    ETAT.write_text(json.dumps({"S": S, "R": R, "erreurs": erreurs, "compte": {"identifiant": api.COMPTE, "mot_de_passe": api.MOT_DE_PASSE}}, ensure_ascii=False, indent=1), encoding="utf-8")
    ecrire_page(R, erreurs)
    print(f"Base d'essai prête en {time.time() - t0:.0f} s : {len(R)} cas, {len(erreurs)} en échec")
    return S, R, erreurs


def ecrire_page(R, erreurs):
    """Liste des cas pour la page « Cas d'essai » : code, thème, titre, ce qu'il faut voir, liens vers ses fiches."""
    l = []
    for m in cas.tous():
        if m.CODE in R or m.CODE in erreurs:
            l.append({"code": m.CODE, "theme": m.THEME, "titre": m.TITRE, "a_voir": m.A_VOIR,
                      "liens": (R.get(m.CODE) or {}).get("_liens", []), "erreur": erreurs.get(m.CODE)})
    PAGE.write_text(json.dumps(l, ensure_ascii=False, indent=1), encoding="utf-8")


def lire_etat():
    return json.loads(ETAT.read_text(encoding="utf-8"))


if __name__ == "__main__":
    args = sys.argv[1:]
    seulement = next((set(a.split("=", 1)[1].upper().split(",")) for a in args if a.startswith("--cas=")), None)
    if "--sans-vider" not in args:
        print("Remise à zéro de la base…")
        vider()
        importer_referentiels()
    else:
        attendre_serveur()
        api.se_connecter()
    S, R, erreurs = charger(seulement)
    sys.exit(1 if erreurs else 0)
