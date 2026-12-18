"""Collecteur des référentiels officiels : télécharge les fichiers publics, les lit, et envoie au serveur chaque
nouvelle version. Le serveur la compare à celle en place, puis l'applique ou la fait attendre (page « Mises à jour »).

Usage : python -I outils/collecteur.py DOSSIER [--api http://127.0.0.1:8090/api] [--une-fois]

  DOSSIER      fichiers gardés d'une vérification à l'autre, une version de chaque (il peut déjà en contenir) ;
  --une-fois   traite ce qui est à faire puis s'arrête (sinon : reste en attente, un passage toutes les 30 s).

Ce qu'il vérifie, et quand, se règle dans la page « Mises à jour ». Les fichiers déposés dans cette page lui
arrivent par le serveur. Il s'y identifie par son jeton (variable STOCKS_JETON). Le conteneur `collecteur` le lance (docker compose --profile collecte up -d).
"""
import fnmatch
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import traceback
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # python -I n'ajoute pas le dossier du script
import import_officiel as lecture  # noqa: E402

API = "http://127.0.0.1:8090/api"
DATA_GOUV = "https://www.data.gouv.fr/api/1/datasets/"
ATIH = "https://www.atih.sante.fr/"
MINISTERE = "https://sante.gouv.fr/"
MOIS = ["janvier", "fevrier", "mars", "avril", "mai", "juin", "juillet", "aout", "septembre", "octobre", "novembre", "decembre"]
# Fichiers qui entrent dans un référentiel : un de chaque sorte, l'ancienne version est effacée.
SORTES = ["ref_cip_*.xlsx", "ref_ucd_*.xlsx", "ucd-dbf-*.zip", "lpp-dbf-*.zip", "arborescencecodelpp.xlsx",
          "REFERENTIEL_UCD_INDICATION_LES_COMPLET_RTU_*.csv", "Referentiel LES SMR *.xlsx",
          "lst_ref_fichcomp_aap_aac_medatu_*.csv", "fichcomp_had_*.xlsx",
          "Historique liste UCD en sus*.xls*", "Historique liste LPP en sus*.xls*",
          "NB_*_atc1.CSV.gz", "NB_*_atc2.CSV.gz", "NB_*_atc3.CSV.gz", "NB_*_atc4.CSV.gz", "NB_*_atc5.CSV.gz"]


def appeler(chemin, corps=None, methode=None, delai=3600):
    donnees = None if corps is None else json.dumps(corps).encode()
    req = urllib.request.Request(API + chemin, data=donnees, method=methode or ("GET" if corps is None else "POST"),
                                 headers=lecture.ENTETES)
    try:
        with urllib.request.urlopen(req, timeout=delai) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        texte = e.read().decode("utf-8", "replace")
        try:
            texte = json.loads(texte)["erreur"]
        except (ValueError, KeyError, TypeError):
            pass
        raise RuntimeError(f"le serveur refuse : {texte[:300]}") from e


def demander(chemin, corps=None, methode=None):
    return json.loads(appeler(chemin, corps, methode))


# ------------------------------------------------------------------ Téléchargements

def curl(url, sortie, debut):
    """Télécharge `url` (qui doit commencer par `debut`) dans le fichier `sortie`."""
    if not url.startswith(debut):
        raise RuntimeError(f"adresse inattendue : {url[:120]}")
    r = subprocess.run(["curl", "-sS", "-L", "--proto", "=https", "--proto-redir", "=https", "--retry", "3", "--max-time", "900",
                        "-A", lecture.AGENT, "-o", sortie, "-w", "%{http_code}", "--", url], capture_output=True, text=True)
    code = r.stdout.strip()[-3:]
    if code != "200" or not os.path.exists(sortie) or not os.path.getsize(sortie):
        if os.path.exists(sortie):
            os.remove(sortie)
        raise RuntimeError(f"{urllib.parse.urlsplit(url).netloc} ne répond pas (réponse {code or 'aucune'})")


