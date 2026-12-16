"""Séjour suivi par les messages du dossier patient : préadmission, entrée, mutations (annulée, insérée après coup, corrigée),
sortie annulée puis refaite. L'UF vient de la correspondance des codes ; un code inconnu n'arrête rien."""
from api import creer, lister, modifier, ok, un
from cas._aide import lien, page
from hl7 import accepte, adt, envoyer, pid

CODE = "DPI01"
TITRE = "Un séjour reçu du dossier patient : préadmission, entrée, mutation annulée, mutation insérée après coup, sortie ; UF retrouvée par correspondance"
THEME = "Dossier patient"
A_VOIR = ["Séjours : DPI01-100, DPIUN Alice, en médecine (chambre 12, lit A) ; ses mouvements, dont la mutation annulée",
          "Échanges avec le dossier patient : un code d'UF « DPI01-X » reste à faire correspondre"]

APP = "DPI01APP"


def construire(S):
    cnx = creer("connexion", etablissement_id=S["etab"]["PIN"]["id"], libelle=f"{CODE} dossier patient d'essai", application=APP)
    assert not cnx["actif"], "une connexion naît inactive"
    assert envoyer(adt(APP, "0", "A01"))[0] == "AR"
    modifier("connexion", cnx["id"], actif=True)
    ufs = {"DPI01-MED": "PIN:MED", "DPI01-BLOC": "PIN:BLOC"}
    for code, uf in ufs.items():
        creer("uf_externe", connexion_id=cnx["id"], code_externe=code, uf_id=S["uf"][uf]["id"])

    p = pid("DPI01-1", "DPIUN", "Alice", nda="DPI01-100")
    etapes = {}

    def mvt(num, ev, le, uf, zbe, ch="", lit="", action="INSERT", histo="N", origine="", envoye=None, nature="HMS"):
        accepte(adt(APP, num, ev, p, {2: "I", 3: f"{uf}^{ch}^{lit}", 19: "DPI01-V1"},
                    {1: zbe, 2: le, 4: action, 5: histo, 6: origine, 7: f"Médecine^^^^^^^^^{uf}", 9: nature}, le=envoye or le))
        s = un("sejour", numero="DPI01-100")
        etapes[num] = [s["statut"], s["_l_uf_id"], s["chambre"], s["lit"], (s["entree_le"] or "")[:16], (s["sortie_le"] or "")[:16]]

    mvt("1", "A05", "20261205090000", "DPI01-MED", "Z0")
    mvt("2", "A01", "20261205100000", "DPI01-MED", "Z1", "12", "A")
    mvt("3", "A02", "20261206080000", "DPI01-BLOC", "Z2", "B1")
    mvt("4", "A12", "20261206080000", "DPI01-BLOC", "Z2", "B1", action="CANCEL", origine="A02", envoye="20261206083000")
    mvt("5", "A02", "20261207080000", "DPI01-X", "Z3", "30", "C")
    # Mouvement inséré a posteriori, avant le dernier : il ne change pas l'unité du moment.
    mvt("6", "A02", "20261206180000", "DPI01-BLOC", "Z4", "B2", histo="Y", envoye="20261207090000")
    # Retour en médecine ; la date est ensuite corrigée (Z99).
    mvt("7", "A02", "20261208080000", "DPI01-MED", "Z5", "12", "A")
    mvt("8", "Z99", "20261208100000", "DPI01-MED", "Z5", "12", "A", action="UPDATE", origine="A02", envoye="20261208110000")
    mvt("9", "A03", "20261209100000", "DPI01-MED", "Z6", "12", "A")
    mvt("10", "A13", "20261209100000", "DPI01-MED", "Z6", "12", "A", action="CANCEL", origine="A03", envoye="20261209120000")
    s = un("sejour", numero="DPI01-100")
    return {"connexion": cnx["id"], "etapes": etapes, "sejour": s["id"], "p": p,
            "_liens": [lien("sejour", s, "Séjour DPI01-100"), page("#echanges", "Échanges avec le dossier patient")]}


def verifier(S, R):
    med, bloc = (f"{S['uf'][u]['code']} – {S['uf'][u]['libelle']}" for u in ("PIN:MED", "PIN:BLOC"))
    e, entree, rien = R["etapes"], "2026-12-05T10:00", ""
    assert e["1"][:2] == ["prevu", med], e["1"]
    assert e["2"] == ["en_cours", med, "12", "A", entree, rien], e["2"]
    assert e["3"] == ["en_cours", bloc, "B1", None, entree, rien], e["3"]
    assert e["4"] == e["2"], e["4"]
    assert e["5"] == ["en_cours", None, "30", "C", entree, rien], "code d'UF inconnu : le séjour suit, sans UF"
    assert e["6"] == e["5"], e["6"]
    assert e["7"] == e["2"] and e["8"] == e["2"]
    assert e["9"][0] == "sorti" and e["9"][5] == "2026-12-09T10:00", e["9"]
    assert e["10"] == e["2"], e["10"]

    m = {x["identifiant"]: x for x in lister("sejour_mouvement", sejour_id=R["sejour"])}
    assert {k for k, x in m.items() if x["annule"]} == {"Z2", "Z6"}
    assert m["Z5"]["le"].startswith("2026-12-08T10:00"), m["Z5"]

    # Le même message renvoyé (acquittement perdu) : accepté, sans rien changer.
    avant = lister("sejour_mouvement", sejour_id=R["sejour"])
    accepte(adt(APP, "2", "A01", {int(k): v for k, v in R["p"].items()}, {2: "I", 3: "DPI01-MED^12^A", 19: "DPI01-V1"},
                {1: "Z1", 2: "20261205100000", 4: "INSERT", 5: "N", 6: "", 7: "Médecine^^^^^^^^^DPI01-MED", 9: "HMS"}, le="20261205100000"))
    assert lister("sejour_mouvement", sejour_id=R["sejour"]) == avant

    # Le code inconnu est signalé ; le rattacher met à jour les séjours passés, sans rejouer les messages.
    x = next(u for u in ok("/echanges")["uf"] if u["connexion_id"] == R["connexion"])
    assert (x["code_externe"], x["libelle_externe"], x["sejours"]) == ("DPI01-X", "Médecine", 1), x
