"""Aides communes aux cas."""
from api import lire


def lien(entite, fiche, texte=None):
    """Lien vers une fiche, pour la page « Cas d'essai » : adresse lisible par le code quand il existe."""
    code = fiche.get("code")
    return {"texte": texte or " ".join(x for x in (code, fiche.get("designation") or fiche.get("libelle")
                                                   or fiche.get("raison_sociale")) if x),
            "href": f"#{entite}/{code or fiche['id']}"}


def page(href, texte):
    """Lien vers une page outil (#registre, #vue_stock…)."""
    return {"texte": texte, "href": href}


def relire(entite, fiche):
    return lire(entite, fiche["id"])


PEREMPTION = "2029-06-30"


def recevoir(S, mag, article, quantite, fournisseur, prix, document, **ligne):
    """Réception d'une ligne dans un magasin (clé de S["mag"]) ; rend le mouvement créé."""
    from api import ok
    return ok("/reception", {"magasin_destination_id": S["mag"][mag]["id"] if isinstance(mag, str) else mag,
                             "fournisseur_id": fournisseur, "document": document,
                             "lignes": [{"article_id": article, "quantite": quantite, "prix_unitaire": prix, **ligne}]})[0]
