"""Une sortie se fait pendant le séjour : avant l'entrée, après la sortie du patient ou sur un séjour seulement prévu, elle est
signalée, ou refusée si le réglage le veut. Au jour près ; un retour de service, qui suit souvent le départ, passe toujours."""
from datetime import date, timedelta

from api import creer, ok, refuse
from cas._aide import PEREMPTION, lien, nouvel_article, recevoir, sortir
from hl7 import accepte, adt, pid

CODE = "DPI05"
TITRE = "Dates du séjour : une sortie hors du séjour est signalée, ou refusée si le réglage l'exige"
THEME = "Dossier patient"
A_VOIR = ["Sortie vers un service, aux Pins : « DPI05-502 » dans Séjour prévient que le patient est déjà sorti, à la saisie puis à la relecture",
          "Fiche du séjour DPI05-502 : la délivrance faite après son départ porte « Hors dates »"]
APP = "DPI05APP"


def construire(S):
    cnx = creer("connexion", etablissement_id=S["etab"]["PIN"]["id"], libelle=f"{CODE} dates de séjour", application=APP, actif=True)
    creer("uf_externe", connexion_id=cnx["id"], code_externe="DPI05-MED", uf_id=S["uf"]["PIN:MED"]["id"])
    jour = lambda n, h="00": (date.today() + timedelta(days=n)).strftime("%Y%m%d") + h + "0000"
    # 501 présent, 502 sorti avant-hier, 503 attendu dans dix jours, 504 sorti aujourd'hui.
    for n, mouvements in ((501, [("A01", -5)]), (502, [("A01", -9), ("A03", -2)]), (503, [("A05", 10)]), (504, [("A01", -3), ("A03", 0)])):
        for i, (ev, j) in enumerate(mouvements):
            accepte(adt(APP, f"{n}-{i}", ev, pid(f"DPI05-P{n}", "DPIDATES", f"Cas{n}", nda=f"DPI05-{n}"), {2: "I", 3: "DPI05-MED^5^A", 19: f"V{n}"},
                        {1: f"H{n}-{i}", 2: jour(j), 4: "INSERT"}, le=jour(min(j, 0))))
    art = nouvel_article(S, CODE, "Chlorure de sodium 0,9 % 100 mL", "poche")
    recevoir(S, "PIN:RES", art["id"], 20, S["four"]["grossiste"]["id"], 1, f"{CODE}-BL", lot=f"{CODE}-L", peremption=PEREMPTION)
    sortir(S, "PIN:RES", "PIN:MED", art["id"], 2, lot=f"{CODE}-L", sejour="DPI05-502")  # signalé, pas refusé
    return {"article": art["id"], "_liens": [lien("connexion", cnx)]}


def verifier(S, R):
    r = ok(f"/sejours?magasin_id={S['mag']['PIN:RES']['id']}&q=dpidates")
    ecarts = {s["numero"]: s["ecart"] for s in r["sejours"]}
    assert r["regle_dates"] == "signaler" and len(ecarts) == 4, r
    assert ecarts["DPI05-501"] is None
    if date.today().isoformat() == ok("/e/sejour?numero=DPI05-504")[0]["sortie_le"][:10]:
        assert ecarts["DPI05-504"] is None, "le jour de la sortie compte encore"
        assert "pas encore entré" in ecarts["DPI05-503"], ecarts
    assert "après la sortie du patient" in ecarts["DPI05-502"], ecarts

    def bon(sejour, type_="sortie", uf="PIN:MED", mag="PIN:RES"):
        ligne = {"article_id": R["article"], "quantite": 999999, "lot": f"{CODE}-L"}
        ligne["magasin_source_id" if type_ == "sortie" else "magasin_destination_id"] = S["mag"][mag]["id"]
        return {"type": type_, "uf_id": S["uf"][uf]["id"], "sejour": sejour, "lignes": [ligne]}

    # Quantité impossible : rien n'est écrit, mais on voit quelle règle refuse.
    assert "hors des dates" not in refuse("", "/bon", bon("DPI05-502"))
    try:
        ok("/parametres", {"sejour_dates": "bloquer"}, "PUT")
        for sejour in ("DPI05-502", "DPI05-P502"):  # par son n°, ou par l'IPP d'un patient qui n'a plus de séjour en cours
            refuse("après la sortie du patient", "/bon", bon(sejour))
        for sejour in ("DPI05-501", "DPI05-P501", "PAS-UN-SEJOUR"):
            assert "hors des dates" not in refuse("", "/bon", bon(sejour))
        assert "hors des dates" not in refuse("", "/bon", bon("DPI05-502", uf="GAR:NORD", mag="GAR:RES")), "la HAD n'est pas reliée"
        assert "hors des dates" not in refuse("", "/bon", {**bon("DPI05-502", "retour_service"), "lignes": [
            {"article_id": R["article"], "quantite": -1, "lot": f"{CODE}-L", "magasin_destination_id": S["mag"]["PIN:RES"]["id"]}]})
    finally:
        ok("/parametres", {"sejour_dates": "signaler"}, "PUT")
