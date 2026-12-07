"""Catalogue d'une centrale d'achat : import d'un fichier CSV (lu comme le fait l'écran « Importer un catalogue »),
lien d'un article par le code article de la centrale, reprise champ par champ avec la provenance gardée."""
import csv
import io

from api import creer, lire, lister, ok, refuse
from cas._aide import lien

CODE = "ART13"
TITRE = "Centrale d'achat : import d'un catalogue CSV, lien par le code externe, reprise champ par champ avec la provenance"
THEME = "Articles"
A_VOIR = ["Source « ART13 Centrale d'achat Test » : un catalogue de 2 fiches importé deux fois (la seconde remplace la première)",
          "Article « ART13 Compresse de gaze » lié au code ART13-0001 de la centrale",
          "Sur sa fiche, désignation, classe et stérilité reprises de la centrale, avec la provenance (source, code, date)",
          "La colonne « Prix HT » du fichier est gardée dans la ligne brute, pas parmi les champs reprenables"]

FICHIER = """Code article;Libellé;Classe;Stérile;Prix HT
ART13-0001;ART13 Compresse de gaze stérile 7,5 x 7,5 cm, sachet de 5;IIa;oui;0,35
ART13-0002;ART13 Champ opératoire non tissé 50 x 50 cm;IIa;oui;1,20
"""
COLONNES = {"Libellé": "designation", "Classe": "classe_dm", "Stérile": "sterile", "Prix HT": "prix_unitaire_ht"}


def lignes_du_fichier(texte):
    lignes = []
    for l in csv.DictReader(io.StringIO(texte), delimiter=";"):
        donnees = {COLONNES[k]: v for k, v in l.items() if k in COLONNES}
        donnees["sterile"] = donnees["sterile"].lower() in ("oui", "o", "1", "x")
        lignes.append({"code_externe": l["Code article"], "designation": donnees["designation"], "donnees": donnees, "brut": l})
    return lignes


def construire(S):
    src = creer("source_externe", libelle=f"{CODE} Centrale d'achat Test", type="centrale", fournisseur_id=S["four"]["centrale"]["id"])
    for i in range(2):
        r = ok("/catalogue/import", {"source_id": src["id"], "fichier": f"{CODE}_catalogue.csv", "lignes": lignes_du_fichier(FICHIER)})
        assert r["lignes"] == 2, r
    a = creer("article", referentiel_id=S["ref"]["DM-MCO"]["id"], nature="dm", famille_id=S["fam"]["dm:PANS"]["id"],
              designation=f"{CODE} Compresse de gaze", unite_stock="sachet", classe_dm="I", sterile=False)
    creer("article_code_externe", article_id=a["id"], source_id=src["id"], code_externe=f"{CODE}-0001")
    ok(f"/article/{a['id']}/reprendre", {"choix": {"designation": src["id"], "classe_dm": src["id"], "sterile": src["id"]}})
    return {"source": src["id"], "article": a["id"],
            "_liens": [lien("source_externe", lire("source_externe", src["id"])), lien("article", lire("article", a["id"]))]}


def verifier(S, R):
    imports = [i for i in ok("/catalogue/imports") if i["fichier"] == f"{CODE}_catalogue.csv"]
    assert len(imports) == 2 and all(i["catalogue"] == 2 for i in imports), imports
    trouve = ok(f"/catalogue?source_id={R['source']}&q={CODE}-0002")
    assert [f["code_externe"] for f in trouve][:1] == [f"{CODE}-0002"], trouve
    fiche = next(f for f in trouve if f["code_externe"] == f"{CODE}-0002")
    assert "prix_unitaire_ht" not in fiche["donnees"], "un champ qui ne se reprend pas n'est pas gardé dans les données"

    a = lire("article", R["article"])
    assert (a["designation"], a["classe_dm"], a["sterile"]) == ("ART13 Compresse de gaze stérile 7,5 x 7,5 cm, sachet de 5", "IIa", True), a
    src = ok(f"/article/{R['article']}/sources")
    lie = next(s for s in src["sources"] if s["source_id"] == R["source"])
    assert lie["code_externe"] == f"{CODE}-0001" and lie["donnees"]["classe_dm"] == "IIa", lie
    prov = src["provenance"]
    assert set(prov) == {"designation", "classe_dm", "sterile"}, prov
    assert all(p["code_externe"] == f"{CODE}-0001" and p["source"] == f"{CODE} Centrale d'achat Test" for p in prov.values()), prov

    refuse("ne se reprend pas", f"/article/{R['article']}/reprendre", {"choix": {"famille_id": R["source"]}})
    # Un code de la centrale ne désigne qu'un article.
    refuse("existe déjà", "/e/article_code_externe", {"article_id": S["art"]["DM-MCO:compresse"]["id"], "source_id": R["source"],
                                                      "code_externe": f"{CODE}-0001"})
    assert len(lister("article_code_externe", source_id=R["source"])) == 1
