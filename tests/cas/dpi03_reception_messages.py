"""Réception des messages : émetteur inconnu ou connexion inactive refusés sans garder l'identité, message illisible, jeu de
caractères ISO 8859-15, plusieurs messages sur une liaison MLLP, ancien émetteur sans segment ZBE, messages dans le désordre."""
from api import creer, lister, modifier, ok, un
from cas._aide import page
from hl7 import accepte, adt, envoyer, par_mllp, pid

CODE = "DPI03"
TITRE = "Messages HL7 : émetteur inconnu refusé, accents en ISO 8859-15, liaison MLLP, émetteur sans ZBE, annulation reçue avant son mouvement"
THEME = "Dossier patient"
A_VOIR = ["Échanges avec le dossier patient : messages refusés d'un émetteur inconnu (seul l'en-tête est gardé)"]
APP = "DPI03APP"


def construire(S):
    cnx = creer("connexion", etablissement_id=S["etab"]["PIN"]["id"], libelle=f"{CODE} réception", application=APP, site="SITE-A",
                numero_sejour="venue", actif=True)
    creer("uf_externe", connexion_id=cnx["id"], code_externe="DPI03-MED", uf_id=S["uf"]["PIN:MED"]["id"])
    ici = {"site": "SITE-A"}
    inconnu = envoyer(adt(APP, "1", "A01", pid("DPI03-X", "DPISECRET", "Xavier"), site="SITE-B"))
    illisible = envoyer("Bonjour")
    accepte(adt(APP, "2", "A01", pid("DPI03-E", "DPICINQ", "Zoé-Anaïs Œuvrard", nda="DPI03-D5"), {2: "I", 3: "DPI03-MED", 19: "DPI03-V5"},
                {1: "E1", 2: "20261201090000", 4: "INSERT"}, jeu="8859/15", **ici), jeu="iso-8859-15")
    # Ancien émetteur : ni ZBE, ni date de mouvement ; annulation de l'entrée sans la désigner.
    vieux = [adt(APP, f"V{i}", ev, pid("DPI03-F", "DPISIX", "Fred", nda="DPI03-D6"), {2: "I", 3: "DPI03-MED", 19: "DPI03-V6", 44: "20261201093000"}, le=f"2026120109350{i}", **ici)
             for i, ev in enumerate(("A01", "A11"))]
    acks = par_mllp(*vieux)
    # L'annulation arrive avant l'entrée qu'elle annule (message repris plus tard) : le séjour reste annulé.
    def e7(num, ev, action, envoye):
        return adt(APP, num, ev, pid("DPI03-G", "DPISEPT", "Gil", nda="DPI03-D7"), {2: "I", 3: "DPI03-MED", 19: "DPI03-V7"}, {1: "G1", 2: "20261201090000", 4: action, 6: "A01"}, le=envoye, **ici)
    accepte(e7("8", "A11", "CANCEL", "20261201100000"))
    accepte(e7("7", "A01", "INSERT", "20261201090000"))
    return {"connexion": cnx["id"], "inconnu": inconnu, "illisible": illisible, "acks": [[a["MSA"][1], a["MSA"][2]] for a in acks],
            "_liens": [page("#echanges", "Échanges avec le dossier patient")]}


def verifier(S, R):
    assert R["inconnu"][0] == "AR" and "sans connexion active" in R["inconnu"][1], R["inconnu"]
    assert R["illisible"][0] == "AR"
    for m in ok("/echanges/messages?statut=refuse"):
        assert "DPISECRET" not in str(ok(f"/echanges/message/{m['id']}")), "identité gardée d'un émetteur refusé"
    e = un("patient", ipp="DPI03-E")
    assert e["prenom"] == "Zoé-Anaïs Œuvrard", e
    assert un("sejour", numero="DPI03-V5")["nda"] == "DPI03-D5", "n° de venue retenu"
    assert R["acks"] == [["AA", "V0"], ["AA", "V1"]], R["acks"]
    s = un("sejour", numero="DPI03-V6")
    assert (s["statut"], s["entree_le"]) == ("annule", None), s
    assert un("sejour", numero="DPI03-V7")["statut"] == "annule"
    # Le n° retenu ne change plus une fois des séjours reçus.
    from api import refuse
    refuse("ne change plus", f"/e/connexion/{R['connexion']}", {"numero_sejour": "nda"}, "PUT")
