"""Import des référentiels officiels dans le serveur : ATC, LPP (et son arborescence), UCD, CIP, répertoire des
génériques et composition des spécialités.

Usage : python -I outils/import_officiel.py DOSSIER [--api http://127.0.0.1:8090/api]

Le DOSSIER contient les fichiers tels que téléchargés (noms d'origine, une version de chaque) :
  ANSM (BDPM)            CIS_bdpm.txt, CIS_CIP_bdpm.txt, CIS_GENER_bdpm.txt (répertoire des génériques),
                         CIS_COMPO_bdpm.txt (composition : substances et dosages)
  Assurance Maladie      ucd-dbf-*.zip (nomenclature UCD), lpp-dbf-*.zip (nomenclature LPP),
                         NB_*_atc1..5.CSV.gz (Open Medic : libellés ATC)
  data.gouv (CNAM)       arborescencecodelpp.xlsx (arborescence de la LPP)
  ATIH                   ref_ucd_*.xlsx, ref_cip_*.xlsx (référentiels de l'enquête médicaments),
                         Historique liste UCD en sus *.xls, Historique liste LPP en sus *.xls
Les « .xls » (ancien format Excel) sont convertis par LibreOffice s'il est installé.
Chaque référentiel est remplacé en entier ; sa version (nom du fichier) est notée dans le serveur.
"""
import csv
import glob
import gzip
import io
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile

API = "http://127.0.0.1:8090/api"


# ------------------------------------------------------------------ Lecteurs

def lire_dbf(octets):
    """dBase : liste de dictionnaires (texte nettoyé)."""
    n, entete, taille = struct.unpack("<xxxxIHH", octets[:12])
    champs = []
    for i in range(32, entete - 1, 32):
        b = octets[i:i + 32]
        if b[0] == 0x0D:
            break
        champs.append((b[:11].split(b"\0")[0].decode("latin-1"), b[16]))
    lignes = []
    for k in range(n):
        rec = octets[entete + k * taille: entete + (k + 1) * taille]
        if rec[:1] == b"*":
            continue
        pos, ligne = 1, {}
        for nom, lg in champs:
            ligne[nom] = rec[pos:pos + lg].decode("cp1252", errors="replace").strip()
            pos += lg
        lignes.append(ligne)
    return lignes


def lire_xlsx(chemin, feuille=1):
    """Première feuille d'un .xlsx : liste de listes de textes."""
    z = zipfile.ZipFile(chemin)
    partages = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in re.findall(r"<si>(.*?)</si>", z.read("xl/sharedStrings.xml").decode("utf-8"), re.S):
            partages.append(html_texte("".join(re.findall(r"<t[^>]*>(.*?)</t>", si, re.S))))
    xml = z.read(f"xl/worksheets/sheet{feuille}.xml").decode("utf-8")
    lignes = []
    for r in re.findall(r"<row[^>]*>(.*?)</row>", xml, re.S):
        ligne = {}
        for attrs, corps in re.findall(r"<c ([^>]*?)(?:/>|>(.*?)</c>)", r, re.S):
            ref = re.search(r'r="([A-Z]+)', attrs).group(1)
            col = 0
            for ch in ref:
                col = col * 26 + ord(ch) - 64
            v = re.search(r"<v>(.*?)</v>", corps or "", re.S)
            t = re.search(r"<t[^>]*>(.*?)</t>", corps or "", re.S)
            val = v.group(1) if v else (t.group(1) if t else "")
            if 't="s"' in attrs and v:
                val = partages[int(val)]
            ligne[col - 1] = html_texte(val)
        lignes.append([ligne.get(i, "") for i in range(max(ligne) + 1)] if ligne else [])
    return lignes


def html_texte(s):
    return s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"').replace("&apos;", "'").replace("&amp;", "&").strip()


def xls_en_lignes(chemin):
    """Ancien .xls : converti en CSV par LibreOffice (première feuille)."""
    soffice = shutil.which("soffice") or next((p for p in (r"C:\Program Files\LibreOffice\program\soffice.exe",
                                                          r"C:\Program Files (x86)\LibreOffice\program\soffice.exe") if os.path.exists(p)), None)
    if not soffice:
        print(f"  ! LibreOffice introuvable : {os.path.basename(chemin)} ignoré (ouvrez-le et enregistrez-le en .xlsx)")
        return None
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([soffice, "--headless", "--convert-to", "csv:Text - txt - csv (StarCalc):59,34,76,1,,0,false,true,false,false,false,1",
                        "--outdir", tmp, chemin], check=True, capture_output=True)
        sortie = glob.glob(os.path.join(tmp, "*.csv"))[0]
        return list(csv.reader(open(sortie, encoding="utf-8"), delimiter=";"))


