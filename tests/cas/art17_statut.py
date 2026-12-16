"""ART17 : le statut d'un article dit s'il se commande, se réceptionne et se délivre ; remplacé, le refus donne son remplaçant."""
from api import creer, lire, lister, modifier, ok, refuse, un
from cas._aide import PEREMPTION, lien, nouvel_article, page, recevoir, sortir

CODE = "ART17"
TITRE = "Statut d'article : déréférencé, il s'épuise sans se recommander ; suspendu, il ne se délivre plus ; archivé seulement sans stock"
THEME = "Articles"
A_VOIR = ["Liste des articles : statut à côté du nom, filtres d'un clic au-dessus de la liste latérale (« Déréférencé », « Suspendu »…)",
          "Réglages › Statuts des articles : ce que chaque statut permet"]


def construire(S):
    f = S["four"]["grossiste"]["id"]
    ids = {}
    for cle, nom in (("ancien", "Ancien dosage comprimé"), ("nouveau", "Nouveau dosage comprimé"), ("suspendu", "Lot en cause comprimé"), ("vide", "Jamais reçu comprimé")):
        ids[cle] = nouvel_article(S, CODE, nom, "comprimé")["id"]
        creer("article_fournisseur", article_id=ids[cle], fournisseur_id=f, prix_unitaire_ht=1)
        if cle != "vide":
            recevoir(S, "PIN:RES", ids[cle], 50, f, 1, f"{CODE}-{cle}", lot=f"{CODE}-{cle}", peremption=PEREMPTION)
    # Commandes préparées avant le changement de statut : l'une attend sa livraison, l'autre n'est pas validée.
    attendue, brouillon = (_commander(S, ids["ancien"], f) for _ in range(2))
    ok(f"/commandes/{attendue}/valider", {})
    modifier("article", ids["ancien"], statut="remplacement", remplace_par_id=ids["nouveau"])
    modifier("article", ids["suspendu"], statut="suspendu")
    modifier("article", ids["vide"], statut="archive")
    return {**ids, "f": f, "brouillon": brouillon, "_liens": [page("#statut_article", "Statuts des articles"), lien("article", lire("article", ids["ancien"]))]}


def _commander(S, article, f):
    return ok("/commandes", {"magasin_id": S["mag"]["PIN:RES"]["id"], "etablissement_id": S["etab"]["PIN"]["id"], "nouvelle": True,
                             "lignes": [{"article_id": article, "fournisseur_id": f, "nombre": 1, "prix_unitaire": 1}]})[0]["id"]


def verifier(S, R):
    uf, mag = S["uf"]["PIN:MED"]["id"], S["mag"]["PIN:RES"]["id"]
    ligne = lambda cle: {"article_id": R[cle], "quantite": 1, "magasin_source_id": mag, "lot": f"{CODE}-{cle}"}

    # En remplacement : ne se commande plus (ni nouvelle commande, ni validation), se reçoit encore et s'épuise.
    refuse("remplacé par", "/commandes", {"magasin_id": mag, "etablissement_id": S["etab"]["PIN"]["id"],
                                           "lignes": [{"article_id": R["ancien"], "fournisseur_id": R["f"], "nombre": 1, "prix_unitaire": 1}]})
    refuse("ne se commande plus", f"/commandes/{R['brouillon']}/valider", {})
    recevoir(S, "PIN:RES", R["ancien"], 1, R["f"], 1, f"{CODE}-reliquat", lot=f"{CODE}-ancien", peremption=PEREMPTION)
    sortir(S, "PIN:RES", "PIN:MED", R["ancien"], 1, lot=f"{CODE}-ancien")
    refuse("l'article qui le remplace", f"/e/article/{R['nouveau']}", {"statut": "remplacement"}, "PUT")
    refuse("ne se remplacent pas", f"/e/article/{R['nouveau']}", {"remplace_par_id": R["ancien"]}, "PUT")

    # Suspendu : ni vers une UF, ni vers l'armoire d'un service ; il reste au stock, qui peut se détruire ou se renvoyer.
    refuse("ne se délivre plus", "/bon", {"type": "sortie", "uf_id": uf, "lignes": [ligne("suspendu")]})
    refuse("ne se délivre plus", "/bon", {"type": "transfert", "magasin_destination_id": S["mag"]["PIN:ARM-MED"]["id"], "lignes": [ligne("suspendu")]})
    delivrables = {a["id"] for a in lister("article", _permet="delivrable", q=CODE, limit=100)}
    assert R["ancien"] in delivrables and R["suspendu"] not in delivrables

    # Archivé : « actif » suit, jamais saisi ; impossible tant qu'il en reste.
    assert lire("article", R["vide"])["actif"] is False and lire("article", R["suspendu"])["actif"] is True
    refuse("en stock", f"/e/article/{R['suspendu']}", {"statut": "archive"}, "PUT")
    refuse("ne se réceptionne plus", "/reception", {"magasin_destination_id": mag, "fournisseur_id": R["f"], "document": f"{CODE}-X",
                                                     "lignes": [{"article_id": R["vide"], "quantite": 1, "prix_unitaire": 1, "lot": "X", "peremption": PEREMPTION}]})

    # Un statut se crée ; un article qui le porte l'empêche de disparaître.
    s = un("statut_article", code="suspendu")
    refuse("", f"/e/statut_article/{s['id']}", None, "DELETE")
