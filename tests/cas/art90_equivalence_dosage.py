"""Deux génériques que la BDPM décrit avec des dosages écrits différemment (« 500,00 mg » et « 500 mg », « 1000 mg / 100 ml »
et « 10 mg / 1 ml ») sont reconnus équivalents (`dosage_comparable`)."""
from api import ok

CODE = "ART90"
TITRE = "Équivalence BDPM : « 500,00 mg » = « 500 mg », « 1000 mg/100 ml » = « 10 mg/1 ml »"
THEME = "Articles"
A_VOIR = ["Fiche du Paracétamol 500 mg gélule : PARACETAMOL VIATRIS (« 500,00 mg ») est proposé parmi les équivalents, sans question"]


def construire(S):
    return {}


def verifier(S, R):
    equiv = {x["cip13"]: x["niveau"] for x in ok("/officiel/equivalents?cip13=3400932922277&limite=100")}
    assert equiv.get("3400936275508"), "PARACETAMOL VIATRIS 500 mg gélule devrait être équivalent à PARACETAMOL BIOGARAN 500 mg gélule"
    equiv = {x["cip13"]: x["niveau"] for x in ok("/officiel/equivalents?cip13=3400958308123&limite=100")}
    assert equiv.get("3400958007804"), "PARACETAMOL KABI 10 mg/mL perfusion devrait être équivalent à PARACETAMOL B. BRAUN 10 mg/ml"