def date_iso(s):
    """AAAAMMJJ ou JJ/MM/AAAA → AAAA-MM-JJ (vide : None)."""
    s = (s or "").strip()
    if re.fullmatch(r"\d{8}", s) and s != "00000000":
        return f"{s[:4]}-{s[4:6]}-{s[6:]}"
    m = re.fullmatch(r"(\d{2})/(\d{2})/(\d{4})", s)
    return f"{m.group(3)}-{m.group(2)}-{m.group(1)}" if m else None


def nombre(s):
    s = (s or "").strip().replace("\u202f", "").replace(" ", "")
    if not s:
        return None
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def un(dossier, motif):
    l = sorted(glob.glob(os.path.join(dossier, motif)))
    return l[-1] if l else None


# ------------------------------------------------------------------ Envoi

def envoyer(table, libelle, fichiers, lignes):
    corps = json.dumps({"table": table, "libelle": libelle, "version": ", ".join(os.path.basename(f) for f in fichiers if f),
                        "fichier": ", ".join(os.path.basename(f) for f in fichiers if f), "lignes": lignes}).encode()
    req = urllib.request.Request(f"{API}/officiel/import", data=corps, method="POST", headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=600):
            print(f"  ok  {libelle} : {len(lignes)} lignes")
    except urllib.error.HTTPError as e:
        print(f"  ÉCHEC {libelle} : {e.read().decode()[:300]}")


# ------------------------------------------------------------------ Référentiels

def atc(d):
    lignes = {}
    for n, long in ((1, 1), (2, 3), (3, 4), (4, 5), (5, 7)):
        f = un(d, f"NB_*_atc{n}.CSV.gz")
        if not f:
            continue
        for r in list(csv.reader(io.StringIO(gzip.open(f).read().decode("latin-1")), delimiter=";"))[1:]:
            if len(r) >= 2 and len(r[0]) == long:
                parent = {1: None, 2: r[0][:1], 3: r[0][:3], 4: r[0][:4], 5: r[0][:5]}[n]
                lignes[r[0]] = {"code": r[0], "niveau": n, "libelle": r[1].strip(), "parent": parent}
    if lignes:
        envoyer("ref_atc", "Classification ATC (Open Medic, Assurance Maladie)", [un(d, "NB_*_atc5.CSV.gz")], list(lignes.values()))


def lpp(d):
    fa = un(d, "arborescence*lpp*.xlsx")
    if fa:
        noeuds = {}
        for r in lire_xlsx(fa)[1:]:
            for k in range(0, 20, 2):
                if k + 1 < len(r) and r[k] and r[k + 1]:
                    chemin = ".".join(x.strip() for x in r[k].split("-"))
                    noeuds[chemin] = {"chemin": chemin, "niveau": chemin.count(".") + 1, "libelle": r[k + 1]}
        envoyer("ref_lpp_arbo", "Arborescence de la LPP (Assurance Maladie)", [fa], list(noeuds.values()))
    fz = un(d, "lpp-dbf-*.zip")
    if not fz:
        return
    z = zipfile.ZipFile(fz)
    nom = lambda motif: next(n for n in z.namelist() if re.search(motif, n, re.I))
    fiches = lire_dbf(z.read(nom(r"lpp_fiche_tot")))
    tarifs = {}
    for h in lire_dbf(z.read(nom(r"lpp_histo_tot"))):
        if not h["FINHISTO"] or h["FINHISTO"] == "00000000":
            tarifs[h["CODE_TIPS"]] = (nombre(h["TARIF"]), date_iso(h["DEBUTVALID"]))
    # Liste en sus (ATIH) : le dernier événement de chaque code dit s'il est inscrit.
    en_sus = {}
    fs = un(d, "Historique liste LPP en sus*.xls*")
    if fs:
        lignes_sus = xls_en_lignes(fs) if fs.endswith(".xls") else lire_xlsx(fs)
        entete = next((i for i, r in enumerate(lignes_sus or []) if any("Code LPP" in c for c in r)), None)
        if entete is not None:
            t = lignes_sus[entete]
            ic, ie, idt = t.index(next(c for c in t if "Code LPP" in c)), t.index(next(c for c in t if c.startswith("Ev"))), t.index(next(c for c in t if "effet" in c))
            evts = sorted((date_iso(r[idt]) or "", r[ic].strip(), r[ie].lower()) for r in lignes_sus[entete + 1:] if len(r) > ie and r[ic].strip())
            for dt, code, ev in evts:
                if "radiation" in ev:
                    en_sus[code] = "radié"
                elif "inscription" in ev:
                    en_sus[code] = dt or None
    lignes = []
    for f in fiches:
        chemin = ".".join(f[f"ARBO{k}"] for k in range(1, 11) if f.get(f"ARBO{k}") not in (None, "", "0"))
        tarif, depuis = tarifs.get(f["CODE_TIPS"], (None, None))
        lignes.append({"code": f["CODE_TIPS"], "libelle": f["NOM_COURT"], "chemin": chemin or None, "tarif": tarif, "tarif_depuis": depuis,
                       "date_fin": date_iso(f["DATE_FIN"]), "type_prestation": f["TYPE_PREST"] or None, "indication": f["INDICATION"] or None,
                       "en_sus": f["CODE_TIPS"] in en_sus and en_sus[f["CODE_TIPS"]] != "radié",
                       "en_sus_depuis": None if en_sus.get(f["CODE_TIPS"]) == "radié" else en_sus.get(f["CODE_TIPS"])})
    envoyer("ref_lpp", "Nomenclature LPP (Assurance Maladie) et liste en sus (ATIH)", [fz, fs], lignes)