def lire_page(dossier, url, debut):
    tampon = os.path.join(dossier, ".page")
    curl(url, tampon, debut)
    with open(tampon, encoding="utf-8", errors="replace") as f:
        texte = f.read()
    os.remove(tampon)
    return texte


def ranger(dossier, nom, contenu):
    """Pose un fichier (chemin d'un fichier temporaire) sous son nom ; l'ancienne version de la même sorte est effacée."""
    sorte = next((s for s in SORTES if fnmatch.fnmatch(nom.lower(), s.lower())), None)
    for autre in os.listdir(dossier) if sorte else []:
        if autre != nom and fnmatch.fnmatch(autre.lower(), sorte.lower()):
            os.remove(os.path.join(dossier, autre))
    os.replace(contenu, os.path.join(dossier, nom))


def telecharger(dossier, url, nom, debut):
    """Télécharge un fichier dont le nom porte la version : rien à faire s'il est déjà là."""
    if os.path.exists(os.path.join(dossier, nom)):
        return
    partiel = os.path.join(dossier, f".partiel-{nom}")
    curl(url, partiel, debut)
    with open(partiel, "rb") as f:
        tete = f.read(4)
    attendu = b"\xd0\xcf\x11\xe0" if nom.endswith(".xls") else b"PK"
    if nom.endswith(".csv"):
        lisible = not tete.startswith((b"<", b"PK"))  # une page web ou un classeur à la place du texte attendu
    else:
        lisible = tete.startswith(attendu) or (nom.endswith(".xls") and tete.startswith(b"PK"))
    if not lisible:
        os.remove(partiel)
        raise RuntimeError(f"{nom} : le fichier reçu n'est pas lisible")
    if nom.endswith(".zip") and zipfile.ZipFile(partiel).testzip():
        os.remove(partiel)
        raise RuntimeError(f"{nom} : archive abîmée")
    ranger(dossier, nom, partiel)
    print(f"  téléchargé : {nom}", flush=True)


def data_gouv(dossier, jeu, motif):
    """Dernière version d'un fichier d'un jeu de données de data.gouv.fr (le plus grand n° pris dans son nom)."""
    d = json.loads(lire_page(dossier, f"{DATA_GOUV}{jeu}/", DATA_GOUV))
    trouves = []
    for r in d["resources"]:
        nom = r["url"].rsplit("/", 1)[-1].lower()
        m = re.fullmatch(motif, nom)
        if m:
            trouves.append((int(m.group(1)) if m.groups() else 0, nom, r["url"]))
    if not trouves:
        raise RuntimeError(f"data.gouv.fr : aucun fichier reconnu dans « {jeu} »")
    _, nom, url = max(trouves)
    telecharger(dossier, url, nom, "https://static.data.gouv.fr/")


def version_en_sus(nom):
    """(année, mois) d'« Historique liste LPP en sus 112026.xls » ou « … 08072026_0.xlsx »."""
    m = re.search(r"(?:\d{2})?(\d{2})(\d{4})(?:_\d+)?\.xlsx?$", nom)
    return (int(m.group(2)), int(m.group(1))) if m else None


def liste_en_sus(dossier, page, sorte):
    """Dernier historique de la liste en sus publié sur la page de l'ATIH ; son nom change de forme d'un mois à l'autre."""
    texte = lire_page(dossier, ATIH + page, ATIH)
    trouves = []
    for url in re.findall(r'href="([^"]+\.xlsx?)"', texte):
        nom = urllib.parse.unquote(url).rsplit("/", 1)[-1]
        if re.match(rf"historique[ _]liste[ _]{sorte}[ _]en[ _]sus", nom, re.I) and version_en_sus(nom):
            trouves.append((version_en_sus(nom), urllib.parse.urljoin(ATIH, url.replace("&amp;", "&"))))
    if not trouves:
        raise RuntimeError(f"ATIH : historique de la liste {sorte} en sus introuvable sur sa page")
    (annee, mois), url = max(trouves, key=lambda t: t[0])  # la première de la page à date égale
    ext = url.rsplit(".", 1)[-1].lower()
    telecharger(dossier, url, f"Historique liste {sorte.upper()} en sus {mois:02d}{annee}.{ext}", ATIH)


