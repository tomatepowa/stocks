"""DOT01 : dotation d'un service dont le stock n'est pas suivi, renouvelée par des sorties ; les stupéfiants le sont sur
l'état récapitulatif d'administration (arrêté du 12 mars 2013, art. 3), jamais au-delà de la dotation."""
import datetime

from api import creer, lire, lister, ok, refuse
from cas._aide import PEREMPTION, nouvel_article, page, recevoir, sortir
from cas.bon13_imprimer import imprimer
from front import scenario

CODE = "DOT01"
TITRE = "Dotation de service : renouvelée par plein-vide ; stupéfiant sur l'état d'administration, sans séjour mais jamais au-delà de la dotation"
THEME = "Dotations"
A_VOIR = ["Sortie vers un service, UF « Hospitalisation médecine » des Pins : boutons « Plein-vide » et « Dotation complète » ; au-delà de la dotation, la ligne et la relecture le disent",
          "Registre des stupéfiants des Pins : le renouvellement porte la référence de l'état d'administration"]


def construire(S):
    uf, f = S["uf"]["PIN:MED"]["id"], S["prix"]["MED-GRP:para500:0"]["fournisseur_id"]
    simple = nouvel_article(S, CODE, "Furosémide 20 mg/2 mL ampoule", "ampoule")["id"]
    stup = nouvel_article(S, CODE, "Morphine 10 mg/1 mL ampoule", "ampoule", liste="stupefiant")["id"]
    coffre = S["emp"]["PIN:COFFRE"]["id"]
    for a, plus in ((simple, {}), (stup, {"emplacement_destination_id": coffre})):
        recevoir(S, "PIN:RES", a, 50, f, 1, f"{CODE}-BL{a}", lot=f"{CODE}-{a}", peremption=PEREMPTION, **plus)
        creer("dotation", uf_id=uf, article_id=a, quantite=10)
    sortir(S, "PIN:RES", "PIN:MED", simple, 4, lot=f"{CODE}-{simple}")
    bon = _renouveler(S, stup, 6, f"{CODE}-ETAT-1")[0]["bon_id"]
    return {"simple": simple, "stup": stup, "bon": lire("bon", bon)["code"],
            "_liens": [page("#dotation", "Dotations des services"), page("#preparer?type=sortie", "Renouveler une dotation")]}


def _corps(S, article, quantite, etat, uf="PIN:MED"):
    return {"type": "sortie", "uf_id": S["uf"][uf]["id"], "etat_administration": etat, "lignes": [
        {"article_id": article, "quantite": quantite, "magasin_source_id": S["mag"]["PIN:RES"]["id"],
         "emplacement_source_id": S["emp"]["PIN:COFFRE"]["id"], "lot": f"{CODE}-{article}"}]}


def _renouveler(S, *args):
    return ok("/bon", _corps(S, *args))


def verifier(S, R):
    stup, uf = R["stup"], S["uf"]["PIN:MED"]["id"]
    # Une fois par UF et par article, au-dessus de zéro.
    refuse("existe déjà", "/e/dotation", {"uf_id": uf, "article_id": stup, "quantite": 5})
    refuse("Valeurs incohérentes", "/e/dotation", {"uf_id": S["uf"]["PIN:ORTHO"]["id"], "article_id": stup, "quantite": 0})

    # Stupéfiant : ni sans état, ni hors dotation, ni au-delà (contrôle strict des Pins).
    refuse("séjour (ou IPP) et prescripteur obligatoires", "/bon", _corps(S, stup, 1, ""))
    refuse("n'est pas dans la dotation", "/bon", _corps(S, stup, 1, f"{CODE}-ETAT-1", "PIN:ORTHO"))
    refuse("au-delà de la dotation (10) : 6 déjà délivré", "/bon", _corps(S, stup, 5, f"{CODE}-etat-1 "))
    refuse("au-delà de la dotation", "/bon", _corps(S, stup, 11, f"{CODE}-ETAT-2"))
    assert not next(m for m in ok(f"/e/mouvement?article_id={stup}&type=sortie"))["hors_regle"]

    # Au registre et sur le bon.
    jour = datetime.date.today()
    lignes = ok(f"/registre?pui_id={S['pui']['PIN']['id']}&article_id={stup}&du={jour - datetime.timedelta(1)}&au={jour}")["lignes"]
    assert any(f"Dotation, état {CODE}-ETAT-1" in (l["motif"] or "") for l in lignes), lignes
    assert f"{CODE}-ETAT-1" in imprimer(R["bon"])

    # À l'écran : rappel, puis dépassement, sauf sortie nominative.
    def dit(q, sejour=""):
        return scenario(f"""const form = {{ _type: "sortie", _dotation: new Map([[{stup}, 10]]), elements: {{ sejour: {{ value: "{sejour}" }} }} }};
          return dotationLigne(form, await api("/api/e/article/{stup}"), {q});""", [("app.js", "nf"), ("app.js", "enUnites"), ("preparer.js", "dotationLigne")])
    assert dit(10)[1] == "" and "Plus que la dotation" in dit(11)[1] and dit(11, "123")[1] == ""

    # Pas de dotation pour ce que l'armoire de l'UF suit déjà en stock.
    armoire = S["mag"]["PIN:ARM-MED"]["id"]
    assert lire("magasin", armoire)["uf_id"] == uf
    refuse("est en dotation dans l'UF", "/e/article_magasin", {"magasin_id": armoire, "article_id": R["simple"], "stock_maxi": 10})
    suivi = lister("article_magasin", magasin_id=armoire)[0]["article_id"]
    refuse("déjà suivi en stock dans l'armoire", "/e/dotation", {"uf_id": uf, "article_id": suivi, "quantite": 5})
