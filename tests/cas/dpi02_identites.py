"""Identités : fusion de deux patients, IPP corrigé, dossier changé de patient, champ effacé ; séjour d'un autre patient refusé
puis rejoué une fois la cause corrigée. L'INS reçu n'est gardé nulle part, sauf dans le message, effacé après quelques jours."""
from api import creer, lister, ok, un
from cas._aide import lien, page
from hl7 import accepte, adt, envoyer, pid

CODE = "DPI02"
TITRE = "Identités du dossier patient : fusion (les séjours suivent), IPP corrigé, dossier réattribué, message en erreur rejoué"
THEME = "Dossier patient"
A_VOIR = ["Patients : DPIDEUX Berthe a les séjours DPI02-201 et DPI02-202 ; l'ancien IPP DPI02-B mène à elle",
          "Échanges avec le dossier patient : le message en erreur a été rejoué (2 essais)"]
APP = "DPI02APP"
INS = "~290017512345678^^^&1.2.250.1.213.1.4.8&ISO^INS"


def entree(num, ipp, nom, prenom, nda, le, **plus):
    p = pid(ipp, nom, prenom, nda=nda, **plus)
    p[3] += INS
    return adt(APP, num, "A01", p, {2: "I", 3: "DPI02-MED", 19: nda}, {1: f"Z-{nda}", 2: le, 4: "INSERT", 5: "N", 9: "HMS"}, le=le)


def construire(S):
    cnx = creer("connexion", etablissement_id=S["etab"]["PIN"]["id"], libelle=f"{CODE} identités", application=APP, actif=True)
    creer("uf_externe", connexion_id=cnx["id"], code_externe="DPI02-MED", uf_id=S["uf"]["PIN:MED"]["id"])
    # Une identité sans séjour ici n'est pas gardée.
    accepte(adt(APP, "1", "A28", pid("DPI02-Z", "DPIZERO", "Zoé")))
    accepte(entree("2", "DPI02-A", "DPIDEUX", "Berthe", "DPI02-201", "20261201090000"))
    accepte(entree("3", "DPI02-B", "DPIDEU", "Berte", "DPI02-202", "20261202090000"))
    accepte(adt(APP, "4", "A40", pid("DPI02-A", "DPIDEUX", "Berthe", p32="VALI"), mrg={1: "DPI02-B^^^CLINIQUE^PI"}, le="20261203090000"))
    # Après la fusion, un message à l'ancien IPP suit le patient gardé, sans toucher à ses traits.
    accepte(adt(APP, "5", "A03", pid("DPI02-B", "DPIDEU", "Berte", nda="DPI02-202"), {2: "I", 19: "DPI02-202"},
                {1: "Z-202S", 2: "20261203100000", 4: "INSERT", 5: "N"}, le="20261203100000"))
    # IPP corrigé ; un A47 qui ne change que l'INS est ignoré.
    accepte(entree("6", "DPI02-C", "DPITROIS", "Carl", "DPI02-203", "20261201090000", p8="M"))
    accepte(adt(APP, "7", "A47", pid("DPI02-C2", "DPITROIS", "Carl"), mrg={1: "DPI02-C^^^CLINIQUE^PI"}, le="20261202090000"))
    accepte(adt(APP, "8", "A47", {3: "DPI02-C2^^^CLINIQUE^PI" + INS}, mrg={1: "290017512345699^^^&1.2.250.1.213.1.4.8&ISO^INS"}, le="20261202100000"))
    # Nom utilisé reçu, puis effacé ("").
    accepte(adt(APP, "9", "A31", pid("DPI02-C2", "DPITROIS", "Carl", sexe="M") | {5: "DPITROIS^Carl^^^^^L~DPINOM^Carl^^^^^D"}, le="20261203090000"))
    nomme = un("patient", ipp="DPI02-C2")["nom_utilise"]
    accepte(adt(APP, "10", "A31", pid("DPI02-C2", "DPITROIS", "Carl", sexe="M") | {5: 'DPITROIS^Carl^^^^^L~""^^^^^^D'}, le="20261204090000"))
    # Un dossier annoncé pour un autre patient : en erreur, jusqu'à sa réattribution (A44).
    faux = entree("11", "DPI02-D", "DPIQUATRE", "Dina", "DPI02-203", "20261205090000")
    refus = envoyer(faux)
    accepte(adt(APP, "12", "A44", pid("DPI02-D", "DPIQUATRE", "Dina", nda="DPI02-203"), mrg={1: "DPI02-C2^^^CLINIQUE^PI", 3: "DPI02-203"}, le="20261205100000"))
    erreur = ok(f"/echanges/messages?connexion_id={cnx['id']}&statut=erreur")
    rejeu = ok("/echanges/rejouer", {"id": erreur[0]["id"]})
    return {"connexion": cnx["id"], "refus": refus, "erreurs": len(erreur), "rejeu": rejeu, "nomme": nomme, "message": erreur[0]["id"],
            "_liens": [lien("patient", un("patient", ipp="DPI02-A"), "Patient DPI02-A"), page("#echanges", "Échanges avec le dossier patient")]}


def verifier(S, R):
    assert not lister("patient", ipp="DPI02-Z")
    a, b = un("patient", ipp="DPI02-A"), un("patient", ipp="DPI02-B")
    assert b["fusionne_dans_id"] == a["id"] and a["statut_identite"] == "VALI" and a["nom_naissance"] == "DPIDEUX"
    assert {(s["numero"], s["statut"]) for s in lister("sejour", patient_id=a["id"])} == {("DPI02-201", "en_cours"), ("DPI02-202", "sorti")}
    assert not lister("patient", ipp="DPI02-C")
    c = un("patient", ipp="DPI02-C2")
    assert R["nomme"] == "DPINOM" and c["nom_utilise"] is None and c["sexe"] == "M", c
    assert R["refus"][0] == "AE" and "autre patient" in R["refus"][1], R["refus"]
    assert R["erreurs"] == 1 and R["rejeu"] == {"traites": 1, "erreurs": 0}
    d = un("patient", ipp="DPI02-D")
    assert [s["patient_id"] for s in lister("sejour", numero="DPI02-203")] == [d["id"]]
    m = {x["identifiant"]: x for x in ok(f"/echanges/messages?connexion_id={R['connexion']}")}
    assert (m["11"]["statut"], m["11"]["essais"]) == ("traite", 2)
    assert m["1"]["statut"] == m["8"]["statut"] == "ignore" and "INS" in m["8"]["detail"], m["8"]
    for fichier in ("patient", "sejour"):
        assert not any("290017512345678" in str(x) for x in lister(fichier)), "INS gardé"
