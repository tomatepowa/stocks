"""Import des référentiels officiels dans le serveur : ATC, LPP (et son arborescence), UCD, CIP, répertoire des
génériques, composition des spécialités, conditions de délivrance, disponibilité, avis de la HAS, MITM et dispositifs
médicaux d'EUDAMED.

Usage : python -I outils/import_officiel.py DOSSIER [--api http://127.0.0.1:8090/api]

Le DOSSIER contient les fichiers tels que téléchargés (noms d'origine, une version de chaque) :
  ANSM (BDPM)            CIS_bdpm.txt, CIS_CIP_bdpm.txt, CIS_GENER_bdpm.txt (répertoire des génériques),
                         CIS_COMPO_bdpm.txt (composition : substances et dosages), CIS_CPD_bdpm.txt (conditions de
                         prescription et de délivrance), CIS_CIP_Dispo_Spec.txt (ruptures et tensions),
                         CIS_HAS_SMR_bdpm.txt, CIS_HAS_ASMR_bdpm.txt, HAS_LiensPageCT_bdpm.txt (avis de la HAS),
                         CIS_MITM.txt (médicaments d'intérêt thérapeutique majeur). --telecharger les télécharge tous
                         dans DOSSIER : python -I outils/import_officiel.py DOSSIER --seulement=bdpm --telecharger
  Assurance Maladie      ucd-dbf-*.zip (nomenclature UCD), lpp-dbf-*.zip (nomenclature LPP),
                         NB_*_atc1..5.CSV.gz (Open Medic : libellés ATC)
  data.gouv (CNAM)       arborescencecodelpp.xlsx (arborescence de la LPP)
  ATIH                   ref_ucd_*.xlsx, ref_cip_*.xlsx (référentiels de l'enquête médicaments),
                         Historique liste UCD en sus *.xls, Historique liste LPP en sus *.xls,
                         REFERENTIEL_UCD_INDICATION_LES_COMPLET_RTU_*.csv (indications des médicaments en sus),
                         lst_ref_fichcomp_aap_aac_medatu_*.csv (accès précoces et compassionnels),
                         fichcomp_had_*.xlsx (médicaments coûteux de la HAD)
  Ministère de la santé  Referentiel_LES_SMR*.xlsx (indications en sus propres au SMR)
  Commission européenne  eudamed-udi-full.json.gz (EUDAMED : tous les dispositifs médicaux, refait chaque jour,
                         plus de 1,8 Go). --telecharger le télécharge dans DOSSIER, seulement s'il a changé (ETag) :
                         python -I outils/import_officiel.py DOSSIER --seulement=eudamed --telecharger
                         EUDAMED est mis à jour par différence (ajouts, modifications, disparitions), sans bloquer la
                         lecture ; une version déjà importée n'est pas renvoyée (--forcer pour la renvoyer quand même).
Les « .xls » (ancien format Excel) sont convertis par LibreOffice s'il est installé.
Les autres référentiels sont remplacés en entier ; la version de chacun (nom du fichier) est notée dans le serveur.
Mise à jour automatique : tâche planifiée (Windows) ou cron (Linux) lançant la commande --telecharger (chaque semaine
pour EUDAMED, chaque jour pour la BDPM, dont les ruptures changent souvent). --seulement=bdpm vaut toutes les étapes de
la BDPM (cip, generiques, compositions, cpd, disponibilite, avis_has, mitm).
"""
import csv
import datetime
import filecmp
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
ENTETES = {"Content-Type": "application/json"}  # des envois au serveur ; le collecteur y ajoute son jeton
STRICT = False  # collecteur : un fichier illisible arrête la lecture, au lieu de donner un référentiel incomplet


def anomalie(texte):
    if STRICT:
        raise ValueError(texte)
    print(f"  ! {texte}")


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
    """Ancien .xls : converti en .xlsx par LibreOffice (première feuille). Pas en CSV : les dates y suivraient la langue du
    système (mois et jour inversés sur un serveur en anglais)."""
    soffice = shutil.which("soffice") or next((p for p in (r"C:\Program Files\LibreOffice\program\soffice.exe",
                                                          r"C:\Program Files (x86)\LibreOffice\program\soffice.exe") if os.path.exists(p)), None)
    if not soffice:
        anomalie(f"LibreOffice introuvable : {os.path.basename(chemin)} ignoré (ouvrez-le et enregistrez-le en .xlsx)")
        return None
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([soffice, "--headless", "--convert-to", "xlsx", "--outdir", tmp, chemin], check=True, capture_output=True)
        return lire_xlsx(glob.glob(os.path.join(tmp, "*.xlsx"))[0])


def lire_classeur(chemin):
    """Première feuille d'un classeur, .xlsx ou ancien .xls (reconnu à son contenu : l'extension varie d'un mois à l'autre)."""
    with open(chemin, "rb") as f:
        return lire_xlsx(chemin) if f.read(2) == b"PK" else xls_en_lignes(chemin)


