"""BON14 : un médicament à risque (liste de la PUI, ou du service servi) est signalé quand on le délivre et sur le bon."""
from api import creer, lire, lister
from cas._aide import PEREMPTION, nouvel_article, page, recevoir, sortir
from cas.bon13_imprimer import imprimer
from front import scenario

CODE = "BON14"
TITRE = "Médicament à risque : signalé à la sortie et sur le bon, par la liste de la PUI pour tous, par celle du service pour lui seul"
THEME = "Bons"
A_VOIR = ["Sortir « BON14 Potassium » vers n'importe quelle UF : « ⚠ À risque » sur la ligne et à la relecture ; « BON14 Insuline » : pour la médecine des Pins seulement"]


def signale(article, service):
    return scenario(f"return motifRisque(await api('/api/e/article/{article}'), await risquesDuService({service or 'null'}));",
                    [("bons.js", "risquesDuService"), ("bons.js", "motifRisque")])


def construire(S):
    service = lire("uf", S["uf"]["PIN:MED"]["id"])["service_id"]
    pui = nouvel_article(S, CODE, "Potassium chlorure 10 % ampoule", "ampoule", a_risque=True)
    svc = nouvel_article(S, CODE, "Insuline rapide flacon", "flacon")
    creer("risque_service", article_id=svc["id"], service_id=service, motif="Erreurs de dose")
    f = S["prix"]["MED-GRP:para500:0"]["fournisseur_id"]
    bon = None
    for a in (pui, svc):
        recevoir(S, "PIN:RES", a["id"], 20, f, 1, f"{CODE}-BL{a['id']}", lot=f"{CODE}-{a['id']}", peremption=PEREMPTION)
        bon = sortir(S, "PIN:RES", "PIN:MED", a["id"], 2, lot=f"{CODE}-{a['id']}", bon_id=bon)["bon_id"]
    b = lire("bon", bon)
    return {"pui": pui["id"], "svc": svc["id"], "service": service, "bon": b["code"], "_liens": [page(f"#imprimer_bon/{b['code']}", b["code"])]}


def verifier(S, R):
    autre = next(s["id"] for s in lister("service", limit=100) if s["id"] != R["service"])
    assert signale(R["pui"], autre) == signale(R["pui"], None) == "liste de la PUI"
    assert signale(R["svc"], R["service"]) == "liste du service : Erreurs de dose"
    assert signale(R["svc"], autre) == "" == signale(S["art"]["MED-GRP:para500"]["id"], R["service"])
    assert imprimer(R["bon"]).count("Médicament à risque") == 2
