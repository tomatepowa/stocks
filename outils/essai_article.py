"""Essai des règles de la fiche article unifiée (migrations 004 et 005 : conditionnements communs), par l'API."""
import json
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8090/api"


def appeler(chemin, corps=None, methode=None):
    req = urllib.request.Request(BASE + chemin, data=json.dumps(corps).encode() if corps is not None else None,
                                 method=methode or ("POST" if corps is not None else "GET"),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read().decode() or "null")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


def ok(chemin, corps=None, methode=None):
    s, r = appeler(chemin, corps, methode)
    assert s < 400, (chemin, corps, s, r)
    return r


def refuse(extrait, chemin, corps=None, methode=None):
    s, r = appeler(chemin, corps, methode)
    assert s >= 400 and extrait in r, (chemin, s, r)
    print("  refusé comme prévu :", r)


def un(chemin):
    return ok(chemin)[0]


eco = un("/e/article?nature=economat&limit=1")
dmi = un("/e/article?nature=dmi&limit=1")
four = un("/e/fournisseur?limit=1")["id"]

print("1. Un article naît avec un produit vierge")
a = ok("/e/article", {"referentiel_id": eco["referentiel_id"], "nature": "economat", "designation": "Essai unifié", "famille_id": eco["famille_id"]})
refs = ok(f"/e/reference?article_id={a['id']}")
assert len(refs) == 1 and refs[0]["laboratoire"] is None and refs[0]["rang"] == 1, refs
vierge = refs[0]["id"]

print("2. Conditionnement tapé en toutes lettres : un niveau du produit vierge ; le prix le reprend")
k1 = ok("/conditionnement", {"texte": "boîte de 10", "article_id": a["id"]})
assert k1["reference_id"] == vierge and k1["niveau"] == 1 and float(k1["quantite"]) == 10, k1
assert ok("/conditionnement", {"texte": "Boîte 10", "article_id": a["id"]})["id"] == k1["id"], "même description : même niveau"
assert ok("/conditionnement", {"texte": "10", "reference_id": vierge})["id"] == k1["id"], "un nombre seul : le premier niveau"
p = ok("/e/article_fournisseur", {"article_id": a["id"], "fournisseur_id": four, "conditionnement_id": k1["id"], "rang": 1, "prix_unitaire_ht": 2})
assert p["reference_id"] == vierge, p
assert ok(f"/e/article/{a['id']}")["conditionnement_achat_id"] == k1["id"], "boîte d'achat = celle du prix principal"

print("3. Le premier produit précis remplace le vierge (niveaux, prix, rang)")
r1 = ok("/e/reference", {"article_id": a["id"], "laboratoire": "Fabricant essai A"})
refs = ok(f"/e/reference?article_id={a['id']}")
assert [x["id"] for x in refs] == [r1["id"]] and refs[0]["rang"] == 1, refs
assert ok(f"/e/conditionnement/{k1['id']}")["reference_id"] == r1["id"]
assert ok(f"/e/article_fournisseur/{p['id']}")["reference_id"] == r1["id"]

print("4. Un deuxième produit a ses propres niveaux ; ses prix ne prennent pas ceux du premier")
r2 = ok("/e/reference", {"article_id": a["id"], "laboratoire": "Fabricant essai B"})
assert len(ok(f"/e/reference?article_id={a['id']}")) == 2 and r2["rang"] == 2
refuse("autre produit", "/e/article_fournisseur", {"reference_id": r2["id"], "fournisseur_id": four, "conditionnement_id": k1["id"], "rang": 2, "prix_unitaire_ht": 2})
k2 = ok("/conditionnement", {"texte": "boîte de 20", "reference_id": r2["id"]})
assert k2["reference_id"] == r2["id"] and k2["id"] != k1["id"]
p2 = ok("/e/article_fournisseur", {"fournisseur_id": four, "conditionnement_id": k2["id"], "rang": 2, "prix_unitaire_ht": 2})
assert p2["reference_id"] == r2["id"] and p2["article_id"] == a["id"], "produit déduit du conditionnement vendu"