def date_iso(s):
    """AAAAMMJJ, JJ/MM/AAAA ou n° de jour d'Excel (cellule de date d'un .xlsx) → AAAA-MM-JJ (vide : None)."""
    s = (s or "").strip()
    if re.fullmatch(r"[2-7]\d{4}", s):
        return (datetime.date(1899, 12, 30) + datetime.timedelta(days=int(s))).isoformat()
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
    """Remplace le référentiel en entier. Version : les fichiers lus et leur date (les noms de la BDPM n'en portent pas)."""
    presents = [f for f in fichiers if f]
    date = max((os.path.getmtime(f) for f in presents), default=None)
    version = ", ".join(os.path.basename(f) for f in presents) + (f" du {datetime.date.fromtimestamp(date).strftime('%d/%m/%Y')}" if date else "")
    corps = json.dumps({"table": table, "libelle": libelle, "version": version,
                        "fichier": ", ".join(os.path.basename(f) for f in fichiers if f), "lignes": lignes}).encode()
    req = urllib.request.Request(f"{API}/officiel/import", data=corps, method="POST", headers=ENTETES)
    try:
        with urllib.request.urlopen(req, timeout=600):
            print(f"  ok  {libelle} : {len(lignes)} lignes")
    except urllib.error.HTTPError as e:
        print(f"  ÉCHEC {libelle} : {e.read().decode()[:300]}")


EUDAMED_URL = "https://api.datalake.sante.service.ec.europa.eu/eudamed-udi-full/?format=json&api-version=v1.0"
AGENT = "StocksPUI/0.1 (gestion des stocks hospitaliers)"


def avancement(etape, detail=None, fait=None, total=None, lignes=None):
    """Où en est le travail, en octets ou en lignes : le collecteur la remplace pour l'afficher ; ici, rien."""


def telecharger_eudamed(dossier):
    """Télécharge le fichier complet d'EUDAMED dans le dossier, seulement s'il a changé depuis le dernier
    téléchargement (ETag gardé à côté, réponse 304 sinon). curl : présent sous Windows et Linux, suit le proxy
    (HTTPS_PROXY) et les certificats du système. Le fichier garde la date du serveur (version de l'import)."""
    fichier = os.path.join(dossier, "eudamed-udi-full.json.gz")
    etag, partiel, entetes = fichier + ".etag", fichier + ".partiel", fichier + ".entetes"
    cmd = ["curl", "-sS", "-L", "-R", "--retry", "3", "-A", AGENT, "-o", partiel, "-D", entetes, "-w", "%{http_code}"]
    if os.path.exists(fichier) and os.path.exists(etag):
        cmd += ["-H", f"If-None-Match: {open(etag, encoding='utf-8').read().strip()}"]
    print("Téléchargement d'EUDAMED (seulement s'il a changé)…")
    with subprocess.Popen(cmd + [EUDAMED_URL], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True) as p:
        while True:
            try:
                code = p.communicate(timeout=2)[0].strip()[-3:]
                break
            except subprocess.TimeoutExpired:  # taille annoncée par les derniers en-têtes reçus (redirection, reprise)
                annonce = re.findall(r"(?im)^content-length:\s*(\d+)", open(entetes, encoding="latin-1").read()) if os.path.exists(entetes) else []
                avancement("telechargement", os.path.basename(fichier), os.path.getsize(partiel) if os.path.exists(partiel) else 0,
                           int(annonce[-1]) if annonce else None)
    texte = open(entetes, encoding="latin-1").read() if os.path.exists(entetes) else ""
    for f in (entetes,):
        if os.path.exists(f):
            os.remove(f)
    if code == "304":
        if os.path.exists(partiel):
            os.remove(partiel)
        print("  EUDAMED n'a pas changé depuis le dernier téléchargement.")
        return
    if code != "200":
        if os.path.exists(partiel):
            os.remove(partiel)
        sys.exit(f"  ÉCHEC du téléchargement d'EUDAMED (réponse {code or 'aucune'}).")
    taille = os.path.getsize(partiel)
    with open(partiel, "rb") as brut, gzip.open(brut) as g:  # fichier complet et lisible
        while g.read(1 << 24):
            avancement("telechargement", "contrôle du fichier", brut.tell(), taille)
    os.replace(partiel, fichier)
    m = re.findall(r"(?im)^etag:\s*(.+?)\s*$", texte)
    if m:
        open(etag, "w", encoding="utf-8").write(m[-1])
    print(f"  téléchargé : {os.path.getsize(fichier) / 1e9:.2f} Go")


