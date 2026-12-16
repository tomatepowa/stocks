"""Extrait des référentiels officiels pour la base d'essai et l'intégration continue : seulement ce qu'il faut
aux produits de `tests/produits.py`, tiré d'une base où les fichiers publics complets ont été importés
(`outils/import_officiel.py`). Rien n'est inventé ni retouché : ce sont les lignes des fichiers officiels.

Contenu :
- présentations (CIP) des spécialités choisies, et de toutes celles que la BDPM dit équivalentes (même groupe
  générique, ou mêmes substances, dosages et forme), avec leur composition, leurs groupes génériques et leurs UCD ;
- pour ces mêmes spécialités : conditions de délivrance, disponibilité (ruptures, tensions), avis de la HAS, MITM ;
- toute la classification ATC et toute l'arborescence de la LPP (petites) ;
- les codes LPP choisis ;
- quelques dispositifs d'EUDAMED (`EUDAMED`) : implantable, conditionnements, retirés du marché, déclaré deux fois.

Usage : python -I -X utf8 outils/extrait_referentiels.py [conteneur de la base, défaut stocks-db-1] [--seulement=ref_eudamed,…]
Écrit tests/referentiels/*.json.gz.
"""
import gzip
import json
import subprocess
import sys
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RACINE / "tests"))
import produits  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
CONTENEUR = ARGS[0] if ARGS else "stocks-db-1"
SEULEMENT = next((a.split("=", 1)[1].split(",") for a in sys.argv[1:] if a.startswith("--seulement=")), None)

# Dispositifs d'EUDAMED (IUD-ID) : implant de classe III sous l'ancienne directive, pack dont le code lu est celui d'un
# conditionnement, kit à deux conditionnements, implant américain, cathéter et set retirés du marché, compresses, et un
# dispositif déclaré sous la directive puis sous le règlement.
EUDAMED = ["05600434540209", "16931918130897", "04068225562884", "00887517294364", "08032248510456", "18000246054941",
           "03666002003363", "04260502642993"]
SORTIE = RACINE / "tests" / "referentiels"


def sql(requete):
    r = subprocess.run(["docker", "exec", "-i", CONTENEUR, "psql", "-U", "stocks", "-d", "stocks", "-At", "-v", "ON_ERROR_STOP=1"],
                       input=requete.encode("utf-8"), capture_output=True, check=True)
    return r.stdout.decode("utf-8").strip()


def liste(valeurs):
    return ", ".join("'" + v.replace("'", "''") + "'" for v in valeurs)


# Présentations retenues pour un cas sans être des produits du socle : AMBISOME 50 mg, en prescription hospitalière (COD04).
CIP_EN_PLUS = ["3400956240821"]
cips = produits.tous_les_cip() + CIP_EN_PLUS
lpp = produits.tous_les_lpp()

# Spécialités (CIS) retenues : celles des CIP choisis, plus leurs équivalents BDPM.
SPECIALITES = f"""
with choisies as (select distinct cis from ref_cip where cip13 in ({liste(cips)}) and cis is not null),
     groupes as (select distinct groupe from ref_generique where cis in (select cis from choisies)),
     voisines as (select distinct c2.cis from ref_composition c1 join ref_composition c2 on c2.code_substance = c1.code_substance
                   where c1.cis in (select cis from choisies))
select cis from choisies
union select cis from ref_generique where groupe in (select groupe from groupes)
union select v.cis from voisines v where exists (select 1 from choisies c where equivalence_cis(c.cis, v.cis) is not null)
"""

