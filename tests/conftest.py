"""Tests fonctionnels contre l'API, sur la base d'essai.

Lancer : python -I -X utf8 -m pytest tests
  - la base d'essai est celle notée par le dernier `tests/base.py` (tests/.etat/base.json) ;
  - sans elle, ou avec STOCKS_RECHARGER=1, la base est d'abord remise à zéro et rechargée.
"""
import os
import sys
from pathlib import Path

import pytest

ICI = Path(__file__).resolve().parent
sys.path.insert(0, str(ICI))

import base  # noqa: E402


@pytest.fixture(scope="session")
def etat():
    if os.environ.get("STOCKS_RECHARGER") == "1" or not base.ETAT.exists():
        base.vider()
        base.importer_referentiels()
        base.charger()
    else:
        base.attendre_serveur()
        base.api.se_connecter()
    return base.lire_etat()


def pytest_terminal_summary(terminalreporter):
    """Résumé en français, cas par cas."""
    rep = terminalreporter
    echecs = [r for r in rep.stats.get("failed", [])]
    connues = rep.stats.get("xfailed", [])
    corrigees = rep.stats.get("xpassed", [])
    rep.write_sep("=", "Résumé")
    rep.write_line(f"{len(rep.stats.get('passed', []))} réussis, {len(echecs)} en échec, "
                   f"{len(connues)} anomalies connues, {len(corrigees)} anomalies corrigées depuis")
    for r in echecs:
        message = str(r.longrepr.reprcrash.message if hasattr(r.longrepr, "reprcrash") and r.longrepr.reprcrash else r.longrepr)
        rep.write_line(f"  ÉCHEC  {r.nodeid.split('::')[-1]} : {message.splitlines()[0][:220]}")
