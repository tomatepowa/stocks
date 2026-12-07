"""Tarifs d'un fournisseur relus puis appliqués d'un coup : tout passe ou rien. Un écart non confirmé, ou un tarif changé
entre-temps, fait tout refuser ; « garder » efface l'alerte d'un prix payé sans changer le tarif ; un article s'ajoute."""
from api import creer, lire, lister, ok, refuse
from cas._aide import lien, recevoir

CODE = "PRX05"
TITRE = "Tarifs du fournisseur PRX05 appliqués en une fois, après relecture : tout ou rien"
THEME = "Tarifs"
A_VOIR = ["Fournisseur « PRX05 Fournisseur Test » : trois articles ; deux prix changés ensemble (dont +50 % confirmé), un article ajouté",
          "« PRX05 Balai » : payé 4,20 € mais tarif gardé à 4,00 € (plus dans « payés à un autre prix »)"]


def construire(S):
    four = creer("fournisseur", raison_sociale=f"{CODE} Fournisseur Test", type="fournisseur", delai_livraison=4)
    arts, tarifs = {}, {}
    for cle, nom, prix in [("seau", "Seau 10 L", 3.0), ("serpilliere", "Serpillière", 1.0), ("balai", "Balai", 4.0), ("pelle", "Pelle", None)]:
        arts[cle] = creer("article", referentiel_id=S["ref"]["ECO-GRP"]["id"], nature="economat", famille_id=S["fam"]["economat:ENTR"]["id"],
                          designation=f"{CODE} {nom}", unite_stock="unité")
        if prix:
            tarifs[cle] = creer("article_fournisseur", article_id=arts[cle]["id"], fournisseur_id=four["id"], rang=1, prix_unitaire_ht=prix, taux_tva=20)
    recevoir(S, "PIN:ECO", arts["balai"]["id"], 5, four["id"], 4.2, f"{CODE} BL")
    lignes = {x["article_id"]: x for x in ok(f"/tarifs?fournisseur_id={four['id']}")}
    assert len(lignes) == 3, lignes
    av = {k: float(lignes[arts[k]["id"]]["prix"]) for k in tarifs}
    changes = [{"id": tarifs["seau"]["id"], "avant": av["seau"], "prix": 3.1},
               {"id": tarifs["serpilliere"]["id"], "avant": av["serpilliere"], "prix": 1.5},
               {"id": tarifs["balai"]["id"], "garder": True},
               {"article_id": arts["pelle"]["id"], "fournisseur_id": four["id"], "prix": 2.5}]
    # +50 % sans confirmation : rien n'est enregistré, pas même le seau ni la pelle.
    refus = refuse("Rien n'a été enregistré", "/tarifs", {"lignes": changes})
    assert float(lire("article_fournisseur", tarifs["seau"]["id"])["prix_unitaire_ht"]) == 3.0
    assert not lister("article_fournisseur", article_id=arts["pelle"]["id"])
    changes[1]["confirme"] = True
    ok("/tarifs", {"lignes": changes})
    return {"fournisseur": four["id"], "arts": {k: a["id"] for k, a in arts.items()}, "tarifs": {k: t["id"] for k, t in tarifs.items()},
            "refus": str(refus), "_liens": [lien("fournisseur", lire("fournisseur", four["id"]))]}


def verifier(S, R):
    assert "PRX05 Serpillière" in R["refus"] and "confirmez" in R["refus"], R["refus"]
    prix = {k: float(lire("article_fournisseur", t)["prix_unitaire_ht"]) for k, t in R["tarifs"].items()}
    assert prix == {"seau": 3.1, "serpilliere": 1.5, "balai": 4.0}, prix
    pelle = lister("article_fournisseur", article_id=R["arts"]["pelle"])
    assert len(pelle) == 1 and float(pelle[0]["prix_unitaire_ht"]) == 2.5 and pelle[0]["rang"] == 1, pelle
    assert R["tarifs"]["balai"] not in [x["id"] for x in ok(f"/tarifs?ecarts=oui&fournisseur_id={R['fournisseur']}")], "tarif gardé : plus d'alerte"
    # Un prix relu qui a changé entre-temps : tout est refusé.
    refuse("changé entre-temps", "/tarifs", {"lignes": [{"id": R["tarifs"]["seau"], "avant": 3.0, "prix": 3.2}]})
    refuse("déjà un tarif", "/tarifs", {"lignes": [{"article_id": R["arts"]["pelle"], "fournisseur_id": R["fournisseur"], "prix": 2.6}]})
    assert float(lire("article_fournisseur", R["tarifs"]["seau"])["prix_unitaire_ht"]) == 3.1
