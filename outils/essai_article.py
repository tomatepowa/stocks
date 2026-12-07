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

print("2. Prix donné par l'article seul : rattaché au produit vierge ; la boîte se tape en toutes lettres")
k1 = ok("/conditionnement", {"texte": "boîte de 10"})
assert ok("/conditionnement", {"texte": "Boîte 10"})["id"] == k1["id"], "même description : même boîte"
assert ok("/conditionnement", {"texte": "10"})["id"] == k1["id"], "un nombre seul : une boîte"
p = ok("/e/article_fournisseur", {"article_id": a["id"], "fournisseur_id": four, "conditionnement_id": k1["id"], "rang": 1, "prix_unitaire_ht": 2})
assert p["reference_id"] == vierge, p
assert ok(f"/e/article/{a['id']}")["conditionnement_achat_id"] == k1["id"], "boîte d'achat = celle du prix principal"
assert k1["id"] in [k["id"] for k in ok(f"/e/conditionnement?article_id={a['id']}")], "boîtes de l'article : celles de ses prix"

print("3. Le premier produit précis remplace le vierge (prix, rang)")
r1 = ok("/e/reference", {"article_id": a["id"], "laboratoire": "Fabricant essai A"})
refs = ok(f"/e/reference?article_id={a['id']}")
assert [x["id"] for x in refs] == [r1["id"]] and refs[0]["rang"] == 1, refs
assert ok(f"/e/article_fournisseur/{p['id']}")["reference_id"] == r1["id"]

print("4. Un deuxième produit, chez un autre fournisseur, reprend la même boîte commune")
r2 = ok("/e/reference", {"article_id": a["id"], "laboratoire": "Fabricant essai B"})
assert len(ok(f"/e/reference?article_id={a['id']}")) == 2 and r2["rang"] == 2
p2 = ok("/e/article_fournisseur", {"reference_id": r2["id"], "fournisseur_id": four, "conditionnement_id": k1["id"], "rang": 2, "prix_unitaire_ht": 2})
assert p2["conditionnement_id"] == k1["id"]
p3 = ok("/e/article_fournisseur", {"article_id": eco["id"], "fournisseur_id": four, "conditionnement_id": k1["id"], "rang": 3, "prix_unitaire_ht": 1})
assert p3["conditionnement_id"] == k1["id"], "un autre article se sert de la même boîte"
ok(f"/e/article_fournisseur/{p3['id']}", methode="DELETE")

print("5. Conditionnements composés, fixes une fois créés")
carton = ok("/conditionnement", {"texte": "carton de 5 boîtes de 10"})
assert carton["contenu_id"] == k1["id"] and float(carton["quantite"]) == 50 and carton["libelle"] == "Carton de 5 boîtes de 10", carton
assert ok("/conditionnement", {"texte": "carton de 5 x 10"})["id"] == carton["id"]
refuse("ne change pas", f"/e/conditionnement/{k1['id']}", {"nombre": 12}, "PUT")
refuse("existe déjà", "/e/conditionnement", {"forme_id": k1["forme_id"], "nombre": 10})
refuse("Forme de conditionnement inconnue", "/conditionnement", {"texte": "bocal de 3"})
refuse("Décrivez le conditionnement", "/conditionnement", {"texte": "boîte"})

print("5 bis. Délivrance : une par article")
ok(f"/e/article/{a['id']}", {"conditionnement_delivrance_id": k1["id"]}, "PUT")
assert ok(f"/e/article/{a['id']}")["conditionnement_delivrance_id"] == k1["id"]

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
