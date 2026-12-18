"""Dépôt et prêt d'un fournisseur. Le dépôt est détenu à la pharmacie, mais à lui : hors bilan (ni valeur, ni PUMP) ; la pose
(sortie vers une UF) est l'achat, au tarif du déposant ; ce qui n'est pas posé lui est rendu, sans avoir. Un DMI prêté peut ne se
saisir qu'à la pose, le jour même ou après (POST /api/pose_pret) : il est acheté au tarif du fournisseur (prêt reçu à l'avance :
DEP03). Le PUMP ne se calcule que sur le stock propre, même si le même article est aussi en dépôt."""
from api import creer, lire, ok, refuse
from cas._aide import PEREMPTION, lien, page

CODE = "DEP01"
TITRE = "Stimulateur des Pins : un acheté, trois en dépôt (un posé au tarif, un rendu), un prêté posé avant-hier ; PUMP sans le dépôt"
THEME = "Valorisation"
A_VOIR = ["Réception « Dépôt du fournisseur » : 3 stimulateurs DEP01 (séries D1 à D3), sans prix",
          "Stock détaillé par lot : D2 « Dépôt » (D1 posé, D3 rendu) ; A1 et A2 achetés ; rien en prêt",
          "Poser un DMI prêté : P1, posé avant-hier au bloc, bon daté d'avant-hier, 1 000 € ; le reste du kit n'a jamais été saisi",
          "Pose de D1 au bloc (séjour DEP01-SEJ) : valeur 1 000 €, le tarif du fournisseur ; le PUMP des Pins reste 150 €",
          "Vue du stock : les lignes en dépôt et en prêt n'ont pas de valeur"]

TARIF = 1000


def construire(S):
    modele = S["art"]["DMI-PIN:stimulateur_biotronik"]
    four = S["prix"]["DMI-PIN:stimulateur_biotronik:0"]["fournisseur_id"]
    art = creer("article", referentiel_id=S["ref"]["DMI-PIN"]["id"], nature="dmi", famille_id=modele["famille_id"],
                designation=f"{CODE} Stimulateur cardiaque double chambre", unite_stock="unité", lot_entree="obligatoire",
                lot_sortie="obligatoire", serie_entree="obligatoire", serie_sortie="obligatoire", peremption_entree="obligatoire")
    a = int(art["id"])
    creer("article_fournisseur", article_id=a, fournisseur_id=four, rang=1, prix_unitaire_ht=TARIF, taux_tva=20)
    mag, bloc = S["mag"]["PIN:RES"]["id"], S["uf"]["PIN:BLOC"]["id"]

    def ligne(serie, **plus):
        return {"article_id": a, "quantite": 1, "lot": f"{CODE}-L", "numero_serie": f"{CODE}-{serie}", "peremption": PEREMPTION, **plus}

    def colis(lignes, **tete):
        return ok("/reception", {"magasin_destination_id": mag, "fournisseur_id": four, "document": f"{CODE} BL", "lignes": lignes, **tete})

    # Acheté à 100 €, puis trois en dépôt (sans prix), puis acheté à 200 € : PUMP 150 €, le dépôt ne compte pas.
    colis([ligne("A1", prix_unitaire=100)])
    depot = colis([ligne(s) for s in ("D1", "D2", "D3")], regime="depot")
    colis([ligne("A2", prix_unitaire=200)])
    # Prêt : le kit n'est pas saisi ; seul P1, posé avant-hier, l'est après coup.
    pret = ok("/pose_pret", {"fournisseur_id": four, "magasin_id": mag, "uf_id": bloc, "sejour": f"{CODE}-SEJ", "prescripteur": "Dr Essai",
                             "le": _dans(-2), "document": f"{CODE} prêt", "lignes": [ligne("P1")]})
    pose = ok("/bon", {"type": "sortie", "uf_id": bloc, "sejour": f"{CODE}-SEJ", "prescripteur": "Dr Essai",
                       "lignes": [{"article_id": a, "quantite": 1, "magasin_source_id": mag, "lot": f"{CODE}-L",
                                   "numero_serie": f"{CODE}-D1"}]})[0]
    rendu = ok("/bon", {"type": "retour_fournisseur", "fournisseur_id": four, "motif": "Fin du dépôt",
                        "lignes": [{"article_id": a, "quantite": 1, "magasin_source_id": mag, "lot": f"{CODE}-L",
                                    "numero_serie": f"{CODE}-D3"}]})[0]
    return {"article": a, "fournisseur": four, "depot": depot[0]["reception_id"], "pret": pret["reception"],
            "pose_pret": pret["sorties"][0]["id"], "pose": pose["id"], "rendu": rendu["id"],
            "_liens": [lien("article", lire("article", a)), lien("reception", lire("reception", depot[0]["reception_id"])),
                       lien("bon", lire("bon", pose["bon_id"])), lien("bon", lire("bon", pret["bon_id"])), page("#vue_stock", "Vue du stock")]}


