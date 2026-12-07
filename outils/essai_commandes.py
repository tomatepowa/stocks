"""Essai des commandes fournisseurs par l'API : besoins, création, validation, réception partielle, reliquat,
refus attendus. Laisse ses commandes dans la base de dev.

Usage : python -I -X utf8 outils/essai_commandes.py [http://127.0.0.1:8090]
"""
import json
import sys
import urllib.error
import urllib.request

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8090").rstrip("/") + "/api"


def appeler(chemin, corps=None, methode=None):
    req = urllib.request.Request(f"{BASE}{chemin}", data=None if corps is None else json.dumps(corps).encode("utf-8"),
                                 method=methode, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read().decode("utf-8") or "null")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))["erreur"]


def ok(chemin, corps=None, methode=None):
    statut, r = appeler(chemin, corps, methode)
    assert statut < 300, (chemin, statut, r)
    return r


def refuse(extrait, chemin, corps=None, methode=None):
    statut, r = appeler(chemin, corps, methode)
    assert statut >= 400 and extrait in r, (chemin, statut, r)
    print("  refusé comme prévu :", r)


mag = next(m for m in ok("/e/magasin?_livrable=oui&type=pui") if m["role"] == "reserve")
ctx = {"magasin_id": mag["id"], "etablissement_id": mag["etablissement_id"]}
url = f"/achats?magasin_id={mag['id']}&etablissement_id={mag['etablissement_id']}"

besoins = ok(url)
assert all(float(a["besoin"]) > 0 for a in besoins["lignes"])
print(f"{besoins['total']} articles à commander pour {mag['_etiquette']}, catalogue : {ok(url + '&catalogue=oui')['total']}")

# Un article sans lot obligatoire ni stupéfiant de préférence : on prend les deux premiers d'un même fournisseur.
par_four = {}
for a in ok(url + "&catalogue=oui")["lignes"]:
    if a["offres"] and not a["stupefiant"]:
        par_four.setdefault(a["offres"][0]["fournisseur_id"], []).append(a)
f1, f2 = sorted(par_four, key=lambda f: -len(par_four[f]))[:2]
ligne = lambda a, n: {"article_id": a["id"], "fournisseur_id": a["offres"][0]["fournisseur_id"],
                      "conditionnement_id": a["offres"][0]["conditionnement_id"], "nombre": n}
a1, a2, a3 = par_four[f1][0], par_four[f1][1], par_four[f2][0]
crees = ok("/commandes", {**ctx, "lignes": [ligne(a1, 4), ligne(a2, "2"), ligne(a3, 1)]})
assert len(crees) == 2 and all(c["statut"] == "brouillon" for c in crees)
print("créées :", ", ".join(f"{c['code']} {c['fournisseur']} ({c['lignes']} lignes, {c['montant']} €)" for c in crees))
cde = next(c for c in crees if c["lignes"] == 2)
autre = next(c for c in crees if c["lignes"] == 1)

# Compléter la commande en préparation : la quantité s'ajoute.
ok("/commandes", {"commande_id": cde["id"], "lignes": [ligne(a1, 1)]})
d = ok(f"/commandes/{cde['id']}")
l1 = next(l for l in d["lignes"] if l["article_id"] == a1["id"])
l2 = next(l for l in d["lignes"] if l["article_id"] == a2["id"])
assert float(l1["nombre"]) == 5, l1
apres = next(a for a in ok(url + "&catalogue=oui")["lignes"] if a["id"] == a1["id"])
assert float(apres["en_commande"]) - float(a1["en_commande"]) == float(l1["quantite"])


def recevoir(l, quantite, **plus):
    magasin = ok(f"/e/magasin?_reception={l['article_id']}&etablissement_id={ctx['etablissement_id']}")[0]["id"]
    return {"magasin_destination_id": magasin, "fournisseur_id": d["fournisseur_id"], "document": "ESSAI",
            "lignes": [{"article_id": l["article_id"], "quantite": quantite, "prix_unitaire": l["prix_unitaire"] or 1,
                        "lot": f"ESSAI{l['id']}", "peremption": "2029-06-30", "commande_ligne_id": l["id"], **plus}]}


refuse("pas validée", "/reception", recevoir(l1, 1))
ok(f"/commandes/{cde['id']}/valider", {})
refuse("ne changent plus", f"/e/commande_ligne/{l1['id']}", {"nombre": 9}, "PUT")
refuse("soldez la ligne", f"/e/commande_ligne/{l1['id']}", methode="DELETE")
refuse("annulez-la", f"/e/commande/{cde['id']}", methode="DELETE")
refuse("autre article", "/reception", {**recevoir(l2, 1), "lignes": [{**recevoir(l2, 1)["lignes"][0], "commande_ligne_id": l1["id"]}]})
assert cde["id"] in [c["id"] for c in ok("/commandes/attendues")]

if l1["conditionnement_id"]:
    k = ok(f"/e/conditionnement/{l1['conditionnement_id']}")
    # Le contenu d'un niveau peut changer : la commande validée garde celui qu'elle a utilisé.
    ok(f"/e/conditionnement/{k['id']}", {"nombre": float(k["nombre"]) + 5}, "PUT")
    assert ok(f"/e/commande_ligne/{l1['id']}")["contenance"] == l1["contenance"], "contenance figée à la validation"
    ok(f"/e/conditionnement/{k['id']}", {"nombre": float(k["nombre"])}, "PUT")
refuse("ne changent plus", f"/e/article/{l1['article_id']}", {"unite_stock": "essai"}, "PUT")