BDPM_URL = "https://base-donnees-publique.medicaments.gouv.fr/download/file/"
BDPM_FICHIERS = ["CIS_bdpm.txt", "CIS_CIP_bdpm.txt", "CIS_COMPO_bdpm.txt", "CIS_GENER_bdpm.txt", "CIS_CPD_bdpm.txt",
                 "CIS_CIP_Dispo_Spec.txt", "CIS_HAS_SMR_bdpm.txt", "CIS_HAS_ASMR_bdpm.txt", "HAS_LiensPageCT_bdpm.txt",
                 "CIS_MITM.txt"]


def telecharger_bdpm(dossier):
    """Télécharge les fichiers de la BDPM dans le dossier (quelques Mo chacun). Un fichier vide ou en échec garde la
    version précédente ; un fichier inchangé garde sa date. Rend les noms en échec."""
    print("Téléchargement de la BDPM…")
    echecs = []
    for nom in BDPM_FICHIERS:
        fichier = os.path.join(dossier, nom)
        partiel = fichier + ".partiel"
        code = subprocess.run(["curl", "-sS", "-L", "--retry", "3", "-A", AGENT, "-o", partiel, "-w", "%{http_code}", BDPM_URL + nom],
                              capture_output=True, text=True).stdout.strip()[-3:]
        if code == "200" and os.path.exists(partiel) and os.path.getsize(partiel) > 0:
            if os.path.exists(fichier) and filecmp.cmp(partiel, fichier, shallow=False):
                os.remove(partiel)
            else:
                os.replace(partiel, fichier)
            print(f"  ok  {nom} : {os.path.getsize(fichier) / 1e6:.1f} Mo")
        else:
            if os.path.exists(partiel):
                os.remove(partiel)
            print(f"  ! {nom} non téléchargé (réponse {code or 'aucune'}) : la version précédente reste")
            echecs.append(nom)
    return echecs


def deja_importe(table, version):
    """Cette version du référentiel est-elle déjà dans le serveur ?"""
    try:
        with urllib.request.urlopen(f"{API}/officiel", timeout=60) as r:
            return any(i["source"] == table and i["version"] == version for i in json.loads(r.read()))
    except (urllib.error.URLError, ValueError):
        return False


def envoyer_paquets(table, libelle, fichier, lignes, taille=20000, forcer=False):
    """Référentiel trop gros pour un seul envoi : paquets mis de côté par le serveur, qui met la table à jour par
    différence au dernier (la version précédente reste consultable pendant ce temps). Une version déjà importée n'est
    pas renvoyée, sauf `forcer`."""
    version = f"{os.path.basename(fichier)} du {datetime.date.fromtimestamp(os.path.getmtime(fichier)).strftime('%d/%m/%Y')}"
    if not forcer and deja_importe(table, version):
        print(f"  déjà à jour  {libelle} : {version}")
        return

    def poster(etape, paquet):
        corps = json.dumps({"table": table, "etape": etape, "libelle": libelle, "version": version,
                            "fichier": os.path.basename(fichier), "lignes": paquet}).encode()
        req = urllib.request.Request(f"{API}/officiel/import", data=corps, method="POST", headers=ENTETES)
        with urllib.request.urlopen(req, timeout=3600) as r:
            return json.loads(r.read())
    etape, paquet, n = "debut", [], 0
    try:
        for l in lignes:
            paquet.append(l)
            if len(paquet) >= taille:
                poster(etape, paquet)
                n += len(paquet)
                etape, paquet = "suite", []
                if n % 500000 < taille:
                    print(f"  … {libelle} : {n} lignes envoyées")
        if etape == "debut":
            poster("debut", [])
        bilan = next((i for i in poster("fin", paquet) if i["source"] == table), {})
        print(f"  ok  {libelle} : {n + len(paquet)} lignes lues, {bilan.get('lignes')} en base ; "
              f"{bilan.get('ajoutees')} ajoutées, {bilan.get('modifiees')} modifiées, {bilan.get('retirees')} retirées")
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


