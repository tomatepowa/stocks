"""Un dépôt approvisionné par un autre magasin ne reçoit pas des fournisseurs, sauf s'il « reçoit aussi des
fournisseurs » (réception directe)."""
from api import creer, lire, ok, refuse
from cas._aide import PEREMPTION, lien

CODE = "REC03"
TITRE = "Dépôt approvisionné par le Nord : réception refusée, sauf s'il « reçoit aussi des fournisseurs »"
THEME = "Réceptions"
A_VOIR = ["Clinique du Sud, « REC03 Dépôt des urgences » (approvisionné par la réserve du Nord) : réception refusée",
          "« REC03 Dépôt du bloc », qui reçoit aussi des fournisseurs : « REC03 Bétadine scrub » reçue directement"]


def construire(S):
    sud = S["etab"]["SUD"]["id"]
    source = S["mag"]["NOR:RES"]["id"]
    urg = creer("magasin", etablissement_id=sud, libelle=f"{CODE} Dépôt des urgences", type="pui", role="depot", magasin_source_id=source)
    bloc = creer("magasin", etablissement_id=sud, libelle=f"{CODE} Dépôt du bloc", type="pui", role="depot", magasin_source_id=source,
                 approvisionnement="les_deux")
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:SOLUTES"]["id"],
                designation=f"{CODE} Bétadine scrub flacon", unite_stock="flacon")
    m = ok("/reception", corps(S, bloc["id"], art["id"]))[0]
    return {"urg": urg["id"], "bloc": bloc["id"], "article": art["id"], "reception": m["reception_id"],
            "_liens": [lien("magasin", lire("magasin", urg["id"])), lien("magasin", lire("magasin", bloc["id"]))]}


def corps(S, mag, art):
    return {"magasin_destination_id": mag, "fournisseur_id": S["four"]["grossiste"]["id"], "document": f"{CODE} BL",
            "lignes": [{"article_id": art, "quantite": 10, "prix_unitaire": 3.2, "lot": f"{CODE}-A", "peremption": PEREMPTION}]}


def verifier(S, R):
    refuse("approvisionné par", "/reception", corps(S, R["urg"], R["article"]))
    refuse("approvisionné par", "/reception", corps(S, S["mag"]["SUD:RES"]["id"], R["article"]))
    assert lire("reception", R["reception"])["magasin_id"] == R["bloc"]
    # Le choix du magasin à la réception ne propose que ceux qui peuvent recevoir.
    sud = [m["id"] for m in ok(f"/e/magasin?_reception={R['article']}&etablissement_id={S['etab']['SUD']['id']}&limit=100")]
    assert R["bloc"] in sud and R["urg"] not in sud and S["mag"]["SUD:RES"]["id"] not in sud, sud
