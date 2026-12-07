"""Essai des écrans qui lisent les tables de l'article (recherche, codes, commandes, tarifs, réception, bons, rapports), par l'API.

Scénario 1 de groupe_test.py (MED000001, ECO000001, magasins PIN-MAG01 et PIN-MAG05)."""
import json
import urllib.error
import urllib.parse
import urllib.request

BASE = "http://127.0.0.1:8090/api"
echecs = []


def appeler(chemin, corps=None):
    req = urllib.request.Request(BASE + chemin, data=json.dumps(corps).encode() if corps is not None else None,
                                 method="POST" if corps is not None else "GET", headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read().decode() or "null")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


def ok(nom, chemin, corps=None):
    s, r = appeler(chemin, corps)
    print(("OK   " if s < 400 else "ÉCHEC"), nom, "" if s < 400 else r)
    if s >= 400:
        echecs.append(nom)
    return r


un = lambda chemin: appeler(chemin)[1][0]
para = un("/e/article?code=MED000001")
eco = un("/e/article?code=ECO000001")
mag = un("/e/magasin?code=PIN-MAG01")
mag_eco = un("/e/magasin?code=PIN-MAG05")
uf = un(f"/e/uf?etablissement_id={mag['etablissement_id']}&limit=1")
q = urllib.parse.quote

# Recherche d'article : texte, CIP, code-barres
ok("recherche par texte", "/e/article?q=parac")
cb = un(f"/e/code_barre?article_id={para['id']}")
r = ok("recherche par code-barres", f"/e/article?q={cb['valeur']}")
assert any(x["id"] == para["id"] for x in r), "le code-barres ne retrouve pas l'article"
ok("codes : trouver un code lu", f"/codes/trouver?code={cb['valeur']}")
ok("codes unifiés", f"/codes_unifies?article_id={para['id']}")
ok("officiel article", f"/officiel/article/{para['id']}")
ok("équivalents", f"/officiel/equivalents?article_id={para['id']}")

# Commandes et tarifs
a = ok("achats (besoins)", f"/achats?magasin_id={mag['id']}&etablissement_id={mag['etablissement_id']}")
c = ok("achats (catalogue)", f"/achats?magasin_id={mag['id']}&etablissement_id={mag['etablissement_id']}&catalogue=oui&q=MED000001")
offres = c["lignes"][0]["offres"]
print("     offres du paracétamol :", [(o["fournisseur"], o["conditionnement"], o["contenance"]) for o in offres])
f = offres[0]["fournisseur_id"]
t = ok("tarifs du fournisseur", f"/tarifs?fournisseur_id={f}")
sans_boite = [x for x in t if not x.get("conditionnement")]
print("     tarifs sans boîte (à l'unité) :", len(sans_boite), "sur", len(t))
ok("tarifs à vérifier", f"/tarifs?ecarts=oui&magasin_id={mag['id']}")

# Réception directe en boîtes, puis sortie vers une UF en délivrance
k = un(f"/e/conditionnement?article_id={para['id']}&actif=true")
rec = ok("réception d'un colis", "/reception", {"magasin_destination_id": mag["id"], "fournisseur_id": f, "document": "BL-ESSAI-004",
          "lignes": [{"article_id": para["id"], "conditionnement_id": k["id"], "nombre": 2, "lot": "ESSAI004", "peremption": "2029-01-31",
                      "prix_unitaire": 1}]})
ok("bon de sortie", "/bon", {"type": "sortie", "uf_id": uf["id"],
                             "lignes": [{"article_id": para["id"], "magasin_source_id": mag["id"], "quantite": 3, "lot": "ESSAI004", "peremption": "2029-01-31"}]})
s = un(f"/e/stock?article_id={eco['id']}&magasin_id={mag_eco['id']}")
ok("bon de sortie économat", "/bon", {"type": "sortie", "magasin_id": mag_eco["id"], "uf_id": uf["id"],
                                      "lignes": [{"article_id": eco["id"], "magasin_source_id": mag_eco["id"], "quantite": 1, **{c: s[c] for c in ("lot", "peremption")}}]})

# Rapports
ok("vue du stock", f"/vue_stock?magasin_id={mag['id']}")
ok("rappel de lot", "/rappel?lot=ESSAI004")
ok("registre", f"/registre?du=2026-01-01&au=2026-12-31&etablissement_id={mag['etablissement_id']}")
ok("cessions", "/cessions?du=2026-01-01&au=2026-12-31")
ok("évolution", "/evolution", {"series": [{"article_id": para["id"], "magasin_id": mag["id"]}], "jours": 90})

# Fichiers de l'article lus par les écrans
for nom in ("conditionnement", "code_barre", "article_fournisseur", "reference", "article_site", "compte_entite"):
    ok(f"liste {nom}", f"/e/{nom}?article_id={para['id']}" if nom != "compte_entite" else f"/e/{nom}")
print("Échecs :", echecs or "aucun")
