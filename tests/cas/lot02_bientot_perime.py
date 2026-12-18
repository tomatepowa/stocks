"""Un lot qui périme dans le délai d'alerte (`alerte_peremption_mois`, 3 mois) est signalé dans la vue du stock ; un lot
périmé l'est autrement ; les autres non."""
import datetime

from api import lister, ok
from cas._aide import lien, nouvel_article, page, recevoir
from front import scenario

CODE = "LOT02"
TITRE = "Vue du stock : lot qui périme dans 2 mois signalé « proche », lot de l'an prochain non, lot périmé « périmé »"
THEME = "Lots"
A_VOIR = ["Vue du stock, « LOT02 Clindamycine 600 mg ampoule » : lot LOT02-PROCHE en orange (dans 2 mois), LOT02-LOIN normal, LOT02-PERIME en rouge"]


def dates():
    j = datetime.date.today()
    return {"PROCHE": j + datetime.timedelta(days=60), "LOIN": j + datetime.timedelta(days=400), "PERIME": j - datetime.timedelta(days=10)}


def construire(S):
    art = nouvel_article(S, CODE, "Clindamycine 600 mg ampoule", "ampoule")
    for lot, per in dates().items():
        recevoir(S, "PIN:RES", art["id"], 10, S["four"]["grossiste"]["id"], 1, f"{CODE} BL", lot=f"{CODE}-{lot}", peremption=per.isoformat())
    return {"article": art["id"], "_liens": [lien("article", art), page("#vue_stock", "Vue du stock")]}


def etat_peremption(dates_):
    return scenario(f"return {list(dates_)!r}.map(etatPeremption);",
                    [("parametres.js", n) for n in ("dateReference", "moisAlerte", "limitePeremption", "etatPeremption")])


def verifier(S, R):
    lignes = {l["lot"]: l["peremption"] for l in ok("/vue_stock") if l["article_id"] == R["article"]}
    assert set(lignes) == {f"{CODE}-{k}" for k in dates()}, lignes
    ordre = [f"{CODE}-PROCHE", f"{CODE}-LOIN", f"{CODE}-PERIME"]
    assert etat_peremption([lignes[l] for l in ordre]) == ["proche", "", "perime"]
    # Liste des lots qui périment bientôt (filtre de la vue « à surveiller ») : seulement le lot proche.
    j = datetime.date.today()
    fin = (j + datetime.timedelta(days=92)).isoformat()
    proches = [s["lot"] for s in lister("stock", article_id=R["article"], **{":peremption": f">={j} <{fin}"})]
    assert proches == [f"{CODE}-PROCHE"], proches
