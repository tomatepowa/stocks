"""Fichiers complémentaires de la BDPM : conditions de prescription et de délivrance (classement et prescription
restreinte proposés par l'assistant, écart avec l'article signalé), disponibilité publiée par l'ANSM (tension sur le
furosémide Arrow), avis SMR et ASMR de la HAS, médicaments d'intérêt thérapeutique majeur, agrément aux collectivités.
Prescription hospitalière (AMBISOME) proposée telle quelle.
L'extrait d'essai fige ces fichiers : le résultat ne dépend pas de la date."""
from api import creer, lire, ok
from cas._aide import lien, page

CODE = "COD04"
TITRE = "BDPM complète : liste et prescription d'après les conditions de délivrance, ruptures de l'ANSM, avis de la HAS, MITM"
THEME = "Codes"
A_VOIR = ["Article « COD04 Furosémide 40 mg comprimé » : bandeau BDPM « Tension d'approvisionnement depuis le 01/09/2026 » "
          "(lien vers l'ANSM), « BDPM : liste II, à vérifier » (l'article est classé liste I), MITM",
          "Son produit : carte « Référentiels officiels », lignes Délivrance (liste II, écart signalé) et HAS (SMR important, ASMR V)",
          "Assistant médicament, « morphine renaudin » : classement « Stupéfiant » proposé d'après la BDPM",
          "Carte des référentiels : Délivrance, Ruptures, Avis HAS et MITM reconnaissent des produits du référentiel des médicaments"]

FURO_ARROW = "3400936476769"   # FUROSEMIDE ARROW 40 mg, boîte de 30 : spécialité en tension d'approvisionnement
CIS_FURO = "60192594"
CIS_MORPHINE = "60339717"      # MORPHINE (CHLORHYDRATE) RENAUDIN : stupéfiant
CIS_MVASI = "61409314"         # MVASI : réservé à l'usage hospitalier
CIS_MIDAZOLAM = "67824655"     # MIDAZOLAM VIATRIS : liste I (l'assimilation aux stupéfiants n'est pas dans la BDPM)
CIS_PARA = "65701216"          # PARACETAMOL BIOGARAN 500 mg gélule : non listé
CIP_AMBISOME = "3400956240821"  # AMBISOME 50 mg : liste I, prescription hospitalière


def construire(S):
    # Un référentiel propre au cas : celui des médicaments porte déjà ce CIP (un code n'y appartient qu'à un article).
    ref = creer("referentiel", libelle=f"{CODE} Essais BDPM", abrege=CODE, pui_gestionnaire_id=S["pui"]["PIN"]["id"])
    a = creer("article", referentiel_id=ref["id"], nature="medicament", famille_id=S["fam"]["medicament:CARDIO"]["id"],
              designation=f"{CODE} Furosémide 40 mg comprimé", unite_stock="comprimé", liste="liste_I")
    p = creer("reference", article_id=a["id"], cip13=FURO_ARROW)
    return {"article": a["id"], "produit": p["id"],
            "_liens": [lien("article", lire("article", a["id"])), page("#creer?type=medicament&q=morphine%20renaudin",
                                                                       "Assistant médicament : morphine Renaudin"),
                       page("#carte_referentiels", "Carte des référentiels")]}


def verifier(S, R):
    # Fiche article : tension en cours sur son produit, classement de la BDPM différent de celui de l'article, MITM.
    o = ok(f"/officiel/article/{R['article']}")
    assert [(x["cip13"], x["statut"], x["libelle"], x["debut"]) for x in o["disponibilites"]] == \
        [(FURO_ARROW, 2, "Tension d'approvisionnement", "2026-09-01")], o["disponibilites"]
    assert o["disponibilites"][0]["lien"].startswith("https://ansm.sante.fr/"), o["disponibilites"]
    assert o["listes"] == ["liste_II"] and o["mitm"] is True, o

    # Fiche produit : conditions de délivrance, classement et prescription qui s'en déduisent, derniers SMR et ASMR.
    r = ok(f"/officiel/reference/{R['produit']}")
    assert "liste II" in r["cpd"] and (r["liste"], r["prescription"]) == ("liste_II", "aucune"), r
    assert (r["disponibilite"]["statut"], r["disponibilite"]["cip13"]) == (2, None), r["disponibilite"]  # toute la spécialité
    avis = {h["avis"]: h for h in r["avis"]}
    assert (avis["SMR"]["valeur"], avis["ASMR"]["valeur"], avis["SMR"]["date_avis"]) == ("Important", "V", "2017-05-03"), avis
    assert avis["SMR"]["lien"].startswith("https://www.has-sante.fr/"), avis
    assert r["mitm"]["code_atc"] == "C03CA01", r["mitm"]
    assert r["cip"]["agrement_collectivites"] is True, r["cip"]

    # Assistant : classement et prescription proposés d'après les conditions de délivrance, chacun avec sa source.
    def proposition(cis):
        m = ok(f"/assistant/medicament?cis={cis}")
        return m["article"].get("liste"), m["article"].get("prescription_restreinte"), m["sources"].get("liste")
    assert proposition(CIS_MORPHINE) == ("stupefiant", "aucune", "BDPM (conditions de délivrance)")
    assert proposition(CIS_MVASI)[:2] == ("liste_I", "reserve_hospitaliere")
    assert proposition(CIS_MIDAZOLAM)[:2] == ("liste_I", "aucune")
    assert proposition(CIS_PARA)[:2] == ("aucune", "aucune")
    m = ok(f"/assistant/medicament?cip13={CIP_AMBISOME}")
    assert (m["article"]["liste"], m["article"]["prescription_restreinte"]) == ("liste_I", "prescription_hospitaliere"), m["article"]
    assert "prescription hospitalière" in m["cpd"], m["cpd"]
    # La tension se voit sur la présentation, au choix des produits.
    m = ok(f"/assistant/medicament?cis={CIS_FURO}")
    p = next(x for x in m["presentations"] if x["cip13"] == FURO_ARROW)
    assert p["dispo"]["statut"] == 2 and m["mitm"] is True, p

    # Carte des référentiels : les nouveaux fichiers reconnaissent des produits du référentiel des médicaments.
    c = ok("/officiel/carte")
    med = S["ref"]["MED-GRP"]["id"]
    sources = {l["source"] for l in c["liens"] if l["referentiel_id"] == med}
    assert sources >= {"ref_cpd", "ref_disponibilite", "ref_avis_has", "ref_mitm"}, sources
