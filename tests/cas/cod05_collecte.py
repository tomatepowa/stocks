"""COD05 : mises à jour des référentiels officiels reçues du collecteur."""
import copy
import gzip
import json
import pathlib

from api import ok, refuse

CODE = "COD05"
TITRE = "Nouvelle version d'un référentiel : comparée à celle en place, elle attend la validation ; ses effets sur nos articles sont listés"
THEME = "Codes"
A_VOIR = ["Référentiels › Mises à jour des référentiels : une version « Essai COD05 » de la LPP à valider, avec le tarif qui change pour un DMI ; "
          "« Écarter » ou « Appliquer »"]

ICI = pathlib.Path(__file__).resolve().parents[1] / "referentiels"
DMI = "8133835"  # tête de hanche du socle


def extrait(table):
    return json.load(gzip.open(ICI / f"{table}.json.gz", "rt", encoding="utf-8"))


def envoyer(table, lignes, empreinte, version="Essai COD05"):
    """Comme le collecteur : en deux paquets."""
    entete = {"table": table, "attente": True, "libelle": f"Essai {table}", "version": version, "fichier": "essai", "empreinte": empreinte}
    ok("/officiel/import", {**entete, "etape": "debut", "lignes": lignes[:5]})
    return ok("/officiel/import", {**entete, "etape": "fin", "lignes": lignes[5:]})


def lpp_modifiee(tarif):
    lignes = copy.deepcopy(extrait("ref_lpp")["lignes"])
    next(l for l in lignes if l["code"] == DMI)["tarif"] = tarif
    return lignes


def en_place(code):
    return next(float(l["tarif"]) for l in ok(f"/officiel/recherche?type=lpp&q={code}") if l["code"] == code)


def en_attente(table):
    return next(r["attente"] for s in ok("/collecte")["sources"] for r in s["referentiels"] if r["referentiel"] == table)


def construire(S):
    envoyer("ref_lpp", lpp_modifiee(1234.5), "cod05-a")
    return {}


def verifier(S, R):
    origine = next(float(l["tarif"]) for l in extrait("ref_lpp")["lignes"] if l["code"] == DMI)

    # En attente : rien n'a changé en place ; l'effet sur nos produits est listé. Une plus récente la remplace.
    b = envoyer("ref_lpp", lpp_modifiee(1300), "cod05-b")
    assert (b["ajoutees"], b["modifiees"], b["retirees"], b["appliquee"]) == (0, 1, 0, False), b
    assert en_attente("ref_lpp")["id"] == b["version_id"] and en_place(DMI) == origine
    c = ok(f"/collecte/version/{b['version_id']}")["changements"]
    assert c and all((x["champ"], x["apres"]) == ("Tarif LPP", "1300,00 €") for x in c), c
    assert ok("/collecte?compte=oui")["total"] >= 1

    # Écartée : elle ne revient pas, et ne se traite plus.
    ok(f"/collecte/version/{b['version_id']}/ecarter", {})
    assert en_attente("ref_lpp") is None and en_place(DMI) == origine
    assert ok("/collecte/connue?referentiel=ref_lpp&empreinte=cod05-b")["connue"]
    assert not ok("/collecte/connue?referentiel=ref_lpp&empreinte=cod05-c")["connue"]
    refuse("déjà été traitée", f"/collecte/version/{b['version_id']}/appliquer", {})

    # Appliquée : le nouveau tarif est en place.
    b = envoyer("ref_lpp", lpp_modifiee(1300), "cod05-d")
    ok(f"/collecte/version/{b['version_id']}/appliquer", {})
    assert en_place(DMI) == 1300 and en_attente("ref_lpp") is None

    # Même contenu que celui en place : rien à valider.
    assert envoyer("ref_lpp", lpp_modifiee(1300), "cod05-e")["appliquee"]

    # Fichier amputé : jamais d'office, même pour les ruptures ; appliqué seulement si on le confirme.
    ruptures = extrait("ref_disponibilite")
    b = envoyer("ref_disponibilite", ruptures["lignes"][: len(ruptures["lignes"]) // 2], "cod05-f")
    assert b["alerte"] and not b["appliquee"], b
    refuse("À confirmer", f"/collecte/version/{b['version_id']}/appliquer", {})

    # EUDAMED, appliqué d'office : mis à jour par différence.
    b = envoyer("ref_eudamed", extrait("ref_eudamed")["lignes"][1:], "cod05-g")
    assert b["appliquee"] and b["retirees"] == 1, b
    assert envoyer("ref_eudamed", extrait("ref_eudamed")["lignes"], "cod05-h")["ajoutees"] == 1

    # Réglages et dépôt : seuls les fichiers attendus sont pris.
    refuse("non reconnu", "/collecte/depot?nom=facture.pdf", {})
    refuse("« validation » ou « auto »", "/collecte/referentiel/ref_lpp", {"application": "jamais"}, "PUT")

    # Retour à l'extrait (l'import direct remplace ce qui attendait), puis la version laissée à l'écran.
    for t in ("ref_lpp", "ref_disponibilite"):
        ok("/officiel/import", extrait(t))
        assert en_attente(t) is None
    assert en_place(DMI) == origine
    construire(S)