# Remise en préparation possible tant que rien n'est reçu.
ok(f"/commandes/{cde['id']}/reprendre", {})
ok(f"/commandes/{cde['id']}/valider", {})

# Réception partielle, puis le reste soldé.
r = ok("/reception", recevoir(l1, l1["contenance"]))
d = ok(f"/commandes/{cde['id']}")
assert d["statut"] == "partielle" and float(next(l for l in d["lignes"] if l["id"] == l1["id"])["reste"]) == float(l1["quantite"]) - float(l1["contenance"])
refuse("soldez plutôt", f"/commandes/{cde['id']}/annuler", {})

# Renvoi au fournisseur lié à la ligne : elle redevient à livrer en entier.
m = r[0]
ok("/e/mouvement", {"type": "retour_fournisseur", "article_id": m["article_id"], "quantite": m["quantite"], "lot": m["lot"],
                    "magasin_source_id": m["magasin_destination_id"], "emplacement_source_id": m["emplacement_destination_id"],
                    "fournisseur_id": m["fournisseur_id"], "commande_ligne_id": l1["id"], "motif": "Essai"})
assert ok(f"/commandes/{cde['id']}")["statut"] == "validee"

ok("/reception", recevoir(l1, l1["quantite"], lot="ESSAI-B"))
assert ok(f"/commandes/{cde['id']}")["statut"] == "partielle"
ok(f"/commandes/{cde['id']}/solder", {})
assert ok(f"/commandes/{cde['id']}")["statut"] == "terminee"
assert cde["id"] not in [c["id"] for c in ok("/commandes/attendues")]

# Retour d'une ligne reçue : avec remplacement refusé si la ligne est soldée, jamais plus que ce qui a été reçu.
def renvoyer(m, quantite, **plus):
    return {"type": "retour_fournisseur", "fournisseur_id": m["fournisseur_id"], "motif": "Essai", "lignes": [
        {"article_id": m["article_id"], "quantite": quantite, "lot": m["lot"], "peremption": m["peremption"], "retour_de_id": m["id"],
         "magasin_source_id": m["magasin_destination_id"], "emplacement_source_id": m["emplacement_destination_id"],
         "proprietaire_id": m["proprietaire_destination_id"], **plus}]}


recus = ok(f"/e/mouvement?type=reception&commande_id={cde['id']}")
assert len(recus) == 2, recus
m = next(x for x in recus if x["lot"] == "ESSAI-B")
refuse("ne correspond pas", "/bon", renvoyer(m, 1, retour_de_id=next(x["id"] for x in recus if x is not m)))
ok("/bon", renvoyer(m, 1, commande_ligne_id=l1["id"]))
assert ok(f"/commandes/{cde['id']}")["statut"] == "partielle"
ok(f"/e/commande_ligne/{l1['id']}", {"soldee": True}, "PUT")
assert ok(f"/commandes/{cde['id']}")["statut"] == "terminee"
refuse("sans remplacement", "/bon", renvoyer(m, 1, commande_ligne_id=l1["id"]))
# Autre stock du même lot, hors commande : c'est la quantité reçue qui limite le retour, pas le stock.
ok("/e/mouvement", {"type": "reception", "article_id": m["article_id"], "quantite": m["quantite"], "lot": m["lot"], "peremption": m["peremption"],
                    "magasin_destination_id": m["magasin_destination_id"], "emplacement_destination_id": m["emplacement_destination_id"],
                    "proprietaire_destination_id": m["proprietaire_destination_id"], "fournisseur_id": m["fournisseur_id"], "prix_unitaire": m["prix_unitaire"]})
refuse("pas encore renvoyé", "/bon", renvoyer(m, float(m["quantite"])) if float(m["quantite"]) > 1 else renvoyer(m, 1))
ok("/bon", renvoyer(m, float(m["quantite"]) - 1)) if float(m["quantite"]) > 1 else None
d = ok(f"/commandes/{cde['id']}")
assert d["statut"] == "terminee" and len(d["retours"]) >= 2, d["retours"]
ok(f"/e/commande_ligne/{l1['id']}", {"soldee": False}, "PUT")
assert ok(f"/commandes/{cde['id']}")["statut"] == "partielle"

# Reçu en partie, le reste n'arrivera pas : dit en même temps que la réception.
ok(f"/e/commande_ligne/{l2['id']}", {"soldee": False}, "PUT")
ok("/reception", {**recevoir(l2, 1), "solder": [l2["id"]]})
l = next(l for l in ok(f"/commandes/{cde['id']}")["lignes"] if l["id"] == l2["id"])
assert l["soldee"] and float(l["recu"]) == 1 and float(l["reste"]) == 0, l

# Une commande en préparation se supprime, lignes comprises.
ok(f"/e/commande/{autre['id']}", methode="DELETE")

# Stupéfiants à part.
stup = [a for a in ok(url + "&catalogue=oui")["lignes"] if a["stupefiant"] and a["offres"]]
if stup:
    s = stup[0]
    f = s["offres"][0]["fournisseur_id"]
    melange = ok("/commandes", {**ctx, "lignes": [ligne(s, 1), {**ligne(a1, 1), "fournisseur_id": f}]})
    assert len(melange) == 2
    refuse("à part", "/commandes", {"commande_id": melange[0]["id"], "lignes": [ligne(s, 1), ligne(a1, 1)]})
    for c in melange:
        ok(f"/e/commande/{c['id']}", methode="DELETE")
print("Tout est conforme.")
