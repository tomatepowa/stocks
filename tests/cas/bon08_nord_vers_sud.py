"""Du Nord au dépôt du Sud (même PUI, autre établissement) : sans précision, le stock reste au Nord (dépôt servi par sa
PUI, pas de cession) ; cédé au Sud, il change de propriétaire au PUMP du Nord, entre établissements de la même entité
juridique. Une sortie du stock du Nord vers une UF du Sud est aussi une cession."""
import datetime

from api import lire, lister, ok
from cas._aide import PEREMPTION, lien, nouvel_article, recevoir, sortir

CODE = "BON08"
TITRE = "Du Nord au dépôt du Sud : resté au Nord sans précision, cédé au Sud au PUMP du Nord sinon"
THEME = "Bons"
A_VOIR = ["« BON08 Amikacine 500 mg flacon » : 100 reçus au Nord à 4 € ; 20 transférés au dépôt du Sud (restent au Nord), 30 cédés au Sud",
          "Puis 5 du stock du Nord sortis vers la médecine du Sud : cession",
          "Rapport des cessions : Nord → Sud, même entité juridique"]


def construire(S):
    art = nouvel_article(S, CODE, "Amikacine 500 mg flacon", "flacon")
    recevoir(S, "NOR:RES", art["id"], 100, S["four"]["grossiste"]["id"], 4, f"{CODE} BL", lot=f"{CODE}-A", peremption=PEREMPTION)

    def transferer(**bon):
        return ok("/bon", {"type": "transfert", "magasin_destination_id": S["mag"]["SUD:RES"]["id"], **bon, "lignes": [
            {"article_id": art["id"], "quantite": bon.pop("_q"), "magasin_source_id": S["mag"]["NOR:RES"]["id"], "lot": f"{CODE}-A"}]})[0]
    garde = transferer(_q=20)
    cede = transferer(_q=30, proprietaire_destination_id=S["etab"]["SUD"]["id"])
    sortie = sortir(S, "SUD:RES", "SUD:MED", art["id"], 5, f"{CODE}-A", proprietaire_id=S["etab"]["NOR"]["id"])
    return {"article": art["id"], "garde": garde["id"], "cede": cede["id"], "sortie": sortie["id"],
            "_liens": [lien("bon", lire("bon", cede["bon_id"]))]}


def verifier(S, R):
    nor, sud = S["etab"]["NOR"]["id"], S["etab"]["SUD"]["id"]
    g, c, s = (lire("mouvement", R[k]) for k in ("garde", "cede", "sortie"))
    assert (g["proprietaire_destination_id"], g["cession"]) == (nor, False), g
    assert (c["proprietaire_destination_id"], c["cession"], float(c["valeur_unitaire"])) == (sud, True, 4), c
    assert (s["proprietaire_id"], s["cession"]) == (nor, True), s
    stock = {(x["magasin_id"], x["proprietaire_id"]): float(x["quantite"]) for x in lister("stock", article_id=R["article"])}
    assert stock == {(S["mag"]["NOR:RES"]["id"], nor): 50, (S["mag"]["SUD:RES"]["id"], nor): 15, (S["mag"]["SUD:RES"]["id"], sud): 30}, stock
    assert {v["etablissement_id"]: float(v["pump"]) for v in lister("valorisation", article_id=R["article"])} == {nor: 4, sud: 4}
    jour = datetime.date.today()
    r = ok(f"/cessions?du={jour - datetime.timedelta(days=1)}&au={jour + datetime.timedelta(days=1)}&etablissement_id={sud}")
    miennes = {l["id"]: l for l in r["lignes"] if l["id"] in (R["cede"], R["sortie"], R["garde"])}
    assert set(miennes) == {R["cede"], R["sortie"]}, miennes
    assert all(l["meme_ej"] for l in miennes.values()) and float(miennes[R["sortie"]]["montant"]) == 20, miennes
