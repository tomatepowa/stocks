"""Le filtre de période, commun aux listes et aux pages : raccourcis du calendrier et glissants, flèches, libellé ; ses bornes
filtrent la colonne de date comme la case de l'en-tête (`web/periode.js`)."""
import datetime

from api import ok, qs
from cas._aide import lien, nouvel_article, page, recevoir
from front import scenario

CODE = "LST03"
TITRE = "Période : « ‹ Décembre 2026 › », raccourcis (cette semaine, 30 derniers jours…), flèches sans trou ni recouvrement"
THEME = "Listes"
A_VOIR = ["Historique du stock : « Ce mois-ci », puis ‹ : le mois d'avant ; la case « Le » dit la même période",
          "Stock : « Périmés », « 3 prochains mois » ; Commandes : « Créée le » ou « Livraison prévue »",
          "Calendrier : un jour, puis un second : toute la période entre les deux"]

FONCTIONS = [("grille.js", "jourUtc"), *(("parametres.js", n) for n in ("dateReference", "moisAlerte", "limitePeremption")),
             *(("periode.js", n) for n in ("CALENDAIRES", "GLISSANTES", "GLISSANTES_A_VENIR", "decalerJours", "decalerMois", "bornesCode", "ecrireBornes",
                                           "resoudrePeriode", "lireBornesPeriode", "joursPeriode", "nomPeriode", "decalerPeriode", "nomCode", "libellePeriode"))]


def construire(S):
    art = nouvel_article(S, CODE, "Ondansétron 4 mg ampoule", "ampoule")
    recevoir(S, "PIN:RES", art["id"], 5, S["four"]["grossiste"]["id"], 1, f"{CODE} BL", lot=f"{CODE}-A", peremption="2030-03-31")
    return {"article": art["id"], "_liens": [lien("article", art), page("#mouvement?:le=mois", "Mouvements du mois"), page("#stock?:peremption=depasse", "Périmés")]}


def js(code):
    return scenario(code, FONCTIONS)


def verifier(S, R):
    # Samedi 19 décembre 2026 : bornes des raccourcis (premier jour, lendemain du dernier).
    codes = ["jour", "hier", "demain", "semaine", "mois", "trimestre", "annee", "7j", "30j", "3m", "12m", "7j_a_venir", "3m_a_venir", "depasse", "vide", ""]
    assert dict(zip(codes, js(f"return {codes!r}.map((c) => resoudrePeriode(c, '2026-12-19'));"))) == {
        "jour": ">=2026-12-19 <2026-12-20", "hier": ">=2026-12-18 <2026-12-19", "demain": ">=2026-12-20 <2026-12-21",
        "semaine": ">=2026-12-14 <2026-12-21", "mois": ">=2026-12-01 <2027-01-01", "trimestre": ">=2026-10-01 <2027-01-01",
        "annee": ">=2026-01-01 <2027-01-01", "7j": ">=2026-12-13 <2026-12-20", "30j": ">=2026-11-20 <2026-12-20",
        "3m": ">=2026-09-20 <2026-12-20", "12m": ">=2025-12-20 <2026-12-20", "7j_a_venir": ">=2026-12-19 <2026-12-26",
        "3m_a_venir": ">=2026-12-19 <2027-03-20", "depasse": "<2026-12-19", "vide": "vide", "": ""}
    # Fins de mois, dimanche (la semaine commence le lundi), premier trimestre.
    assert js("return [decalerMois('2026-03-31', -1), decalerMois('2026-12-31', 2), resoudrePeriode('semaine', '2026-12-20'), resoudrePeriode('trimestre', '2027-02-10')];") == [
        "2026-02-28", "2027-02-28", ">=2026-12-14 <2026-12-21", ">=2027-01-01 <2027-04-01"]
    # Flèches : la période d'avant touche celle-ci ; on revient au code ; rien après aujourd'hui, sauf pour une date à venir.
    assert js("""const j = '2026-12-19', avant = decalerPeriode('mois', -1, j);
      return [avant, decalerPeriode(avant, 1, j), decalerPeriode('mois', 1, j), decalerPeriode('mois', 1, j, true), decalerPeriode('jour', -1, j),
        decalerPeriode('trimestre', -1, j), decalerPeriode('7j', -1, j), decalerPeriode('3m', -1, j), decalerPeriode('', -1, j), decalerPeriode('depasse', -1, j)];""") == [
        ">=2026-11-01 <2026-12-01", "mois", None, ">=2027-01-01 <2027-02-01", "hier",
        ">=2026-07-01 <2026-10-01", ">=2026-12-06 <2026-12-13", ">=2026-06-20 <2026-09-20", None, None]
    # Ce que dit le bouton.
    libelles = {"": "Toutes les dates", "mois": "Décembre 2026", "trimestre": "4e trimestre 2026", "annee": "2026", "30j": "30 derniers jours", "jour": "Aujourd'hui",
                "depasse": "Périmés", ">=2027-01-01 <2027-04-01": "1er trimestre 2027", ">=2026-12-01 <2026-12-16": "1 – 15 déc. 2026", ">=2026-12-01": "Depuis le 1 déc. 2026"}
    assert dict(zip(libelles, js(f"return {list(libelles)!r}.map((v) => libellePeriode(v, '2026-12-19', 'peremption'));"))) == libelles
    assert js("return ['>=2026-12-01 <2027-01-01', '>=2026-12-01 <2026-12-16', ''].map(nomPeriode);") == ["2026-12", "2026-12-01_2026-12-15", "toutes-dates"]
    # En base : la réception du cas est d'aujourd'hui, ni d'hier ni d'un mois passé.
    auj = datetime.date.today().isoformat()
    bornes = js(f"return ['jour', 'semaine', 'mois', '7j', '12m', 'hier'].map((c) => resoudrePeriode(c, '{auj}'));")
    assert [len(ok("/e/mouvement" + qs(article_id=R["article"], **{":le": b}))) for b in bornes] == [1, 1, 1, 1, 1, 0]