TABLES = {
    "ref_atc": ("Classification ATC (Open Medic, Assurance Maladie)", "select * from ref_atc"),
    "ref_lpp_arbo": ("Arborescence de la LPP (Assurance Maladie)", "select * from ref_lpp_arbo"),
    "ref_lpp": ("Nomenclature LPP (Assurance Maladie) et liste en sus (ATIH)",
                f"select * from ref_lpp where code in ({liste(lpp)})"),
    "ref_cip": ("Présentations CIP (ATIH, BDPM de l'ANSM)",
                f"select * from ref_cip where cis in ({SPECIALITES}) or cip13 in ({liste(cips)})"),
    "ref_ucd": ("UCD (ATIH, Assurance Maladie, liste en sus)",
                f"select * from ref_ucd where ucd7 in (select ucd7 from ref_cip where cis in ({SPECIALITES}) or cip13 in ({liste(cips)}))"),
    "ref_indication": ("Indications des médicaments en sus (ATIH, ministère de la santé)",
                       f"select * from ref_indication where ucd7 = '*' or ucd7 in (select ucd7 from ref_cip where cis in ({SPECIALITES}) or cip13 in ({liste(cips)}))"),
    "ref_acces_derogatoire": ("Accès précoces et compassionnels (ATIH)", f"select * from ref_acces_derogatoire where ucd7 in (select ucd7 from ref_cip where cis in ({SPECIALITES}) or cip13 in ({liste(cips)}))"),
    "ref_couteux_had": ("Médicaments coûteux de la HAD (ATIH)", f"select * from ref_couteux_had where ucd7 in (select ucd7 from ref_cip where cis in ({SPECIALITES}) or cip13 in ({liste(cips)}))"),
    "ref_generique": ("Répertoire des génériques (BDPM de l'ANSM)",
                      f"select * from ref_generique where groupe in (select groupe from ref_generique where cis in ({SPECIALITES}))"),
    "ref_composition": ("Composition des spécialités (BDPM de l'ANSM)",
                        f"select * from ref_composition where cis in ({SPECIALITES})"),
    "ref_cpd": ("Conditions de prescription et de délivrance (BDPM de l'ANSM)",
                f"select * from ref_cpd where cis in ({SPECIALITES})"),
    "ref_disponibilite": ("Disponibilité des médicaments : ruptures et tensions (BDPM de l'ANSM)",
                          f"select * from ref_disponibilite where cis in ({SPECIALITES})"),
    "ref_avis_has": ("Avis SMR et ASMR de la HAS (BDPM de l'ANSM)",
                     f"select * from ref_avis_has where cis in ({SPECIALITES})"),
    "ref_mitm": ("Médicaments d'intérêt thérapeutique majeur (BDPM de l'ANSM)",
                 f"select * from ref_mitm where cis in ({SPECIALITES})"),
    "ref_eudamed": ("Dispositifs médicaux (EUDAMED, Commission européenne)",
                    f"select * from ref_eudamed where primary_di in ({liste(EUDAMED)})"),
}

if __name__ == "__main__":
    SORTIE.mkdir(parents=True, exist_ok=True)
    versions = {r["source"]: r for r in json.loads(sql("select coalesce(json_agg(r), '[]') from ref_import r"))}
    for table, (libelle, requete) in TABLES.items():
        if SEULEMENT and table not in SEULEMENT:
            continue
        # Colonnes calculées (texte de recherche) écartées : la base les recalcule.
        lignes = json.loads(sql(f"select coalesce(json_agg(t), '[]') from ({requete}) t"))
        for l in lignes:
            l.pop("recherche", None)
            l.pop("chapitres", None)
            l.pop("cles", None)
        lignes.sort(key=lambda l: json.dumps(l, sort_keys=True, ensure_ascii=False))
        v = versions.get(table, {})
        corps = {"table": table, "libelle": libelle, "version": f"Extrait d'essai de {v.get('version') or '?'}",
                 "fichier": v.get("fichier"), "lignes": lignes}
        # Fichier reproductible : même contenu, mêmes octets (date du gzip fixée), pour un diff propre.
        texte = json.dumps(corps, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
        with open(SORTIE / f"{table}.json.gz", "wb") as brut, gzip.GzipFile(fileobj=brut, mode="wb", compresslevel=9, mtime=0) as f:
            f.write(texte)
        print(f"{table:16} {len(lignes):6} lignes")
    if SEULEMENT:
        sys.exit(0)
    # Vérification : chaque code choisi est bien dans l'extrait.
    trouves = {l["cip13"] for l in json.load(gzip.open(SORTIE / "ref_cip.json.gz", "rt", encoding="utf-8"))["lignes"]}
    manquants = [c for c in cips if c not in trouves] + [c for c in lpp if c not in {
        l["code"] for l in json.load(gzip.open(SORTIE / "ref_lpp.json.gz", "rt", encoding="utf-8"))["lignes"]}]
    if manquants:
        raise SystemExit(f"Codes absents des référentiels importés : {', '.join(manquants)}")
