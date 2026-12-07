"""Carte des référentiels : chaque source dit combien de produits de chaque référentiel articles elle reconnaît, et chaque
établissement les référentiels qu'il utilise."""
from api import ok
from cas._aide import page

CODE = "ORG11"
TITRE = "Carte des référentiels : sources officielles reconnues par référentiel articles, établissements qui les utilisent"
THEME = "Organisation"
A_VOIR = ["Référentiels, « Carte des référentiels » : les médicaments du groupe reliés à CIP, UCD et ATC, les DMI à la LPP",
          "L'économat du groupe n'est relié à aucune source officielle (tous ses produits « sans code officiel »)",
          "Survoler un établissement éclaire les référentiels qu'il utilise"]


def construire(S):
    return {"_liens": [page("#carte_referentiels", "Carte des référentiels")]}


def verifier(S, R):
    c = ok("/officiel/carte")
    refs = {r["id"]: r for r in c["referentiels"]}
    liens = {(l["referentiel_id"], l["source"]): l["n"] for l in c["liens"]}
    med, dmi, eco = (S["ref"][k]["id"] for k in ("MED-GRP", "DMI-PIN", "ECO-GRP"))
    for source in ("ref_cip", "ref_ucd", "ref_atc"):
        assert 0 < liens.get((med, source), 0) <= refs[med]["produits"], (source, liens.get((med, source)), refs[med])
    assert liens.get((dmi, "ref_lpp"), 0) > 0, "les DMI ont un code LPP reconnu"
    assert not [s for (r, s) in liens if r == eco and s.startswith("ref_")], "aucune source officielle pour l'économat"
    assert refs[eco]["produits"] > 0 and refs[eco]["sans_officiel"] == refs[eco]["produits"], refs[eco]
    assert {o["source"] for o in c["officiels"]} >= {"ref_cip", "ref_ucd", "ref_lpp", "ref_atc"}
    # Chaque établissement : exactement les référentiels qu'il utilise.
    for e in c["etablissements"]:
        attendus = {(x["referentiel_id"], x["nature"]) for x in ok(f"/e/etablissement_referentiel?etablissement_id={e['id']}")}
        assert {(u["referentiel_id"], u["nature"]) for u in e["utilise"]} == attendus, e