def etat_en_sus(evenements, jour=None):
    """Un code est-il en sus, et depuis quand ? `evenements` : (publication, effet, événement), du plus récent au plus
    ancien comme dans les historiques de l'ATIH. Un événement compte à sa date d'effet, sinon à sa publication, et
    seulement une fois cette date atteinte ; une radiation partielle (une indication) laisse le code en sus."""
    jour = jour or datetime.date.today().isoformat()
    en_sus, depuis = False, None
    dates = [(date_iso(effet) or date_iso(publication) or "", evenement.strip().lower()) for publication, effet, evenement in evenements]
    for date, e in sorted(reversed(dates), key=lambda x: x[0]):
        if date > jour or "partiel" in e:
            continue
        if e.startswith(("radiation", "suppression", "ne figure plus")):
            en_sus, depuis = False, None
        elif e.startswith(("inscription", "figure")):
            en_sus, depuis = True, (depuis if en_sus else date or None)
    return en_sus, depuis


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
    # Liste en sus (ATIH) : les événements de chaque code disent s'il est inscrit.
    en_sus = {}
    fs = un(d, "Historique liste LPP en sus*.xls*")
    if fs:
        lignes_sus = lire_classeur(fs)
        entete = next((i for i, r in enumerate(lignes_sus or []) if any("Code LPP" in c for c in r)), None)
        if entete is None:
            anomalie(f"{os.path.basename(fs)} : colonne « Code LPP » introuvable, liste en sus non lue")
        else:
            t = lignes_sus[entete]
            ic, ie, idt = t.index(next(c for c in t if "Code LPP" in c)), t.index(next(c for c in t if c.startswith("Ev"))), t.index(next(c for c in t if "effet" in c))
            ip = t.index(next(c for c in t if "publication" in c))
            evenements = {}
            for r in lignes_sus[entete + 1:]:
                if len(r) > ie and r[ic].strip():
                    evenements.setdefault(r[ic].strip(), []).append((r[ip], r[idt], r[ie]))
            en_sus = {code: etat_en_sus(e) for code, e in evenements.items()}
    lignes = []
    for f in fiches:
        chemin = ".".join(f[f"ARBO{k}"] for k in range(1, 11) if f.get(f"ARBO{k}") not in (None, "", "0"))
        tarif, depuis = tarifs.get(f["CODE_TIPS"], (None, None))
        lignes.append({"code": f["CODE_TIPS"], "libelle": f["NOM_COURT"], "chemin": chemin or None, "tarif": tarif, "tarif_depuis": depuis,
                       "date_fin": date_iso(f["DATE_FIN"]), "type_prestation": f["TYPE_PREST"] or None, "indication": f["INDICATION"] or None,
                       "en_sus": en_sus.get(f["CODE_TIPS"], (False, None))[0],
                       "en_sus_depuis": en_sus.get(f["CODE_TIPS"], (False, None))[1]})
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
        lignes_sus = lire_classeur(fs)
        entete = next((i for i, r in enumerate(lignes_sus or []) if "UCD 7" in r), None)
        if entete is None:
            anomalie(f"{os.path.basename(fs)} : colonne « UCD 7 » introuvable, liste en sus non lue")
        else:
            t = lignes_sus[entete]
            i7, ie, idt = t.index("UCD 7"), t.index(next(c for c in t if c.startswith("Ev"))), t.index(next(c for c in t if "effet" in c))
            idci = next((t.index(c) for c in t if c.startswith("Dénomination")), None)
            iatc = next((t.index(c) for c in t if "ATC" in c), None)
            ip = t.index(next(c for c in t if "publication" in c))
            evenements = {}
            for r in reversed(lignes_sus[entete + 1:]):  # le plus ancien d'abord : le dernier libellé reste
                if len(r) <= ie or not re.fullmatch(r"\d{7}", r[i7].strip()):
                    continue
                l = base.setdefault(r[i7].strip(), {"ucd7": r[i7].strip(), "ucd13": cle_ucd13(r[i7].strip()), "libelle": r[3]})
                evenements.setdefault(r[i7].strip(), []).insert(0, (r[ip], r[idt], r[ie]))
                if idci is not None and len(r) > idci and r[idci].strip():
                    l["dci"] = r[idci].strip()
                if iatc is not None and len(r) > iatc and r[iatc].strip():
                    l["code_atc"] = r[iatc].strip()
            for code, e in evenements.items():
                base[code]["en_sus"], base[code]["en_sus_depuis"] = etat_en_sus(e)
    for l in base.values():
        l.setdefault("en_sus", False)
    if base:
        envoyer("ref_ucd", "UCD (ATIH, Assurance Maladie, liste en sus)", [fr, fz, fs], list(base.values()))


def indications(d):
    """Indications des médicaments en sus : référentiel complet de l'ATIH (codes I) et celui du ministère pour le SMR (codes S)."""
    fm, fs = un(d, "REFERENTIEL_UCD_INDICATION_LES_COMPLET_RTU_*.csv"), un(d, "Referentiel[ _]LES[ _]SMR*.xlsx")
    if not fm or not fs:
        return  # l'un sans l'autre effacerait les indications d'un secteur
    lignes = {}
    with open(fm, "rb") as f:
        octets = f.read()
    for r in csv.DictReader(io.StringIO(octets.decode("utf-8-sig" if est_utf8(octets) else "cp1252")), delimiter=";"):
        ajouter_indication(lignes, "MCO", r["CODE_LES"], r["UCD 7"], r["LIB INDICATION"], r["INSCRIPTION"], r["DATE DEBUT"], r["DATE FIN"], r.get("CLASS IND 1"))
    tableau = lire_xlsx(fs)
    entete = next((i for i, r in enumerate(tableau) if "Code LES" in r), None)
    if entete is None:
        anomalie(f"{os.path.basename(fs)} : colonne « Code LES » introuvable, indications non lues")
        return
    t = tableau[entete]
    col = {k: next(i for i, c in enumerate(t) if c.startswith(v)) for k, v in
           {"code": "Code LES", "ucd": "UCD 7", "lib": "Libellé indication", "ins": "Inscription", "debut": "Date de début", "fin": "Date de fin"}.items()}
    for r in tableau[entete + 1:]:
        v = {k: r[i] if len(r) > i else "" for k, i in col.items()}
        ajouter_indication(lignes, "SMR", v["code"], v["ucd"], v["lib"], v["ins"], v["debut"], v["fin"])
    envoyer("ref_indication", "Indications des médicaments en sus (ATIH, ministère de la santé)", [fm, fs], list(lignes.values()))


