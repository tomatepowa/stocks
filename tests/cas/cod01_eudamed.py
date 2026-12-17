"""Identifier un code scanné d'après les référentiels importés : DataMatrix GS1 (IUD-ID, lot, péremption), code d'un
conditionnement, GTIN-13, CIP ; recherche dans EUDAMED ; dispositif d'un code-barres sur la fiche d'un produit ; import
d'EUDAMED par paquets, la déclaration au règlement l'emportant sur celle à la directive. Sans consultation en ligne
(`en_ligne=non`) : le résultat ne dépend pas du réseau."""
import gzip
import json
import pathlib
import urllib.parse

from api import creer, lire, lister, ok
from cas._aide import lien, page

CODE = "COD01"
TITRE = "Code scanné identifié par la BDPM et EUDAMED : DataMatrix, conditionnement, GTIN-13, CIP ; import d'EUDAMED par paquets"
THEME = "Codes"
A_VOIR = ["Page Codes, « Identifier un code-barres » : (01)05600434540209(17)290600(10)LOT42 donne l'implant Osteofit®BCP "
          "(Medbone, classe III, implantable), le lot LOT42, la péremption au 30/06/2029, et « Créer l'article » propose le type DMI",
          "Le code 26931918130894 est celui d'un conditionnement du pack 16931918130897",
          "« COD01 Kitpack » : la carte « Référentiels officiels » du produit montre le dispositif EUDAMED de son IUD-ID",
          "Fiche d'une référence de DM, « Chercher un code… », EUDAMED : « OFB010210G » retrouve l'implant"]

ICI = pathlib.Path(__file__).resolve().parents[1] / "referentiels"
DATAMATRIX = "(01)05600434540209(17)290600(10)LOT42"
KITPACK = "04068225562884"


def identifier(code):
    return ok(f"/identifier?en_ligne=non&code={urllib.parse.quote(code)}")


def construire(S):
    a = creer("article", referentiel_id=S["ref"]["DM-MCO"]["id"], nature="dm", famille_id=S["fam"]["dm:PANS"]["id"],
              designation=f"{CODE} Kitpack", unite_stock="kit")
    produit = lister("reference", article_id=a["id"])[0]  # le produit vierge créé avec l'article
    creer("code_barre", reference_id=produit["id"], type="iud_id", valeur=KITPACK)
    return {"article": a["id"], "produit": produit["id"],
            "_liens": [lien("article", lire("article", a["id"])), page("#codes", "Page Codes : identifier un code-barres")]}


def verifier(S, R):
    # DataMatrix GS1 : le dispositif, et ce que porte le code (lot, péremption au dernier jour du mois).
    r = identifier(DATAMATRIX)
    assert (r["lu"]["norme"], r["lu"]["gtin"], r["lu"]["lot"], r["lu"]["peremption"]) == ("gs1", "05600434540209", "LOT42", "2029-06-30"), r["lu"]
    e = r["eudamed"]
    assert (e["primary_di"], e["fabricant"], e["classe_dm"], e["implantable"], e["niveau"]) == \
        ("05600434540209", "Medbone Medical Devices", "III", True, "principal"), e
    assert e["legislation"].startswith("MDD"), "déclaré sous la directive : signalé comme ancien régime"
    p = r["proposition"]
    assert (p["source"], p["champs"], p["implantable"], p["reference_fabricant"]) == ("EUDAMED", "@dm", True, "OFB010210G"), p
    assert r["en_ligne"] == [], "connu des référentiels : aucune source en ligne interrogée"

    # Le code d'un conditionnement désigne le dispositif ; un GTIN-13 retrouve le DI à 14 chiffres.
    e = identifier("26931918130894")["eudamed"]
    assert (e["primary_di"], e["niveau"]) == ("16931918130897", "conditionnement"), e
    assert identifier("0887517294364")["eudamed"]["fabricant"] == "NuVasive, LLC"

    # CIP : la présentation de la BDPM ; une clé de contrôle fausse est signalée.
    r = identifier("3400932922277")
    assert (r["cip"]["cip13"], r["proposition"]["source"], r["eudamed"]) == ("3400932922277", "BDPM", None), r
    assert identifier("3400932922278")["lu"]["cle_valide"] is False

    # Retiré du marché : connu, et dit.
    e = identifier("08032248510456")["eudamed"]
    assert e["sur_le_marche"] is False and e["statut"].startswith("Retiré"), e

    # Recherche : référence du fabricant, IUD-ID d'un conditionnement, mots du nom et du fabricant.
    cherche = lambda q: [x["primary_di"] for x in ok(f"/officiel/recherche?type=eudamed&q={urllib.parse.quote(q)}")]
    assert cherche("OFB010210G") == ["05600434540209"]
    assert cherche("58032248510451") == ["08032248510456"]
    assert KITPACK in cherche("kitpack lohmann")
    # Un mot court précise un mot plus long ; seul, il ne cherche pas (l'index ne le sert pas : 8 millions de lignes relues).
    assert cherche("osteofit 1g") == ["05600434540209"] and cherche("kitpack osteofit") == []
    assert cherche("1g mm") == []
    assert cherche("osteofit%bcp") == [] and cherche("prs_500") == [], "« % » et « _ » pris à la lettre"

    # Fiche du produit : le dispositif désigné par son code-barres (IUD-ID).
    o = ok(f"/officiel/reference/{R['produit']}")
    assert (o["eudamed"]["primary_di"], o["eudamed"]["code"]) == (KITPACK, KITPACK), o["eudamed"]
    # Carte des référentiels : ce produit, sans autre code officiel, y est reconnu par EUDAMED.
    dm = S["ref"]["DM-MCO"]["id"]
    assert [l["n"] for l in ok("/officiel/carte")["liens"] if (l["referentiel_id"], l["source"]) == (dm, "ref_eudamed")] >= [1]

    # Import par paquets : le même dispositif déclaré sous la directive puis sous le règlement, le règlement l'emporte.
    extrait = json.load(gzip.open(ICI / "ref_eudamed.json.gz", "rt", encoding="utf-8"))
    doublon = json.loads((ICI / "eudamed_doublon.json").read_text(encoding="utf-8"))["ligne"]
    entete = {k: extrait[k] for k in ("table", "libelle", "version", "fichier")}
    ok("/officiel/import", {**entete, "etape": "debut", "lignes": [doublon] + extrait["lignes"][:3]})
    recues = ok("/officiel/import", {**entete, "etape": "suite", "lignes": extrait["lignes"][3:]})
    assert recues["recues"] == len(extrait["lignes"]) + 1, recues
    assert identifier("04260502642993")["eudamed"]["legislation"].startswith("MDR"), "rien n'a changé avant la fin"
    imports = ok("/officiel/import", {**entete, "etape": "fin", "lignes": []})
    assert next(i for i in imports if i["source"] == "ref_eudamed")["lignes"] == len(extrait["lignes"])
    e = identifier("04260502642993")["eudamed"]
    assert (e["legislation"][:3], e["modele"]) == ("MDR", "PRS 500"), e
