"""Mouvements, réceptions et bons ne se modifient pas, ne s'effacent pas et ne se vident pas, même en SQL direct (essais
dans une transaction annulée)."""
from cas._aide import PEREMPTION, nouvel_article, recevoir, sortir
from cas.rec08_reception_immuable import sql_refuse

CODE = "SQL03"
TITRE = "Mouvements, réceptions et bons : modification, effacement et vidage refusés en SQL"
THEME = "Règles de la base"
A_VOIR = ["« SQL03 Témoin des documents » : une réception et un bon de sortie, intouchables"]


def construire(S):
    art = nouvel_article(S, CODE, "Témoin des documents", "unité")
    r = recevoir(S, "PIN:RES", art["id"], 10, S["four"]["grossiste"]["id"], 1, f"{CODE} BL", lot=f"{CODE}-A", peremption=PEREMPTION)
    s = sortir(S, "PIN:RES", "PIN:MED", art["id"], 2, f"{CODE}-A")
    return {"reception": r["reception_id"], "entree": r["id"], "sortie": s["id"], "bon": s["bon_id"]}


def verifier(S, R):
    essais = {
        "Un mouvement ne se modifie pas": [f"update mouvement set quantite = 1 where id = {int(R['sortie'])}",
                                           f"delete from mouvement where id = {int(R['entree'])}", "truncate mouvement cascade"],
        "Une réception enregistrée ne se modifie pas": [f"update reception set document = 'x' where id = {int(R['reception'])}",
                                                        f"delete from reception where id = {int(R['reception'])}"],
        "Un bon enregistré ne se modifie pas": [f"update bon set sejour = 'x' where id = {int(R['bon'])}",
                                                f"delete from bon where id = {int(R['bon'])}"],
    }
    for message, requetes in essais.items():
        for q in requetes:
            assert message in sql_refuse(f"begin; {q}; rollback;"), q