def ajouter_indication(lignes, champ, code, ucd7, libelle, inscription, debut, fin, classe=None):
    """Une ligne par code et UCD. Un même couple publié plusieurs fois (AMM miroir I999997, une ligne par association ;
    réinscription) n'en fait qu'une : libellés réunis, prise en charge en cours si l'une l'est."""
    code, ucd7, inscription = code.strip().upper(), ucd7.strip(), inscription.strip().lower() or "non"
    if not re.fullmatch(r"[ISNC][A-Z0-9]{6}", code) or not re.fullmatch(r"\d{7}|\*", ucd7):
        return
    neuve = {"champ": champ, "code": code, "ucd7": ucd7, "libelle": re.sub(r"\s+", " ", libelle).strip(), "classe": (classe or "").strip(" *") or None,
             "inscription": inscription, "debut": date_iso(debut), "fin": date_iso(fin)}
    l = lignes.setdefault((champ, code, ucd7), neuve)
    if l is neuve:
        return
    if neuve["libelle"] not in l["libelle"]:
        l["libelle"] += " | " + neuve["libelle"]
    # La plus favorable l'emporte : inscrite, puis sans fin ou à la fin la plus lointaine.
    rang = lambda x: (x["inscription"] != "non", x["fin"] or "9999")
    if rang(neuve) > rang(l):
        l.update({k: neuve[k] for k in ("inscription", "debut", "fin")})


def acces_derogatoires(d):
    """Accès précoces (AAP), compassionnels (AAC) et cadre de prescription compassionnelle (CPC) : indications par UCD."""
    f = un(d, "lst_ref_fichcomp_aap_aac_medatu_*.csv")
    if not f:
        return
    with open(f, "rb") as x:
        octets = x.read()
    lignes = {}
    for r in csv.DictReader(io.StringIO(octets.decode("utf-8-sig" if est_utf8(octets) else "cp1252")), delimiter=";"):
        code, ucd7 = r["indication"].strip().upper(), r["code"].strip()
        if re.fullmatch(r"[A-Z][A-Z0-9]{6}", code) and re.fullmatch(r"\d{7}", ucd7):
            lignes[(ucd7, code)] = {"ucd7": ucd7, "code": code, "ucd13": r["ucd13"].strip() or None, "produit": r["libelle"].strip(),
                                    "libelle": re.sub(r"\s+", " ", r["lib_indication"]).strip(), "debut": date_iso(r["date_deb"]), "fin": date_iso(r["date_fin"])}
    if not lignes:
        anomalie(f"{os.path.basename(f)} : aucune ligne lue")
        return
    envoyer("ref_acces_derogatoire", "Accès précoces et compassionnels (ATIH)", [f], list(lignes.values()))


def couteux_had(d):
    """Médicaments coûteux de la HAD, hors liste en sus et hors accès dérogatoires (FICHCOMP de type 11)."""
    f = un(d, "fichcomp_had_*.xlsx")
    if not f:
        return
    t, lignes = lire_xlsx(f), {}
    if not t or t[0][:4] != ["Code UCD 13", "Code UCD 7", "Libellé UCD", "Dénomination commune"] or "Date de prise en charge" not in t[0]:
        anomalie(f"{os.path.basename(f)} : colonnes inattendues, liste non lue")
        return
    idt = t[0].index("Date de prise en charge")
    for r in t[1:]:
        if len(r) > 3 and re.fullmatch(r"\d{7}", r[1].strip()):
            lignes[r[1].strip()] = {"ucd7": r[1].strip(), "ucd13": r[0].strip() or None, "libelle": r[2].strip(), "dci": r[3].strip() or None,
                                    "debut": date_iso(r[idt]) if len(r) > idt else None}
    envoyer("ref_couteux_had", "Médicaments coûteux de la HAD (ATIH)", [f], list(lignes.values()))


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
        specialites = {}
        for l in lignes_bdpm(fs):
            c = l.split("\t")
            if len(c) >= 11:
                specialites[c[0]] = {"specialite": c[1].strip(), "forme": c[2].strip(), "voies": c[3].strip(), "titulaire": c[10].strip(),
                                     "surveillance_renforcee": oui_non(c[11]) if len(c) > 11 else None}
        for l in lignes_bdpm(fp):
            c = l.split("\t")
            if len(c) < 9 or not re.fullmatch(r"\d{13}", c[6].strip()):
                continue
            ligne = base.setdefault(c[6].strip(), {"cip13": c[6].strip()})
            ligne.update({"cip7": c[1].strip() or ligne.get("cip7"), "cis": c[0].strip(), "presentation": c[2].strip(),
                          "etat": c[3].strip(), "commercialise": c[4].strip(), "taux": c[8].strip() or None,
                          "agrement_collectivites": oui_non(c[7]),
                          "prix": nombre(c[9]) if len(c) > 9 else None, **specialites.get(c[0].strip(), {})})
    if base:
        envoyer("ref_cip", "Présentations CIP (ATIH, BDPM de l'ANSM)", [fr, fp], list(base.values()))


