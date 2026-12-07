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
