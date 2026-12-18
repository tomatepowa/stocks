from concurrent.futures import ThreadPoolExecutor

from cas._aide import page, sql
from cas._comptes import MOT_DE_PASSE, Poste, compte

CODE = "CPT09"
TITRE = "Essais ratés ralentis : 30 secondes après le cinquième, puis le double, 15 minutes au plus ; un identifiant inconnu aussi"
THEME = "Comptes"
A_VOIR = ["Page de connexion : après cinq mauvais mots de passe, « Trop d'essais : réessayez dans… »"]


def construire(S):
    return {"compte": compte("cpt09", "Essais", "CPT09"), "_liens": [page("#comptes", "Comptes et profils")]}


def verifier(S, R):
    essayer = lambda qui, mdp="pas celui-là du tout": Poste()("/session", {"identifiant": qui, "mot_de_passe": mdp})  # noqa: E731
    cle = lambda qui: f"identifiant = encode(sha256('{qui}'), 'hex')"  # noqa: E731
    for qui in ("cpt09", "cpt09-inconnu"):
        sql(f"delete from essai_connexion where {cle(qui)}")
        # Lancés ensemble : pas plus de cinq ne passent.
        with ThreadPoolExecutor(10) as ensemble:
            statuts = sorted(s for s, _ in ensemble.map(lambda _: essayer(qui), range(10)))
        assert statuts == [401] * 5 + [429] * 5, (qui, statuts)
    statut, r = essayer("cpt09", MOT_DE_PASSE)
    assert statut == 429 and "Trop d'essais : réessayez dans" in r, "même le bon attend"
    # Le délai passé, on réessaie ; raté encore, il double.
    sql(f"update essai_connexion set attendre_jusqu_a = now() where {cle('cpt09')}")
    assert essayer("cpt09")[0] == 401
    assert 50 <= float(sql(f"select extract(epoch from attendre_jusqu_a - now()) from essai_connexion where {cle('cpt09')}")) <= 60
    sql(f"update essai_connexion set echecs = 400, attendre_jusqu_a = now() where {cle('cpt09')}")
    assert essayer("cpt09")[0] == 401
    assert float(sql(f"select extract(epoch from attendre_jusqu_a - now()) from essai_connexion where {cle('cpt09')}")) <= 900
    # Réussi : tout est oublié.
    sql(f"update essai_connexion set attendre_jusqu_a = now() where {cle('cpt09')}")
    assert essayer("cpt09", MOT_DE_PASSE)[0] == 200
    assert sql(f"select count(*) from essai_connexion where {cle('cpt09')}") == "0"
    sql(f"delete from essai_connexion where {cle('cpt09-inconnu')}")