def _dans(jours):
    import datetime
    return (datetime.date.today() + datetime.timedelta(days=jours)).isoformat()


def verifier(S, R):
    a, mag, etab = R["article"], S["mag"]["PIN:RES"]["id"], S["etab"]["PIN"]["id"]
    stock = {s["numero_serie"]: s for s in ok(f"/e/stock?article_id={a}")}
    assert sorted(stock) == [f"{CODE}-A1", f"{CODE}-A2", f"{CODE}-D2"], sorted(stock)
    assert stock[f"{CODE}-D2"]["regime"] == "depot" and stock[f"{CODE}-D2"]["deposant_id"] == R["fournisseur"], stock[f"{CODE}-D2"]
    assert stock[f"{CODE}-A1"]["regime"] == "propre" and stock[f"{CODE}-A1"]["deposant_id"] is None
    assert lire("reception", R["depot"])["regime"] == "depot"

    # PUMP : (100 + 200) / 2, sans le dépôt ni le prêt ; la pose et le retour au fournisseur n'y touchent pas.
    pump = ok(f"/e/valorisation?article_id={a}&etablissement_id={etab}")
    assert len(pump) == 1 and float(pump[0]["pump"]) == 150, pump
    pose, rendu = lire("mouvement", R["pose"]), lire("mouvement", R["rendu"])
    assert pose["regime"] == "depot" and float(pose["valeur_unitaire"]) == TARIF and float(pose["prix_unitaire"]) == TARIF, pose
    assert rendu["regime"] == "depot" and float(rendu["valeur_unitaire"]) == 0, rendu
    # Pose d'un prêt : entrée puis sortie le même jour, celui de la pose (avant-hier) ; achat au tarif, PUMP intact.
    pp = lire("mouvement", R["pose_pret"])
    assert pp["type"] == "sortie" and pp["regime"] == "pret" and pp["deposant_id"] == R["fournisseur"], pp
    assert float(pp["valeur_unitaire"]) == TARIF and pp["sejour"] == f"{CODE}-SEJ" and pp["le"][:10] == _dans(-2), pp
    assert lire("bon", pp["bon_id"])["le"][:10] == _dans(-2)
    rec = lire("reception", R["pret"])
    assert rec["regime"] == "pret" and rec["le"][:10] == _dans(-2), rec
    entrees = ok(f"/e/mouvement?article_id={a}&type=reception&regime=depot")
    assert len(entrees) == 3 and all(float(m["valeur_unitaire"]) == 0 and m["prix_unitaire"] is None and m["pump_apres"] is None
                                     for m in entrees), entrees

    # Vue du stock et synthèse du magasin : le dépôt et le prêt n'ont pas de valeur.
    vue = [s for s in ok("/vue_stock") if s["article_id"] == a]
    assert all(s["pump"] is None for s in vue if s["regime"] != "propre"), vue
    assert all(float(s["pump"]) == 150 for s in vue if s["regime"] == "propre"), vue

    # Refus : prêt reçu sans date d'intervention ; pose à venir ; dépôt d'un article d'économat ; destruction du dépôt ;
    # rendu à un autre ; achat sans prix.
    p9 = {"article_id": a, "quantite": 1, "lot": f"{CODE}-L", "numero_serie": f"{CODE}-P9", "peremption": PEREMPTION}
    refuse("date prévue de l'intervention", "/reception", {"magasin_destination_id": mag, "fournisseur_id": R["fournisseur"], "regime": "pret",
           "lignes": [p9]})
    refuse("à venir", "/pose_pret", {"fournisseur_id": R["fournisseur"], "magasin_id": mag, "uf_id": S["uf"]["PIN:BLOC"]["id"],
           "le": _dans(1), "lignes": [p9]})
    assert not ok(f"/e/stock?article_id={a}&regime=pret")
    eco = next(x for k, x in S["art"].items() if x["nature"] == "economat")
    refuse("ne se reçoit pas en dépôt", "/reception", {"magasin_destination_id": mag, "fournisseur_id": R["fournisseur"], "regime": "depot",
           "lignes": [{"article_id": eco["id"], "quantite": 1}]})
    d2 = {"article_id": a, "quantite": 1, "magasin_source_id": mag, "lot": f"{CODE}-L", "numero_serie": f"{CODE}-D2"}
    refuse("ne se détruit pas", "/bon", {"type": "destruction", "motif": "Casse", "lignes": [d2]})
    autre = next(f["id"] for f in S["four"].values() if f["id"] != R["fournisseur"])
    refuse("au fournisseur qui l'a déposé", "/bon", {"type": "retour_fournisseur", "fournisseur_id": autre, "lignes": [d2]})
    refuse("le prix unitaire", "/reception", {"magasin_destination_id": mag, "fournisseur_id": R["fournisseur"],
           "lignes": [{"article_id": a, "quantite": 1, "lot": f"{CODE}-L", "numero_serie": f"{CODE}-A9", "peremption": PEREMPTION}]})
