"""Un bon ne se modifie pas et ne s'efface pas, ni ses lignes (mouvements) : on saisit un mouvement inverse."""
from api import creer, lire, ok, refuse
from cas._aide import PEREMPTION, lien, recevoir
from cas.rec08_reception_immuable import sql_refuse

CODE = "BON12"
TITRE = "Un bon (SOR) ne se modifie pas et ne s'efface pas, ni par l'API ni dans la base"
THEME = "Bons"
A_VOIR = ["Bon de sortie de « BON12 Chlorhexidine 2 % flacon » : pas de bouton « Modifier », pas de suppression"]


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:SOLUTES"]["id"],
                designation=f"{CODE} Chlorhexidine 2 % flacon", unite_stock="flacon")
    recevoir(S, "PIN:RES", art["id"], 20, S["four"]["grossiste"]["id"], 1.5, f"{CODE} BL 1", lot=f"{CODE}-A", peremption=PEREMPTION)
    m = ok("/bon", {"type": "sortie", "uf_id": S["uf"]["PIN:MED"]["id"], "lignes": [
        {"article_id": art["id"], "quantite": 5, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-A",
         "peremption": PEREMPTION}]})[0]
    return {"article": art["id"], "bon": m["bon_id"], "mouvement": m["id"],
            "_liens": [lien("article", lire("article", art["id"])), lien("bon", lire("bon", m["bon_id"]))]}


def verifier(S, R):
    assert lire("bon", R["bon"])["code"].startswith("SOR")
    refuse("ne se modifient pas", f"/e/bon/{R['bon']}", {"sejour": "autre"}, "PUT")
    refuse("ne se suppriment pas", f"/e/bon/{R['bon']}", None, "DELETE")
    refuse("ne se suppriment pas", f"/e/mouvement/{R['mouvement']}", None, "DELETE")
    assert "ne se modifie pas" in sql_refuse(f"update bon set sejour = 'autre' where id = {int(R['bon'])}")
    assert "ne se modifie pas" in sql_refuse(f"delete from mouvement where id = {int(R['mouvement'])}")
