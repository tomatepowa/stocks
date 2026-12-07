"""Cas d'usage de la base d'essai. Un fichier par cas, nommé d'après son code (`cmd01_….py`), qui définit :

  CODE      code du cas, écrit dans les libellés de ce qu'il crée (« CMD01 ») : on le retrouve en le tapant
            dans n'importe quelle liste ;
  TITRE     ce que montre le cas, en une ligne ;
  THEME     rubrique (Organisation, Articles, Conditionnements, Tarifs, Commandes, Réceptions, Bons, Lots,
            Stupéfiants, Valorisation, Inventaires, Rapports…) ;
  A_VOIR    ce qu'on doit constater à l'écran (liste de phrases) ;
  construire(S)  crée le cas dans la base (S : le socle) et rend un dictionnaire de ce qu'il a créé ;
  verifier(S, R) vérifie le résultat attendu (R : ce que construire a rendu), y compris les refus.

`construire` est lancé une fois, au chargement de la base ; `verifier` par les tests, autant de fois qu'on veut :
il ne doit donc rien laisser derrière lui (seuls des appels refusés, ou des lectures).
"""
import importlib
import pkgutil
from pathlib import Path


def tous():
    """Modules des cas, dans l'ordre de leur nom de fichier."""
    dossier = Path(__file__).parent
    return [importlib.import_module(f"cas.{m.name}") for m in sorted(pkgutil.iter_modules([str(dossier)]), key=lambda m: m.name)
            if not m.name.startswith("_")]