print("5. Niveaux : un par produit, emboîtés, contenus recalculés")
carton = ok("/conditionnement", {"texte": "carton de 5", "reference_id": r1["id"]})
assert carton["niveau"] == 2 and carton["contenu_id"] == k1["id"] and float(carton["quantite"]) == 50 and carton["libelle"].startswith("Carton de 5 boîtes de 10"), carton
assert ok("/conditionnement", {"texte": "carton de 5 boîtes de 10", "reference_id": r1["id"]})["id"] == carton["id"]
refuse("déjà", "/conditionnement", {"texte": "boîte de 12", "reference_id": r1["id"]})
refuse("déjà ce niveau", "/e/conditionnement", {"reference_id": r1["id"], "forme_id": k1["forme_id"], "nombre": 30})
ok(f"/e/conditionnement/{k1['id']}", {"nombre": 12}, "PUT")
assert float(ok(f"/e/conditionnement/{carton['id']}")["quantite"]) == 60, "le carton suit sa boîte"
ok(f"/e/conditionnement/{k1['id']}", {"nombre": 10}, "PUT")
palette = ok("/conditionnement", {"texte": "palette de 40", "reference_id": r1["id"]})
assert float(palette["quantite"]) == 2000, palette
refuse("Forme de conditionnement inconnue", "/conditionnement", {"texte": "bocal de 3", "reference_id": r1["id"]})
refuse("Décrivez le conditionnement", "/conditionnement", {"texte": "boîte", "reference_id": r1["id"]})
# Un produit sans boîte : carton d'unités, puis une boîte glissée dessous (le carton se compte alors en boîtes).
r3 = ok("/e/reference", {"article_id": a["id"], "laboratoire": "Fabricant essai C"})
c3 = ok("/conditionnement", {"texte": "carton de 48", "reference_id": r3["id"]})
assert float(c3["quantite"]) == 48 and c3["contenu_id"] is None
refuse("pas un nombre entier", "/conditionnement", {"texte": "boîte de 10", "reference_id": r3["id"]})
b3 = ok("/conditionnement", {"texte": "boîte de 12", "reference_id": r3["id"]})
c3 = ok(f"/e/conditionnement/{c3['id']}")
assert float(c3["nombre"]) == 4 and float(c3["quantite"]) == 48 and c3["contenu_id"] == b3["id"], c3

print("5 bis. Délivrance : un niveau par article, chez chaque produit")
ok(f"/e/article/{a['id']}", {"niveau_delivrance": 1}, "PUT")
assert ok(f"/e/article/{a['id']}")["conditionnement_delivrance_id"] == k1["id"], "niveau délivré chez le produit retenu"

print("6. DMI : le produit précis remplace le vierge, un deuxième est refusé")
d = ok("/e/article", {"referentiel_id": dmi["referentiel_id"], "nature": "dmi", "designation": "DMI essai unifié", "famille_id": dmi["famille_id"],
                      "lot_entree": "obligatoire", "lot_sortie": "obligatoire", "serie_entree": "obligatoire", "serie_sortie": "obligatoire"})
rd = ok("/e/reference", {"article_id": d["id"], "laboratoire": "Fabricant DMI essai", "reference_fabricant": "X-1"})
assert [x["id"] for x in ok(f"/e/reference?article_id={d['id']}")] == [rd["id"]]
refuse("n'admet qu'une référence", "/e/reference", {"article_id": d["id"], "laboratoire": "Autre fabricant"})

print("7. Livret par établissement, au livret par défaut")
lieu = un("/e/magasin?type=economat&limit=1")
avant = ok(f"/e/article?_livret_lieu={lieu['id']}&code={a['code']}")
assert len(avant) == 1, avant
site = ok("/e/article_site", {"article_id": a["id"], "etablissement_id": lieu["etablissement_id"], "au_livret": False})
assert ok(f"/e/article?_livret_lieu={lieu['id']}&code={a['code']}") == []
for col in ("lot_entree", "famille_id", "conditionnement_achat_id", "compte_comptable"):
    assert col not in site, col

print("Tout est conforme.")
