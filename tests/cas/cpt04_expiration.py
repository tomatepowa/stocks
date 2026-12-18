from api import refuse
from cas._aide import page, sql
from cas._comptes import Poste, compte

CODE = "CPT04"
TITRE = "Une session expire après un temps sans activité, et dans tous les cas après sa durée maximale (réglages)"
THEME = "Comptes"
A_VOIR = ["Paramètres généraux › Connexion : déconnexion sans activité (30 minutes), durée maximale (12 heures)"]


def construire(S):
    return {"compte": compte("cpt04", "Expiration", "CPT04"), "_liens": [page("#parametres", "Paramètres généraux")]}


def verifier(S, R):
    p = Poste()
    vieillir = lambda quoi: sql(f"update session set {quoi} where compte_id = {R['compte']['id']}")  # noqa: E731
    expiree = (401, "Votre session a expiré : reconnectez-vous")
    sql(f"delete from session where compte_id = {R['compte']['id']}")
    p.connecter("cpt04")
    vieillir("vue_le = now() - interval '29 minutes'")
    assert p("/moi")[0] == 200
    assert sql(f"select bool_and(vue_le > now() - interval '1 minute') from session where compte_id = {R['compte']['id']}") == "t", \
        "s'en servir la prolonge"
    vieillir("vue_le = now() - interval '31 minutes'")
    assert p("/moi") == expiree
    p.connecter("cpt04")
    vieillir("ouverte_le = now() - interval '12 hours 1 minute'")
    assert p("/moi") == expiree, "même si elle sert"
    sql(f"delete from session where compte_id = {R['compte']['id']}")
    refuse("de 5 à 720 minutes", "/parametres", {"session_inactivite_min": 0}, "PUT")
    refuse("de 1 à 24 heures", "/parametres", {"session_duree_h": 200}, "PUT")
