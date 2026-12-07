"""Stock, lots et valorisation ne s'écrivent que par les mouvements : en SQL direct, toute écriture est refusée (chaque
essai est fait dans une transaction annulée, pour ne rien laisser s'il passait)."""
from api import refuse
from cas._aide import PEREMPTION, nouvel_article, recevoir
from cas.rec08_reception_immuable import sql_refuse

CODE = "SQL02"
TITRE = "Stock, lots et valorisation : refus d'écrire en SQL direct, et par l'API"
THEME = "Règles de la base"
A_VOIR = ["« SQL02 Témoin du stock » : 10 en stock, lot SQL02-A ; aucune modification possible hors mouvement"]


def construire(S):
    art = nouvel_article(S, CODE, "Témoin du stock", "unité")
    recevoir(S, "PIN:RES", art["id"], 10, S["four"]["grossiste"]["id"], 1, f"{CODE} BL", lot=f"{CODE}-A", peremption=PEREMPTION)
    return {"article": art["id"]}


def verifier(S, R):
    a = int(R["article"])
    # Par l'API : ces tables sont en lecture seule.
    for table in ("stock", "lot", "valorisation"):
        refuse("", f"/e/{table}", {"article_id": a})
    assert "que par des mouvements" in sql_refuse(f"begin; update stock set quantite = 99 where article_id = {a}; rollback;")
    assert "que par des mouvements" in sql_refuse(f"begin; delete from stock where article_id = {a}; rollback;")
    for q in (f"update lot set peremption = '2031-01-31' where article_id = {a}", f"delete from lot where article_id = {a}",
              f"insert into lot (article_id, lot) values ({a}, '{CODE}-Z')", "truncate lot cascade"):
        assert "Un lot ne se modifie que par des mouvements" in sql_refuse(f"begin; {q}; rollback;"), q
    for q in (f"update valorisation set pump = 99 where article_id = {a}", f"delete from valorisation where article_id = {a}",
              "truncate valorisation"):
        assert "Le PUMP ne change que par des mouvements" in sql_refuse(f"begin; {q}; rollback;"), q
