"""Sortie pour un séjour connu : proposé d'après son nom ou son n°, avec son UF ; un séjour inconnu est signalé, ou refusé si
le réglage le veut. Un établissement sans dossier patient relié garde sa saisie libre."""
from api import creer, modifier, ok, refuse
from cas._aide import PEREMPTION, lien, nouvel_article, recevoir, sortir
from hl7 import accepte, adt, pid

CODE = "DPI04"
TITRE = "Sortie au bon séjour : retrouvé par le nom, UF proposée ; séjour inconnu refusé si le réglage l'exige, saisie libre ailleurs"
THEME = "Dossier patient"
A_VOIR = ["Sortie vers un service, aux Pins : taper « dpihuit » dans Séjour propose DPI04-401, et remplit l'UF de médecine"]
APP = "DPI04APP"


def construire(S):
    cnx = creer("connexion", etablissement_id=S["etab"]["PIN"]["id"], libelle=f"{CODE} sortie", application=APP, actif=True)
    creer("uf_externe", connexion_id=cnx["id"], code_externe="DPI04-MED", uf_id=S["uf"]["PIN:MED"]["id"])
    for n, nom, prenom, ev in ((401, "DPIHUIT", "Hugo", "A01"), (402, "DPIHUIT", "Henri", "A03")):
        accepte(adt(APP, str(n), ev, pid(f"DPI04-P{n}", nom, prenom, "19620314", "M", f"DPI04-{n}"), {2: "I", 3: "DPI04-MED^8^B", 19: f"V{n}"},
                    {1: f"H{n}", 2: "20261201090000", 4: "INSERT"}))
    art = nouvel_article(S, CODE, "Chlorure de sodium 0,9 % 50 mL", "poche")
    recevoir(S, "PIN:RES", art["id"], 20, S["four"]["grossiste"]["id"], 1, f"{CODE}-BL", lot=f"{CODE}-L", peremption=PEREMPTION)
    m = sortir(S, "PIN:RES", "PIN:MED", art["id"], 2, lot=f"{CODE}-L", sejour="DPI04-401")
    return {"article": art["id"], "bon": ok(f"/e/bon/{m['bon_id']}")["code"], "_liens": [lien("bon", ok(f"/e/bon/{m['bon_id']}"))]}


def verifier(S, R):
    mag = S["mag"]["PIN:RES"]["id"]
    r = ok(f"/sejours?magasin_id={mag}&q=dpihuit%2014/03")
    assert r["relie"] and r["regle"] == "signaler"
    assert [(s["numero"], s["statut"]) for s in r["sejours"]] == [("DPI04-401", "en_cours"), ("DPI04-402", "sorti")], r["sejours"]
    s = r["sejours"][0]
    assert (s["uf_id"], s["chambre"], s["lit"], s["ipp"], s["patient"]) == (S["uf"]["PIN:MED"]["id"], "8", "B", "DPI04-P401", "DPIHUIT Hugo"), s
    assert not ok(f"/sejours?magasin_id={S['mag']['GAR:RES']['id']}&q=dpihuit")["relie"], "la HAD n'est pas reliée"

    # Le bon à remettre au service porte le nom du patient.
    from cas.bon13_imprimer import imprimer
    assert "Patient : <b>DPIHUIT Hugo</b>, né(e) le 14/03/1962" in imprimer(R["bon"])

    def sortie(mag, uf, sejour):
        return {"type": "sortie", "uf_id": S["uf"][uf]["id"], "sejour": sejour,
                "lignes": [{"article_id": R["article"], "quantite": 999999, "magasin_source_id": S["mag"][mag]["id"], "lot": f"{CODE}-L"}]}

    # Quantité impossible : rien n'est écrit, mais on voit quelle règle refuse.
    assert "inconnu" not in refuse("", "/bon", sortie("PIN:RES", "PIN:MED", "PAS-UN-SEJOUR"))
    try:
        ok("/parametres", {"sejour_connu": "obligatoire"}, "PUT")
        refuse("inconnu du dossier patient", "/bon", sortie("PIN:RES", "PIN:MED", "PAS-UN-SEJOUR"))
        for connu in ("DPI04-401", "DPI04-P401"):
            assert "inconnu" not in refuse("", "/bon", sortie("PIN:RES", "PIN:MED", connu))
        assert "inconnu" not in refuse("", "/bon", sortie("GAR:RES", "GAR:NORD", "PAS-UN-SEJOUR"))
    finally:
        ok("/parametres", {"sejour_connu": "signaler"}, "PUT")
