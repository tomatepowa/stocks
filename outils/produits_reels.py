"""Produits réels pour le générateur de test, tirés des référentiels officiels importés dans le
serveur (BDPM, UCD, ATC, LPP). Rien n'est inventé : un produit introuvable est simplement absent.

- medicament(...) : une présentation réelle de la BDPM pour une DCI (ou ses marques) et une forme,
  avec son CIP 13 et 7, son UCD (lien établi à l'import), son titulaire et son code ATC.
- equivalent(cip13, unite, titulaires) : une présentation commercialisée qu'un autre laboratoire vend et que la
  BDPM dit équivalente (même groupe générique, ou mêmes substances, dosages et forme), dans la même unité.
- dmi(familles) : des codes LPP pris en charge en sus, chez de vrais fabricants (les plus présents
  d'abord, pour que quelques fournisseurs couvrent plusieurs familles).
- lpp_generique(designation) : le code LPP générique (sans fabricant) d'un DM courant, s'il existe.
"""
import json
import random
import re
import unicodedata
import urllib.parse
import urllib.request
from functools import lru_cache

BASE = "http://127.0.0.1:8090/api"


def norm(s):
    s = unicodedata.normalize("NFD", (s or "").lower().replace("µ", "u"))
    return "".join(c for c in s if unicodedata.category(c) != "Mn")


def compact(s):
    s = re.sub(r"\s+", "", norm(s))
    for a, b in (("microgrammes", "ug"), ("microgramme", "ug"), ("mcg", "ug"), ("unitesinternationales", "ui")):
        s = s.replace(a, b)
    return s


@lru_cache(maxsize=None)
def cherche(type_, q, limite=500):
    with urllib.request.urlopen(f"{BASE}/officiel/recherche?type={type_}&limite={limite}&q={urllib.parse.quote(q)}") as r:
        return tuple(json.loads(r.read().decode()))


def cle_ucd13(ucd7):
    base = "34008" + ucd7
    s = sum(int(c) * (3 if i % 2 == 0 else 1) for i, c in enumerate(reversed(base)))
    return base + str((10 - s % 10) % 10)


# ------------------------------------------------------------------ Médicaments

# Mots de la forme pharmaceutique que doit porter la spécialité BDPM (« …, comprimé pelliculé »).
FORMES = [("comprime lp", ["comprime", "liberation prolongee"]), ("gelule lp", ["gelule", "liberation prolongee"]),
          ("orodispersible", ["orodispersible"]), ("comprime", ["comprime"]), ("gelule", ["gelule"]),
          ("poudre pour solution injectable", ["poudre", "injectable"]), ("poudre pour solution buvable", ["poudre", "buvable"]),
          ("en seringue", ["injectable"]), ("en stylo", ["injectable"]), ("solution injectable", ["injectable"]),
          ("solution pour perfusion", ["perfusion"]), ("solution a diluer", ["diluer"]), ("emulsion", ["emulsion"]),
          ("transdermique", ["transdermique"]), ("solution buvable", ["buvable"]), ("inhalation", ["inhalation"])]


def morceaux_dosage(dosage):
    """« 4 000 UI/0,4 mL » → ['4000ui/0,4ml'] ; « 0,9 % 100 mL » → ['0,9%', '100ml']."""
    return [m for m in re.findall(r"[\d,]+(?:%|mg|g|ug|ui|ml|mmol)?(?:/[\d,]*(?:ml|h|mg|g|ui)?)?", compact(dosage))
            if re.search(r"\D", m)]


@lru_cache(maxsize=None)
def atc(dci, libelle_atc=None):
    """Code ATC de niveau 5 dont le libellé est la DCI (ou le libellé ATC donné)."""
    cible = norm(libelle_atc or dci)
    for r in cherche("atc", norm(dci).split("/")[0].split()[0], 200):
        if r.get("niveau") == 5 and norm(r["libelle"]) == cible:
            return r["code"]
    return None


def medicament(dci, dosage, forme, marques=None, labos=(), deja=None, libelle_atc=None):
    """Présentation BDPM la plus proche : bonne forme, commercialisée, au dosage voulu si possible,
    chez un laboratoire déjà retenu si possible, jamais deux fois la même spécialité (deja : CIS vus)."""
    deja = deja if deja is not None else set()
    f = norm(forme)
    requis = next((mots for cle, mots in FORMES if cle in f), [])
    lp = "lp" in f.split()
    vus = []
    for nom in marques or [dci]:
        n = norm(nom)
        for r in cherche("cip", n.replace("/", " ")):
            spec = norm(r.get("specialite"))
            if not spec.startswith(n) or not r.get("cis") or r.get("cis") in deja:
                continue
            if not all(m in spec for m in requis) or ("liberation prolongee" in spec) != lp:
                continue
            tout = compact((r.get("specialite") or "") + " " + (r.get("presentation") or ""))
            com = norm(r.get("commercialise"))
            vus.append(("commercialisation" not in com or "arret" in com,
                        not all(m in tout for m in morceaux_dosage(dosage)),
                        (r.get("titulaire") or "").strip().upper() not in labos,
                        not r.get("ucd7"), len(spec), r["cip13"], r))
    if not vus:
        return None
    r = min(vus)[-1]
    deja.add(r["cis"])
    spec = r["specialite"].strip()
    avant = spec.split(",")[0]
    m = re.search(r"\s(\d.*)$", avant)
    out = {"designation": spec, "conditionnement": (r.get("presentation") or "")[:200] or None,
           "dosage": m.group(1).strip() if m else dosage, "cip13": r["cip13"], "cip7": r.get("cip7"),
           "laboratoire_titulaire": (r.get("titulaire") or "").strip() or None,
           "code_atc": atc(dci, libelle_atc)}
    if r.get("ucd7"):
        out.update({"ucd7": r["ucd7"], "ucd13": cle_ucd13(r["ucd7"])})
    return out


