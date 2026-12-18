"""Facturation et patients d'un seul établissement : les siens, au même prix que pour qui voit tout."""
from api import creer, lister, ok, un
from cas._aide import lien, page
from cas._comptes import Poste, compte, livre
from hl7 import accepte, adt, pid

CODE = "PER02"
TITRE = "Facturation d'un seul établissement : ses patients, ses délivrances (même faites par la PUI centrale), au même prix ; rien des autres"
THEME = "Périmètre"
APP = "PER02APP"
A_VOIR = ["PERDEUX Paule a un séjour aux Pins et un au Sud : chacun ne voit que le sien",
          "Connecté par « per02-pin » : les séjours et les produits en sus des Pins seulement"]


def construire(S):
    for cle in ("PIN", "SUD"):
        compte(f"per02-{cle.lower()}", f"Facturation {cle}", "PER02", livre("Facturation, DIM", "etablissement", S["etab"][cle]))
    # Un seul dossier patient pour tout le groupe : le même patient, un séjour dans chaque établissement.
    cnx = creer("connexion", etablissement_id=S["etab"]["PIN"]["id"], libelle=f"{CODE} dossier du groupe", application=APP, actif=True)
    for n, cle in enumerate(("PIN", "SUD"), 1):
        creer("uf_externe", connexion_id=cnx["id"], code_externe=f"PER02-{cle}", uf_id=S["uf"][f"{cle}:MED"]["id"])
        accepte(adt(APP, str(n), "A01", pid("PER02-P", "PERDEUX", "Paule", nda=f"PER02-{cle}"), {2: "I", 3: f"PER02-{cle}", 19: f"PER02-{cle}"},
                    {1: f"Z-{cle}", 2: f"2026121{n}090000", 4: "INSERT", 5: "N", 9: "HMS"}, le=f"2026121{n}090000"))
    return {"_liens": [lien("patient", un("patient", ipp="PER02-P"), "Patient PER02-P"), page("#en_sus", "Produits en sus délivrés")]}


def verifier(S, R):
    periode = "du=2026-01-01&au=2030-12-31"
    for cle in ("PIN", "SUD"):
        p, e = Poste().connecter(f"per02-{cle.lower()}"), S["etab"][cle]["id"]
        chemin = f"/fichcomp?etablissement_id={e}&{periode}"
        statut, r = p(chemin)
        assert statut == 200 and r == ok(chemin), f"{cle} : pas la même chose que pour qui voit tout"
        tout = {x["id"] for x in ok(f"/en_sus?{periode}")["lignes"] if x["uf"].startswith(f"{cle}-")}
        assert tout <= {x["id"] for x in p(f"/en_sus?{periode}")[1]["lignes"]}
        sejours = p("/e/sejour")[1]
        assert len(sejours) == len(lister("sejour", etablissement_id=e)) and all(s["etablissement_id"] == e for s in sejours)
        siens = {s["patient_id"] for s in sejours}
        assert {x["fusionne_dans_id"] or x["id"] for x in p("/e/patient")[1]} == siens
    # Patient suivi dans deux établissements : chacun le voit, avec son seul séjour, et rien ne trahit l'autre.
    commun = un("patient", ipp="PER02-P")
    assert len(lister("sejour", patient_id=commun["id"])) == 2 and commun["maj_le"]
    for cle in ("PIN", "SUD"):
        p, autre = Poste().connecter(f"per02-{cle.lower()}"), "SUD" if cle == "PIN" else "PIN"
        assert [s["numero"] for s in p(f"/e/sejour?patient_id={commun['id']}")[1]] == [f"PER02-{cle}"]
        assert [s["numero"] for s in p("/sejours?q=PER02-P")[1]["sejours"]] == [f"PER02-{cle}"]
        fiches = p(f"/e/patient/{commun['id']}")[1], p(f"/e/patient?ipp=PER02-P&_cols=maj_le&tri=-maj_le")[1][0]
        for f in fiches:
            assert f["nom_naissance"] == "PERDEUX" and not {"maj_le", "traits_le"} & set(f) and f"PER02-{autre}" not in str(f), f
        mvts = p("/e/sejour_mouvement")[1]
        assert mvts and all(m["uf_hebergement"] != f"PER02-{autre}" for m in mvts)
    assert len(lister("sejour")) > len(Poste().connecter("per02-sud")("/e/sejour")[1]), "l'essai ne prouve rien sans séjours ailleurs"
    autre = next(s for s in lister("sejour") if s["etablissement_id"] != S["etab"]["SUD"]["id"])
    assert Poste().connecter("per02-sud")(f"/e/sejour/{autre['id']}")[0] == 404
