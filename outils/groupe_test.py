"""Charge par l'API un groupe de cliniques de test complet. Établissements fictifs ; produits réels
tirés des référentiels officiels importés (outils/import_officiel.py) : présentations de la BDPM
(CIP, UCD, ATC, titulaire) et codes LPP des DMI chez leurs vrais fabricants. Prix et stocks d'essai.

Scénarios (--scenario=N) :
  1. Quatre établissements, chacun avec sa PUI : 2 MCO de 200 lits, 1 SMR de 60 lits, 1 HAD de 200 places.
     Médicaments et économat communs aux quatre ; DM communs aux MCO ; DM de soins courants communs
     au SMR et à la HAD ; DMI propres à chaque établissement.
  2. Une PUI centrale pour trois MCO de 200 lits, chaque MCO ayant ses propres magasins et emplacements ;
     tous les articles des MCO sont communs. À côté, trois petits SMR (40 lits) et une HAD, chacun avec
     sa PUI : ils ne partagent que les médicaments ; ni DMI au SMR ni à la HAD ; DM et économat propres
     à chacun.

Familles communes au groupe. Compteurs propres à chaque site (UF, services, magasins…) et à chaque
référentiel de DMI. Articles-sites créés par référencement en masse.

Usage : python -I outils/groupe_test.py [--scenario=2] [http://127.0.0.1:8090]
"""
import json
import random
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))  # python -I n'ajoute pas le dossier du script
import produits_reels  # noqa: E402
import seuils_test  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
SCENARIO = next((a.split("=", 1)[1] for a in sys.argv[1:] if a.startswith("--scenario=")), "1")
BASE = (ARGS[0] if ARGS else "http://127.0.0.1:8090").rstrip("/") + "/api"
hasard = random.Random(42)
compte = {}
produits_reels.BASE = BASE