def ucd(d):
    base = {}
    fr = un(d, "*ref_ucd_*.xlsx")
    if fr:
        for r in lire_xlsx(fr)[1:]:
            if len(r) >= 3 and re.fullmatch(r"\d{7}", r[0] or ""):
                base[r[0]] = {"ucd7": r[0], "ucd13": r[1], "libelle": r[2]}
    fz = un(d, "ucd-dbf-*.zip")
    if fz:
        z = zipfile.ZipFile(fz)
        for u in lire_dbf(z.read(next(n for n in z.namelist() if re.search(r"ucd_total", n, re.I)))):
            l = base.setdefault(u["CODE_UCD"], {"ucd7": u["CODE_UCD"], "ucd13": cle_ucd13(u["CODE_UCD"]),
                                                "libelle": (u.get("NOM_LONG1") or u["NOM_COURT"]).strip()})
            l["laboratoire"] = u["LABO_EXP"] or None
            l["listes"] = ",".join(sorted(set(filter(None, (l.get("listes") or "").split(",") + [u["LISTE"]]))))
            l["prix_ht"] = nombre(u["PRIX_HT"])
            l["inscrit_le"] = date_iso(u["DT_DINSCRI"])
            l["radie_le"] = date_iso(u["DT_FINSCRI"])
            l["motif_fin"] = u["MOTIF_FIN"] or None
    fs = un(d, "Historique liste UCD en sus*.xls*")
    if fs:
        lignes_sus = xls_en_lignes(fs) if fs.endswith(".xls") else lire_xlsx(fs)
        entete = next((i for i, r in enumerate(lignes_sus or []) if "UCD 7" in r), None)
        if entete is not None:
            t = lignes_sus[entete]
            i7, ie, idt = t.index("UCD 7"), t.index(next(c for c in t if c.startswith("Ev"))), t.index(next(c for c in t if "effet" in c))
            idci = next((t.index(c) for c in t if c.startswith("Dénomination")), None)
            iatc = next((t.index(c) for c in t if "ATC" in c), None)
            for r in sorted(lignes_sus[entete + 1:], key=lambda r: (date_iso(r[idt]) or "") if len(r) > idt else ""):
                if len(r) <= ie or not re.fullmatch(r"\d{7}", r[i7].strip()):
                    continue
                l = base.setdefault(r[i7].strip(), {"ucd7": r[i7].strip(), "ucd13": cle_ucd13(r[i7].strip()), "libelle": r[3]})
                ev = r[ie].lower()
                if "radiation" in ev:
                    l["en_sus"], l["en_sus_depuis"] = False, None
                elif "inscription" in ev:
                    l["en_sus"], l["en_sus_depuis"] = True, date_iso(r[idt])
                if idci is not None and len(r) > idci and r[idci].strip():
                    l["dci"] = r[idci].strip()
                if iatc is not None and len(r) > iatc and r[iatc].strip():
                    l["code_atc"] = r[iatc].strip()
    for l in base.values():
        l.setdefault("en_sus", False)
    if base:
        envoyer("ref_ucd", "UCD (ATIH, Assurance Maladie, liste en sus)", [fr, fz, fs], list(base.values()))


def cle_ucd13(ucd7):
    """UCD 13 = 34008 + UCD 7 + clé GS1."""
    p = "34008" + ucd7
    s = sum(int(c) * (3 if i % 2 == 0 else 1) for i, c in enumerate(reversed(p)))
    return p + str((10 - s % 10) % 10)


