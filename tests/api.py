"""Client de l'API pour les tests et le chargement de la base d'essai (urllib seul, sans dépendance).

Adresse : variable d'environnement STOCKS_API (défaut http://127.0.0.1:8090).
"""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import contrat

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "outils"))
import connexion  # noqa: E402

RACINE = os.environ.get("STOCKS_API", "http://127.0.0.1:8090").rstrip("/")
BASE = RACINE + "/api"
# Compte d'essai, créé par tests/base.py avec la base d'essai, et seulement par lui. Un autre : STOCKS_COMPTE et STOCKS_MOT_DE_PASSE.
COMPTE = os.environ.get("STOCKS_COMPTE", "essai")
MOT_DE_PASSE = os.environ.get("STOCKS_MOT_DE_PASSE", "trois lots au coffre du bas")


def se_connecter():
    """Tous les appels des tests portent ensuite la session du compte d'essai."""
    connexion.se_connecter(RACINE, COMPTE, MOT_DE_PASSE)


class Refus(Exception):
    """La base ou l'API a refusé : statut HTTP et message français."""

    def __init__(self, statut, message, chemin, corps):
        super().__init__(f"{statut} {chemin} : {message}\n  envoyé : {json.dumps(corps, ensure_ascii=False)[:600]}")
        self.statut, self.message = statut, message


def appeler(chemin, corps=None, methode=None):
    """Rend (statut, réponse) ; la réponse d'un refus est le message d'erreur. Un appel accepté doit suivre la description
    de l'API (contrat.py)."""
    donnees = None if corps is None else json.dumps(corps).encode("utf-8")
    req = urllib.request.Request(BASE + chemin, data=donnees, method=methode or ("GET" if corps is None else "POST"),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            texte = r.read().decode("utf-8")
            reponse = json.loads(texte) if texte else None
    except urllib.error.HTTPError as e:
        texte = e.read().decode("utf-8")
        try:
            texte = json.loads(texte).get("erreur", texte)
        except (ValueError, AttributeError):
            pass
        return e.code, texte
    contrat.verifier(RACINE, "/api" + chemin, req.method, corps, r.status, reponse)
    return r.status, reponse


def ok(chemin, corps=None, methode=None):
    statut, r = appeler(chemin, corps, methode)
    if statut >= 400:
        raise Refus(statut, r, chemin, corps)
    return r


def refuse(extrait, chemin, corps=None, methode=None):
    """Vérifie que l'appel est refusé avec un message contenant `extrait` ; rend le message."""
    statut, r = appeler(chemin, corps, methode)
    assert statut >= 400, f"accepté alors qu'il devait être refusé ({extrait!r}) : {chemin} {corps} → {r}"
    assert extrait.lower() in str(r).lower(), f"refusé, mais pas pour la raison attendue {extrait!r} : {r}"
    return r


def qs(**filtres):
    return "?" + urllib.parse.urlencode({k: v for k, v in filtres.items() if v is not None}) if filtres else ""


# Raccourcis sur l'API générique /api/e/{fichier}
def creer(entite, /, **champs):
    return ok(f"/e/{entite}", {k: v for k, v in champs.items() if v is not None})


def modifier(entite, ident, /, **champs):
    return ok(f"/e/{entite}/{ident}", champs, "PUT")


def lire(entite, ident):
    return ok(f"/e/{entite}/{ident}")


def lister(entite, /, **filtres):
    return ok(f"/e/{entite}{qs(**filtres)}")


def un(entite, /, **filtres):
    l = lister(entite, **filtres)
    assert len(l) == 1, f"{entite} {filtres} : {len(l)} fiches au lieu d'une"
    return l[0]


def nombre(x):
    return float(x) if x is not None else 0.0


def stock(article_id, **filtres):
    """Quantité totale en stock d'un article (filtres : magasin_id, proprietaire_id, lot…)."""
    return sum(nombre(s["quantite"]) for s in lister("stock", article_id=article_id, **filtres))
