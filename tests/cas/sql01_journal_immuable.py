"""Le journal d'audit trace chaque écriture et ne se modifie ni ne s'efface, même directement en SQL."""
from api import ok
from cas._aide import nouvel_article, sql
from cas.rec08_reception_immuable import sql_refuse

CODE = "SQL01"
TITRE = "Journal d'audit : chaque création notée ; modification, effacement et vidage refusés en SQL"
THEME = "Règles de la base"
A_VOIR = ["Historique de « SQL01 Témoin du journal » : sa création, puis sa modification"]


def construire(S):
    art = nouvel_article(S, CODE, "Témoin du journal", "unité")
    ok(f"/e/article/{art['id']}", {"dci": "Témoin"}, "PUT")
    return {"article": art["id"]}


def verifier(S, R):
    ops = sql(f"select string_agg(operation, ',' order by id) from journal where table_nom = 'article' and ligne_id = {int(R['article'])}")
    assert ops.split(",")[:1] == ["création"] and len(ops.split(",")) >= 2, ops
    assert ok(f"/journal/article/{R['article']}"), "l'historique se lit par l'API"
    j = f"(select min(id) from journal where table_nom = 'article' and ligne_id = {int(R['article'])})"
    for requete in (f"update journal set operation = 'x' where id = {j}", f"delete from journal where id = {j}", "truncate journal"):
        assert "ni modifié ni effacé" in sql_refuse(f"begin; {requete}; rollback;"), requete
