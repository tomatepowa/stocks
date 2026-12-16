"""SUS05 : délivrances en sus envoyées au logiciel de facturation (HL7 DFT^P03). Le serveur s'écrit à lui-même : une seconde
connexion, au nom de « STOCKS », tient le rôle du logiciel de facturation."""
from api import creer, lire, ok, refuse
from cas._aide import PEREMPTION, page, recevoir, sortir
from hl7 import accepte, adt, lire as segments, pid

CODE = "SUS05"
TITRE = "Envoi à la facturation : une délivrance en sus part une fois ; refusée, elle se renvoie ; retour et indication corrigée partent en crédit"
THEME = "En sus"
A_VOIR = ["Contrôler › FICHCOMP et lignes de facture, aux Pins : « Envoi au logiciel de facturation » ; Réglages › Échanges : les messages DFT P03"]
APP = "SUS05APP"


def construire(S):
    etab, lot = S["etab"]["PIN"]["id"], {"lot": f"{CODE}-L", "peremption": PEREMPTION}
    cnx = creer("connexion", etablissement_id=etab, libelle=f"{CODE} dossier et facturation", application=APP, actif=True,
                envoi_adresse="127.0.0.1", envoi_port=ok("/echanges")["port"], envoi_application="FACTU")
    creer("uf_externe", connexion_id=cnx["id"], code_externe=f"{CODE}-MED", uf_id=S["uf"]["PIN:MED"]["id"])
    accepte(adt(APP, "1", "A01", pid(f"{CODE}-P", "DPIONZE", "Rose", nda=f"{CODE}A"), {2: "I", 3: f"{CODE}-MED", 19: "V1"}, {1: "M1", 2: "20261201090000", 4: "INSERT"}))
    zirabev = S["art"]["MED-GRP:bevacizumab_zirabev"]["id"]
    recevoir(S, "PIN:RES", zirabev, 20, S["prix"]["MED-GRP:bevacizumab_zirabev:0"]["fournisseur_id"], 160, f"{CODE}-BL", **lot)
    codes = [i["code"] for i in ok(f"/indications?article_id={zirabev}&uf_id={S['uf']['PIN:MED']['id']}")["indications"] if i["en_cours"]][:2]
    s = sortir(S, "PIN:RES", "PIN:MED", zirabev, 3, lot=lot["lot"], sejour=f"{CODE}A", indication=codes[0])["id"]
    sortir(S, "PIN:RES", "PIN:MED", zirabev, 1, lot=lot["lot"], sejour=f"{CODE}-INCONNU", indication=codes[0])
    jour = lire("mouvement", s)["le"][:10]
    demande = {"etablissement_id": etab, "du": jour, "au": jour}

    def envois():
        return sorted((m for m in ok(f"/echanges/messages?connexion_id={cnx['id']}") if m["sens"] == "sortant"), key=lambda m: m["id"])

    # Le destinataire ne nous connaît pas encore : refusé, gardé en erreur, renvoyé une fois la connexion ouverte chez lui.
    premier = ok("/facturation/envoyer", demande)
    refus = envois()[-1]
    creer("connexion", etablissement_id=etab, libelle=f"{CODE} rôle du logiciel de facturation", application="STOCKS", site=cnx["code"], actif=True)
    rejeu = ok("/echanges/rejouer", {"id": refus["id"]})
    # Deux flacons rendus sur trois : crédit de deux. Puis l'indication est corrigée : crédit, et nouvelle ligne.
    ok("/bon", {"type": "retour_service", "uf_id": S["uf"]["PIN:MED"]["id"], "sejour": f"{CODE}A",
                "lignes": [{"article_id": zirabev, "quantite": 2, "magasin_destination_id": S["mag"]["PIN:RES"]["id"], **lot}]})
    ok("/facturation/envoyer", demande)
    ok(f"/mouvement/{s}/indication", {"indication": codes[1]}, "PUT")
    ok("/facturation/envoyer", demande)
    return {"premier": premier, "refus": refus, "rejeu": rejeu, "codes": codes, "sortie": s, "demande": demande, "connexion": cnx["code"],
            "messages": [m["id"] for m in envois()], "_liens": [page("#echanges", "Échanges avec le dossier patient")]}


def verifier(S, R):
    assert R["premier"] == {"messages": 1, "en_attente": 1}, R["premier"]
    assert R["refus"]["statut"] == "erreur" and "AR" in R["refus"]["detail"], R["refus"]
    assert R["rejeu"] == {"traites": 1, "erreurs": 0}, R["rejeu"]
    assert len(R["messages"]) == 3
    lignes = []
    for m in R["messages"]:
        contenu = ok(f"/echanges/message/{m}")["segments"]
        s = segments("\r".join(contenu))
        assert (s["MSH"][3], s["MSH"][4], s["MSH"][5], s["MSH"][9]) == ("STOCKS", R["connexion"], "FACTU", "DFT^P03^DFT_P03"), s["MSH"]
        assert (s["PID"][3], s["PID"][5], s["PID"][18], s["PV1"][19]) == (f"{CODE}-P^^^^PI", "DPIONZE^Rose^^^^^L", f"{CODE}A", "V1"), s
        ft1, zft = ([x.split("|") for x in contenu if x.startswith(n)] for n in ("FT1", "ZFT"))
        lignes.append([(f[2], f[6], f[7].split("^")[0], f[10], f[11], f[12], z[3]) for f, z in zip(ft1, zft, strict=True)])
    a, b = R["codes"]
    ucd, n = "3400890000253", R["sortie"]
    assert lignes == [[(f"F{n}", "CG", ucd, "3", "490.08&EUR", "163.36&EUR", a)],
                      [(f"C{n}", "CD", ucd, "2", "326.72&EUR", "163.36&EUR", a)],
                      [(f"C{n}", "CD", ucd, "1", "163.36&EUR", "163.36&EUR", a), (f"F{n}", "CG", ucd, "1", "163.36&EUR", "163.36&EUR", b)]], lignes
    # Plus rien à envoyer ; un séjour absent du dossier patient ne part pas, et se signale.
    refuse("Rien à envoyer", "/facturation/envoyer", R["demande"])
    d = ok(f"/fichcomp?etablissement_id={R['demande']['etablissement_id']}&du={R['demande']['du']}&au={R['demande']['au']}")
    assert d["envoi"]["connexion"] == R["connexion"] and d["envoi"]["lignes"] == 0 and f"{CODE}-INCONNU" in d["envoi"]["inconnus"], d["envoi"]
    refuse("où envoyer", "/facturation/envoyer", {**R["demande"], "etablissement_id": S["etab"]["SUD"]["id"]})
