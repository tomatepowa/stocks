"""SUS02 : liste en sus propre au SMR. AMBISOME, sorti de la liste en sus du MCO, y est inscrit depuis le 17/01/2026 :
en sus pour une UF de SMR, pas pour une UF de MCO ou de HAD."""
from api import creer, lire, ok, refuse
from cas._aide import PEREMPTION, lien, nouvel_article, page, recevoir, sortir

CODE = "SUS02"
TITRE = "En sus au SMR seulement (AMBISOME) : indication S demandée au SMR des Oliviers, rien en médecine ni en HAD ; inscription lue à la date de la sortie"
THEME = "En sus"
A_VOIR = ["Sortie de « SUS02 Amphotéricine B » vers le SMR des Oliviers : la ligne propose les indications S ; vers la médecine des Pins, rien n'est demandé",
          "Contrôler › Produits en sus délivrés (pharmacie des Oliviers) : « SUS02-A » complète, « SUS02-B » à compléter"]

AMBISOME = "3400956240821"
CODES_S = {"S001221", "S001234", "S001247", "S001250", "S001263"}


def construire(S):
    a = nouvel_article(S, CODE, "Amphotéricine B 50 mg poudre pour perfusion (AMBISOME)", "flacon", liste="liste_I")
    creer("reference", article_id=a["id"], cip13=AMBISOME)
    for mag in ("OLI:RES", "PIN:RES", "GAR:RES"):
        recevoir(S, mag, a["id"], 20, S["four"]["grossiste"]["id"], 95, f"{CODE}-BL-{mag[:3]}", lot=f"{CODE}-L", peremption=PEREMPTION)
    fait = sortir(S, "OLI:RES", "OLI:SMR", a["id"], 2, lot=f"{CODE}-L", sejour=f"{CODE}-A", indication="S001221")
    oubli = sortir(S, "OLI:RES", "OLI:SMR", a["id"], 1, lot=f"{CODE}-L", sejour=f"{CODE}-B")
    mco = sortir(S, "PIN:RES", "PIN:MED", a["id"], 1, lot=f"{CODE}-L", sejour=f"{CODE}-C")
    had = sortir(S, "GAR:RES", "GAR:NORD", a["id"], 1, lot=f"{CODE}-L", sejour=f"{CODE}-D")
    return {"a": a["id"], "fait": fait["id"], "oubli": oubli["id"], "mco": mco["id"], "had": had["id"],
            "_liens": [lien("article", a), page("#en_sus", "Produits en sus délivrés")]}


def verifier(S, R):
    a = R["a"]

    def possibles(uf, le=""):
        return ok(f"/indications?article_id={a}&uf_id={S['uf'][uf]['id']}&le={le}")

    def delivres(mag, **filtres):
        plus = "".join(f"&{k}={v}" for k, v in filtres.items())
        return {l["id"]: l for l in ok(f"/en_sus?magasin_id={S['mag'][mag]['id']}{plus}")["lignes"]}

    # Au SMR : ses indications S, en cours. Les anciens codes I, plus pris en charge, restent dits comme tels.
    d = possibles("OLI:SMR")
    assert d["demander"] and d["ucd7"] == "9218261", d
    assert {i["code"] for i in d["indications"] if i["en_cours"] and not i["tous"]} == CODES_S, d
    # Ailleurs, le médicament n'est pas en sus.
    for uf in ("PIN:MED", "GAR:NORD", "OLI:PHARMA"):
        assert not possibles(uf)["demander"], uf
    # Avant son inscription, il ne l'était pas non plus au SMR.
    assert not possibles("OLI:SMR", "2026-01-16")["demander"] and possibles("OLI:SMR", "2026-01-17")["demander"]

    l = delivres("OLI:RES")
    assert {R["fait"], R["oubli"]} <= set(l) and l[R["fait"]]["ucd7"] == "9218261" and l[R["fait"]]["libelle_indication"], l
    manquantes = delivres("OLI:RES", manquantes="oui")
    assert R["oubli"] in manquantes and R["fait"] not in manquantes
    # Rien à déclarer en MCO ; en HAD, il est sur la liste des coûteux hors liste en sus (séjour nécessaire, pas d'indication).
    assert R["mco"] not in delivres("PIN:RES") and not possibles("PIN:MED")["couteux"]
    had = delivres("GAR:RES")[R["had"]]
    assert had["rubrique"] == "couteux" and not had["incomplete"] and possibles("GAR:NORD")["couteux"], had

    # Un code qui n'est pas celui du médicament est refusé, à la sortie comme après coup.
    refuse("n'est pas celle de ce médicament", "/bon", {"type": "sortie", "uf_id": S["uf"]["OLI:SMR"]["id"], "sejour": f"{CODE}-E", "lignes": [
        {"article_id": a, "quantite": 1, "magasin_source_id": S["mag"]["OLI:RES"]["id"], "lot": f"{CODE}-L", "indication": "S000001"}]})
    refuse("n'est pas celle de ce médicament", f"/mouvement/{R['oubli']}/indication", {"indication": "S000001"}, "PUT")
    assert lire("mouvement", R["oubli"])["indication"] is None

    # Dit « en sus en SMR » dans les codes officiels et à la création.
    assert ok(f"/assistant/medicament?cip13={AMBISOME}")["en_sus_smr"]
