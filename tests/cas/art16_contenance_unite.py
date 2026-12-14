"""Même unité, autre contenance : AVASTIN en flacon de 4 ml (100 mg) et de 16 ml (400 mg) est la même spécialité, compté
en « flacon » dans les deux cas, mais un flacon de l'un ne vaut pas un flacon de l'autre. Ranger les deux sous un même
article se confirme (sinon stock, PUMP et consommation mêlent les deux). Deux boîtes d'une même seringue (ENOXAPARINE
BECAT 0,4 ml, boîtes de 2 et de 6) passent sans question. L'assistant ne coche d'office qu'une contenance, et la met
dans la désignation proposée (« …, flacon de 4 ml »), sauf si elle y est déjà.

Le cas a son propre référentiel (utilisé par aucun établissement) : il y reprend des CIP déjà portés ailleurs."""
from api import creer, lire, lister, ok, refuse
from cas._aide import lien

CODE = "ART16"
TITRE = "Même unité, autre contenance : flacons AVASTIN de 4 ml et de 16 ml sous un même article se confirment ; deux boîtes d'une même seringue passent"
THEME = "Articles"
A_VOIR = ["Référentiel « ART16 Essais de contenance », utilisé par aucun établissement",
          "Bevacizumab : AVASTIN 4 ml puis AVASTIN 16 ml, accepté après la question « contient 16 ml par « flacon » »",
          "Enoxaparine : boîtes de 2 et de 6 seringues de 0,4 ml, sans question",
          "Créer un médicament, AVASTIN : seul le flacon de 4 ml est coché, avec l'avertissement « Plusieurs contenances » ; cocher celui de 16 ml à sa place change la désignation"]

AVASTIN_4, AVASTIN_16 = "3400956620074", "3400956620135"
ENOXA_2, ENOXA_6 = "3400930097359", "3400930097366"


def construire(S):
    ref = creer("referentiel", libelle=f"{CODE} Essais de contenance", abrege=CODE, pui_gestionnaire_id=S["pui"]["PIN"]["id"])
    bev = creer("article", referentiel_id=ref["id"], nature="medicament", famille_id=S["fam"]["medicament:ONCO"]["id"],
                designation=f"{CODE} Bevacizumab 25 mg/ml flacon", unite_stock="flacon", liste="liste_I",
                lot_entree="obligatoire", peremption_entree="obligatoire")
    creer("reference", article_id=bev["id"], cip13=AVASTIN_4)
    refuse("contient 16 ml par « flacon »", "/e/reference", {"article_id": bev["id"], "cip13": AVASTIN_16})
    creer("reference", article_id=bev["id"], cip13=AVASTIN_16, _confirme=True)

    enoxa = creer("article", referentiel_id=ref["id"], nature="medicament", famille_id=S["fam"]["medicament:ANTALG"]["id"],
                  designation=f"{CODE} Enoxaparine 4 000 UI/0,4 ml seringue", unite_stock="seringue", liste="liste_I",
                  lot_entree="obligatoire")
    creer("reference", article_id=enoxa["id"], cip13=ENOXA_2)
    creer("reference", article_id=enoxa["id"], cip13=ENOXA_6)
    return {"referentiel": ref["id"], "bev": bev["id"], "enoxa": enoxa["id"],
            "_liens": [lien("referentiel", lire("referentiel", ref["id"])), lien("article", lire("article", bev["id"])),
                       lien("article", lire("article", enoxa["id"]))]}


def verifier(S, R):
    assert [r["cip13"] for r in lister("reference", article_id=R["bev"])] == [AVASTIN_4, AVASTIN_16]
    assert [r["cip13"] for r in lister("reference", article_id=R["enoxa"])] == [ENOXA_2, ENOXA_6]
    m = ok("/assistant/medicament?cis=60391646")
    nom = "Bevacizumab 25 mg/ml solution à diluer pour perfusion"
    assert {p["cip13"]: p["designation"] for p in m["presentations"]} == \
        {AVASTIN_4: f"{nom}, flacon de 4 ml", AVASTIN_16: f"{nom}, flacon de 16 ml"}, m["presentations"]
    assert m["designation_sans_contenance"] == nom
    assert ok(f"/assistant/medicament?cip13={AVASTIN_16}")["article"]["designation"] == f"{nom}, flacon de 16 ml"
    # Le dosage garde son volume : 1000 mg pour 100 ml, pas dans l'ampoule de 10 ml.
    assert {p["designation"] for p in ok("/assistant/medicament?cis=61304982")["presentations"]} == \
        {f"Paracétamol 1000 mg/100 ml solution pour perfusion, {r}" for r in ("ampoule de 10 ml", "flacon de 50 ml", "flacon de 100 ml")}
    # Contenance déjà dans le dosage : pas répétée.
    assert ok("/assistant/medicament?cip13=3400956240821")["article"]["designation"] == "Amphotericine b 50 mg poudre pour dispersion pour perfusion"
    contenances = {p["cip13"]: p["contenance"] for p in m["presentations"]}
    assert contenances == {AVASTIN_4: "4 ml", AVASTIN_16: "16 ml"}, contenances
    contenances = {p["cip13"]: p["contenance"] for p in ok("/assistant/medicament?cis=68034607")["presentations"]}
    assert set(contenances.values()) == {"0,4 ml"}, contenances
    assert lister("etablissement_referentiel", referentiel_id=R["referentiel"]) == [], "référentiel d'essai utilisé par personne"
