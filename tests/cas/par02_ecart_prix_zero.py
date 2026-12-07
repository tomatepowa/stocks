"""Réglage `ecart_prix_alerte` à 0 : un tarif change sans jamais demander de confirmation. Remis à 20 %, la question
revient."""
from api import creer, lire, modifier, ok, refuse
from cas._aide import lien

CODE = "PAR02"
TITRE = "Écart de prix à 0 : tarif doublé sans confirmation (puis réglage remis à 20 %)"
THEME = "Paramètres"
A_VOIR = ["« PAR02 Sac congélation » chez Fournisseur hygiène Test : 0,50 € → 1,00 € sans question, pendant que le réglage était à 0"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:ENTR"]["id"],
                designation=f"{CODE} Sac congélation", unite_stock="sac")
    t = creer("article_fournisseur", article_id=art["id"], fournisseur_id=S["four"]["hygiene"]["id"], rang=1, prix_unitaire_ht=0.5, taux_tva=20)
    ok("/parametres", {"ecart_prix_alerte": "0"}, "PUT")
    try:
        modifier("article_fournisseur", t["id"], prix_unitaire_ht=1.0)
    finally:
        ok("/parametres", {"ecart_prix_alerte": "20"}, "PUT")
    return {"tarif": t["id"], "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    assert float(lire("article_fournisseur", R["tarif"])["prix_unitaire_ht"]) == 1.0
    assert {p["cle"]: p["valeur"] for p in ok("/parametres")}["ecart_prix_alerte"] == "20", "réglage remis"
    refuse("confirmez", f"/e/article_fournisseur/{R['tarif']}", {"prix_unitaire_ht": 2.0}, "PUT")
