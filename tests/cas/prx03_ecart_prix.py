"""Un tarif qui s'écarte de l'ancien au-delà de `ecart_prix_alerte` (20 % par défaut) est refusé sans confirmation,
accepté une fois confirmé ; en deçà, il passe directement."""
from api import creer, lire, modifier, ok, refuse
from cas._aide import lien

CODE = "PRX03"
TITRE = "Tarif changé de plus de 20 % : refusé sans confirmation, accepté une fois confirmé"
THEME = "Tarifs"
A_VOIR = ["« PRX03 Éponge grattante » chez Fournisseur hygiène Test : 1,00 € → 1,10 € (sans question) → 1,50 € (confirmé)",
          "Historique de la fiche prix : les trois prix"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:ENTR"]["id"],
                designation=f"{CODE} Éponge grattante", unite_stock="éponge")
    t = creer("article_fournisseur", article_id=art["id"], fournisseur_id=S["four"]["hygiene"]["id"], rang=1, prix_unitaire_ht=1.0, taux_tva=20)
    modifier("article_fournisseur", t["id"], prix_unitaire_ht=1.1)   # +10 % : sans question
    refus = refuse("vérifiez-le, puis confirmez", f"/e/article_fournisseur/{t['id']}", {"prix_unitaire_ht": 1.5}, "PUT")
    ok(f"/e/article_fournisseur/{t['id']}", {"prix_unitaire_ht": 1.5, "_prix_confirme": True}, "PUT")
    return {"article": art["id"], "tarif": t["id"], "refus": str(refus), "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    assert "+36" in R["refus"] and "1,1" in R["refus"], R["refus"]  # écart et ancien prix dits en clair
    assert float(lire("article_fournisseur", R["tarif"])["prix_unitaire_ht"]) == 1.5
    # Baisse de plus de 20 % : refusée aussi, par la fiche comme par « Tarifs des fournisseurs ».
    refuse("-33", f"/e/article_fournisseur/{R['tarif']}", {"prix_unitaire_ht": 1.0}, "PUT")
    refuse("confirmez", "/tarifs", {"lignes": [{"id": R["tarif"], "avant": 1.5, "prix": 1.0}]})
    assert float(lire("article_fournisseur", R["tarif"])["prix_unitaire_ht"]) == 1.5
