"""Seuils d'essai (stock mini, maxi, point de commande) d'une partie des articles, pour essayer la préparation
des commandes. Chaque article va dans un magasin qui peut le recevoir. Lancé aussi par groupe_test.py.

Usage : python -I -X utf8 outils/seuils_test.py [http://127.0.0.1:8090]
"""
import json
import sys
import urllib.error
import urllib.request

SEUILS = {"medicament": (10, 20, 60), "dm": (20, 40, 200), "dmi": (1, 1, 3), "economat": (5, 10, 40)}
PAR_NATURE = 12


def appeler(base, chemin, corps=None):
    req = urllib.request.Request(f"{base}{chemin}", data=json.dumps(corps).encode("utf-8") if corps else None,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read().decode("utf-8"))


def charger(base):
    """Crée les seuils manquants ; rend leur nombre."""
    n = 0
    for etab in appeler(base, "/e/etablissement?actif=true"):
        # Quelques articles par type de produit, répartis dans toute la liste.
        for nature, (mini, point, maxi) in SEUILS.items():
            articles = appeler(base, f"/e/article?actif=true&nature={nature}&_utilisable_par={etab['id']}")
            for a in articles[::max(1, len(articles) // PAR_NATURE)][:PAR_NATURE]:
                magasins = appeler(base, f"/e/magasin?_reception={a['id']}&etablissement_id={etab['id']}")
                froid = a["conservation"] in ("refrigere", "congele")
                magasins.sort(key=lambda m: ((m["role"] == "froid") != froid, (m["role"] == "dmi") != (nature == "dmi"), m["id"]))
                if not magasins:
                    continue
                try:
                    appeler(base, "/e/article_magasin", {"magasin_id": magasins[0]["id"], "article_id": a["id"],
                                                         "stock_mini": mini, "point_commande": point, "stock_maxi": maxi})
                    n += 1
                except urllib.error.HTTPError as e:
                    if e.code != 409:  # déjà réglé
                        raise SystemExit(f"{a['code']} : {e.read().decode('utf-8')}")
    return n


if __name__ == "__main__":
    base = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8090").rstrip("/") + "/api"
    print(f"{charger(base)} seuils créés")