def indications_mco(dossier):
    """Référentiel complet des indications (ATIH), publié chaque mois à côté de la liste en sus."""
    texte = lire_page(dossier, ATIH + "unites-communes-de-dispensation-prises-en-charge-en-sus", ATIH)
    trouves = []
    for url in re.findall(r'href="([^"]+\.csv)"', texte):
        m = re.match(r"referentiel_ucd_indication_les_complet_rtu_(\d{2})(\d{4})", urllib.parse.unquote(url).rsplit("/", 1)[-1].lower())
        if m:
            trouves.append((m.group(2), m.group(1), urllib.parse.urljoin(ATIH, url.replace("&amp;", "&"))))
    if not trouves:
        raise RuntimeError("ATIH : référentiel des indications en sus introuvable sur sa page")
    annee, mois, url = max(trouves)
    telecharger(dossier, url, f"REFERENTIEL_UCD_INDICATION_LES_COMPLET_RTU_{mois}{annee}.csv", ATIH)


def version_indications_smr(nom):
    """(année, mois) de « Referentiel_LES_SMR_novembre_2026_normalise.xlsx » ; le fichier « publication », mis en page, ne se lit pas."""
    m = re.search(r"les_smr_([a-z]+)_(\d{4})_normalise", unicodedata.normalize("NFD", nom).encode("ascii", "ignore").decode().lower())
    return (int(m.group(2)), MOIS.index(m.group(1)) + 1) if m and m.group(1) in MOIS else None


def indications_smr(dossier):
    """Indications propres au SMR (ministère de la santé)."""
    texte = lire_page(dossier, MINISTERE + "referentiel-des-indications-des-specialites-pharmaceutiques-inscrites-sur-la-liste-en-sus", MINISTERE)
    trouves = []
    for url in re.findall(r"""href=["']([^"']+\.xlsx)["']""", texte):
        version = version_indications_smr(urllib.parse.unquote(url).rsplit("/", 1)[-1])
        if version:
            trouves.append((version, urllib.parse.urljoin(MINISTERE, url.replace("&amp;", "&"))))
    if not trouves:
        raise RuntimeError("Ministère de la santé : référentiel des indications SMR introuvable sur sa page")
    (annee, mois), url = max(trouves)
    telecharger(dossier, url, f"Referentiel LES SMR {mois:02d}{annee}.xlsx", MINISTERE)


def acces_derogatoires(dossier):
    """Accès précoces et compassionnels (ATIH), publiés chaque mois. L'ATIH annonce l'arrêt de ce fichier en mai 2027, au
    profit de la terminologie RISAD de l'ANS."""
    texte = lire_page(dossier, ATIH + "medicament-en-aap-aac-et-cpc-ex-atu-et-post-atu", ATIH)
    trouves = []
    for url in re.findall(r'href="([^"]+\.csv)"', texte):
        m = re.match(r"lst_ref_fichcomp_aap_aac_medatu_(\d{2})(\d{4})", urllib.parse.unquote(url).rsplit("/", 1)[-1].lower())
        if m:
            trouves.append((m.group(2), m.group(1), urllib.parse.urljoin(ATIH, url.replace("&amp;", "&"))))
    if not trouves:
        raise RuntimeError("ATIH : référentiel des accès précoces et compassionnels introuvable sur sa page")
    annee, mois, url = max(trouves)
    telecharger(dossier, url, f"lst_ref_fichcomp_aap_aac_medatu_{mois}{annee}.csv", ATIH)


