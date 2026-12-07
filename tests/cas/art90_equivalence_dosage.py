"""Anomalie : deux génériques que la BDPM décrit avec des dosages écrits différemment ne sont pas reconnus équivalents."""
from api import ok

CODE = "ART90"
TITRE = "Équivalence BDPM : « 500,00 mg » = « 500 mg », « 1000 mg/100 ml » = « 10 mg/1 ml »"
THEME = "Articles"
ANOMALIE = ("La comparaison des compositions (composition_cis) prend le dosage écrit tel quel : PARACETAMOL VIATRIS "
            "(« 500,00 mg ») n'est pas vu équivalent à PARACETAMOL BIOGARAN (« 500 mg »), ni PARACETAMOL KABI (« 10 mg / 1 ml ») "
            "à B. BRAUN (« 1000 mg / 100 ml de solution »). Ajouter le second produit à l'article demande une confirmation inutile.")
A_VOIR = ["Fiche du Paracétamol 500 mg gélule, ajouter le produit PARACETAMOL VIATRIS : la base demande de confirmer",
          "Une fois l'anomalie corrigée, le VIATRIS est proposé parmi les équivalents, sans question"]


def construire(S):
    return {}


def verifier(S, R):
    equiv = {x["cip13"]: x["niveau"] for x in ok("/officiel/equivalents?cip13=3400932922277&limite=100")}
    assert equiv.get("3400936275508"), "PARACETAMOL VIATRIS 500 mg gélule devrait être équivalent à PARACETAMOL BIOGARAN 500 mg gélule"
    equiv = {x["cip13"]: x["niveau"] for x in ok("/officiel/equivalents?cip13=3400958308123&limite=100")}
    assert equiv.get("3400958007804"), "PARACETAMOL KABI 10 mg/mL perfusion devrait être équivalent à PARACETAMOL B. BRAUN 10 mg/ml"
