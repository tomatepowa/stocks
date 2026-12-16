"""API FHIR R4 en lecture : un logiciel relié lit, avec son jeton, les patients, les séjours et les dispensations de son
établissement, et rien d'autre."""
import json
import urllib.error
import urllib.request

from api import RACINE, creer, modifier, ok
from cas._aide import PEREMPTION, lien, nouvel_article, recevoir, sortir
from hl7 import accepte, adt, pid

CODE = "API01"
TITRE = "API FHIR en lecture : séjour et dispensation (CIP, UCD, lot, péremption, rendu noté) avec un jeton ; sans lui, retiré ou d'un autre établissement : rien"
THEME = "Dossier patient"
A_VOIR = ["Connexion « API01 » (Réglages › Connexions) : créer un jeton, puis lire http://127.0.0.1:8090/fhir/MedicationDispense avec lui"]
APP, SYS = "API01APP", "urn:oid:2.999.1"  # 2.999 : arc réservé aux exemples


def fhir(chemin, jeton=None, formulaire=None, methode=None):
    req = urllib.request.Request(RACINE + "/fhir" + chemin, data=formulaire.encode() if formulaire else None, method=methode,
                                 headers={"Authorization": f"Bearer {jeton}"} if jeton else {})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            assert r.headers["Content-Type"].startswith("application/fhir+json") and r.headers["Cache-Control"] == "no-store"
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        d = json.load(e)
        assert d["resourceType"] == "OperationOutcome" and d["issue"][0]["diagnostics"], d
        return e.code, d


def construire(S):
    med = S["uf"]["PIN:MED"]["id"]
    cnx = creer("connexion", etablissement_id=S["etab"]["PIN"]["id"], libelle=f"{CODE} API FHIR", application=APP, actif=True, systeme_ipp=SYS, systeme_sejour=SYS + ".2")
    ailleurs = creer("connexion", etablissement_id=S["etab"]["SUD"]["id"], libelle=f"{CODE} autre établissement", application=APP + "2", actif=True)
    creer("uf_externe", connexion_id=cnx["id"], code_externe=f"{CODE}-MED", uf_id=med)
    for n, nom, prenom in ((1, "FHIRUN", "Léa"), (2, "FHIRDEUX", "Luc")):
        accepte(adt(APP, str(n), "A01", pid(f"{CODE}-P{n}", nom, prenom, "19700102", "F" if n == 1 else "M", f"{CODE}-{n}"), {2: "I", 3: f"{CODE}-MED^4^A", 19: f"V{n}"},
                    {1: f"M{n}", 2: "20261201090000", 4: "INSERT"}))
    zirabev, four = S["art"]["MED-GRP:bevacizumab_zirabev"]["id"], S["prix"]["MED-GRP:bevacizumab_zirabev:0"]["fournisseur_id"]
    lot = {"lot": f"{CODE}-L", "peremption": PEREMPTION}
    recevoir(S, "PIN:RES", zirabev, 9, four, 160, f"{CODE}-BL", **lot)
    s = sortir(S, "PIN:RES", "PIN:MED", zirabev, 3, lot=lot["lot"], sejour=f"{CODE}-1")
    ok("/bon", {"type": "retour_service", "uf_id": med, "sejour": f"{CODE}-1",
                "lignes": [{"article_id": zirabev, "quantite": 1, "magasin_destination_id": S["mag"]["PIN:RES"]["id"], **lot}]})
    autre = nouvel_article(S, CODE, "Glucose 5 % 100 mL", "poche")["id"]
    recevoir(S, "PIN:RES", autre, 9, S["four"]["grossiste"]["id"], 1, f"{CODE}-BL2", **lot)
    par_ipp = sortir(S, "PIN:RES", "PIN:MED", autre, 1, lot=lot["lot"], sejour=f"{CODE}-P2")["id"]
    # Un autre établissement, et une sortie qui n'est d'aucun patient reçu : jamais visibles.
    sortir(S, "PIN:RES", "PIN:MED", autre, 1, lot=lot["lot"], sejour=f"{CODE}-INCONNU")
    return {"cnx": cnx["id"], "ailleurs": ailleurs["id"], "sortie": s["id"], "par_ipp": par_ipp, "_liens": [lien("connexion", cnx)]}


