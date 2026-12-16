"""SUS04 : DMI en sus. Le même dispositif posé donne un FICHCOMP (type 02, 92 caractères) dans un établissement public, une
ligne pour la facture du séjour (RSF P) en privé, au prix d'achat TTC du lot posé."""
from api import lire, modifier, ok
from cas._aide import PEREMPTION, page, sortir

CODE = "SUS04"
TITRE = "DMI en sus : tiges fémorales posées au Nord, FICHCOMP type 02 en public, lignes de facture (RSF P) en privé ; dispositif rendu déduit"
THEME = "En sus"
A_VOIR = ["Contrôler › FICHCOMP et lignes de facture, Clinique du Nord : « DMI pour la facture du séjour », avec le lot et le n° de série"]
FINESS = "000000000"  # volontairement impossible
LPP = "8136319"


def construire(S):
    modifier("etablissement", S["etab"]["NOR"]["id"], finess_pmsi=FINESS)
    prix = S["prix"]["DMI-LIT:tige_protheos:0"]
    art, lot = prix["article_id"], {"lot": f"{CODE}-L", "peremption": PEREMPTION}
    ok("/reception", {"magasin_destination_id": S["mag"]["NOR:RES"]["id"], "fournisseur_id": prix["fournisseur_id"], "document": f"{CODE} BL",
                      "lignes": [{"article_id": art, "quantite": 1, "prix_unitaire": 500, "numero_serie": f"{CODE}-S{i}", **lot} for i in (1, 2, 3, 4)]})
    poses = [sortir(S, "NOR:RES", "NOR:BLOC", art, 1, lot=lot["lot"], numero_serie=f"{CODE}-S{i}", sejour="SUS04A" if i < 4 else "SUS04-B")["id"]
             for i in (1, 2, 3, 4)]
    ok("/bon", {"type": "retour_service", "uf_id": S["uf"]["NOR:BLOC"]["id"], "sejour": "SUS04A",
                "lignes": [{"article_id": art, "quantite": 1, "numero_serie": f"{CODE}-S2", "magasin_destination_id": S["mag"]["NOR:RES"]["id"], **lot}]})
    return {"article": art, "poses": poses, "jour": lire("mouvement", poses[0])["le"][:10], "_liens": [page("#fichcomp", "FICHCOMP et lignes de facture")]}


def verifier(S, R):
    jour, etab = R["jour"], S["etab"]["NOR"]["id"]

    def produire(**plus):
        return ok(f"/fichcomp?etablissement_id={etab}&du={jour}&au={jour}" + "".join(f"&{k}={v}" for k, v in plus.items()))

    # Privé : deux tiges (S1, S3), S2 rendue ; 500 € HT, 5,5 % de TVA.
    d = produire()
    l = [x.split(";") for x in d["facture_dmi"]["contenu"].split("\r\n") if ";SUS04A;" in x]
    assert [x[4:9] for x in l] == [[LPP, "2", "601,49", "527,50", "1055,00"]], l
    assert l[0][10] == f"{CODE}-L · n° {CODE}-S1, {CODE}-L · n° {CODE}-S3", l
    assert not d["fichiers"] and not [x for x in d["ecartees"] if x["id"] in R["poses"]], d["ecartees"]

    # Public : un enregistrement de 92 caractères, à la date de pose même en regroupant par séjour.
    modifier("etablissement", etab, secteur_financement="ex_dg")
    try:
        for d in (produire(), produire(regroupement="sejour")):
            f = next(x for x in d["fichiers"] if x["type"] == "02")
            l = [x for x in f["contenu"].split("\r\n") if x[11:31].strip() == "SUS04A"]
            jma = jour[8:] + jour[5:7] + jour[:4]
            assert l == [f"{FINESS}02SUS04A" + " " * 24 + jma + " " * 8 + f"{LPP}        " + "0000000002" + "0001055000"], l
            assert len(l[0]) == f["longueur"] == 92
            assert d["facture_dmi"] is None
            assert ["n° de séjour « SUS04-B » : 20 lettres ou chiffres au plus"] in [x["motifs"] for x in d["ecartees"] if x["id"] == R["poses"][3]]
    finally:
        modifier("etablissement", etab, secteur_financement="ex_oqn")

    # Le séjour se demande à la sortie ; la délivrance paraît dans « Produits en sus délivrés », sans indication à compléter.
    i = ok(f"/indications?article_id={R['article']}&uf_id={S['uf']['NOR:BLOC']['id']}")
    assert i["dmi"] and not i["demander"], i
    lignes = {x["id"]: x for x in ok(f"/en_sus?magasin_id={S['mag']['NOR:RES']['id']}&du={jour}&au={jour}")["lignes"]}
    assert (lignes[R["poses"][0]]["lpp"], lignes[R["poses"][0]]["rubrique"], lignes[R["poses"][0]]["incomplete"]) == (LPP, "dmi", False)