def cip(d):
    base = {}
    fr = un(d, "*ref_cip_*.xlsx")
    if fr:
        for r in lire_xlsx(fr)[1:]:
            if len(r) >= 3 and re.fullmatch(r"\d{13}", r[1] or ""):
                base[r[1]] = {"cip13": r[1], "cip7": r[0] or None, "presentation": r[2], "specialite": r[2], "libelle_atih": r[2]}
        # UCD de chaque présentation : même libellé ATIH, ou le plus long libellé d'UCD qui le commence
        # (le libellé du CIP y ajoute parfois le conditionnement).
        fu = un(d, "*ref_ucd_*.xlsx")
        ucd_par_libelle = {" ".join(r[2].split()): r[0] for r in (lire_xlsx(fu)[1:] if fu else []) if len(r) >= 3}
        for l in base.values():
            lib = " ".join((l["libelle_atih"] or "").split())
            for n in range(len(lib), 8, -1):
                if (n == len(lib) or lib[n] == " ") and lib[:n] in ucd_par_libelle:
                    l["ucd7"] = ucd_par_libelle[lib[:n]]
                    break
    fs, fp = un(d, "CIS_bdpm.txt"), un(d, "CIS_CIP_bdpm.txt")
    if fs and fp:
        texte = lambda f: (lambda b: b.decode("utf-8") if est_utf8(b) else b.decode("cp1252"))(open(f, "rb").read())
        specialites = {}
        for l in texte(fs).splitlines():
            c = l.split("\t")
            if len(c) >= 11:
                specialites[c[0]] = {"specialite": c[1].strip(), "forme": c[2].strip(), "voies": c[3].strip(), "titulaire": c[10].strip()}
        for l in texte(fp).splitlines():
            c = l.split("\t")
            if len(c) < 9 or not re.fullmatch(r"\d{13}", c[6].strip()):
                continue
            ligne = base.setdefault(c[6].strip(), {"cip13": c[6].strip()})
            ligne.update({"cip7": c[1].strip() or ligne.get("cip7"), "cis": c[0].strip(), "presentation": c[2].strip(),
                          "etat": c[3].strip(), "commercialise": c[4].strip(), "taux": c[8].strip() or None,
                          "prix": nombre(c[9]) if len(c) > 9 else None, **specialites.get(c[0].strip(), {})})
    if base:
        envoyer("ref_cip", "Présentations CIP (ATIH, BDPM de l'ANSM)", [fr, fp], list(base.values()))


def texte_bdpm(f):
    b = open(f, "rb").read()
    return b.decode("utf-8") if est_utf8(b) else b.decode("cp1252")


def generiques(d):
    """Répertoire des génériques : groupe, libellé du groupe, CIS, type (0 princeps, 1 générique,
    2 complémentarité posologique, 4 substituable), ordre."""
    f = un(d, "CIS_GENER_bdpm.txt")
    if not f:
        return
    lignes = {}
    for l in texte_bdpm(f).splitlines():
        c = [x.strip() for x in l.split("	")]
        if len(c) >= 4 and c[0].isdigit() and c[2].isdigit() and c[3].isdigit():
            lignes[(int(c[0]), c[2])] = {"groupe": int(c[0]), "libelle": c[1], "cis": c[2], "type": int(c[3]),
                                         "ordre": int(c[4]) if len(c) > 4 and c[4].isdigit() else None}
    if lignes:
        envoyer("ref_generique", "Répertoire des génériques (BDPM de l'ANSM)", [f], list(lignes.values()))


def compositions(d):
    """Composition des spécialités : élément, code et nom de la substance, dosage et sa référence, nature
    (SA substance active, FT fraction thérapeutique), n° de liaison SA-FT."""
    f = un(d, "CIS_COMPO_bdpm.txt")
    if not f:
        return
    lignes = []
    for l in texte_bdpm(f).splitlines():
        c = [x.strip() for x in l.split("	")]
        if len(c) >= 7 and c[0].isdigit() and c[2] and c[6] in ("SA", "FT"):
            lignes.append({"cis": c[0], "element": c[1] or None, "code_substance": c[2], "substance": c[3],
                           "dosage": c[4] or None, "reference_dosage": c[5] or None, "nature": c[6],
                           "liaison": int(c[7]) if len(c) > 7 and c[7].isdigit() else None})
    if lignes:
        envoyer("ref_composition", "Composition des spécialités (BDPM de l'ANSM)", [f], lignes)


def est_utf8(b):
    try:
        b.decode("utf-8")
        return True
    except UnicodeDecodeError:
        return False


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--api")]
    if "--api" in sys.argv:
        API = sys.argv[sys.argv.index("--api") + 1]
        args = [a for a in args if a != API]
    if not args:
        sys.exit(__doc__)
    dossier = args[0]
    print("Import des référentiels officiels depuis", dossier)
    for etape in (atc, lpp, ucd, cip, generiques, compositions):
        etape(dossier)