def couteux_had(dossier):
    """Médicaments coûteux de la HAD (ATIH) : une page par année ; tant que la nouvelle n'est pas parue, celle d'avant."""
    annee, erreur = time.localtime().tm_year, None
    for a in (annee, annee - 1):
        try:
            texte = lire_page(dossier, f"{ATIH}recueillir-les-donnees/guides-et-documentations/specialites-pharmaceutiques-en-had-{a}", ATIH)
        except RuntimeError as e:
            erreur = e
            continue
        trouves = []
        for url in re.findall(r'href="([^"]+\.xlsx)"', texte):
            m = re.match(r"fichcomp_had_(\d{4})_vdef_(\d{2})(\d{2})", url.rsplit("/", 1)[-1].lower())
            if m:
                trouves.append((m.group(1), m.group(3), m.group(2), urllib.parse.urljoin(ATIH, url.replace("&amp;", "&"))))
        if trouves:
            an, mois, jour, url = max(trouves)
            telecharger(dossier, url, f"fichcomp_had_{an}_vdef_{jour}{mois}.xlsx", ATIH)
            return
    raise RuntimeError(f"ATIH : liste des médicaments coûteux de la HAD introuvable{f' ({erreur})' if erreur else ''}")


def bdpm(dossier):
    echecs = lecture.telecharger_bdpm(dossier)
    if echecs:
        raise RuntimeError(f"BDPM : {', '.join(echecs)} non téléchargé{'s' if len(echecs) > 1 else ''}")


def eudamed(dossier):
    try:
        lecture.telecharger_eudamed(dossier)
    except SystemExit as e:  # le script d'import s'arrête sur un échec, pas le collecteur
        raise RuntimeError(str(e).strip()) from e


# Pour chaque source : ses téléchargements, puis les étapes de lecture (fonctions de import_officiel.py).
SOURCES = {
    "bdpm": ([bdpm], lecture.BDPM_ETAPES),
    "ucd": ([lambda d: data_gouv(d, "codage-nomenclature-medicament-ucd", r"ucd-dbf-(\d+)\.zip"),
             lambda d: liste_en_sus(d, "unites-communes-de-dispensation-prises-en-charge-en-sus", "ucd")], ["ucd"]),
    "indications": ([indications_mco, indications_smr], ["indications"]),
    "hors_liste": ([acces_derogatoires, couteux_had], ["acces_derogatoires", "couteux_had"]),
    "lpp": ([lambda d: data_gouv(d, "codage-nomenclature-lpp", r"lpp-dbf-(\d+)\.zip"),
             lambda d: data_gouv(d, "arborescence-de-la-lpp", r"arborescencecodelpp\.xlsx"),
             lambda d: liste_en_sus(d, "dispositifs-medicaux-pris-en-charge-en-sus", "lpp")], ["lpp"]),
    "eudamed": ([eudamed], ["eudamed"]),
    "atc": ([], ["atc"]),
}

# Sans ces fichiers, la lecture donnerait un référentiel faux (toutes les UCD hors liste en sus…) : elle n'est pas faite.
REQUIS = {"indications": ["REFERENTIEL_UCD_INDICATION_LES_COMPLET_RTU_*.csv", "Referentiel LES SMR *.xlsx"],
          "ucd": ["ucd-dbf-*.zip", "Historique liste UCD en sus*.xls*"],
          "lpp": ["lpp-dbf-*.zip", "Historique liste LPP en sus*.xls*"]}


# ------------------------------------------------------------------ Avancement montré dans la page

class Suivi:
    """Signale où en est la source vérifiée : à chaque étape, puis toutes les 2 s au plus. Un échec est sans conséquence."""

    def __init__(self, source):
        self.source, self.dernier, self.quand, self.lignes = source, None, 0.0, None

    def __call__(self, etape, detail=None, fait=None, total=None, lignes=None):
        if (etape, detail) != self.dernier:
            self.lignes = None
        elif time.monotonic() - self.quand < 2:
            self.lignes = lignes or self.lignes
            return
        self.lignes = lignes or self.lignes
        self.dernier, self.quand = (etape, detail), time.monotonic()
        try:
            appeler(f"/collecte/source/{self.source}/avancement",
                    {"etape": etape, "detail": detail, "fait": fait, "total": total, "lignes": self.lignes}, delai=10)
        except Exception:  # noqa: BLE001
            pass


# ------------------------------------------------------------------ Envoi au serveur