def oui_non(s):
    s = (s or "").strip().lower()
    return True if s == "oui" else False if s == "non" else None


def texte_bdpm(f):
    b = open(f, "rb").read()
    return b.decode("utf-8") if est_utf8(b) else b.decode("cp1252")


def lignes_bdpm(f):
    """Lignes d'un fichier de la BDPM : coupées aux seuls retours à la ligne (certains textes des avis de la HAS
    contiennent d'autres caractères que `splitlines` prendrait pour des fins de ligne)."""
    return [l.rstrip("\r") for l in texte_bdpm(f).split("\n") if l.strip()]


def generiques(d):
    """Répertoire des génériques : groupe, libellé du groupe, CIS, type (0 princeps, 1 générique,
    2 complémentarité posologique, 4 substituable), ordre."""
    f = un(d, "CIS_GENER_bdpm.txt")
    if not f:
        return
    lignes = {}
    for l in lignes_bdpm(f):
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
    for l in lignes_bdpm(f):
        c = [x.strip() for x in l.split("	")]
        if len(c) >= 7 and c[0].isdigit() and c[2] and c[6] in ("SA", "FT"):
            lignes.append({"cis": c[0], "element": c[1] or None, "code_substance": c[2], "substance": c[3],
                           "dosage": c[4] or None, "reference_dosage": c[5] or None, "nature": c[6],
                           "liaison": int(c[7]) if len(c) > 7 and c[7].isdigit() else None})
    if lignes:
        envoyer("ref_composition", "Composition des spécialités (BDPM de l'ANSM)", [f], lignes)


def cpd(d):
    """Conditions de prescription et de délivrance : listes I et II, stupéfiants, réserve hospitalière, prescription
    restreinte… plusieurs par spécialité (CIS)."""
    f = un(d, "CIS_CPD_bdpm.txt")
    if not f:
        return
    lignes = {}
    for l in lignes_bdpm(f):
        c = [x.strip() for x in l.split("\t")]
        if len(c) >= 2 and c[0].isdigit() and c[1]:
            lignes[(c[0], c[1])] = {"cis": c[0], "condition": c[1]}
    if lignes:
        envoyer("ref_cpd", "Conditions de prescription et de délivrance (BDPM de l'ANSM)", [f], list(lignes.values()))


def disponibilite(d):
    """Disponibilité publiée par l'ANSM : rupture (1), tension (2), arrêt de commercialisation (3), remise à
    disposition (4) ; sans CIP 13, toutes les présentations de la spécialité."""
    f = un(d, "CIS_CIP_Dispo_Spec.txt")
    if not f:
        return
    lignes = []
    for l in lignes_bdpm(f):
        c = [x.strip() for x in l.split("\t")]
        if len(c) >= 4 and c[0].isdigit() and c[2].isdigit():
            lignes.append({"cis": c[0], "cip13": c[1] if re.fullmatch(r"\d{13}", c[1]) else None, "statut": int(c[2]), "libelle": c[3],
                           "debut": date_iso(c[4]) if len(c) > 4 else None, "mise_a_jour": date_iso(c[5]) if len(c) > 5 else None,
                           "remise_dispo": date_iso(c[6]) if len(c) > 6 else None, "lien": (c[7] if len(c) > 7 else "") or None})
    if lignes:
        envoyer("ref_disponibilite", "Disponibilité des médicaments : ruptures et tensions (BDPM de l'ANSM)", [f], lignes)


