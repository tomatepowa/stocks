import json

from api import ok
from cas._aide import page, sql
from cas._comptes import MOT_DE_PASSE, Poste, compte

CODE = "CPT08"
TITRE = "Ni mot de passe, ni jeton, ni leur empreinte, dans les réponses de l'API ou au journal"
THEME = "Comptes"
A_VOIR = ["Comptes et profils › Derniers changements : « mot de passe changé », « jeton créé », sans leur valeur"]


def construire(S):
    return {"compte": compte("cpt08", "Secrets", "CPT08"), "_liens": [page("#comptes", "Comptes et profils")]}


def verifier(S, R):
    p = Poste().connecter("cpt08")
    session = next(iter(p.cookies)).value
    provisoire = ok(f"/comptes/{R['compte']['id']}/mot_de_passe", {})["mot_de_passe"]
    prog = next((x for x in ok("/programmes") if x["libelle"] == CODE), None)
    prog = ok(f"/programmes/{prog['id']}/jeton", {}) if prog else ok("/programmes", {"genre": "collecteur", "libelle": CODE})
    secrets = [MOT_DE_PASSE, provisoire, session, prog["jeton"], "$argon2",
               *sql("select empreinte from compte_secret union all select empreinte from programme_jeton union all select empreinte from session").split()]
    reponses = json.dumps([ok(x) for x in ("/moi", "/comptes", "/comptes/historique", "/programmes", "/profils", "/schema", "/parametres")])
    for s in secrets:
        assert s not in reponses, "secret dans une réponse"
    # Le journal entier, sans le rapatrier.
    motif = " or ".join(f"position('{s}' in t) > 0" for s in secrets)
    assert sql(f"select count(*) from (select coalesce(avant::text, '') || coalesce(apres::text, '') t from journal) j where {motif}") == "0"
    assert {"mot de passe changé", "jeton créé"} <= {h["operation"] for h in ok("/comptes/historique")}
    # Aucun fichier de l'API générique ne montre ces tables.
    for nom in ("compte", "compte_secret", "session", "programme_jeton", "essai_connexion"):
        assert nom not in {e["nom"] for e in ok("/schema")["entites"]}
    compte("cpt08", "Secrets", "CPT08")
