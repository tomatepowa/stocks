"""Sortie vers une UF : les lignes d'un même jour et d'un même destinataire vont sur un seul bon SOR (on y ajoute) ;
une autre UF ne peut pas s'y ajouter et ouvre un autre bon."""
from api import lire, lister, ok, refuse
from cas._aide import PEREMPTION, lien, nouvel_article, recevoir, sortir

CODE = "BON01"
TITRE = "Sorties du jour vers la médecine sur un seul bon SOR ; l'orthopédie a le sien"
THEME = "Bons"
A_VOIR = ["« BON01 Ondansétron 8 mg comprimé » : un bon SOR pour la médecine (5 puis 3, deux lignes), un autre pour l'orthopédie (2)",
          "Ajouter la ligne de l'orthopédie au bon de la médecine : refusé (autre destinataire)"]


def construire(S):
    art = nouvel_article(S, CODE, "Ondansétron 8 mg comprimé", "comprimé")
    recevoir(S, "PIN:RES", art["id"], 50, S["four"]["grossiste"]["id"], 0.3, f"{CODE} BL", lot=f"{CODE}-A", peremption=PEREMPTION)
    m1 = sortir(S, "PIN:RES", "PIN:MED", art["id"], 5, f"{CODE}-A")
    m2 = sortir(S, "PIN:RES", "PIN:MED", art["id"], 3, f"{CODE}-A", bon_id=m1["bon_id"])
    m3 = sortir(S, "PIN:RES", "PIN:ORTHO", art["id"], 2, f"{CODE}-A")
    return {"article": art["id"], "med": m1["bon_id"], "med2": m2["bon_id"], "ortho": m3["bon_id"],
            "_liens": [lien("bon", lire("bon", m1["bon_id"])), lien("bon", lire("bon", m3["bon_id"]))]}


def verifier(S, R):
    assert R["med"] == R["med2"] != R["ortho"]
    med, ortho = lire("bon", R["med"]), lire("bon", R["ortho"])
    assert med["code"].startswith("SOR") and ortho["code"].startswith("SOR"), (med, ortho)
    assert (med["uf_id"], ortho["uf_id"]) == (S["uf"]["PIN:MED"]["id"], S["uf"]["PIN:ORTHO"]["id"])
    assert sorted(float(m["quantite"]) for m in lister("mouvement", bon_id=R["med"])) == [3, 5]
    refuse("autre destinataire", "/bon", {"type": "sortie", "uf_id": S["uf"]["PIN:ORTHO"]["id"], "bon_id": R["med"], "lignes": [
        {"article_id": R["article"], "quantite": 1, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-A"}]})
    refuse("autre type", "/bon", {"type": "destruction", "motif": "Essai", "bon_id": R["med"], "lignes": [
        {"article_id": R["article"], "quantite": 1, "magasin_source_id": S["mag"]["PIN:RES"]["id"], "lot": f"{CODE}-A"}]})
    assert sum(float(s["quantite"]) for s in lister("stock", article_id=R["article"])) == 40
