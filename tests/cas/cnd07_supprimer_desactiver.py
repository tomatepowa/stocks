"""Corriger ses conditionnements : un niveau jamais commandé ni mouvementé se supprime (ses prix passent au niveau du
dessous, ses codes-barres disparaissent) ; un niveau qui a servi ne se supprime pas, il se désactive. Un inactif est
gardé pour l'historique et libère son niveau : la nouvelle boîte prend sa place."""
from api import appeler, creer, lire, lister, modifier, ok, refuse
from cas._aide import lien, nouvel_article, recevoir

CODE = "CND07"
TITRE = "Supprimer un niveau erroné (son prix passe à la boîte) ; une boîte qui a servi se désactive, la nouvelle prend sa place"
THEME = "Conditionnements"
A_VOIR = ["« CND07 Kit de pansement » : palette erronée supprimée, son prix passé au carton ; la boîte de 10 reçue garde "
          "l'historique (inactive), remplacée par une boîte de 20 ; le carton contient désormais 5 boîtes de 20"]


def construire(S):
    art = nouvel_article(S, CODE, "Kit de pansement", "kit", ref="DM-MCO", famille="dm:PANS")
    p = creer("reference", article_id=art["id"], laboratoire="Fabricant Test A")
    b10 = ok("/conditionnement", {"texte": "boîte de 10", "reference_id": p["id"]})
    carton = ok("/conditionnement", {"texte": "carton de 10", "reference_id": p["id"]})
    palette = ok("/conditionnement", {"texte": "palette de 1", "reference_id": p["id"]})
    four = S["four"]["dm"]["id"]
    prix = creer("article_fournisseur", article_id=art["id"], reference_id=p["id"], fournisseur_id=four, rang=1,
                 conditionnement_id=palette["id"], prix_unitaire_ht="0.5")
    gtin = creer("code_barre", reference_id=p["id"], conditionnement_id=palette["id"], valeur="03760000000019", type="autre")
    # La palette erronée se supprime : le prix passe au carton, le code-barres disparaît.
    ok(f"/e/conditionnement/{palette['id']}", methode="DELETE")
    # La boîte de 10 a servi (réception) : elle ne se supprime pas, elle se désactive.
    recevoir(S, "PIN:RES", art["id"], None, four, "0.5", f"{CODE} BL", nombre=2, conditionnement_id=b10["id"], reference_id=p["id"])
    refuse("ne se supprime pas", f"/e/conditionnement/{b10['id']}", methode="DELETE")
    modifier("conditionnement", b10["id"], actif=False)
    b20 = ok("/conditionnement", {"texte": "boîte de 20", "reference_id": p["id"]})
    return {"article": art["id"], "p": p["id"], "b10": b10["id"], "b20": b20["id"], "carton": carton["id"],
            "prix": prix["id"], "gtin": gtin["id"], "_liens": [lien("article", lire("article", art["id"]))]}


def verifier(S, R):
    assert lire("article_fournisseur", R["prix"])["conditionnement_id"] == R["carton"], "prix passé au carton"
    assert appeler(f"/e/code_barre/{R['gtin']}")[0] == 404, "code-barres disparu avec la palette"
    b10, b20, carton = (lire("conditionnement", R[k]) for k in ("b10", "b20", "carton"))
    assert (b10["actif"], b10["niveau"], float(b10["quantite"])) == (False, 1, 10), b10
    assert (b20["actif"], b20["niveau"]) == (True, 1), b20
    # Le carton gardait 100 kits (10 boîtes de 10) : boîte de 10 désactivée, il contient maintenant 5 boîtes de 20.
    assert (carton["contenu_id"], float(carton["nombre"]), float(carton["quantite"])) == (R["b20"], 5, 100), carton
    # La réception garde sa boîte de 10 ; les listes de choix ne la proposent plus.
    assert sorted(k["id"] for k in lister("conditionnement", reference_id=R["p"], actif="true")) == sorted([R["b20"], R["carton"]])
    # Réactivée, elle ne reprend pas une place prise.
    refuse("est pris par", f"/e/conditionnement/{R['b10']}", {"actif": True}, methode="PUT")