def appeler(chemin, corps):
    req = urllib.request.Request(f"{BASE}{chemin}", data=json.dumps(corps).encode("utf-8"), method="POST",
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{chemin} {corps} : {e.read().decode('utf-8')}")


def essayer(entite, corps):
    """Comme creer, mais rend None si la base refuse (au lieu d'arrêter le chargement)."""
    req = urllib.request.Request(f"{BASE}/e/{entite}", data=json.dumps(corps).encode("utf-8"), method="POST",
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            compte[entite] = compte.get(entite, 0) + 1
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        print(f"  refusé : {entite} {corps} : {json.loads(e.read().decode('utf-8')).get('erreur')}")
        return None


def creer(entite, corps):
    req = urllib.request.Request(f"{BASE}/e/{entite}", data=json.dumps(corps).encode("utf-8"), method="POST",
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            compte[entite] = compte.get(entite, 0) + 1
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{entite} {corps} : {e.read().decode('utf-8')}")


# ------------------------------------------------------------------ Scénarios
# PUI : clé -> (libellé, cadre) ; le premier établissement desservi en est le siège.
# Référentiel : code -> (libellé, contenu, PUI gestionnaire ou None) ;
#   contenu : med, dm, dm_courant, dm_local, dmi, eco.
# Établissement : court, nom, ville, type (MCO, SMR, HAD), gabarit de services, PUI,
#   référentiels par nature (un code, ou une liste : commun puis local).

def _mco(court, nom, ville, pui, refs):
    return dict(court=court, nom=nom, ville=ville, type="MCO", gabarit="MCO", pui=pui, refs=refs)


SCENARIOS = {
    "1": dict(
        puis={"PIN": ("PUI Clinique des Pins", "propre"), "CHE": ("PUI Clinique des Chênes", "propre"),
              "OLI": ("PUI Centre SMR des Oliviers", "propre"), "GAR": ("PUI HAD de la Garrigue", "propre")},
        refs={"MED-GRP": ("Médicaments du groupe", "med", "PIN"), "DM-MCO": ("DM des MCO", "dm", "PIN"),
              "DM-SMRHAD": ("DM de soins courants SMR et HAD", "dm_courant", "OLI"),
              "ECO-GRP": ("Économat du groupe", "eco", None),
              "DMI-PIN": ("DMI Clinique des Pins", "dmi", "PIN"), "DMI-CHE": ("DMI Clinique des Chênes", "dmi", "CHE"),
              "DMI-OLI": ("DMI Centre SMR des Oliviers", "dmi", "OLI"), "DMI-GAR": ("DMI HAD de la Garrigue", "dmi", "GAR")},
        etabs=[
            _mco("PIN", "Clinique des Pins", "Ville-Test-Nord", "PIN",
                 {"medicament": "MED-GRP", "dm": "DM-MCO", "dmi": "DMI-PIN", "economat": "ECO-GRP"}),
            _mco("CHE", "Clinique des Chênes", "Ville-Test-Sud", "CHE",
                 {"medicament": "MED-GRP", "dm": "DM-MCO", "dmi": "DMI-CHE", "economat": "ECO-GRP"}),
            dict(court="OLI", nom="Centre SMR des Oliviers", ville="Ville-Test-Est", type="SMR", gabarit="SMR", pui="OLI",
                 refs={"medicament": "MED-GRP", "dm": "DM-SMRHAD", "dmi": "DMI-OLI", "economat": "ECO-GRP"}),
            dict(court="GAR", nom="HAD de la Garrigue", ville="Ville-Test-Ouest", type="HAD", gabarit="HAD", pui="GAR",
                 refs={"medicament": "MED-GRP", "dm": "DM-SMRHAD", "dmi": "DMI-GAR", "economat": "ECO-GRP"}),
        ]),
    "2": dict(
        puis={"CENTRALE": ("PUI centrale des MCO", "convention"), "LAV": ("PUI SMR des Lavandes", "propre"),
              "CYP": ("PUI SMR des Cyprès", "propre"), "AMA": ("PUI SMR des Amandiers", "propre"),
              "LIT": ("PUI HAD du Littoral", "propre")},
        refs={"MED-MCO": ("Médicaments des MCO", "med", "CENTRALE"), "DM-MCO": ("DM des MCO", "dm", "CENTRALE"),
              "DM-SUD": ("DM propres à la Clinique du Sud", "dm_local", "CENTRALE"),
              "DMI-MCO": ("DMI des MCO", "dmi", "CENTRALE"), "ECO-MCO": ("Économat des MCO", "eco", None),
              "MED-SMRHAD": ("Médicaments des SMR et de la HAD", "med", "LAV"),
              "DM-LAV": ("DM SMR des Lavandes", "dm_courant", "LAV"), "DM-CYP": ("DM SMR des Cyprès", "dm_courant", "CYP"),
              "DM-AMA": ("DM SMR des Amandiers", "dm_courant", "AMA"), "DM-LIT": ("DM HAD du Littoral", "dm_courant", "LIT"),
              "ECO-LAV": ("Économat SMR des Lavandes", "eco", None), "ECO-CYP": ("Économat SMR des Cyprès", "eco", None),
              "ECO-AMA": ("Économat SMR des Amandiers", "eco", None), "ECO-LIT": ("Économat HAD du Littoral", "eco", None)},
        etabs=[
            _mco("NOR", "Clinique du Nord", "Ville-Test-Nord", "CENTRALE",
                 {"medicament": "MED-MCO", "dm": "DM-MCO", "dmi": "DMI-MCO", "economat": "ECO-MCO"}),
            _mco("CEN", "Clinique du Centre", "Ville-Test-Centre", "CENTRALE",
                 {"medicament": "MED-MCO", "dm": "DM-MCO", "dmi": "DMI-MCO", "economat": "ECO-MCO"}),
            _mco("SUD", "Clinique du Sud", "Ville-Test-Sud", "CENTRALE",
                 {"medicament": "MED-MCO", "dm": ["DM-MCO", "DM-SUD"], "dmi": "DMI-MCO", "economat": "ECO-MCO"}),
        ] + [
            dict(court=c, nom=f"SMR des {n}", ville=v, type="SMR", gabarit="SMR_PETIT", pui=c,
                 refs={"medicament": "MED-SMRHAD", "dm": f"DM-{c}", "economat": f"ECO-{c}"})
            for c, n, v in [("LAV", "Lavandes", "Ville-Test-Est"), ("CYP", "Cyprès", "Ville-Test-Ouest"),
                            ("AMA", "Amandiers", "Ville-Test-Plaine")]
        ] + [
            dict(court="LIT", nom="HAD du Littoral", ville="Ville-Test-Côte", type="HAD", gabarit="HAD", pui="LIT",
                 refs={"medicament": "MED-SMRHAD", "dm": "DM-LIT", "economat": "ECO-LIT"}),
        ]),
}

# DM propres à un site, en plus du référentiel commun (ex. : activité particulière).
DM_LOCAUX = [
    ("Kit de péridurale obstétricale", "PERF", True, "kit"),
    ("Sonde de monitorage fœtal", "SONDES", True, "unité"),
    ("Clamp de cordon ombilical", "SUTURE", True, "unité"),
    ("Ventouse obstétricale à usage unique", "BLOC", True, "unité"),
    ("Tire-lait, téterelle stérile", "PROT", True, "unité"),
    ("Bracelet d'identification nouveau-né", "PROT", False, "unité"),
]

# Services : (libellé, type, pôle, lits ou places, [UF (libellé, activité)])
SERVICES_MCO = [
    ("Chirurgie orthopédique", "soins", "CHIR", 40, [("Hospitalisation complète orthopédie", "MCO"), ("Consultations orthopédie", "MCO")]),
    ("Chirurgie viscérale et digestive", "soins", "CHIR", 30, [("Hospitalisation complète viscéral", "MCO"), ("Consultations viscéral", "MCO")]),
    ("Urologie", "soins", "CHIR", 20, [("Hospitalisation complète urologie", "MCO")]),
    ("Chirurgie ambulatoire", "soins", "CHIR", 30, [("Unité de chirurgie ambulatoire", "MCO")]),
    ("Médecine polyvalente", "soins", "MED", 35, [("Hospitalisation complète médecine", "MCO"), ("Hôpital de jour médecine", "MCO")]),
    ("Cardiologie", "soins", "MED", 25, [("Hospitalisation complète cardiologie", "MCO"), ("Cardiologie interventionnelle", "MCO")]),
    ("Gastro-entérologie", "soins", "MED", 12, [("Hospitalisation gastro-entérologie", "MCO"), ("Endoscopies", "MCO")]),
    ("Unité de surveillance continue", "soins", "MED", 8, [("Surveillance continue", "MCO")]),
    ("Urgences", "soins", "MED", 0, [("Accueil des urgences", "MCO")]),
    ("Bloc opératoire", "medico_technique", "MT", 0, [("Salles d'opération", "MCO"), ("Salle de surveillance post-interventionnelle", "MCO")]),
    ("Imagerie", "medico_technique", "MT", 0, [("Radiologie et scanner", "MCO")]),
    ("Pharmacie", "logistique", None, 0, [("Pharmacie à usage intérieur", "autre")]),
    ("Stérilisation", "logistique", None, 0, [("Stérilisation centrale", "autre")]),
    ("Hôtellerie et logistique", "logistique", None, 0, [("Économat et magasin", "autre")]),
    ("Direction", "administratif", None, 0, [("Administration", "autre")]),
]
SERVICES_SMR = [
    ("SMR polyvalent", "soins", None, 30, [("Hospitalisation complète SMR polyvalent", "SMR"), ("Hôpital de jour SMR polyvalent", "SMR")]),
    ("SMR locomoteur", "soins", None, 30, [("Hospitalisation complète SMR locomoteur", "SMR"), ("Hôpital de jour SMR locomoteur", "SMR")]),
    ("Plateau de rééducation", "medico_technique", None, 0, [("Kinésithérapie et balnéothérapie", "SMR")]),
    ("Pharmacie", "logistique", None, 0, [("Pharmacie à usage intérieur", "autre")]),
    ("Hôtellerie et logistique", "logistique", None, 0, [("Économat et magasin", "autre")]),
    ("Direction", "administratif", None, 0, [("Administration", "autre")]),
]
SERVICES_HAD = [
    ("Antenne Nord", "soins", None, 70, [("HAD secteur Nord", "HAD")]),
    ("Antenne Sud", "soins", None, 70, [("HAD secteur Sud", "HAD")]),
    ("Antenne Ouest", "soins", None, 60, [("HAD secteur Ouest", "HAD")]),
    ("Coordination des soins", "soins", None, 0, [("Coordination et admissions", "HAD")]),
    ("Pharmacie", "logistique", None, 0, [("Pharmacie à usage intérieur", "autre")]),
    ("Hôtellerie et logistique", "logistique", None, 0, [("Économat et magasin", "autre")]),
    ("Direction", "administratif", None, 0, [("Administration", "autre")]),
]
SERVICES_SMR_PETIT = [
    ("SMR polyvalent", "soins", None, 40, [("Hospitalisation complète SMR polyvalent", "SMR"), ("Hôpital de jour SMR", "SMR")]),
    ("Pharmacie", "logistique", None, 0, [("Pharmacie à usage intérieur", "autre")]),
    ("Hôtellerie et logistique", "logistique", None, 0, [("Économat et magasin", "autre")]),
    ("Direction", "administratif", None, 0, [("Administration", "autre")]),
]
SERVICES = {"MCO": SERVICES_MCO, "SMR": SERVICES_SMR, "SMR_PETIT": SERVICES_SMR_PETIT, "HAD": SERVICES_HAD}
POLES = {"CHIR": "Pôle chirurgie", "MED": "Pôle médecine", "MT": "Pôle médico-technique"}

# ------------------------------------------------------------------ Articles

# Médicaments : (DCI, [(dosage, forme, voie, unité)], famille, classement, à risque, options)
MEDICAMENTS = [
    ("Paracétamol", [("1 g", "Comprimé", "Orale", "comprimé"), ("500 mg", "Gélule", "Orale", "gélule"), ("1 g/100 mL", "Solution pour perfusion", "IV", "flacon")], "ANTALG", "aucune", False, {}),
    ("Néfopam", [("20 mg/2 mL", "Solution injectable", "IV", "ampoule")], "ANTALG", "liste_I", False, {}),
    ("Tramadol", [("50 mg", "Gélule", "Orale", "gélule"), ("100 mg/2 mL", "Solution injectable", "IV", "ampoule")], "ANTALG", "liste_I", False, {}),
    ("Kétoprofène", [("100 mg", "Poudre pour solution injectable", "IV", "flacon")], "ANTALG", "liste_II", False, {}),
    ("Morphine", [("10 mg/1 mL", "Solution injectable", "IV/SC", "ampoule"), ("10 mg", "Gélule LP", "Orale", "gélule"), ("1 mg/mL", "Solution injectable", "IV", "ampoule")], "ANTALG", "stupefiant", True, {}),
    ("Oxycodone", [("10 mg", "Comprimé LP", "Orale", "comprimé"), ("5 mg", "Gélule", "Orale", "gélule"), ("10 mg/mL", "Solution injectable", "IV", "ampoule")], "ANTALG", "stupefiant", True, {}),
    ("Fentanyl", [("100 µg/2 mL", "Solution injectable", "IV", "ampoule"), ("25 µg/h", "Dispositif transdermique", "Cutanée", "patch")], "ANESTH", "stupefiant", True, {}),
    ("Sufentanil", [("50 µg/10 mL", "Solution injectable", "IV", "ampoule")], "ANESTH", "stupefiant", True, {}),
    ("Rémifentanil", [("1 mg", "Poudre pour solution injectable", "IV", "flacon")], "ANESTH", "stupefiant", True, {}),
    ("Kétamine", [("50 mg/5 mL", "Solution injectable", "IV", "ampoule")], "ANESTH", "assimile_stupefiant", True, {}),
    ("Propofol", [("10 mg/mL 20 mL", "Émulsion injectable", "IV", "ampoule"), ("10 mg/mL 50 mL", "Émulsion injectable", "IV", "flacon")], "ANESTH", "liste_I", True, {}),
    ("Midazolam", [("5 mg/5 mL", "Solution injectable", "IV", "ampoule")], "ANESTH", "assimile_stupefiant", True, {}),
    ("Rocuronium", [("50 mg/5 mL", "Solution injectable", "IV", "flacon")], "ANESTH", "liste_I", True, {"conservation": "refrigere"}),
    ("Suxaméthonium", [("100 mg/2 mL", "Solution injectable", "IV", "ampoule")], "ANESTH", "liste_I", True, {"conservation": "refrigere"}),
    ("Lidocaïne", [("1 % 20 mL", "Solution injectable", "Locale", "flacon"), ("2 % 20 mL", "Solution injectable", "Locale", "flacon")], "ANESTH", "liste_II", False, {}),
    ("Ropivacaïne", [("2 mg/mL 100 mL", "Solution pour perfusion", "Périnerveuse", "poche"), ("7,5 mg/mL 20 mL", "Solution injectable", "Périnerveuse", "ampoule")], "ANESTH", "liste_II", False, {}),
    ("Éphédrine", [("30 mg/10 mL", "Solution injectable en seringue", "IV", "seringue")], "ANESTH", "liste_I", False, {}),
    ("Noradrénaline", [("8 mg/4 mL", "Solution à diluer", "IV", "ampoule")], "CARDIO", "liste_I", True, {"_marques": ["NORADRENALINE", "NOREPINEPHRINE"]}),
    ("Adrénaline", [("1 mg/1 mL", "Solution injectable", "IV", "ampoule")], "CARDIO", "liste_I", True, {"_marques": ["ADRENALINE", "EPINEPHRINE"]}),
    ("Amiodarone", [("200 mg", "Comprimé", "Orale", "comprimé"), ("150 mg/3 mL", "Solution injectable", "IV", "ampoule")], "CARDIO", "liste_I", False, {}),
    ("Bisoprolol", [("2,5 mg", "Comprimé", "Orale", "comprimé"), ("5 mg", "Comprimé", "Orale", "comprimé")], "CARDIO", "liste_I", False, {}),
    ("Furosémide", [("40 mg", "Comprimé", "Orale", "comprimé"), ("20 mg/2 mL", "Solution injectable", "IV", "ampoule")], "CARDIO", "liste_I", False, {}),
    ("Ramipril", [("5 mg", "Gélule", "Orale", "gélule")], "CARDIO", "liste_I", False, {}),
    ("Nicardipine", [("10 mg/10 mL", "Solution injectable", "IV", "ampoule")], "CARDIO", "liste_I", False, {}),
    ("Héparine sodique", [("25 000 UI/5 mL", "Solution injectable", "IV", "flacon")], "ANTICOAG", "liste_I", True, {"_marques": ["HEPARINE SODIQUE"]}),
    ("Énoxaparine", [("4 000 UI/0,4 mL", "Solution injectable en seringue", "SC", "seringue"), ("6 000 UI/0,6 mL", "Solution injectable en seringue", "SC", "seringue")], "ANTICOAG", "liste_I", True, {"_marques": ["ENOXAPARINE", "LOVENOX", "INHIXA"]}),
    ("Apixaban", [("2,5 mg", "Comprimé", "Orale", "comprimé"), ("5 mg", "Comprimé", "Orale", "comprimé")], "ANTICOAG", "liste_I", True, {}),
    ("Warfarine", [("5 mg", "Comprimé", "Orale", "comprimé")], "ANTICOAG", "liste_I", True, {}),
    ("Acide tranexamique", [("1 g/10 mL", "Solution injectable", "IV", "ampoule")], "ANTICOAG", "liste_I", False, {}),
    ("Amoxicilline", [("1 g", "Comprimé", "Orale", "comprimé"), ("1 g", "Poudre pour solution injectable", "IV", "flacon")], "ANTIINF", "liste_I", False, {}),
    ("Amoxicilline/acide clavulanique", [("1 g/125 mg", "Comprimé", "Orale", "comprimé"), ("1 g/200 mg", "Poudre pour solution injectable", "IV", "flacon")], "ANTIINF", "liste_I", False, {"_atc": "amoxicilline et inhibiteur d'enzyme"}),
    ("Céfazoline", [("2 g", "Poudre pour solution injectable", "IV", "flacon")], "ANTIINF", "liste_I", False, {}),
    ("Ceftriaxone", [("1 g", "Poudre pour solution injectable", "IV", "flacon")], "ANTIINF", "liste_I", False, {}),
    ("Gentamicine", [("80 mg/2 mL", "Solution injectable", "IV", "ampoule")], "ANTIINF", "liste_I", True, {}),
    ("Vancomycine", [("1 g", "Poudre pour solution injectable", "IV", "flacon")], "ANTIINF", "liste_I", False, {}),
    ("Métronidazole", [("500 mg/100 mL", "Solution pour perfusion", "IV", "poche")], "ANTIINF", "liste_I", False, {}),
    ("Ciprofloxacine", [("500 mg", "Comprimé", "Orale", "comprimé")], "ANTIINF", "liste_I", False, {}),
    ("Fluconazole", [("200 mg", "Gélule", "Orale", "gélule")], "ANTIINF", "liste_I", False, {}),
    ("Insuline asparte", [("100 UI/mL", "Solution injectable en stylo", "SC", "stylo")], "ENDOC", "liste_II", True, {"conservation": "refrigere", "_marques": ["NOVORAPID", "FIASP", "TRUVELOG", "INSULINE ASPARTE"]}),
    ("Insuline glargine", [("100 UI/mL", "Solution injectable en stylo", "SC", "stylo")], "ENDOC", "liste_II", True, {"conservation": "refrigere", "_marques": ["LANTUS", "ABASAGLAR", "TOUJEO", "SEMGLEE"]}),
    ("Insuline humaine", [("100 UI/mL", "Solution injectable", "IV/SC", "flacon")], "ENDOC", "liste_II", True, {"conservation": "refrigere", "_marques": ["ACTRAPID", "UMULINE", "INSUMAN"]}),
    ("Metformine", [("1000 mg", "Comprimé", "Orale", "comprimé")], "ENDOC", "liste_I", False, {}),
    ("Lévothyroxine", [("75 µg", "Comprimé", "Orale", "comprimé")], "ENDOC", "liste_I", False, {"_marques": ["LEVOTHYROX", "LEVOTHYROXINE", "L-THYROXINE"]}),
    ("Dexaméthasone", [("4 mg/1 mL", "Solution injectable", "IV", "ampoule")], "CORTICO", "liste_I", False, {}),
    ("Méthylprednisolone", [("40 mg", "Poudre pour solution injectable", "IV", "flacon")], "CORTICO", "liste_I", False, {}),
    ("Prednisolone", [("20 mg", "Comprimé orodispersible", "Orale", "comprimé")], "CORTICO", "liste_I", False, {}),
    ("Oméprazole", [("20 mg", "Gélule", "Orale", "gélule")], "GASTRO", "aucune", False, {}),
    ("Ésoméprazole", [("40 mg", "Poudre pour solution injectable", "IV", "flacon")], "GASTRO", "liste_II", False, {}),
    ("Ondansétron", [("4 mg/2 mL", "Solution injectable", "IV", "ampoule")], "GASTRO", "liste_I", False, {}),
    ("Métoclopramide", [("10 mg/2 mL", "Solution injectable", "IV", "ampoule")], "GASTRO", "liste_II", False, {}),
    ("Macrogol", [("10 g", "Poudre pour solution buvable", "Orale", "sachet")], "GASTRO", "aucune", False, {"_marques": ["MACROGOL", "FORLAX", "MOVICOL", "TRANSIPEG"]}),
    ("Lactulose", [("10 g/15 mL", "Solution buvable", "Orale", "sachet")], "GASTRO", "aucune", False, {"_marques": ["LACTULOSE", "DUPHALAC"]}),
    ("Chlorure de potassium", [("10 % 10 mL", "Solution à diluer", "IV", "ampoule"), ("600 mg", "Gélule LP", "Orale", "gélule")], "SOLUTES", "aucune", True, {}),
    ("Chlorure de sodium", [("0,9 % 100 mL", "Solution pour perfusion", "IV", "poche"), ("0,9 % 500 mL", "Solution pour perfusion", "IV", "poche"), ("0,9 % 1000 mL", "Solution pour perfusion", "IV", "poche"), ("20 % 10 mL", "Solution à diluer", "IV", "ampoule")], "SOLUTES", "aucune", False, {}),
    ("Glucose", [("5 % 500 mL", "Solution pour perfusion", "IV", "poche"), ("30 % 10 mL", "Solution injectable", "IV", "ampoule")], "SOLUTES", "aucune", False, {}),
    ("Ringer lactate", [("500 mL", "Solution pour perfusion", "IV", "poche")], "SOLUTES", "aucune", False, {"_marques": ["RINGER LACTATE"]}),
    ("Sulfate de magnésium", [("15 % 10 mL", "Solution injectable", "IV", "ampoule")], "SOLUTES", "aucune", True, {}),
    ("Albumine humaine", [("20 % 100 mL", "Solution pour perfusion", "IV", "flacon"), ("4 % 500 mL", "Solution pour perfusion", "IV", "flacon")], "MDS", "aucune", False, {"derive_sang": True, "_marques": ["ALBUNORM", "VIALEBEX", "ALBUREX", "ALBUTEIN", "FLEXBUMIN"]}),
    ("Immunoglobulines humaines", [("10 g/100 mL", "Solution pour perfusion", "IV", "flacon")], "MDS", "aucune", False, {"derive_sang": True, "conservation": "refrigere", "prescription_restreinte": "reserve_hospitaliere", "_marques": ["PRIVIGEN", "OCTAGAM", "GAMMAGARD", "CLAIRYG", "TEGELINE", "PANZYGA", "IQYMUNE"], "_atc": "immunoglobulines humaines normales, pour administration intravasculaire"}),
    ("Fibrinogène humain", [("1,5 g", "Poudre pour solution injectable", "IV", "flacon")], "MDS", "aucune", False, {"derive_sang": True, "prescription_restreinte": "reserve_hospitaliere", "_marques": ["CLOTTAFACT", "FIBRYGA", "RIASTAP"]}),
    ("Complexe prothrombinique humain", [("500 UI", "Poudre pour solution injectable", "IV", "flacon")], "MDS", "aucune", False, {"derive_sang": True, "prescription_restreinte": "reserve_hospitaliere", "_marques": ["OCTAPLEX", "KANOKAD", "CONFIDEX"]}),
    ("Haloperidol", [("5 mg/1 mL", "Solution injectable", "IM", "ampoule")], "NEURO", "liste_I", False, {}),
    ("Oxazépam", [("10 mg", "Comprimé", "Orale", "comprimé")], "NEURO", "liste_I", False, {}),
    ("Zopiclone", [("7,5 mg", "Comprimé", "Orale", "comprimé")], "NEURO", "liste_I", False, {}),
    ("Lévétiracétam", [("500 mg", "Comprimé", "Orale", "comprimé")], "NEURO", "liste_I", False, {}),
    ("Salbutamol", [("5 mg/2,5 mL", "Solution pour inhalation", "Inhalée", "récipient unidose")], "RESPI", "liste_II", False, {"_marques": ["SALBUTAMOL", "VENTOLINE"]}),
    ("Ipratropium", [("0,5 mg/2 mL", "Solution pour inhalation", "Inhalée", "récipient unidose")], "RESPI", "liste_II", False, {"_marques": ["IPRATROPIUM", "ATROVENT"]}),
    ("Méthotrexate", [("25 mg/1 mL", "Solution injectable", "SC", "seringue")], "CYTO", "liste_I", True, {"cytotoxique": True}),
    ("Bléomycine", [("15 000 UI", "Poudre pour solution injectable", "IV", "flacon")], "CYTO", "liste_I", True, {"cytotoxique": True, "conservation": "refrigere", "prescription_restreinte": "reserve_hospitaliere"}),
]

FAMILLES = {
    "medicament": [("ANTALG", "Antalgiques"), ("ANESTH", "Anesthésie et réanimation"), ("CARDIO", "Cardiovasculaire"),
                   ("ANTICOAG", "Anticoagulants et hémostase"), ("ANTIINF", "Anti-infectieux"), ("ENDOC", "Diabète et endocrinologie"),
                   ("CORTICO", "Corticoïdes"), ("GASTRO", "Gastro-entérologie"), ("SOLUTES", "Solutés et électrolytes"),
                   ("MDS", "Médicaments dérivés du sang"), ("NEURO", "Neurologie et psychiatrie"), ("RESPI", "Respiratoire"),
                   ("CYTO", "Cytotoxiques")],
    "dm": [("INJ", "Injection et prélèvement"), ("PERF", "Perfusion et abord vasculaire"), ("PANS", "Pansements et compresses"),
           ("SONDES", "Sondes et drainage"), ("PROT", "Gants et protection"), ("SUTURE", "Suture et instruments à usage unique"),
           ("BLOC", "Consommables de bloc")],
    "dmi": [("HANCHE", "Prothèses de hanche"), ("GENOU", "Prothèses de genou"), ("OSTEO", "Ostéosynthèse"),
            ("CARDIO", "Stimulation cardiaque"), ("VASC", "Endoprothèses vasculaires"), ("LIGAM", "Ligaments et tendons")],
    "economat": [("SOLS", "Entretien des sols"), ("SURF", "Nettoyage et désinfection des surfaces"), ("DECHETS", "Sacs et déchets"),
                 ("PAPIER", "Papier et essuyage"), ("MAINS", "Hygiène des mains"), ("DROG", "Droguerie et petit matériel")],
}


def dm_liste():
    l = []
    for v in ["1 mL", "2 mL", "5 mL", "10 mL", "20 mL", "50 mL"]:
        l.append((f"Seringue {v} luer lock", "INJ", True, "seringue"))
    for g in ["18G", "21G", "23G", "25G"]:
        l.append((f"Aiguille hypodermique {g}", "INJ", True, "aiguille"))
    for g in ["14G", "16G", "18G", "20G", "22G", "24G"]:
        l.append((f"Cathéter court {g}", "PERF", True, "cathéter"))
    for x in ["Tubulure de perfusion par gravité", "Tubulure pour pompe volumétrique", "Prolongateur 25 cm", "Prolongateur 150 cm",
              "Robinet 3 voies", "Rampe 3 robinets", "Bouchon obturateur", "Valve bidirectionnelle", "Aiguille de Huber 20G",
              "Perfuseur de précision", "Filtre de perfusion 0,2 µm", "Garrot à usage unique"]:
        l.append((x, "PERF", True, "unité"))
    for t in ["5 x 5 cm", "7,5 x 7,5 cm", "10 x 10 cm"]:
        l.append((f"Compresse stérile non tissée {t}", "PANS", True, "sachet"))
        l.append((f"Compresse non stérile {t}", "PANS", False, "compresse"))
    for x in ["Pansement adhésif stérile 9 x 10 cm", "Pansement adhésif stérile 9 x 15 cm", "Pansement film transparent 6 x 7 cm",
              "Pansement film transparent 10 x 12 cm", "Pansement hydrocolloïde 10 x 10 cm", "Pansement hydrocellulaire 10 x 10 cm",
              "Pansement alginate 10 x 10 cm", "Bande de crêpe 10 cm", "Sparadrap microporeux 2,5 cm", "Bande cohésive 7 cm"]:
        l.append((x, "PANS", True, "unité"))
    for ch in ["CH12", "CH14", "CH16", "CH18", "CH20"]:
        l.append((f"Sonde urinaire Foley 2 voies {ch}", "SONDES", True, "sonde"))
    for ch in ["CH10", "CH12", "CH14", "CH16"]:
        l.append((f"Sonde d'aspiration {ch}", "SONDES", True, "sonde"))
    for x in ["Poche à urine 2 L", "Poche de recueil vidangeable", "Drain de Redon CH10", "Drain de Redon CH14",
              "Flacon de drainage aspiratif", "Sonde nasogastrique CH14", "Sonde nasogastrique CH16"]:
        l.append((x, "SONDES", True, "unité"))
    for t in ["S", "M", "L", "XL"]:
        l.append((f"Gant d'examen nitrile taille {t}", "PROT", False, "boîte"))
    for t in ["6", "6,5", "7", "7,5", "8", "8,5"]:
        l.append((f"Gant chirurgical stérile taille {t}", "PROT", True, "paire"))
    for x in ["Masque chirurgical type IIR", "Masque FFP2", "Charlotte", "Surblouse de protection", "Tablier plastique",
              "Lunettes de protection"]:
        l.append((x, "PROT", False, "unité"))
    for f in ["3/0", "4/0", "5/0"]:
        l.append((f"Fil résorbable tressé {f}", "SUTURE", True, "sachet"))
        l.append((f"Fil non résorbable monofilament {f}", "SUTURE", True, "sachet"))
    for n in ["11", "15", "20", "23"]:
        l.append((f"Lame de bistouri n° {n}", "SUTURE", True, "lame"))
    for x in ["Agrafeuse cutanée", "Ôte-agrafes", "Set à pansement", "Set de sondage urinaire", "Set de suture"]:
        l.append((x, "SUTURE", True, "unité"))
    for x in ["Champ opératoire adhésif 75 x 90 cm", "Champ de table 150 x 190 cm", "Casaque chirurgicale stérile L",
              "Casaque chirurgicale stérile XL", "Électrode de bistouri électrique", "Plaque neutre de bistouri",
              "Canule d'aspiration Yankauer", "Tuyau d'aspiration 3 m", "Kit de drapage hanche", "Kit de drapage genou",
              "Électrode ECG adulte", "Couvre-sonde de thermomètre", "Circuit de ventilation adulte", "Filtre antibactérien de ventilation",
              "Sonde d'intubation 7", "Sonde d'intubation 7,5", "Masque laryngé taille 4"]:
        l.append((x, "BLOC", True, "unité"))
    return l[:100]


# DMI : mots cherchés dans la LPP et nombre de codes (chez autant de fabricants) par famille.
DMI_LPP = {
    "HANCHE": [("hanche tige cimentee", 3), ("hanche cotyle", 3), ("hanche tete ceramique", 3), ("hanche insert", 2)],
    "GENOU": [("genou implant femoral", 3), ("genou embase", 3), ("genou insert tibial", 2)],
    "OSTEO": [("osteosynthese vis", 3), ("osteosynthese plaque", 3)],
    "CARDIO": [("stimulateur cardiaque double chambre", 2), ("sondes stimulation", 2)],
    "VASC": [("endoprothese aortique", 2)],
    "LIGAM": [("ligament artificiel", 2), ("implant tendineux", 1)],
}


def economat_liste():
    l = []
    for x in ["Détergent sols 5 L", "Détergent-désinfectant sols 5 L", "Décapant sols 5 L", "Cire métallisée 5 L",
              "Frange de lavage microfibre", "Frange de lavage coton", "Balai trapèze", "Seau double 25 L",
              "Chariot de ménage", "Gaze imprégnée de balayage", "Raclette sol 55 cm", "Monobrosse disque rouge",
              "Monobrosse disque blanc", "Pastille détergente lave-vaisselle", "Liquide de rinçage 5 L", "Sel régénérant 25 kg"]:
        l.append((x, "SOLS"))
    for x in ["Lingettes désinfectantes surfaces", "Spray détergent-désinfectant 750 mL", "Détartrant sanitaires 1 L",
              "Gel WC 750 mL", "Nettoyant vitres 750 mL", "Chiffon microfibre bleu", "Chiffon microfibre rouge",
              "Chiffon microfibre jaune", "Chiffon microfibre vert", "Éponge double face", "Désinfectant de contact 5 L",
              "Détergent vaisselle main 5 L", "Dégraissant cuisine 5 L", "Lingettes sans alcool dispositifs"]:
        l.append((x, "SURF"))
    for v in ["30 L", "50 L", "100 L", "130 L"]:
        for c in ["noir", "jaune DASRI", "transparent"]:
            l.append((f"Sac poubelle {v} {c}", "DECHETS"))
    for x in ["Collecteur à aiguilles 1,5 L", "Collecteur à aiguilles 3 L", "Fût DASRI 50 L", "Carton DASRI 50 L",
              "Sac à linge sale hydrosoluble", "Sac à linge sale blanc", "Bac de tri papier", "Caisse palette déchets"]:
        l.append((x, "DECHETS"))
    for x in ["Essuie-mains enchevêtré", "Essuie-mains en rouleau", "Papier toilette rouleau", "Papier toilette maxi jumbo",
              "Draps d'examen 50 x 35 cm", "Mouchoirs boîte", "Bobine d'essuyage dévidage central", "Serviettes de table papier",
              "Nappes papier", "Gobelets carton 20 cL"]:
        l.append((x, "PAPIER"))
    for x in ["Solution hydroalcoolique 500 mL", "Solution hydroalcoolique 1 L", "Gel hydroalcoolique 100 mL",
              "Savon doux 500 mL", "Savon doux 5 L", "Savon antiseptique 500 mL", "Crème protectrice mains 100 mL",
              "Distributeur de solution hydroalcoolique", "Distributeur de savon", "Distributeur d'essuie-mains"]:
        l.append((x, "MAINS"))
    for x in ["Ampoules LED E27", "Ampoules LED GU10", "Piles AA", "Piles AAA", "Piles 9 V", "Ruban adhésif d'emballage",
              "Film étirable", "Gants de ménage taille M", "Gants de ménage taille L", "Sacs congélation", "Papier aluminium",
              "Film alimentaire", "Allume-feu", "Insecticide", "Désodorisant", "Absorbant universel", "Clés de vestiaire",
              "Cadenas", "Étiquettes adhésives", "Marqueur permanent", "Lampe torche", "Rallonge électrique",
              "Multiprise", "Escabeau 3 marches"]:
        l.append((x, "DROG"))
    return l[:100]


# ------------------------------------------------------------------ Chargement

def modifier(entite, ident, corps):
    req = urllib.request.Request(f"{BASE}/e/{entite}/{ident}", data=json.dumps(corps).encode("utf-8"), method="PUT",
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{entite}/{ident} {corps} : {e.read().decode('utf-8')}")


def catalogue_med():
    """Présentations réelles (BDPM) des DCI de la liste, une seule fois pour tout le groupe ; une DCI
    introuvable dans les référentiels importés est écartée (rien d'inventé). Un médicament sur deux reçoit
    une deuxième référence : une présentation équivalente d'un autre laboratoire (hors médicaments en sus,
    qui n'ont qu'une UCD par article)."""
    deja, labos, out, manquants = set(), set(), [], []
    n = 0
    for dci, variantes, famille, liste, risque, options in MEDICAMENTS:
        opts = dict(options)
        marques, libelle_atc = opts.pop("_marques", None), opts.pop("_atc", None)
        for dosage, forme, voie, unite in variantes:
            p = produits_reels.medicament(dci, dosage, forme, marques, labos, deja, libelle_atc)
            if not p:
                manquants.append(f"{dci} {dosage} {forme.lower()}")
                continue
            if p["laboratoire_titulaire"]:
                labos.add(p["laboratoire_titulaire"].upper())
            n += 1
            if n % 2 == 0 and not (p.get("ucd7") and ucd_en_sus(p["ucd7"])):
                eq = produits_reels.equivalent(p["cip13"], unite, [p["laboratoire_titulaire"] or ""])
                if eq:
                    p["equivalent"] = eq
                    labos.add(eq["titulaire"].upper())
            out.append((dci, forme, voie, unite, famille, liste, risque, opts, p))
    if manquants:
        print(f"  {len(manquants)} présentations sans équivalent dans la BDPM importée : {', '.join(manquants)}")
    return out


def article_med(ref, fam, catalogue):
    """Médicaments d'un référentiel : un article par DCI, dosage et forme (« Paracétamol 500 mg gélule »), avec
    pour références les présentations réelles du catalogue."""
    out = []
    for dci, forme, voie, unite, famille, liste, risque, options, p in catalogue:
        if True:
            corps = {"referentiel_id": ref["id"], "nature": "medicament", "famille_id": fam["medicament"][famille]["id"],
                     "designation": f"{dci} {p['dosage']} {forme.lower()}", "dosage": p["dosage"], "code_atc": p["code_atc"],
                     "dci": dci, "forme": forme,
                     "voie_administration": voie, "unite_stock": unite, "liste": liste,
                     "a_risque": risque, "lot_entree": "obligatoire", "peremption_entree": "obligatoire",
                     "lot_sortie": "obligatoire" if liste in ("stupefiant", "assimile_stupefiant") else "facultatif",
                     "peremption_sortie": "facultatif", "conservation": "ambiante"}
            corps.update(options)
            if corps.get("derive_sang"):
                corps["lot_sortie"] = "obligatoire"
            a = creer("article", {k: v for k, v in corps.items() if v is not None})
            a["_refs"] = [creer("reference", {"article_id": a["id"], "designation": p["designation"],
                                              **{k: p[k] for k in ("cip13", "cip7", "ucd7", "ucd13") if p.get(k)},
                                              "laboratoire": p["laboratoire_titulaire"]})]
            if p.get("equivalent"):
                r2 = essayer("reference", {"article_id": a["id"], "cip13": p["equivalent"]["cip13"]})
                if r2:
                    a["_refs"].append(r2)
            out.append(a)
    return out


def article_dm(ref, fam, liste):
    """DM : une référence portant le code LPP générique quand il existe (pas de fabricant ni de GTIN inventés)."""
    out = []
    for nom, f, sterile, unite in liste:
        a = creer("article", {"referentiel_id": ref["id"], "nature": "dm", "famille_id": fam["dm"][f]["id"],
                              "designation": nom, "sterile": sterile, "usage_unique": True, "unite_stock": unite,
                              "classe_dm": "IIa" if f in ("INJ", "PERF", "SONDES") else ("Is" if sterile else "I"),
                              "lot_entree": "obligatoire" if sterile else "facultatif",
                              "peremption_entree": "obligatoire" if sterile else "sans_objet"})
        l = produits_reels.lpp_generique(nom)
        a["_refs"] = [creer("reference", {"article_id": a["id"], "lpp": l["code"]})] if l else []
        out.append(a)
    return out


def article_dmi(ref, fam, catalogue):
    """DMI d'un référentiel : codes LPP réels en sus, désignés par leur libellé LPP, chez leur fabricant
    (une seule référence par article : réglage du type DMI)."""
    out = []
    for f, r, fab in catalogue:
        a = creer("article", {"referentiel_id": ref["id"], "nature": "dmi", "famille_id": fam["dmi"][f]["id"],
                              "designation": r["libelle"], "sterile": True, "usage_unique": True,
                              "classe_dm": "III" if f in ("CARDIO", "HANCHE", "GENOU", "VASC") else "IIb",
                              "unite_stock": "unité", "lot_entree": "obligatoire", "lot_sortie": "obligatoire",
                              "serie_entree": "obligatoire", "serie_sortie": "obligatoire", "peremption_entree": "obligatoire"})
        a["_refs"] = [creer("reference", {"article_id": a["id"], "lpp": r["code"], "laboratoire": fab})]
        out.append(a)
    return out


def article_eco(ref, fam):
    return [creer("article", {"referentiel_id": ref["id"], "nature": "economat", "famille_id": fam["economat"][f]["id"],
                              "designation": nom, "unite_stock": "unité"})
            for nom, f in economat_liste()]


# Conditionnements d'essai des DM et de l'économat, selon l'unité de stock : (forme, nombre, rang du
# conditionnement contenu ou None pour l'unité de stock, délivré aux services). Le libellé est composé par la
# base ; chaque boîte appartient au produit retenu de l'article. Ex. : compresses en boîte de 10 (délivrée aux
# services), en carton de 5 boîtes de 10, en sachet de 100. ACHAT dit la boîte que vend le fournisseur.
CONDITIONNEMENTS = {
    "compresse": [("Boîte", 10, None, True), ("Carton", 5, 0, False), ("Sachet", 100, None, False)],
    "seringue": [("Boîte", 100, None, False), ("Carton", 10, 0, False)],
    "aiguille": [("Boîte", 100, None, False), ("Carton", 20, 0, False)],
    "cathéter": [("Boîte", 50, None, False), ("Carton", 4, 0, False)],
    "sonde": [("Boîte", 10, None, False)],
    "sachet": [("Boîte", 25, None, True), ("Carton", 12, 0, False)],
    "boîte": [("Carton", 10, None, False)],
    "paire": [("Boîte", 50, None, False)],
}
ACHAT = {"compresse": 1, "sachet": 1}  # rang du conditionnement d'achat (0 par défaut)
_formes = {}


def forme(libelle):
    if not _formes:
        with urllib.request.urlopen(f"{BASE}/e/forme_conditionnement?limit=500") as r:
            _formes.update({f["libelle"]: f["id"] for f in json.loads(r.read().decode("utf-8"))})
    return _formes[libelle]


def conditionner(a, contenu):
    """Crée les conditionnements d'essai d'un article ; rend celui que vend le fournisseur (ou None)."""
    if contenu in ("med", "dmi"):
        return None  # médicaments : boîte déduite de la BDPM ; DMI : à l'unité
    if contenu.startswith("dm"):
        liste = CONDITIONNEMENTS.get(a["unite_stock"], [("Boîte", 10, None, False)])
    else:
        liste = [("Carton", hasard.choice([6, 10, 12, 20, 50]), None, False)]
    crees = []
    for nom, n, dans, delivre in liste:
        crees.append(creer("conditionnement", {"article_id": a["id"], "forme_id": forme(nom), "nombre": n,
                                               "contenu_id": crees[dans]["id"] if dans is not None else None,
                                               "delivrance": delivre}))
    return crees[ACHAT.get(a["unite_stock"], 0) if contenu.startswith("dm") else 0]["id"]


def boite_bdpm(reference_id):
    """Boîte d'un produit déduite de la BDPM (None si la présentation ne se compte pas dans l'unité de stock)."""
    with urllib.request.urlopen(f"{BASE}/e/conditionnement?reference_id={reference_id}&origine=bdpm&limit=1") as r:
        l = json.loads(r.read().decode("utf-8"))
    return l[0]["id"] if l else None


def prix(a, contenu, f, tarifs):
    """Prix fournisseurs d'essai d'un article, pour tout le groupe ; sous le tarif de responsabilité
    quand le produit est pris en charge en sus."""
    refs = a.get("_refs") or []
    r1 = refs[0] if refs else {}
    plafond = tarifs.get(r1.get("ucd7") or r1.get("lpp"))
    if contenu == "med":
        labo = f["par_nom"].get((r1.get("laboratoire") or "").upper()) or hasard.choice(f["labos"])
        p1 = round(plafond * hasard.uniform(0.85, 0.99), 2) if plafond else round(hasard.uniform(0.05, 40), 4)
        b1 = boite_bdpm(r1["id"])
        creer("article_fournisseur", {"reference_id": r1["id"], "conditionnement_id": b1, "fournisseur_id": labo["id"], "rang": 1,
                                      "prix_unitaire_ht": p1, "taux_tva": 2.1})
        # Le grossiste revend un peu plus cher que le laboratoire.
        creer("article_fournisseur", {"reference_id": r1["id"], "conditionnement_id": b1, "fournisseur_id": hasard.choice(f["grossistes"])["id"],
                                      "rang": 2, "prix_unitaire_ht": round(p1 * hasard.uniform(1.0, 1.08), 4), "taux_tva": 2.1})
        # Deuxième référence : vendue par son laboratoire, un peu moins cher (le prochain marché ?).
        for r in refs[1:]:
            labo2 = f["par_nom"].get((r.get("laboratoire") or "").upper())
            if labo2:
                creer("article_fournisseur", {"reference_id": r["id"], "conditionnement_id": boite_bdpm(r["id"]), "fournisseur_id": labo2["id"], "rang": 2,
                                              "prix_unitaire_ht": round(p1 * hasard.uniform(0.85, 0.98), 4), "taux_tva": 2.1})
    elif contenu == "dmi":  # avant les DM : "dmi" commence aussi par "dm"
        creer("article_fournisseur", {"article_id": a["id"], "fournisseur_id": f["par_nom"][r1["laboratoire"].upper()]["id"],
                                      "rang": 1, "prix_unitaire_ht": round((plafond or 500) * hasard.uniform(0.85, 0.99), 2),
                                      "taux_tva": 5.5})
    elif contenu.startswith("dm"):
        four = hasard.choice(f["dm"])["id"]
        creer("article_fournisseur", {"article_id": a["id"], "fournisseur_id": four, "rang": 1,
                                      "conditionnement_id": conditionner(a, contenu),
                                      "prix_unitaire_ht": round(hasard.uniform(0.02, 15), 4), "taux_tva": 20})
    else:
        four = hasard.choice(f["eco"])["id"]
        creer("article_fournisseur", {"article_id": a["id"], "fournisseur_id": four, "rang": 1,
                                      "conditionnement_id": conditionner(a, contenu),
                                      "prix_unitaire_ht": round(hasard.uniform(0.5, 60), 4), "taux_tva": 20})


def ucd_en_sus(ucd7):
    l = [r for r in produits_reels.cherche("ucd", ucd7, 5) if r["ucd7"] == ucd7]
    return float(l[0]["prix_ht"]) if l and l[0].get("prix_ht") and "M" in (l[0].get("listes") or "") else None


def societes_officielles():
    """Noms réels des référentiels officiels, s'ils sont importés : titulaires d'AMM (CIP) et
    fabricants de la LPP (DMI : codes en sus ; DM : codes du titre 1, pas l'optique ni l'audition du
    titre 2). Rien d'importé : listes vides."""
    try:
        with urllib.request.urlopen(f"{BASE}/officiel/societes?limite=3000") as r:
            l = json.loads(r.read().decode())
    except Exception:
        return [], [], []
    # Noms tronqués par la LPP (libellés limités à 80 caractères) : écartés.
    l = [x for x in l if len(x["nom"]) >= 3 and not x["nom"].endswith(".")]
    labos = [x["nom"] for x in l if "cip" in x["sources"] and x["commercialisees"]][:10]
    dmi = [x["nom"] for x in l if "lpp" in x["sources"] and x["en_sus"] and x["nom"] not in labos][:5]
    dm = [x["nom"] for x in sorted(l, key=lambda x: -x["codes_lpp"])
          if "lpp" in x["sources"] and not x["en_sus"] and "1" in x.get("titres_lpp", []) and x["nom"] not in labos][:5]
    return labos, dm, dmi


def charger(config):
    t0 = time.time()

    # Produits réels des référentiels officiels importés : présentations BDPM, DMI de la LPP.
    print("Choix des produits réels dans les référentiels importés…")
    cat_med = catalogue_med()
    cat_dmi = produits_reels.dmi(DMI_LPP)
    tarifs = {**{p["ucd7"]: t for *_, p in cat_med if p.get("ucd7") and (t := ucd_en_sus(p["ucd7"]))},
              **{r["code"]: r["tarif"] for _, r, _ in cat_dmi}}
    if not cat_med:
        raise SystemExit("Aucun médicament : importez d'abord les référentiels officiels (outils/import_officiel.py).")

    # Fournisseurs : titulaires d'AMM et fabricants de ces produits ; fabricants de DM de la LPP (titre 1).
    # Grossistes, hygiène, centrales : pas de source officielle, noms d'essai.
    _, vrais_dm, _ = societes_officielles()
    titulaires = sorted({p["laboratoire_titulaire"] for *_, p in cat_med if p["laboratoire_titulaire"]}
                        | {p["equivalent"]["titulaire"] for *_, p in cat_med if p.get("equivalent")})
    fabricants = sorted({fab for *_, fab in cat_dmi})
    fourn = {
        "labos": [creer("fournisseur", {"raison_sociale": nom, "type": "laboratoire"}) for nom in titulaires],
        "grossistes": [creer("fournisseur", {"raison_sociale": f"Grossiste-répartiteur Test {i}", "type": "grossiste"}) for i in (1, 2)],
        "dm": [creer("fournisseur", {"raison_sociale": nom, "type": "fournisseur"})
               for nom in (vrais_dm + [f"Fournisseur DM Test {i}" for i in range(1, 6)])[:5]],
        "dmi": [creer("fournisseur", {"raison_sociale": nom, "type": "fournisseur"}) for nom in fabricants],
        "eco": [creer("fournisseur", {"raison_sociale": f"Fournisseur hygiène Test {i}", "type": "fournisseur"}) for i in range(1, 4)],
    }
    fourn["par_nom"] = {x["raison_sociale"].upper(): x for k in ("labos", "dmi") for x in fourn[k]}
    for i in (1, 2):
        creer("fournisseur", {"raison_sociale": f"Centrale d'achat Test {i}", "type": "centrale"})

    # PUI d'abord : elles gèrent les référentiels.
    puis = {cle: creer("pui", {"libelle": lib, "cadre": cadre, "pharmacien_gerant": f"Pharmacien gérant {cle.title()}"})
            for cle, (lib, cadre) in config["puis"].items()}

    # Familles communes au groupe, puis référentiels, leurs articles et leurs prix.
    fam = {nature: {code: creer("famille", {"libelle": lib, "nature": nature}) for code, lib in liste}
           for nature, liste in FAMILLES.items()}
    refs, articles = {}, {}
    for code, (libelle, contenu, gestionnaire) in config["refs"].items():
        ref = refs[code] = creer("referentiel", {"abrege": code, "libelle": libelle,
                                                 "pui_gestionnaire_id": puis[gestionnaire]["id"] if gestionnaire else None})
        if contenu == "med":
            lot = article_med(ref, fam, cat_med)
        elif contenu == "dm":
            lot = article_dm(ref, fam, dm_liste())
        elif contenu == "dm_courant":
            lot = article_dm(ref, fam, [d for d in dm_liste() if d[1] not in ("BLOC", "SUTURE")])
        elif contenu == "dm_local":
            lot = article_dm(ref, fam, DM_LOCAUX)
        elif contenu == "dmi":
            lot = article_dmi(ref, fam, cat_dmi)
        else:
            lot = article_eco(ref, fam)
        articles[code] = lot
        for a in lot:
            prix(a, contenu, fourn, tarifs)

    sieges = {}  # PUI -> magasins du siège, par rôle (sources des dépôts des autres sites)

    for e in config["etabs"]:
        ej = creer("entite_juridique", {"raison_sociale": f"SAS {e['nom']}"})
        pui = puis[e["pui"]]
        etab = creer("etablissement", {"entite_juridique_id": ej["id"], "raison_sociale": e["nom"], "nom_usuel": e["nom"],
                                       "commune": e["ville"], "pui_id": pui["id"], "secteur_financement": "ex_oqn"})
        e["id"] = etab["id"]
        siege = e["pui"] not in sieges
        if siege:
            modifier("pui", pui["id"], {"etablissement_siege_id": etab["id"]})
        for entite, suffixe, longueur in [("service", "SRV", 2), ("uf", "UF", 3), ("magasin", "MAG", 2), ("pole", "POL", 1)]:
            creer("compteur", {"entite": entite, "prefixe": f"{e['court']}-{suffixe}", "longueur": longueur,
                               "prochain": 1, "etablissement_id": etab["id"]})
        for nature, codes in e["refs"].items():
            for code in (codes if isinstance(codes, list) else [codes]):
                creer("etablissement_referentiel", {"etablissement_id": etab["id"], "nature": nature,
                                                    "referentiel_id": refs[code]["id"]})

        poles = {}
        if e["type"] == "MCO":
            poles = {code: creer("pole", {"etablissement_id": etab["id"], "libelle": lib}) for code, lib in POLES.items()}
        e["uf_soins"], e["ufs"], e["services"] = [], {}, {}
        for i, (lib, typ, pole, lits, ufs) in enumerate(SERVICES[e["gabarit"]], 1):
            srv = creer("service", {"etablissement_id": etab["id"], "libelle": lib, "type": typ,
                                    "pole_id": poles[pole]["id"] if pole else None})
            e["services"][lib] = srv
            for j, (lib_uf, act) in enumerate(ufs, 1):
                uf = creer("uf", {"etablissement_id": etab["id"], "service_id": srv["id"], "libelle": lib_uf, "activite": act,
                                  "centre_cout": f"{e['court']}-{i:02d}{j}"})
                e["ufs"][lib_uf] = uf
                if typ == "soins" and j == 1:
                    e["uf_soins"].append((lib, uf))

        def magasin(lib, typ, role, emplacements, uf=None, source=None):
            m = creer("magasin", {"etablissement_id": etab["id"], "libelle": lib, "type": typ, "role": role,
                                  "uf_id": uf["id"] if uf else None, "magasin_source_id": source["id"] if source else None})
            for code in emplacements:
                creer("emplacement", {"magasin_id": m["id"], "libelle": code})
            return m

        # Magasins de PUI. Au siège : réserve, froid, coffre, DMI, approvisionnés par les fournisseurs.
        # Sur les autres sites d'une PUI centrale : dépôts approvisionnés par le magasin du siège de même rôle.
        if siege:
            sieges[e["pui"]] = s = {
                "reserve": magasin("Pharmacie, réserve principale", "pui", "reserve",
                                   [f"Allée {a}, étagère {n}" for a in "ABCDEF" for n in range(1, 6)]),
                "froid": magasin("Pharmacie, frigo", "pui", "froid", [f"Clayette {n}" for n in range(1, 5)]),
                "coffre": magasin("Pharmacie, coffre des stupéfiants", "pui", "coffre_stupefiants", ["Coffre, tiroir 1", "Coffre, tiroir 2"]),
            }
            if "dmi" in e["refs"]:
                s["dmi"] = magasin("Pharmacie, réserve des DMI", "pui", "dmi", [f"Rayonnage DMI {n}" for n in range(1, 11)])
            local = s
        else:
            s = sieges[e["pui"]]
            nom = f"Dépôt de la {config['puis'][e['pui']][0]}"
            local = {
                "reserve": magasin(f"{nom}, réserve", "pui", "depot", [f"Allée {a}, étagère {n}" for a in "AB" for n in range(1, 6)], source=s["reserve"]),
                "froid": magasin(f"{nom}, frigo", "pui", "froid", ["Clayette 1", "Clayette 2"], source=s["froid"]),
                "coffre": magasin(f"{nom}, coffre des stupéfiants", "pui", "coffre_stupefiants", ["Coffre, tiroir 1"], source=s["coffre"]),
            }
            if "dmi" in e["refs"]:
                local["dmi"] = magasin(f"{nom}, DMI", "pui", "dmi", [f"Rayonnage DMI {n}" for n in range(1, 5)], source=s["dmi"])
        magasin("Magasin de l'économat", "economat", "reserve", [f"Économat, travée {n}" for n in range(1, 6)])
        for lib, uf in e["uf_soins"]:
            if e["type"] == "HAD":
                magasin(f"Dépôt {lib}", "service", "depot_antenne", [], uf, local["reserve"])
            else:
                magasin(f"Armoire {lib}", "service", "armoire", [], uf, local["reserve"])
        if e["type"] == "MCO":
            magasin("Arsenal du bloc opératoire", "service", "arsenal", [f"Arsenal, rayon {n}" for n in range(1, 9)],
                    e["ufs"]["Salles d'opération"], local["reserve"])

        for nature in ("medicament", "dm", "dmi", "economat"):
            if nature in e["refs"]:
                n = appeler(f"/etablissement/{etab['id']}/referencer",
                            {"nature": nature})["crees"]
                compte["article_site"] = compte.get("article_site", 0) + n

    # Médicaments à risque propres à certains services (en plus de la liste de la PUI).
    risques = {"Chlorure de potassium": ["Cardiologie", "Unité de surveillance continue", "SMR polyvalent", "Antenne Nord"],
               "Insuline": ["Médecine polyvalente", "SMR polyvalent", "Antenne Sud"],
               "Méthotrexate": ["Médecine polyvalente", "Antenne Ouest"]}
    for e in config["etabs"]:
        for a in articles[e["refs"]["medicament"]]:
            for prefixe, services in risques.items():
                if a["dci"].startswith(prefixe):
                    for s in services:
                        if s in e["services"]:
                            creer("risque_service", {"article_id": a["id"], "service_id": e["services"][s]["id"],
                                                     "motif": "Électrolyte concentré" if prefixe.startswith("Chlorure")
                                                     else "Médicament à haut risque"})

    compte["article_magasin"] = seuils_test.charger(BASE)

    print(f"Scénario {SCENARIO} chargé en {time.time() - t0:.0f} s :")
    for k, v in sorted(compte.items()):
        print(f"  {k:28} {v:6}")


if __name__ == "__main__":
    if SCENARIO not in SCENARIOS:
        raise SystemExit(f"Scénario inconnu : {SCENARIO} (choix : {', '.join(SCENARIOS)})")
    charger(SCENARIOS[SCENARIO])
