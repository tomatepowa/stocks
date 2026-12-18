"""Prêt reçu à l'avance pour une intervention (date prévue, commentaire libre, jamais d'identité de patient) : il attend sa pose,
sans valeur. À la pose, on choisit la pièce : lot, série, péremption et IUD sont repris, le séjour se saisit là. Une pièce scannée
à la pose est reconnue si elle attendait. Ce qui n'est pas posé est rendu au fournisseur, sans avoir."""
import datetime

from api import creer, lire, ok, refuse
from cas._aide import PEREMPTION, lien, page

CODE = "DEP03"
TITRE = "Kit prêté reçu à l'avance aux Pins : 5 tailles, une posée sans ressaisie, une reconnue au scan, une rendue ; un autre kit en retard"
THEME = "Valorisation"
A_VOIR = ["Prêts en attente de pose : deux tailles du kit (intervention dans 5 jours) et un implant dont l'intervention est passée",
          "Accueil, circuit « Dépôt et prêt » : le prêt dépassé est signalé",
          "Poser un DMI prêté : choisir la pièce, saisir le séjour ; le reste est repris",
          "Fiche de la réception du prêt : date prévue et commentaire"]
TARIF = 800


def _dans(jours):
    return (datetime.date.today() + datetime.timedelta(days=jours)).isoformat()


def construire(S):
    modele = S["art"]["DMI-PIN:stimulateur_biotronik"]
    four = S["prix"]["DMI-PIN:stimulateur_biotronik:0"]["fournisseur_id"]
    a = int(creer("article", referentiel_id=S["ref"]["DMI-PIN"]["id"], nature="dmi", famille_id=modele["famille_id"],
                  designation=f"{CODE} Implant d'essai prêté", unite_stock="unité", lot_entree="obligatoire", lot_sortie="obligatoire",
                  serie_entree="obligatoire", serie_sortie="obligatoire", peremption_entree="obligatoire")["id"])
    creer("article_fournisseur", article_id=a, fournisseur_id=four, rang=1, prix_unitaire_ht=TARIF, taux_tva=20)
    mag, bloc = S["mag"]["PIN:RES"]["id"], S["uf"]["PIN:BLOC"]["id"]

    def ligne(serie):
        return {"article_id": a, "quantite": 1, "lot": f"{CODE}-L", "numero_serie": f"{CODE}-{serie}", "peremption": PEREMPTION,
                "iud": f"{CODE}-IUD-{serie}"}

    def pret(series, intervention, commentaire):
        return ok("/reception", {"magasin_destination_id": mag, "fournisseur_id": four, "document": f"{CODE} BL prêt", "regime": "pret",
                                 "intervention_le": intervention, "commentaire": commentaire, "lignes": [ligne(s) for s in series]})[0]

    kit = pret(["T1", "T2", "T3", "T4", "T5"], _dans(5), "Dr Essai, prothèse de hanche")
    retard = pret(["R1"], _dans(-3), "Dr Essai, reprise reportée")
    stock = {s["numero_serie"]: s["id"] for s in ok(f"/e/stock?article_id={a}")}
    pose = ok("/pose_pret", {"uf_id": bloc, "sejour": f"{CODE}-SEJ", "prescripteur": "Dr Essai", "lignes": [{"stock_id": stock[f"{CODE}-T1"]}]})
    # La même saisie qu'une pose directe : T2 attendait, il est reconnu ; pas de seconde réception.
    scan = ok("/pose_pret", {"fournisseur_id": four, "magasin_id": mag, "uf_id": bloc, "sejour": f"{CODE}-SEJ", "prescripteur": "Dr Essai",
                             "lignes": [{k: v for k, v in ligne("T2").items() if k != "iud"}]})
    rendu = ok("/bon", {"type": "retour_fournisseur", "fournisseur_id": four, "motif": "Non posé",
                        "lignes": [{"article_id": a, "quantite": 1, "magasin_source_id": mag, "lot": f"{CODE}-L", "numero_serie": f"{CODE}-T3"}]})[0]
    return {"article": a, "fournisseur": four, "kit": kit["reception_id"], "retard": retard["reception_id"], "pose": pose["sorties"][0]["id"],
            "pose_reception": pose["reception"], "scan": scan["sorties"][0]["id"], "scan_reception": scan["reception"], "rendu": rendu["id"],
            "_liens": [lien("reception", lire("reception", kit["reception_id"])), lien("bon", lire("bon", pose["bon_id"])),
                       page("#stock?_pret=attente", "Prêts en attente de pose")]}


def verifier(S, R):
    a, mag, etab = R["article"], S["mag"]["PIN:RES"]["id"], S["etab"]["PIN"]["id"]
    attente = {s["numero_serie"]: s for s in ok(f"/e/stock?article_id={a}&_pret=attente")}
    assert sorted(attente) == [f"{CODE}-R1", f"{CODE}-T4", f"{CODE}-T5"], sorted(attente)
    t4 = attente[f"{CODE}-T4"]
    assert t4["pret_id"] == R["kit"] and t4["commentaire"] == "Dr Essai, prothèse de hanche" and t4["rang_sortie"] == 4, t4
    assert [s["numero_serie"] for s in ok(f"/e/stock?article_id={a}&_pret=depasse")] == [f"{CODE}-R1"]
    assert lire("reception", R["kit"])["regime"] == "pret" and lire("reception", R["kit"])["montant"] is None

    # Posés au tarif, tout repris de la réception, même à la pose scannée ; aucune réception de plus.
    for cle, serie in (("pose", "T1"), ("scan", "T2")):
        m = lire("mouvement", R[cle])
        assert m["regime"] == "pret" and m["pret_id"] == R["kit"] and float(m["valeur_unitaire"]) == TARIF, m
        assert m["numero_serie"] == f"{CODE}-{serie}" and m["iud"] == f"{CODE}-IUD-{serie}" and m["peremption"] == PEREMPTION, m
        assert m["sejour"] == f"{CODE}-SEJ" and R[f"{cle}_reception"] is None, m
    rendu = lire("mouvement", R["rendu"])
    assert rendu["regime"] == "pret" and rendu["pret_id"] == R["kit"] and float(rendu["valeur_unitaire"]) == 0, rendu

    # Un prêt n'est ni une valeur, ni un besoin couvert, ni un stock hybride.
    assert not ok(f"/e/valorisation?article_id={a}") and not ok(f"/e/suivi_depot?article_id={a}")
    l = next(x for x in ok(f"/achats?magasin_id={mag}&etablissement_id={etab}&catalogue=oui&q={CODE}")["lignes"] if x["id"] == a)
    assert float(l["stock"]) == 0 and float(l["sorties"]) == 0, l

    # Refus : posé avant d'être reçu ; pièce déjà partie ; détruit.
    bloc = S["uf"]["PIN:BLOC"]["id"]
    refuse("pas encore reçu", "/pose_pret", {"uf_id": bloc, "sejour": "X", "le": _dans(-400), "lignes": [{"stock_id": t4["id"]}]})
    refuse("plus en attente", "/pose_pret", {"uf_id": bloc, "sejour": "X", "lignes": [{"stock_id": 999999999}]})
    refuse("ne se détruit pas", "/bon", {"type": "destruction", "motif": "Casse", "lignes": [
        {"article_id": a, "quantite": 1, "magasin_source_id": mag, "lot": f"{CODE}-L", "numero_serie": f"{CODE}-T4"}]})