def verifier(S, R):
    # Sans jeton ou avec un faux : refusé ; les capacités se lisent librement et n'ont pas de donnée.
    assert fhir("/Patient")[0] == 401 and fhir("/Patient", "faux")[0] == 401 and fhir("/", "faux")[0] == 401
    statut, d = fhir("/metadata")
    assert statut == 200 and d["fhirVersion"] == "4.0.1" and [r["type"] for r in d["rest"][0]["resource"]] == ["Patient", "Encounter", "MedicationDispense"]
    j = ok(f"/connexion/{R['cnx']}/jeton", {})["jeton"]

    def chercher(chemin, **plus):
        statut, b = fhir(chemin, j, **plus)
        assert statut == 200 and (b["resourceType"], b["type"]) == ("Bundle", "searchset"), b
        assert ("entry" in b) == (bool(b["total"]) and "_count=0" not in chemin), b
        return b, [e["resource"] for e in b.get("entry", [])]

    # Patient : par IPP et espace de noms ; par nom, dans un formulaire plutôt que dans l'adresse.
    _, [p] = chercher(f"/Patient?identifier={SYS}%7C{CODE}-P1")
    assert (p["name"][0]["family"], p["name"][0]["given"], p["gender"], p["birthDate"], p["active"]) == ("FHIRUN", ["Léa"], "female", "1970-01-02", True), p
    assert (p["identifier"][0]["system"], p["identifier"][0]["value"]) == (SYS, f"{CODE}-P1")
    assert chercher("/Patient/_search", formulaire="name=fhirun&birthdate=1970-01-02")[1] == [p]
    assert chercher(f"/Patient?identifier=urn:autre%7C{CODE}-P1")[1] == []

    # Séjour : présent, unité et lit, n° de dossier et de venue.
    _, [e] = chercher(f"/Encounter?patient=Patient/{p['id']}")
    assert (e["status"], e["class"]["code"], e["period"], e["subject"]["reference"]) == ("in-progress", "IMP", {"start": "2026-12-01T09:00:00+01:00"}, f"Patient/{p['id']}"), e
    assert [(i["type"]["coding"][0]["code"], i["value"]) for i in e["identifier"]] == [("AN", f"{CODE}-1"), ("VN", "V1")], e
    assert "chambre 4 lit A" in e["location"][0]["location"]["display"]
    assert fhir(f"/Encounter/{e['id']}", j) == (200, e)

    # Dispensation : codes officiels, lot, péremption, quantité ; ce qui a été rendu est dit.
    _, [m] = chercher(f"/MedicationDispense?context=Encounter/{e['id']}")
    med = m["contained"][0]
    codes = {c["system"]: c["code"] for c in med["code"]["coding"]}
    assert codes["urn:oid:1.2.250.1.213.2.61"] == "3400890000253" and codes["http://www.whocc.no/atc"] == "L01XC07", codes
    assert codes["urn:oid:1.2.250.1.213.2.3.2"].startswith("34009"), codes
    assert med["batch"] == {"lotNumber": f"{CODE}-L", "expirationDate": PEREMPTION}
    assert (m["id"], m["status"], m["quantity"], m["subject"]["reference"]) == (str(R["sortie"]), "completed", {"value": 3, "unit": "flacon"}, f"Patient/{p['id']}"), m
    assert m["note"][0]["text"].endswith(": 1 flacon"), m
    assert chercher(f"/MedicationDispense?patient={p['id']}&whenhandedover=ge2026-01-01")[1] == [m]
    assert chercher(f"/MedicationDispense?patient={p['id']}&whenhandedover=lt2026-01-01")[1] == []
    # Sortie notée à l'IPP : le patient, sans séjour.
    statut, i = fhir(f"/MedicationDispense/{R['par_ipp']}", j)
    assert statut == 200 and "context" not in i and i["subject"]["reference"] != f"Patient/{p['id']}", i

    # Pages : toutes les dispensations, une par une, sans doublon ; aucune d'un inconnu.
    b, vues = chercher("/MedicationDispense?_count=1")
    while suite := [x["url"] for x in b["link"] if x["relation"] == "next"]:
        b, r = chercher(suite[0].split("/fhir")[1])
        vues += r
    assert len(vues) == b["total"] == len({x["id"] for x in vues}) >= 2, (b["total"], vues)

    # Critère inconnu ou mal écrit : refusé, jamais ignoré. Lecture seule.
    for faux in ("/Patient?ipp=1", "/Patient?identifier=", "/Encounter?date=2026", "/MedicationDispense?whenhandedover=ge2026-13-45"):
        assert fhir(faux, j)[0] == 400, faux
    assert fhir("/Practitioner", j)[0] == 404 and fhir("/Patient/0", j)[0] == 404
    assert fhir("/Patient", j, formulaire="{}", methode="PUT")[0] == 405

    # Le jeton d'un autre établissement n'ouvre pas ces patients ; remplacé, retiré ou connexion inactive : plus rien.
    k = ok(f"/connexion/{R['ailleurs']}/jeton", {})["jeton"]
    assert fhir(f"/Patient/{p['id']}", k)[0] == 404 and fhir(f"/MedicationDispense/{m['id']}", k)[0] == 404 and fhir(f"/Encounter/{e['id']}", k)[0] == 404
    assert fhir("/MedicationDispense", k)[1]["total"] == 0
    j2 = ok(f"/connexion/{R['cnx']}/jeton", {})["jeton"]
    assert fhir("/Patient", j)[0] == 401 and fhir("/Patient", j2)[0] == 200
    try:
        modifier("connexion", R["cnx"], actif=False)
        assert fhir("/Patient", j2)[0] == 401
    finally:
        modifier("connexion", R["cnx"], actif=True)
    ok(f"/connexion/{R['cnx']}/jeton", methode="DELETE")
    assert fhir("/Patient", j2)[0] == 401
