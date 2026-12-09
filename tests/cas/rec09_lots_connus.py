"""Réception : les lots déjà connus de l'article sont proposés sous la case du lot, pour ne pas retaper lot et péremption.
En tête ceux encore en stock dans le magasin d'arrivée, puis ceux déjà livrés par ce fournisseur, puis les derniers reçus ;
les lots périmés ne sont pas proposés (`GET /api/reception/lots`, liste dessinée par `web/reception.js`)."""
from api import ok
from cas._aide import nouvel_article, recevoir, sortir

CODE = "REC09"
TITRE = "Lots déjà connus proposés à la réception : en stock ici, livrés par ce fournisseur, derniers reçus"
THEME = "Réceptions"
A_VOIR = ["Réceptionner un colis de « REC09 Sérum physiologique » à la réserve des Pins : la case du lot propose REC09-ICI "
          "(en stock), puis REC09-FOUR et REC09-AILLEURS ; REC09-PERIME n'apparaît pas"]


def construire(S):
    a = nouvel_article(S, CODE, "Sérum physiologique", "ampoule")["id"]
    gros, hyg = S["four"]["grossiste"]["id"], S["four"]["hygiene"]["id"]
    recevoir(S, "PIN:RES", a, 10, gros, 0.2, f"{CODE} BL 1", lot=f"{CODE}-ICI", peremption="2029-03-31")
    # Reçu du même fournisseur, mais tout sorti depuis.
    recevoir(S, "PIN:RES", a, 4, gros, 0.2, f"{CODE} BL 2", lot=f"{CODE}-FOUR", peremption="2029-05-31")
    sortir(S, "PIN:RES", "PIN:MED", a, 4, lot=f"{CODE}-FOUR")
    # Reçu ailleurs, d'un autre fournisseur.
    recevoir(S, "NOR:RES", a, 6, hyg, 0.2, f"{CODE} BL 3", lot=f"{CODE}-AILLEURS", peremption="2029-08-31")
    # Lot connu mais périmé (reçu périmé : la base l'accepte, l'écran ne le repropose pas).
    ok("/reception", {"magasin_destination_id": S["mag"]["NOR:RES"]["id"], "fournisseur_id": hyg, "document": f"{CODE} BL 4",
                      "lignes": [{"article_id": a, "quantite": 1, "prix_unitaire": 0.2, "lot": f"{CODE}-PERIME", "peremption": "2020-01-31"}]})
    return {"article": a}


def verifier(S, R):
    lots = ok(f"/reception/lots?article_id={R['article']}&magasin_id={S['mag']['PIN:RES']['id']}"
              f"&fournisseur_id={S['four']['grossiste']['id']}")
    assert [l["lot"] for l in lots] == [f"{CODE}-ICI", f"{CODE}-FOUR", f"{CODE}-AILLEURS"], lots
    ici, four, ailleurs = lots
    assert float(ici["ici"]) == 10 and ici["peremption"] == "2029-03-31" and ici["du_fournisseur"], ici
    assert float(four["ici"]) == 0 and four["du_fournisseur"] and four["recu_le"], four
    assert float(ailleurs["ailleurs"]) == 6 and not ailleurs["du_fournisseur"], ailleurs
    # Sans magasin ni fournisseur : les derniers reçus d'abord.
    assert {l["lot"] for l in ok(f"/reception/lots?article_id={R['article']}")} == {f"{CODE}-ICI", f"{CODE}-FOUR", f"{CODE}-AILLEURS"}