def avis_has(d):
    """Avis de la commission de la transparence de la HAS : SMR et ASMR de chaque spécialité, avec le lien vers l'avis."""
    fs, fa, fl = un(d, "CIS_HAS_SMR_bdpm.txt"), un(d, "CIS_HAS_ASMR_bdpm.txt"), un(d, "HAS_LiensPageCT_bdpm.txt")
    if not (fs or fa):
        return
    liens = {}
    for l in lignes_bdpm(fl) if fl else []:
        c = [x.strip() for x in l.split("\t")]
        if len(c) >= 2 and c[1]:
            liens[c[0]] = c[1]
    lignes = []
    for avis, f in (("SMR", fs), ("ASMR", fa)):
        for l in lignes_bdpm(f) if f else []:
            c = [x.strip() for x in l.split("\t")]
            if len(c) >= 5 and c[0].isdigit():
                lignes.append({"cis": c[0], "avis": avis, "dossier": c[1] or None, "motif": c[2] or None, "date_avis": date_iso(c[3]),
                               "valeur": c[4] or None, "libelle": (c[5] if len(c) > 5 else "") or None, "lien": liens.get(c[1])})
    if lignes:
        envoyer("ref_avis_has", "Avis SMR et ASMR de la HAS (BDPM de l'ANSM)", [fs, fa], lignes)


def mitm(d):
    """Médicaments d'intérêt thérapeutique majeur publiés par l'ANSM."""
    f = un(d, "CIS_MITM.txt")
    if not f:
        return
    lignes = {}
    for l in lignes_bdpm(f):
        c = [x.strip() for x in l.split("\t")]
        if len(c) >= 3 and c[0].isdigit():
            lignes[c[0]] = {"cis": c[0], "code_atc": c[1] or None, "denomination": c[2] or None,
                            "titulaire": (c[3] if len(c) > 3 else "") or None, "exploitant": (c[4] if len(c) > 4 else "") or None,
                            "publie_le": date_iso(c[5]) if len(c) > 5 else None, "lien": (c[6] if len(c) > 6 else "") or None}
    if lignes:
        envoyer("ref_mitm", "Médicaments d'intérêt thérapeutique majeur (BDPM de l'ANSM)", [f], list(lignes.values()))


# Libellés français des listes d'EUDAMED (API publique, /eudamed/reference?CODE=…&LANGUAGE=fr), relus à chaque import
# quand l'API répond ; ceux-ci servent sinon (relevés le 7 décembre 2026).
EUDAMED_LISTES = {
    "RISK_CLASS_ID": {-203: "Classe I", -204: "Classe IIa", -205: "Classe IIb", -10: "Classe III", -154: "AIMDD",
                      -199: "Classe A", -200: "Classe B", -201: "Classe C", -202: "Classe D", -157: "IVD Généralités",
                      -155: "IVD Annexe II Liste A", -156: "IVD Annexe II Liste B", -219: "Dispositifs IVD pour autodiagnostic"},
    "DEVICE_STATUS_TYPE_ID": {-11: "Sur le marché de l'Union", -12: "Retiré du marché de l'UE", -790: "Non destiné au marché de l'UE"},
    "APPLICABLE_LEGISLATION_ID": {-197: "MDR [Règlement (UE) 2017/745 relatif aux dispositifs médicaux]",
                                  -198: "IVDR [Règlement (UE) 2017/746 relatif aux dispositifs médicaux de diagnostic in vitro]",
                                  -54: "AIMDD (Directive 90/385/CEE - Dispositifs médicaux implantables actifs)",
                                  -55: "IVDD (directive 98/79/CE relative aux dispositifs médicaux de diagnostic in vitro)",
                                  -53: "MDD (Directive 93/42/CEE sur les dispositifs médicaux)", -3021: "Inconnu", -3020: "Aucun(e)"},
}
# Classe de risque EUDAMED → classe de DM de l'article (les implantables actifs de l'AIMDD sont en classe III au règlement).
EUDAMED_CLASSE_DM = {-203: "I", -204: "IIa", -205: "IIb", -10: "III", -154: "III"}


def eudamed_listes():
    listes = {k: dict(v) for k, v in EUDAMED_LISTES.items()}
    for code in listes:
        try:
            url = f"https://api.datalake.sante.service.ec.europa.eu/eudamed/reference?format=json&api-version=v1.0&CODE={code}&LANGUAGE=fr"
            req = urllib.request.Request(url, headers={"Content-Type": "application/json", "User-Agent": "StocksPUI (import)"})
            for x in json.loads(urllib.request.urlopen(req, timeout=30).read())["value"]:
                listes[code][int(x["ID"])] = propre(x["VALUE"])
        except Exception as e:  # noqa: BLE001 — pas de réseau : libellés gardés ci-dessus
            print(f"  ! libellés EUDAMED {code} non relus ({type(e).__name__}) : ceux du script servent")
            break
    return listes