def equivalent(cip13, unite, titulaires=()):
    """Présentation équivalente d'un autre titulaire, commercialisée, comptée dans la même unité (ou None)."""
    with urllib.request.urlopen(f"{BASE}/officiel/equivalents?cip13={cip13}&limite=200") as r:
        l = json.loads(r.read().decode())
    u = norm(unite).rstrip("sx")
    deja = {norm(t) for t in titulaires}
    bons = [x for x in l if x.get("commercialise") and x.get("niveau") != "specialite" and x.get("titulaire")
            and norm(x["titulaire"]) not in deja and norm(x.get("unite") or "").rstrip("sx") == u]
    bons.sort(key=lambda x: (x["rang"], -float(x.get("quantite") or 0) > -30, x["titulaire"], x["cip13"]))
    return bons[0] if bons else None


# ------------------------------------------------------------------ Dispositifs (LPP)

def fabricant(libelle):
    """Fabricant en fin de libellé LPP (« …, CIMENTEE,STRYKER »), rien pour un code générique."""
    m = re.search(r",([A-Z0-9][A-Z0-9&' .\-]{2,})$", libelle or "")
    return m.group(1).strip() if m and not m.group(1).strip().endswith(".") else None


@lru_cache(maxsize=None)
def fabricants_lpp():
    """Fabricants reconnus par le serveur (fin de libellé après un libellé générique exact)."""
    with urllib.request.urlopen(f"{BASE}/officiel/societes?limite=3000") as r:
        return frozenset(x["nom"].upper() for x in json.loads(r.read().decode()) if "lpp" in x["sources"])


def dmi(familles, graine=11):
    """familles : {famille: [(mots LPP, nombre)]} → [(famille, ligne LPP, fabricant)]."""
    candidats = {}
    for fam, requetes in familles.items():
        for q, n in requetes:
            l = [r for r in cherche("lpp", q) if not r.get("date_fin") and r.get("tarif") is not None and r.get("en_sus")
                 and (fabricant(r["libelle"]) or "").upper() in fabricants_lpp()]
            candidats[(fam, q, n)] = l
    # Fabricants présents dans le plus de familles d'abord : un petit nombre couvre le catalogue.
    poids = {}
    for l in candidats.values():
        for f in {fabricant(r["libelle"]) for r in l}:
            poids[f] = poids.get(f, 0) + 1
    h = random.Random(graine)
    out = []
    for (fam, q, n), l in candidats.items():
        par_fab = {}
        for r in sorted(l, key=lambda r: r["code"]):
            par_fab.setdefault(fabricant(r["libelle"]), []).append(r)
        fabs = sorted(par_fab, key=lambda f: (-poids[f], f))[: max(n * 2, 4)]
        for f in sorted(h.sample(fabs, min(n, len(fabs))), key=lambda f: (-poids[f], f)):
            out.append((fam, h.choice(par_fab[f]), f))
    return out


# DM courants → mots des codes génériques de la LPP (titre 1).
LPP_DM = [("Pansement hydrocellulaire", "pansement hydrocellulaire"), ("Pansement hydrocolloïde", "pansement hydrocolloide"),
          ("Pansement alginate", "pansement alginate"), ("Pansement film transparent", "pansement film"),
          ("Compresse stérile non tissée", "compresse sterile non tissee"), ("Poche à urine", "poche recueil urine"),
          ("Sonde urinaire Foley", "sonde urinaire"), ("Bande cohésive", "bande cohesive"), ("Bande de crêpe", "bande crepe"),
          ("Perfuseur de précision", "perfuseur precision"), ("Tubulure de perfusion par gravité", "perfuseur")]


@lru_cache(maxsize=None)
def lpp_generique(designation):
    q = next((q for debut, q in LPP_DM if designation.startswith(debut)), None)
    if not q:
        return None
    l = sorted((r for r in cherche("lpp", q) if not r.get("date_fin") and r.get("tarif") is not None and not fabricant(r["libelle"])),
               key=lambda r: r["code"])
    return l[0] if l else None
