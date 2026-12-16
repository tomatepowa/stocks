"""Lecture des fichiers officiels (outils/) : règles qui ne passent pas par le serveur."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "outils"))

from collecteur import version_en_sus, version_indications_smr  # noqa: E402
from import_officiel import ajouter_indication, date_iso, etat_en_sus  # noqa: E402

JOUR = "2026-12-14"


def test_liste_en_sus():
    """Historiques réels de l'ATIH (novembre 2026), du plus récent au plus ancien."""
    # Réinscription sans date d'effet, après une radiation : en sus (UCD 9374050).
    assert etat_en_sus([("30/04/2019", "", "inscription"), ("24/11/2017", "01/03/2018", "radiation"), ("24/04/2012", "", "inscription")], JOUR) == (True, "2019-04-30")
    # Radiation sans date d'effet (UCD 9200982).
    assert etat_en_sus([("30/01/2026", "", "radiation"), ("10/05/2005", "", "inscription")], JOUR) == (False, None)
    # LPP : « suppression » vaut radiation (3456019).
    assert etat_en_sus([("01/09/2026", "14/09/2026", "suppression"), ("17/02/2017", "02/03/2017", "inscription")], JOUR) == (False, None)
    # Une radiation ne compte qu'à sa date d'effet (UCD 9003812).
    radiee = [("17/11/2026", "01/12/2026", "radiation"), ("07/08/2024", "", "inscription")]
    assert etat_en_sus(radiee, "2026-11-30")[0] and not etat_en_sus(radiee, "2026-12-01")[0]
    # Radiation d'une indication : le produit reste en sus.
    assert etat_en_sus([("23/10/2024", "", "radiation partielle"), ("28/07/2020", "", "inscription")], JOUR) == (True, "2020-07-28")


def test_dates():
    assert date_iso("43770") == "2019-11-01", "cellule de date d'un .xlsx"
    assert date_iso("01/11/2019") == date_iso("20191101") == "2019-11-01"
    assert date_iso("") is None


def test_indications():
    assert version_indications_smr("Referentiel_LES_SMR_novembre_2026_normalise.xlsx") == (2026, 11)
    assert version_indications_smr("Référentiel_LES_SMR_août_2026_normalise.xlsx") == (2026, 8)
    assert version_indications_smr("referentiel_les_smr_novembre_2026_publication.xlsx") is None, "mis en page : ne se lit pas"
    # Radiée puis réinscrite, dans n'importe quel ordre : une seule ligne, en cours.
    for ordre in (1, -1):
        l = {}
        for ins, debut, fin in [("non", "", "01/01/2026"), ("oui", "01/03/2026", "")][::ordre]:
            ajouter_indication(l, "MCO", "I000034", "9000025", "Cancer", ins, debut, fin)
        assert [(x["inscription"], x["debut"], x["fin"]) for x in l.values()] == [("oui", "2026-03-01", None)]


def test_noms_de_l_atih():
    assert version_en_sus("Historique liste LPP en sus 112026.xls") == (2026, 11)
    assert version_en_sus("Historique liste LPP en sus 08072026_0.xlsx") == (2026, 7)
    assert version_en_sus("historique_liste_lpp_en_sus_012026.xlsx") == (2026, 1)