class Envoi:
    """Remplace les envois de import_officiel.py : chaque version part « en attente », sauf si son contenu est déjà connu."""

    def __init__(self, dossier, fichiers_en_place):
        self.dossier, self.en_place, self.bilan, self.manques = dossier, fichiers_en_place, [], []

    @staticmethod
    def envoyees(n):
        """Lignes envoyées, jointes au prochain avancement signalé."""
        if isinstance(lecture.avancement, Suivi):
            lecture.avancement.lignes = n

    def complet(self, table, fichiers):
        """Une version ne perd pas une de ses sources : sans le fichier annuel de l'ATIH, par exemple, le référentiel des
        CIP perdrait les présentations qui ne sont plus dans la BDPM."""
        presents = [os.path.basename(f) for f in fichiers if f]
        for ancien in (self.en_place.get(table) or "").split(", "):
            sorte = next((s for s in SORTES if fnmatch.fnmatch(ancien.lower(), s.lower())), None)
            if sorte and not any(fnmatch.fnmatch(p.lower(), sorte.lower()) for p in presents):
                self.manques.append(f"fichier à déposer : {ancien} (ou plus récent), utilisé par la version en place")
                return False
        return True

    def envoyer(self, table, libelle, fichiers, lignes):
        if not self.complet(table, fichiers):
            return
        presents = [f for f in fichiers if f]
        empreinte = hashlib.sha256("\n".join(sorted(json.dumps(x, sort_keys=True) for x in lignes)).encode()).hexdigest()
        jour = time.strftime("%d/%m/%Y", time.localtime(max(os.path.getmtime(f) for f in presents)))
        self.poster(table, libelle, presents, f"{', '.join(os.path.basename(f) for f in presents)} du {jour}", empreinte, lignes)

    def envoyer_paquets(self, table, libelle, fichier, lignes, taille=20000, forcer=False):
        # Plusieurs millions de lignes : l'empreinte est celle du fichier (son ETag, sinon sa taille et sa date).
        marque = fichier + ".etag"
        s = os.stat(fichier)
        cle = open(marque, encoding="utf-8").read() if os.path.exists(marque) else f"{s.st_size} {int(s.st_mtime)}"
        version = f"{os.path.basename(fichier)} du {time.strftime('%d/%m/%Y', time.localtime(s.st_mtime))}"
        self.poster(table, libelle, [fichier], version, hashlib.sha256(cle.encode()).hexdigest(), lignes)

    def poster(self, table, libelle, fichiers, version, empreinte, lignes, taille=20000):
        if demander(f"/collecte/connue?{urllib.parse.urlencode({'referentiel': table, 'empreinte': empreinte})}")["connue"]:
            print(f"  {table} : rien de nouveau", flush=True)
            return
        entete = {"table": table, "attente": True, "libelle": libelle, "version": version, "empreinte": empreinte,
                  "fichier": ", ".join(os.path.basename(f) for f in fichiers)}
        # Liste déjà lue : avancement en lignes ; sinon, la lecture du fichier donne sa position (eudamed).
        etape, paquet, envoyees, total = "debut", [], 0, len(lignes) if isinstance(lignes, list) else None
        if total is not None:
            lecture.avancement("envoi", table, 0, total, 0)
        for x in lignes:
            paquet.append(x)
            if len(paquet) >= taille:
                demander("/officiel/import", {**entete, "etape": etape, "lignes": paquet})
                envoyees += len(paquet)
                etape, paquet = "suite", []
                if total is not None:
                    lecture.avancement("envoi", table, envoyees, total, envoyees)
                else:
                    self.envoyees(envoyees)
        if etape == "debut":
            demander("/officiel/import", {**entete, "etape": "debut", "lignes": []})
        lecture.avancement("comparaison", table)
        b = demander("/officiel/import", {**entete, "etape": "fin", "lignes": paquet})
        changes = b["ajoutees"] + b["modifiees"] + b["retirees"]
        print(f"  {table} : {b['lignes']} lignes ; +{b['ajoutees']} ~{b['modifiees']} -{b['retirees']}"
              f" ; {'appliquée' if b['appliquee'] else 'à valider'}", flush=True)
        if changes:
            self.bilan.append(table)


