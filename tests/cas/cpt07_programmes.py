import hl7
from api import appeler, ok
from cas._aide import page
from cas._comptes import Poste

CODE = "CPT07"
TITRE = "Un programme s'identifie par un jeton, avec le seul droit de son travail ; retiré ou remplacé, il ne vaut plus rien"
THEME = "Comptes"
A_VOIR = ["Comptes et profils › Programmes : collecteur et dossier patient, leur jeton n'est montré qu'à la création"]


def programme(genre):
    libelle = f"{CODE} {genre}"
    deja = next((p for p in ok("/programmes") if p["libelle"] == libelle), None)
    return ok(f"/programmes/{deja['id']}/jeton", {}) if deja else ok("/programmes", {"genre": genre, "libelle": libelle})


def construire(S):
    for genre in ("collecteur", "dossier_patient"):
        programme(genre)
    return {"_liens": [page("#comptes", "Comptes et profils")]}


def verifier(S, R):
    collecteur, dossier = programme("collecteur"), programme("dossier_patient")
    c, d = Poste(collecteur["jeton"]), Poste(dossier["jeton"])
    # Chacun son travail, et rien d'autre.
    assert c("/collecte/connue?source=bdpm&adresse=x&empreinte=x")[0] != 403
    message = hl7.adt("CPT07APP", "CPT07-1", "A01", hl7.pid("CPT07", "ESSAI", "PROGRAMME")).encode("utf-8")
    statut, ack = d("/hl7", message, **{"Content-Type": "application/hl7-v2"})
    assert statut == 200 and "sans connexion active" in ack, ack  # lu, puis refusé : l'émetteur n'est pas relié
    for poste in (c, d):
        for chemin in ("/schema", "/e/article", "/comptes", "/echanges"):
            assert poste(chemin)[0] == 403, chemin
        assert poste("/moi")[0] == 401, "un programme n'est personne"
    assert c("/hl7", message)[0] == 403
    assert d("/collecte/travail", {})[0] == 403
    # Sans jeton, avec un faux, désactivé, remplacé.
    assert Poste()("/hl7", message) == (401, "Connectez-vous")
    assert Poste("0" * 64)("/hl7", message) == (401, "Jeton inconnu ou retiré")
    assert appeler(f"/programmes/{dossier['id']}", {"actif": False}, "PUT")[0] == 200
    assert d("/hl7", message)[0] == 401
    assert appeler(f"/programmes/{dossier['id']}", {"actif": True}, "PUT")[0] == 200
    assert d("/hl7", message)[0] == 200
    programme("dossier_patient")
    assert d("/hl7", message)[0] == 401
