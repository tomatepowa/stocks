"""Codes-barres : clé GS1 vérifiée, IUD-ID ; un DataMatrix GS1 scanné donne
l'article, la boîte, le lot et la péremption. (Un GTIN par niveau : CND91.)"""
import urllib.parse

from api import creer, lire, lister, ok, refuse
from cas._aide import lien

CODE = "CND03"
TITRE = "Codes-barres : clé GS1 vérifiée, IUD-ID, DataMatrix scanné → furosémide, boîte de 30, lot, péremption"
THEME = "Conditionnements"
A_VOIR = ["Page Codes, scanner (01)03400936476769(17)290630(10)CND03-L : Furosémide 40 mg, boîte de 30, lot CND03-L, péremption 30/06/2029",
          "Un code dont la clé est fausse, ou un IUD-ID numérique à la clé fausse : refusés"]

DATAMATRIX = "(01)03400936476769(17)290630(10)CND03-L"


def construire(S):
    return {"_liens": [lien("article", S["art"]["MED-GRP:furo40"])]}


def verifier(S, R):
    furo = S["art"]["MED-GRP:furo40"]["id"]
    produit = S["prod"]["MED-GRP:furo40"][0]
    # Lecture du DataMatrix, puis l'article qui porte ce GTIN.
    lu = ok(f"/identifier?en_ligne=non&code={urllib.parse.quote(DATAMATRIX)}")["lu"]
    assert (lu["gtin"], lu["lot"], lu["peremption"], lu["cle_valide"]) == ("03400936476769", "CND03-L", "2029-06-30", True), lu
    t = [x for x in ok(f"/codes/trouver?code={lu['gtin']}") if x["id"] == furo]
    assert len(t) == 1 and float(t[0]["quantite"]) == 30 and t[0]["reference_id"] == produit["id"], t
    # Clés de contrôle.
    refuse("clé de contrôle", "/e/code_barre", {"reference_id": produit["id"], "type": "gtin", "valeur": "3400936476768"})
    refuse("IUD-ID invalide", "/e/code_barre", {"reference_id": produit["id"], "type": "iud_id", "valeur": "04068225562885"})
