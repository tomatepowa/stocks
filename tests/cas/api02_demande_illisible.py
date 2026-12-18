"""Corps d'une demande : ce qui n'est pas lisible est refusé en français, en nommant le champ ; les nombres d'un formulaire
(« 2,5 », « 12 ») sont compris, les textes rognés, un champ vide vaut absent."""
import json
import urllib.error
import urllib.request

from api import BASE, lire, ok, refuse
from cas._aide import PEREMPTION, lien, nouvel_article

CODE = "API02"
TITRE = "Demande illisible : refusée en français, en nommant le champ ; nombres et textes d'un formulaire compris"
THEME = "API"
A_VOIR = ["/documentation : la description de l'API, à lire et à essayer"]


def construire(S):
    art = nouvel_article(S, CODE, "Sérum physiologique", "flacon")
    # Tel qu'un formulaire l'enverrait : des textes, une virgule, des espaces, des champs vides.
    mvt = ok("/reception", {"magasin_destination_id": str(S["mag"]["PIN:RES"]["id"]), "fournisseur_id": S["prix"]["MED-GRP:para500:0"]["fournisseur_id"],
                            "document": f"  BL-{CODE} ", "motif": "",
                            "lignes": [{"article_id": str(art["id"]), "quantite": "12", "prix_unitaire": "2,5", "lot": f" {CODE}-L ", "peremption": PEREMPTION, "gtin": None}]})[0]
    return {"art": art, "mvt": mvt, "_liens": [lien("article", art)]}


def brut(texte, genre="application/json"):
    req = urllib.request.Request(BASE + "/reception", data=texte.encode("utf-8"), method="POST", headers={"Content-Type": genre})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, ""
    except urllib.error.HTTPError as e:
        return e.code, json.load(e)["erreur"]


def verifier(S, R):
    m = lire("mouvement", R["mvt"]["id"])
    assert (m["quantite"], m["prix_unitaire"], m["lot"], m["motif"]) == (12, 2.5, f"{CODE}-L", None), m
    assert brut("{") == (400, "Demande illisible : ce n'est pas du JSON")
    assert brut("[1]") == (400, "Demande illisible : objet JSON attendu")
    assert brut("{}", "text/plain")[0] == 400, "un autre site ne peut pas envoyer de formulaire ici"
    refuse("magasin_destination_id : nombre entier attendu", "/reception", {"magasin_destination_id": "ici", "lignes": []})
    refuse("lignes[1].quantite : nombre attendu", "/reception", {"lignes": [{"quantite": 1}, {"quantite": "deux"}]})
