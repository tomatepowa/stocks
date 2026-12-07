"""Chaque cas d'usage de la base d'essai vérifie son résultat (tests/cas/)."""
import pytest

import cas

CAS = cas.tous()


def _param(m):
    marques = []
    if getattr(m, "ANOMALIE", None):
        # Anomalie connue : le test échoue tant qu'elle n'est pas corrigée ; s'il réussit, il faut retirer ANOMALIE.
        marques.append(pytest.mark.xfail(reason=m.ANOMALIE, strict=True))
    return pytest.param(m, id=f"{m.CODE} {m.TITRE}", marks=marques)


@pytest.mark.parametrize("m", [_param(m) for m in CAS])
def test_cas(etat, m):
    if m.CODE in etat["erreurs"]:
        pytest.fail(f"construction du cas en échec : {etat['erreurs'][m.CODE]}", pytrace=False)
    if m.CODE not in etat["R"]:
        pytest.skip("cas non construit dans cette base (tests/base.py --cas=…)")
    m.verifier(etat["S"], etat["R"][m.CODE])


def test_codes_uniques():
    codes = [m.CODE for m in CAS]
    assert len(codes) == len(set(codes)), f"codes de cas en double : {codes}"
    for m in CAS:
        assert m.__name__.split(".")[-1].upper().startswith(m.CODE), f"{m.__name__} : le nom du fichier commence par son code"
        assert m.TITRE and m.THEME and m.A_VOIR, f"{m.CODE} : TITRE, THEME et A_VOIR obligatoires"
