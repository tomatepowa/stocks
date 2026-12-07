"""Mise à jour d'EUDAMED par différence : seuls les dispositifs ajoutés, modifiés ou disparus du fichier sont écrits, datés
(nouveau le…, modifié le…) ; le bilan de l'import est noté. Rejoue l'extrait réel : un dispositif disparaît puis revient,
un autre passe de sa déclaration au règlement à celle à la directive (ligne réelle d'EUDAMED) puis revient ; un gros
changement (la moitié du fichier) reconstruit la table à côté avant de l'échanger."""
import gzip
import json
import pathlib
import urllib.parse

from api import ok

CODE = "COD02"
TITRE = "EUDAMED mis à jour par différence : ajouts, modifications, disparitions datés et comptés"
THEME = "Codes"
A_VOIR = ["Fiche d'un produit dont le code-barres est un dispositif d'EUDAMED : « nouveau dans EUDAMED le … » ou "
          "« modifié dans EUDAMED le … » après une mise à jour qui l'a touché"]

ICI = pathlib.Path(__file__).resolve().parents[1] / "referentiels"
DISPARU = "08032248510456"
CHANGE = "04260502642993"


def identifier(code):
    return ok(f"/identifier?en_ligne=non&code={urllib.parse.quote(code)}")["eudamed"]


def importer(entete, lignes):
    ok("/officiel/import", {**entete, "etape": "debut", "lignes": lignes})
    return next(i for i in ok("/officiel/import", {**entete, "etape": "fin", "lignes": []}) if i["source"] == "ref_eudamed")


def construire(S):
    return {}


def verifier(S, R):
    extrait = json.load(gzip.open(ICI / "ref_eudamed.json.gz", "rt", encoding="utf-8"))
    doublon = json.loads((ICI / "eudamed_doublon.json").read_text(encoding="utf-8"))["ligne"]
    lignes = extrait["lignes"]
    entete = {k: extrait[k] for k in ("table", "libelle", "version", "fichier")}
    assert doublon["primary_di"] == CHANGE and any(l["primary_di"] == DISPARU for l in lignes)

    # Rien de changé : rien d'écrit.
    b = importer(entete, lignes)
    assert (b["lignes"], b["ajoutees"], b["modifiees"], b["retirees"]) == (len(lignes), 0, 0, 0), b

    # Un dispositif disparaît du fichier : supprimé ; les autres ne bougent pas.
    b = importer(entete, [l for l in lignes if l["primary_di"] != DISPARU])
    assert (b["lignes"], b["ajoutees"], b["modifiees"], b["retirees"]) == (len(lignes) - 1, 0, 0, 1), b
    assert identifier(DISPARU) is None

    # Il revient, et un autre change de déclaration : un ajout et une modification, datés du jour.
    b = importer(entete, [doublon if l["primary_di"] == CHANGE else l for l in lignes])
    assert (b["lignes"], b["ajoutees"], b["modifiees"], b["retirees"]) == (len(lignes), 1, 1, 0), b
    revenu, change = identifier(DISPARU), identifier(CHANGE)
    assert revenu["ajoute_le"] and revenu["modifie_le"] is None, revenu
    assert change["legislation"].startswith("MDD") and change["modifie_le"] and change["ajoute_le"] is None, change

    # Gros changement (la moitié du fichier disparaît) : nouvelle table construite à côté, indexée, puis échangée avec
    # l'ancienne ; les dates des dispositifs restants sont gardées.
    partis = [l["primary_di"] for l in lignes if l["primary_di"] not in (DISPARU, CHANGE, "05600434540209")][:4]
    b = importer(entete, [doublon if l["primary_di"] == CHANGE else l for l in lignes if l["primary_di"] not in partis])
    assert (b["lignes"], b["ajoutees"], b["modifiees"], b["retirees"]) == (len(lignes) - 4, 0, 0, 4), b
    assert identifier(partis[0]) is None
    assert identifier(DISPARU)["ajoute_le"] == revenu["ajoute_le"] and identifier(CHANGE)["modifie_le"] == change["modifie_le"]
    assert [x["primary_di"] for x in ok("/officiel/recherche?type=eudamed&q=OFB010210G")] == ["05600434540209"], "index refaits"

    # Retour à l'extrait : les dispositifs partis reviennent, la déclaration au règlement aussi.
    b = importer(entete, lignes)
    assert (b["lignes"], b["ajoutees"], b["modifiees"], b["retirees"]) == (len(lignes), 4, 1, 0), b
    assert identifier(partis[0])["ajoute_le"] and identifier(CHANGE)["legislation"].startswith("MDR")
