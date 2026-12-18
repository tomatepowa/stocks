"""Aides des cas sur les comptes : un poste à part, avec sa propre session, et des comptes au mot de passe connu."""
import http.cookiejar
import json
import urllib.error
import urllib.request

from api import BASE, ok

# Mot de passe des comptes des cas (base d'essai seulement).
MOT_DE_PASSE = "une boite de gants bleus"

# Profils d'essai, à côté de ceux que livre le logiciel (`livre`).
LECTURE_SEULE = ["Ouvrir", "ArticlesLire", "JournalLire", "StockLire", "ValeurLire", "RegistreLire", "PrixLire", "CommandesLire", "PatientsLire",
                 "FacturationLire", "ReferentielsLire"]
AUCUN_PRIX = ["Ouvrir", "ArticlesLire", "ArticlesGerer", "StockLire", "Receptionner", "Delivrer", "Transferer", "Compter", "ReferentielsLire"]


class Poste:
    """Un navigateur, ou un programme avec son jeton : rien de commun avec la session des autres appels des tests."""

    def __init__(self, jeton=None, **entetes):
        self.cookies = http.cookiejar.CookieJar()
        self.ouvreur = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cookies))
        self.entetes = {"Content-Type": "application/json", **({"Authorization": f"Bearer {jeton}"} if jeton else {}), **entetes}

    def __call__(self, chemin, corps=None, methode=None, **entetes):
        """Rend (statut, réponse) ; d'un refus, son message."""
        donnees = corps if corps is None or isinstance(corps, bytes) else json.dumps(corps).encode("utf-8")
        req = urllib.request.Request(BASE + chemin, data=donnees, method=methode or ("GET" if corps is None else "POST"), headers={**self.entetes, **entetes})
        try:
            with self.ouvreur.open(req, timeout=60) as r:
                self.recus = r.headers
                texte = r.read().decode("utf-8")
                return r.status, json.loads(texte) if texte.startswith(("{", "[")) else texte
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())["erreur"]

    def connecter(self, identifiant, mot_de_passe=MOT_DE_PASSE):
        statut, r = self("/session", {"identifiant": identifiant, "mot_de_passe": mot_de_passe})
        assert statut == 200, f"{identifiant} : {statut} {r}"
        return self


def profil(libelle, droits):
    """Profil des tests, créé au besoin ; rend son numéro."""
    deja = next((p for p in ok("/profils") if p["libelle"] == libelle), None)
    if not deja:
        return ok("/profils", {"libelle": libelle, "description": "Profil d'essai", "droits": droits})["id"]
    ok(f"/profils/{deja['id']}", {"libelle": libelle, "description": "Profil d'essai", "droits": droits}, "PUT")
    return deja["id"]


def livre(libelle, perimetre=None, lieu=None):
    """Profil livré avec le logiciel, donné partout ou sur un lieu (« pui », fiche de la PUI)."""
    p = next(p["id"] for p in ok("/profils") if p["libelle"] == libelle)
    return {"profil_id": p, "perimetre": perimetre, "perimetre_id": lieu["id"]} if perimetre else {"profil_id": p}


def compte(identifiant, nom, prenom, *profils):
    """Compte dont le mot de passe est déjà choisi (`MOT_DE_PASSE`) ; rend sa fiche."""
    deja = next((c for c in ok("/comptes") if c["identifiant"] == identifiant), None)
    attribues = [p if isinstance(p, dict) else {"profil_id": p} for p in profils]
    if deja:
        ok(f"/comptes/{deja['id']}", {"nom": nom, "prenom": prenom, "actif": True, "profils": attribues}, "PUT")
        c = ok(f"/comptes/{deja['id']}/mot_de_passe", {})
    else:
        c = ok("/comptes", {"identifiant": identifiant, "nom": nom, "prenom": prenom, "profils": attribues})
    p = Poste().connecter(identifiant, c["mot_de_passe"])
    statut, r = p("/moi/mot_de_passe", {"ancien": c["mot_de_passe"], "nouveau": MOT_DE_PASSE}, "PUT")
    assert statut == 200, r
    return fiche(c["id"])


def fiche(ident):
    return next(c for c in ok("/comptes") if c["id"] == ident)


def modifier_compte(c, **champs):
    """Change un compte sans toucher au reste ; rend (statut, réponse)."""
    from api import appeler
    return appeler(f"/comptes/{c['id']}", {k: c[k] for k in ("nom", "prenom", "actif", "fin_le")} | champs, "PUT")
