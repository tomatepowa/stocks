"""Articles suivis dans les magasins, pour essayer le réapprovisionnement : une partie avec des seuils d'essai (stock
mini, maxi, point de commande), une autre sans seuils (besoin calculé d'après la consommation). Chaque article va dans
un magasin qui peut le recevoir. Lancé aussi par groupe_test.py, avant l'historique d'un an.

Usage : python -I -X utf8 outils/seuils_test.py [http://127.0.0.1:8090]
  Compte du serveur : variables STOCKS_COMPTE et STOCKS_MOT_DE_PASSE, sinon demandé.
"""
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))  # python -I n'ajoute pas le dossier du script
import connexion  # noqa: E402

SEUILS = {"medicament": (10, 20, 60), "dm": (20, 40, 200), "dmi": (1, 1, 3), "economat": (5, 10, 40)}
PAR_NATURE = 12


def appeler(base, chemin, corps=None):
    req = urllib.request.Request(f"{base}{chemin}", data=json.dumps(corps).encode("utf-8") if corps else None,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read().decode("utf-8"))


def charger(base):
    """Crée les articles suivis manquants ; rend leur nombre."""
    n = 0
    for etab in appeler(base, "/e/etablissement?actif=true"):
        # Quelques articles par type de produit, répartis dans toute la liste.
        for nature, (mini, point, maxi) in SEUILS.items():
            articles = appeler(base, f"/e/article?actif=true&nature={nature}&_utilisable_par={etab['id']}")
            pas = max(1, len(articles) // (2 * PAR_NATURE))
            # Un article sur deux de la sélection a des seuils ; l'autre se réapprovisionne d'après sa consommation (pas les DMI).
            choisis = [(a, i % 2 == 0) for i, a in enumerate(articles[::pas][:2 * PAR_NATURE]) if i % 2 == 0 or nature != "dmi"]
            for a, avec_seuils in choisis:
                magasins = appeler(base, f"/e/magasin?_reception={a['id']}&etablissement_id={etab['id']}")
                if not magasins:
                    continue
                # Emplacement habituel : le spécial qui convient (frigo pour un produit au froid, réserve des DMI).
                emps = appeler(base, f"/e/emplacement?actif=true&magasin_id={magasins[0]['id']}")
                voulu = "dmi" if nature == "dmi" else "frigo" if a["conservation"] in ("refrigere", "congele") else None
                empl = next((x["id"] for x in emps if voulu and x["type"] == voulu), None)
                try:
                    seuils = {"stock_mini": mini, "point_commande": point, "stock_maxi": maxi} if avec_seuils else {}
                    appeler(base, "/e/article_magasin", {"magasin_id": magasins[0]["id"], "article_id": a["id"],
                                                         "emplacement_principal_id": empl, **seuils})
                    n += 1
                except urllib.error.HTTPError as e:
                    if e.code != 409:  # déjà réglé
                        raise SystemExit(f"{a['code']} : {e.read().decode('utf-8')}")
    return n


if __name__ == "__main__":
    racine = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8090").rstrip("/")
    connexion.se_connecter(racine)
    base = racine + "/api"
    print(f"{charger(base)} articles suivis dans les magasins")