def verifier(source, dossier, en_place):
    """Vérifie une source ; un téléchargement en échec n'empêche pas de lire les fichiers déjà là (ou déposés)."""
    print(f"{time.strftime('%d/%m/%Y %H:%M')}  {source}", flush=True)
    demander(f"/collecte/source/{source}/etat", {"etape": "debut"})
    telechargements, etapes = SOURCES[source]
    erreurs, envoi = [], Envoi(dossier, en_place)
    lecture.envoyer, lecture.envoyer_paquets, lecture.avancement = envoi.envoyer, envoi.envoyer_paquets, Suivi(source)
    if telechargements:
        lecture.avancement("telechargement")
    for t in telechargements:
        try:
            t(dossier)
        except Exception as e:  # noqa: BLE001 — l'échec est montré dans la page, la source sera réessayée
            erreurs.append(str(e))
    absents = [m for m in REQUIS.get(source, []) if not lecture.un(dossier, m)]
    if absents:
        erreurs.append(f"rien n'est lu tant qu'il manque : {', '.join(absents)}")
    for etape in [] if absents else etapes:
        lecture.avancement("lecture")
        try:
            getattr(lecture, etape)(dossier)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            erreurs.append(f"lecture ({etape}) : {e}")
    erreurs += envoi.manques
    for e in erreurs:
        print(f"  ! {e}", flush=True)
    n = len(envoi.bilan)
    bilan = f"nouvelle version : {n} référentiel{'s' if n > 1 else ''}" if n else "rien de nouveau"
    demander(f"/collecte/source/{source}/etat", {"etape": "fin", "bilan": bilan, "erreur": " ; ".join(erreurs)[:1000] or None})


def passage(dossier, libre=True):
    """`libre` : rien n'est en cours ici ; une vérification interrompue (redémarrage) est alors reprise."""
    travail = demander("/collecte/travail", {"libre": libre})
    for d in travail["depots"]:
        nom = os.path.basename(d["nom"].replace("\\", "/"))
        partiel = os.path.join(dossier, f".partiel-{nom}")
        with open(partiel, "wb") as f:
            f.write(appeler(f"/collecte/depot/{d['id']}"))
        ranger(dossier, nom, partiel)
        appeler(f"/collecte/depot/{d['id']}", methode="DELETE")
        print(f"  déposé : {nom}", flush=True)
    for source in travail["sources"]:
        if source in SOURCES:
            verifier(source, dossier, travail["fichiers_en_place"])


def signaler():
    """Pendant un long téléchargement, le collecteur continue de signaler sa présence."""
    while True:
        time.sleep(60)
        try:
            demander("/collecte/travail", {})
        except Exception:  # noqa: BLE001 — serveur arrêté : le passage suivant le dira
            pass


if __name__ == "__main__":
    args = sys.argv[1:]
    if "--api" in args:
        i = args.index("--api")
        API = args[i + 1].rstrip("/")
        del args[i:i + 2]
    une_fois = "--une-fois" in args
    args = [a for a in args if not a.startswith("--")]
    if not args:
        sys.exit(__doc__)
    lecture.API, lecture.STRICT = API, True
    jeton = os.environ.get("STOCKS_JETON")
    if not jeton:
        print("  ! Pas de jeton (STOCKS_JETON) : le serveur refusera tout. Le créer : docker compose exec serveur stocks --jeton collecteur", flush=True)
    lecture.ENTETES["Authorization"] = f"Bearer {jeton or 'absent'}"
    os.makedirs(args[0], exist_ok=True)
    if une_fois:
        passage(args[0], libre=False)  # le collecteur permanent travaille peut-être à côté
        sys.exit()
    threading.Thread(target=signaler, daemon=True).start()
    print(f"Collecteur : {API}", flush=True)
    while True:
        try:
            passage(args[0])
        except Exception as e:  # noqa: BLE001 — serveur pas encore prêt ou redémarré
            print(f"  ! {e}", flush=True)
        time.sleep(30)