def propre(s):
    """Texte d'EUDAMED : espaces insécables et doubles espaces ramenés à une espace."""
    if s is None:
        return None
    s = " ".join(str(s).replace("\u00a0", " ").replace("\u2019", "'").split())
    return s or None


def booleen(v):
    return None if v is None else bool(v)


def eudamed(d, forcer=False):
    """Dispositifs médicaux d'EUDAMED (fichier JSON Lines compressé, une ligne par IUD-ID) : nom commercial, désignation,
    modèle, référence et nom du fabricant, SRN, classe, législation, code EMDN, stérilité, implantable, réutilisable,
    statut sur le marché, IUD-ID de l'unité d'utilisation et des conditionnements. Les dispositifs « non destinés au
    marché de l'UE » sont laissés de côté."""
    f = un(d, "eudamed-udi-full*.json.gz")
    if not f:
        return
    listes = eudamed_listes()

    def lignes():
        taille = os.path.getsize(f)
        with open(f, "rb") as brut, gzip.open(brut, "rt", encoding="utf-8") as flux:
            for n, texte in enumerate(flux):
                if n % 5000 == 0:
                    avancement("envoi", "ref_eudamed", brut.tell(), taille)
                if not texte.strip():
                    continue
                x = json.loads(texte)
                di = propre(x.get("PRIMARY_DI"))
                if not di or x.get("DEVICE_STATUS_TYPE_ID") == -790:
                    continue
                paquets = [c for c in (propre(p) for p in (x.get("CONTAINER_PACKAGE_DIS") or "").split(",")) if c and c != di]
                yield {"primary_di": di, "basic_udi": propre(x.get("BASIC_UDI")), "nom_commercial": propre(x.get("TRADE_NAME")),
                       "designation": propre(x.get("DEVICE_NAME")), "modele": propre(x.get("DEVICE_MODEL")),
                       "reference_fabricant": propre(x.get("REFERENCE")), "fabricant": propre(x.get("MF_NAME")),
                       "srn": propre(x.get("MF_SRN")), "mandataire": propre(x.get("AR_NAME")),
                       "classe": listes["RISK_CLASS_ID"].get(x.get("RISK_CLASS_ID")),
                       "classe_dm": EUDAMED_CLASSE_DM.get(x.get("RISK_CLASS_ID")),
                       "legislation": listes["APPLICABLE_LEGISLATION_ID"].get(x.get("APPLICABLE_LEGISLATION_ID")),
                       "emdn": propre(x.get("NOMENCLATURE_CODE")), "sterile": booleen(x.get("STERILE")),
                       "implantable": booleen(x.get("IMPLANTABLE")), "reutilisable": booleen(x.get("REUSABLE")),
                       "latex": booleen(x.get("LATEX")), "actif": booleen(x.get("ACTIVE")),
                       "statut": listes["DEVICE_STATUS_TYPE_ID"].get(x.get("DEVICE_STATUS_TYPE_ID")),
                       "sur_le_marche": x.get("DEVICE_STATUS_TYPE_ID") != -12,
                       "unite_utilisation": propre(x.get("UNIT_OF_USE_DI")), "conditionnements": paquets or None}
    envoyer_paquets("ref_eudamed", "Dispositifs médicaux (EUDAMED, Commission européenne)", f, lignes(), forcer=forcer)


def est_utf8(b):
    try:
        b.decode("utf-8")
        return True
    except UnicodeDecodeError:
        return False


BDPM_ETAPES = ["cip", "generiques", "compositions", "cpd", "disponibilite", "avis_has", "mitm"]


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--api")]
    if "--api" in sys.argv:
        API = sys.argv[sys.argv.index("--api") + 1]
        args = [a for a in args if a != API]
    if not args:
        sys.exit(__doc__)
    seulement = next((a.split("=", 1)[1].split(",") for a in args if a.startswith("--seulement=")), None)
    options = {a for a in args if a.startswith("--")}
    args = [a for a in args if not a.startswith("--")]
    dossier = args[0]
    if seulement and "bdpm" in seulement:
        seulement += BDPM_ETAPES
    if "--telecharger" in options and (not seulement or "bdpm" in seulement):
        os.makedirs(dossier, exist_ok=True)
        telecharger_bdpm(dossier)
    if "--telecharger" in options and (not seulement or "eudamed" in seulement):
        os.makedirs(dossier, exist_ok=True)
        telecharger_eudamed(dossier)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # python -I n'ajoute pas le dossier du script
    import connexion
    connexion.se_connecter(API.removesuffix("/api"))
    print("Import des référentiels officiels depuis", dossier)
    for etape in (atc, lpp, ucd, indications, acces_derogatoires, couteux_had, cip, generiques, compositions, cpd, disponibilite, avis_has, mitm, eudamed):
        if not seulement or etape.__name__ in seulement:
            etape(dossier, forcer=True) if etape is eudamed and "--forcer" in options else etape(dossier)
