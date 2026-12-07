"""Une réception ne se modifie pas et ne s'efface pas (ni par l'API ni dans la base) ; on la corrige par un retour au
fournisseur, qui ne dépasse pas ce qui a été reçu."""
import subprocess
from pathlib import Path

from api import creer, lire, ok, refuse
from cas._aide import PEREMPTION, lien, recevoir

CODE = "REC08"
TITRE = "Une réception ne se modifie pas ; un retour ne dépasse pas ce qui a été reçu et pas encore renvoyé"
THEME = "Réceptions"
A_VOIR = ["« REC08 Glucose 5 % poche 500 mL » : réceptions de 30 puis 10 du même lot ; retour de 10 de la première accepté, de 25 refusé (reste : 20)"]


def sql_refuse(requete):
    """Message d'erreur de la base pour une requête qui doit être refusée."""
    r = subprocess.run(["docker", "compose", "exec", "-T", "db", "psql", "-U", "stocks", "-d", "stocks", "-At", "-v", "ON_ERROR_STOP=1",
                        "-c", requete], cwd=Path(__file__).resolve().parents[2], capture_output=True)
    assert r.returncode != 0, f"accepté par la base : {requete}"
    return r.stderr.decode("utf-8")


def construire(S):
    art = creer("article", referentiel_id=S["ref"]["MED-GRP"]["id"], nature="medicament", famille_id=S["fam"]["medicament:SOLUTES"]["id"],
                designation=f"{CODE} Glucose 5 % poche 500 mL", unite_stock="poche")
    gros = S["four"]["grossiste"]["id"]
    m = recevoir(S, "PIN:RES", art["id"], 30, gros, 1.1, f"{CODE} BL 1", lot=f"{CODE}-A", peremption=PEREMPTION)
    # Même lot reçu une seconde fois : le stock (30) dépasse ce qui reste à renvoyer de la première réception (20).
    recevoir(S, "PIN:RES", art["id"], 10, gros, 1.1, f"{CODE} BL 2", lot=f"{CODE}-A", peremption=PEREMPTION)
    ok("/bon", {"type": "retour_fournisseur", "fournisseur_id": gros, "motif": "Erreur de livraison", "lignes": [
        {"article_id": art["id"], "quantite": 10, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-A",
         "peremption": PEREMPTION, "retour_de_id": m["id"]}]})
    return {"article": art["id"], "mouvement": m["id"], "reception": m["reception_id"],
            "_liens": [lien("article", lire("article", art["id"])), lien("reception", lire("reception", m["reception_id"]))]}


def verifier(S, R):
    gros = S["four"]["grossiste"]["id"]
    refuse("ne se modifient pas", f"/e/reception/{R['reception']}", {"document": "autre"}, "PUT")
    refuse("ne se suppriment pas", f"/e/reception/{R['reception']}", None, "DELETE")
    refuse("ne se modifient pas", f"/e/mouvement/{R['mouvement']}", {"quantite": 40}, "PUT")
    assert "ne se modifie pas" in sql_refuse(f"update reception set document = 'autre' where id = {int(R['reception'])}")
    assert "ne se modifie pas" in sql_refuse(f"update mouvement set quantite = 40 where id = {int(R['mouvement'])}")
    refuse("reste : 20", "/bon", {"type": "retour_fournisseur", "fournisseur_id": gros, "motif": "Erreur", "lignes": [
        {"article_id": R["article"], "quantite": 25, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-A",
         "peremption": PEREMPTION, "retour_de_id": R["mouvement"]}]})
