"""Patients et séjours fictifs pour le groupe de test, envoyés comme le ferait un dossier patient : messages HL7 (IHE PAM)
à `POST /api/hl7`, une connexion par établissement. Rien n'est écrit directement en base.

- Les sorties nominatives de l'historique (historique_test.sql) portent un n° de séjour : chacun reçoit son patient et son
  séjour, dans l'unité servie et aux dates de la délivrance.
- S'y ajoutent les présents du jour (lits occupés, urgences, ambulatoire), des entrées prévues, et de quoi essayer les cas
  moins simples : nom utilisé différent du nom de naissance, homonymes, identités provisoires, transferts entre unités,
  séjours annulés, patients fusionnés, et une UF de l'émetteur restée à faire correspondre (Clinique des Pins).

Toutes les identités sont inventées : noms de famille tirés de plantes, d'oiseaux et de pierres, prénoms et dates au hasard.

Usage : python -I outils/patients_test.py [http://127.0.0.1:8090]
  Groupe de test chargé, serveur lancé. Les n° de séjour de l'historique se lisent dans la base (conteneur stocks-db-1,
  base STOCKS_DB, « stocks » par défaut : celle du serveur visé). Lancé aussi par groupe_test.py.
"""
import http.client
import json
import os
import random
import subprocess
import sys
import time
import urllib.parse
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))  # python -I n'ajoute pas le dossier du script
import connexion  # noqa: E402

APPLICATION = "DPI-ESSAI"

NOMS = """Aubépine Alisier Amarante Ancolie Angélique Arbousier Argousier Armoise Asphodèle Bergeronnette Bleuet Bourrache
Bouvreuil Bruyère Busard Camomille Campanule Capucine Cassis Centaurée Chardonneret Châtaigne Chèvrefeuille Clématite
Colchique Coquelicot Cormoran Cornouiller Courlis Cyprès Digitale Échinacée Édelweiss Églantine Épervier Érable Fauvette
Fenouil Feldspath Fougère Framboisier Fusain Genévrier Gentiane Giroflée Glaïeul Glycine Grenat Groseillier Hellébore
Héron Hirondelle Hortensia Jacinthe Jonquille Lavande Lierre Liseron Loriot Magnolia Marjolaine Martinet Mélèze Mésange
Millepertuis Mimosa Mirabelle Muscari Myosotis Myrtille Nénuphar Obsidienne Olivier Orchidée Origan Passereau Pervenche
Pinson Pissenlit Pivoine Platane Primevère Quartz Réséda Romarin Roseau Rossignol Safran Sarcelle Sarriette Saule Sauge
Sittelle Sorbier Sureau Tilleul Topaze Tourterelle Troène Tulipe Valériane Verveine Violette Zinnia""".split()
PRENOMS_F = """Adèle Agathe Alice Anne-Marie Aïcha Bernadette Camille Catherine Céline Chloé Colette Danielle Denise Élodie Émilie
Fatima Françoise Geneviève Hélène Inès Isabelle Jacqueline Jeanne Julie Léa Louise Lucie Madeleine Manon Maria Marguerite
Marie-Thérèse Martine Mathilde Monique Nadia Nathalie Nicole Odette Patricia Paulette Renée Sabine Simone Sophie Suzanne
Sylvie Thérèse Valérie Yvonne Zoé""".split()
PRENOMS_M = """Adrien Ahmed Alain Alexandre André Antonin Bernard Bruno Christian Claude Clément Daniel Denis Didier Émile Éric
Étienne François Gabriel Georges Gérard Gilles Guy Henri Hugo Jacques Jean-Pierre Jérôme Joseph Julien Karim Laurent
Louis Lucien Marcel Mathieu Maurice Michel Nicolas Noël Olivier Pascal Patrice Paul Philippe René Robert Roger Serge
Thomas Victor Yves""".split()

# Ce qu'on fait dans une unité, d'après son libellé : (classe PV1-2, durée en jours min–max, lits occupés aujourd'hui,
# entrées prévues, âge min–max). Durée 0 : sorti le jour même. Premier mot trouvé retenu ; une unité absente d'ici ne
# reçoit pas de patient (bloc, imagerie, pharmacie…).
UNITES = [
    ("Consultations", ("O", 0, 0, 2, 2, 18, 90)),
    ("Endoscopies", ("O", 0, 0, 2, 2, 35, 85)),
    ("Accueil des urgences", ("E", 0, 0, 5, 0, 16, 96)),
    ("chirurgie ambulatoire", ("I", 0, 0, 6, 4, 18, 80)),
    ("Hôpital de jour SMR", ("R", 0, 0, 5, 3, 30, 88)),
    ("Hôpital de jour", ("I", 0, 0, 4, 3, 25, 88)),
    ("Surveillance continue", ("I", 1, 5, 5, 0, 35, 92)),
    ("Cardiologie interventionnelle", ("I", 1, 2, 3, 2, 45, 90)),
    ("SMR", ("I", 18, 45, 22, 3, 45, 97)),
    ("orthopédie", ("I", 3, 8, 10, 3, 25, 95)),
    ("médecine", ("I", 4, 12, 12, 1, 45, 99)),
    ("Hospitalisation", ("I", 2, 8, 9, 2, 30, 92)),
    ("HAD", ("I", 20, 70, 18, 2, 30, 99)),
    ("Coordination et admissions", ("I", 15, 50, 4, 2, 30, 99)),
]


def profil(libelle):
    return next((p for mot, p in UNITES if mot in libelle), None)


class Serveur:
    def __init__(self, racine):
        self.adresse = urllib.parse.urlsplit(racine)
        self.session = connexion.cookie(racine)
        self.cnx = http.client.HTTPConnection(self.adresse.hostname, self.adresse.port or 80, timeout=120)

    def demander(self, methode, chemin, corps=None, genre="application/json"):
        donnees = corps if corps is None or isinstance(corps, bytes) else json.dumps(corps).encode("utf-8")
        self.cnx.request(methode, "/api" + chemin, donnees, {"Content-Type": genre, "Cookie": self.session})
        r = self.cnx.getresponse()
        texte = r.read().decode("utf-8")
        if r.status >= 400:
            raise SystemExit(f"{methode} {chemin} : {r.status} {texte}")
        return texte

    def lister(self, entite, **filtres):
        return json.loads(self.demander("GET", f"/e/{entite}?" + urllib.parse.urlencode({"limit": 1000, **filtres})))

    def creer(self, entite, **champs):
        return json.loads(self.demander("POST", f"/e/{entite}", champs))


def hl7(d):
    return d.strftime("%Y%m%d%H%M%S")


class DossierPatient:
    """Le logiciel d'un établissement, vu d'ici : ses patients, ses séjours, les messages qu'il envoie."""

    def __init__(self, serveur, etab, ufs, rang, hasard):
        self.serveur, self.etab, self.ufs, self.hasard = serveur, etab, ufs, hasard
        self.rang = rang
        self.patients, self.envoyes, self.dossiers, self.mouvements = [], 0, 0, 0
        self.lits = Counter()
        nom = etab["nom_usuel"] or etab["raison_sociale"]
        self.cnx = serveur.creer("connexion", etablissement_id=etab["id"], libelle=f"Dossier patient d'essai – {nom}",
                                 application=APPLICATION, site=etab["code"], actif=True)
        for u in ufs:
            serveur.creer("uf_externe", connexion_id=self.cnx["id"], code_externe=u["code"], libelle_externe=u["libelle"], uf_id=u["id"])

    # ---- Identités

    def patient(self, age_min, age_max, jour, **impose):
        h = self.hasard
        sexe = impose.get("sexe") or h.choice("FM")
        ne = jour - timedelta(days=int(h.triangular(age_min, age_max, age_min + (age_max - age_min) * 0.65) * 365.25))
        nom = h.choice(NOMS)
        p = {"ipp": f"{self.rang}{len(self.patients) + 1:07d}", "nom": nom, "utilise": None, "sexe": sexe, "ne": ne,
             "prenom": h.choice(PRENOMS_F if sexe == "F" else PRENOMS_M), "statut": "VALI", "libre_le": None, **impose}
        if sexe == "F" and (jour - ne).days > 30 * 365 and h.random() < 0.45 and "nom" not in impose:
            p["utilise"] = h.choice([n for n in NOMS if n != nom])
        self.patients.append(p)
        return p

    def patient_pour(self, uf, entree):
        """Un patient déjà venu, une fois sur quatre ; sinon un nouveau."""
        if self.hasard.random() < 0.25:
            for p in self.hasard.sample(self.patients, min(8, len(self.patients))):
                if p["libre_le"] and p["libre_le"] < entree:
                    return p
        prof = profil(uf["libelle"])
        p = self.patient(prof[5], prof[6], entree.date())
        if prof[0] == "E" and self.hasard.random() < 0.3:
            p["statut"] = "PROV"
        return p

    # ---- Messages

    def envoyer(self, evenement, le, p, nda="", pv1="", zbe="", mrg=""):
        self.envoyes += 1
        noms = f"{p['nom'].upper()}^{p['prenom']}^^^^^L" + (f"~{p['utilise'].upper()}^{p['prenom']}^^^^^D" if p["utilise"] else "")
        pid = [""] * 33
        pid[0], pid[1], pid[3], pid[5] = "PID", "1", f"{p['ipp']}^^^{APPLICATION}&&^PI", noms
        pid[7], pid[8], pid[18], pid[32] = p["ne"].strftime("%Y%m%d"), p["sexe"], nda, p["statut"]
        s = [f"MSH|^~\\&|{APPLICATION}|{self.etab['code']}|STOCKS||{hl7(le)}||ADT^{evenement}|{self.cnx['code']}-{self.envoyes}|P|2.5^FRA^2.10|||||FRA|UNICODE UTF-8",
             f"EVN||{hl7(le)}", "|".join(pid)] + [x for x in (mrg, pv1, zbe) if x]
        r = self.serveur.demander("POST", "/hl7", ("\r".join(s) + "\r").encode("utf-8"), "application/hl7-v2")
        if "\rMSA|AA|" not in r:
            raise SystemExit("Message refusé :\n" + "\n".join(s) + "\n→ " + r.replace("\r", "\n"))

    def mouvement(self, evenement, le, sejour, uf, lieu="", envoye=None, annule=None):
        """Un mouvement du séjour ; `annule` : l'identifiant et l'évènement d'origine de celui qu'on annule."""
        self.mouvements += annule is None
        ident = annule[0] if annule else f"{self.cnx['code']}-M{self.mouvements}"
        pv1 = f"PV1|1|{sejour['classe']}|{uf['code']}{lieu}" + "|" * 16 + f"V{sejour['nda']}"
        zbe = f"ZBE|{ident}|{hl7(le)}||{'CANCEL' if annule else 'INSERT'}|N|{annule[1] if annule else ''}|{uf['libelle']}^^^^^^^^^{uf['code']}||HMS"
        self.envoyer(evenement, envoye or le, sejour["patient"], sejour["nda"], pv1, zbe)
        return ident

    def nda(self):
        """N° de dossier sous 26100000 : l'historique prend les siens au-dessus."""
        self.dossiers += 1
        return f"260{self.rang}{self.dossiers:04d}"

    def lit(self, uf):
        """Le prochain lit libre de l'unité ; à domicile ou de passage : aucun."""
        prof = profil(uf["libelle"])
        if uf["activite"] == "HAD" or prof[0] in "OR":
            return ""
        self.lits[uf["id"]] += 1
        n = self.lits[uf["id"]] - 1
        if prof[0] == "E":
            return f"^BOX{n % 12 + 1}"
        return f"^{100 * (uf['id'] % 4 + 1) + n // 2 + 1}^{'PF'[n % 2]}"

    def lit_passe(self, uf):
        if uf["activite"] == "HAD" or profil(uf["libelle"])[0] in "OR":
            return ""
        return f"^{100 * (uf['id'] % 4 + 1) + self.hasard.randint(1, 20)}^{self.hasard.choice('PF')}"

    # ---- Séjours

    def sejour(self, nda, passages, entree, sortie, maintenant, patient=None):
        """Admission, transferts, sortie si elle est passée. `passages` : [(date, uf)], le premier à l'entrée."""
        uf = passages[0][1]
        p = patient or self.patient_pour(uf, entree)
        s = {"nda": nda, "patient": p, "classe": profil(uf["libelle"])[0]}
        present = sortie > maintenant
        p["libre_le"] = None if present else sortie
        for i, (le, u) in enumerate(passages):
            dernier = i == len(passages) - 1
            if i:
                s["classe"] = profil(u["libelle"])[0]
            lieu = self.lit(u) if present and dernier else self.lit_passe(u)
            # Passé des urgences à un service, le patient change de statut (A06) ; d'un service à l'autre, d'unité (A02).
            avant = profil(passages[i - 1][1]["libelle"])[0] if i else ""
            evenement = ("A02" if avant == "I" or s["classe"] != "I" else "A06") if i else ("A01" if s["classe"] == "I" else "A04")
            self.mouvement(evenement, le, s, u, lieu)
        if not present:
            self.mouvement("A03", sortie, s, passages[-1][1])
        return s

    def historique(self, sorties, maintenant):
        """Un séjour pour chaque n° noté sur les sorties de l'historique : [(nda, [(date, uf)])]."""
        h, a_faire = self.hasard, []
        for nda, lignes in sorties.items():
            lignes.sort(key=lambda x: x[0])
            (premiere, uf), (derniere, _) = lignes[0], lignes[-1]
            _, mini, maxi, *_ = profil(uf["libelle"])
            if maxi == 0:
                entree = premiere - timedelta(minutes=h.randint(20, 150))
                sortie = derniere + timedelta(minutes=h.randint(30, 240))
            else:
                duree = h.uniform(mini, maxi)
                entree = (premiere - timedelta(days=h.uniform(0, duree * 0.7))).replace(hour=h.randint(8, 9), minute=h.randint(0, 59))
                sortie = max(entree + timedelta(days=duree), derniere + timedelta(hours=2)).replace(hour=h.randint(10, 17), minute=h.randint(0, 59))
                if sortie <= derniere:
                    sortie += timedelta(days=1)
            passages = [(entree, uf)]
            for le, u in lignes[1:]:
                if u["id"] != passages[-1][1]["id"]:
                    passages.append((le - timedelta(minutes=15), u))
            a_faire.append((entree, nda, passages, sortie))
        for entree, nda, passages, sortie in sorted(a_faire, key=lambda x: (x[0], x[1])):
            self.sejour(nda, passages, entree, sortie, maintenant)

    def presents(self, maintenant):
        """Complète les lits de chaque unité jusqu'à son occupation habituelle."""
        h = self.hasard
        urgences = next((u for u in self.ufs if "urgences" in u["libelle"]), None)
        for uf in self.ufs:
            classe, mini, maxi, occupes, *_ = profil(uf["libelle"])
            deja = self.serveur.lister("sejour", uf_id=uf["id"], statut="en_cours")
            for _ in range(occupes - len(deja)):
                if maxi == 0:
                    entree = maintenant - timedelta(minutes=h.randint(10, 300))
                    self.sejour(self.nda(), [(entree, uf)], entree, maintenant + timedelta(hours=3), maintenant)
                    continue
                entree = maintenant - timedelta(days=h.uniform(0.2, maxi * 0.8), minutes=h.randint(0, 59))
                passages = [(entree, uf)]
                # Entré par les urgences, une fois sur trois.
                if urgences and classe == "I" and h.random() < 0.33:
                    passages = [(entree - timedelta(hours=h.uniform(1, 4)), urgences), (entree, uf)]
                self.sejour(self.nda(), passages, passages[0][0], maintenant + timedelta(days=1), maintenant)

    def prevus(self, maintenant):
        """Préadmissions des deux semaines à venir."""
        h = self.hasard
        for uf in self.ufs:
            classe, *_, nombre, age_min, age_max = profil(uf["libelle"])
            for _ in range(nombre):
                le = (maintenant + timedelta(days=h.randint(1, 14))).replace(hour=h.randint(7, 11), minute=h.choice([0, 15, 30, 45]), second=0)
                s = {"nda": self.nda(), "patient": self.patient(age_min, age_max, maintenant.date()), "classe": classe}
                self.mouvement("A05", le, s, uf, envoye=maintenant - timedelta(days=h.randint(1, 20)))

    def cas_particuliers(self, maintenant):
        """Homonymes, séjours annulés, patients fusionnés ; aux Pins, une unité inconnue d'ici."""
        h = self.hasard
        lits = [u for u in self.ufs if profil(u["libelle"])[2] > 0]
        hier = maintenant - timedelta(days=1)

        def entrer(uf, patient, entree=hier):
            return self.sejour(self.nda(), [(entree, uf)], entree, maintenant + timedelta(days=2), maintenant, patient)

        # Homonymes : même nom, même prénom, dates de naissance différentes, présents en même temps.
        nom, sexe = h.choice(NOMS), h.choice("FM")
        prenom = h.choice(PRENOMS_F if sexe == "F" else PRENOMS_M)
        for ne in (date(1948, 3, 12), date(1984, 12, 3)):
            entrer(h.choice(lits), self.patient(40, 80, hier.date(), nom=nom, prenom=prenom, sexe=sexe, ne=ne))

        # Admission annulée (A11), préadmission annulée (A38).
        for evenement, annulation, le in (("A01", "A11", hier), ("A05", "A38", maintenant + timedelta(days=5))):
            uf = h.choice(lits)
            s = {"nda": self.nda(), "patient": self.patient(30, 85, hier.date()), "classe": "I"}
            ident = self.mouvement(evenement, le, s, uf, envoye=hier)
            self.mouvement(annulation, le, s, uf, envoye=hier + timedelta(hours=3), annule=(ident, evenement))

        # Admis sous une identité provisoire, puis reconnu : fusion (A40) avec son dossier d'avant.
        connu = next((p for p in self.patients if p["libre_le"]), None) or self.patient(50, 80, hier.date())
        provisoire = self.patient(50, 80, hier.date(), nom=connu["nom"], prenom=connu["prenom"], sexe=connu["sexe"], ne=connu["ne"], statut="PROV")
        entrer(h.choice(lits), provisoire)
        connu["libre_le"] = provisoire["libre_le"] = None
        self.envoyer("A40", maintenant - timedelta(hours=2), connu, mrg=f"MRG|{provisoire['ipp']}^^^{APPLICATION}&&^PI")

        if self.rang == 1:
            semaine = {"id": 0, "code": "HDSEM", "libelle": "Hospitalisation de semaine", "activite": "MCO"}
            for _ in range(2):
                entrer(semaine, self.patient(30, 85, hier.date()))


def sorties_nominatives():
    """Sorties de l'historique qui portent un n° de séjour : {etablissement: {numero: [(date, uf_id)]}}."""
    r = subprocess.run(["docker", "exec", os.environ.get("STOCKS_CONTENEUR", "stocks-db-1"), "psql", "-U", "stocks", "-d", os.environ.get("STOCKS_DB", "stocks"), "-At", "-F", "\t", "-c",
                        """select u.etablissement_id, btrim(m.sejour), to_char(m.le, 'YYYYMMDDHH24MISS'), u.id from mouvement m join uf u on u.id = m.uf_id
                            where m.type = 'sortie' and btrim(m.sejour) ~ '^26[1-9][0-9]{5}$' order by m.le, m.id"""], capture_output=True)
    if r.returncode:
        raise SystemExit("Lecture de l'historique : " + r.stderr.decode("utf-8", "replace"))
    tout = defaultdict(lambda: defaultdict(list))
    for ligne in r.stdout.decode("utf-8").splitlines():
        etab, numero, le, uf = ligne.split("\t")
        tout[int(etab)][numero].append((datetime.strptime(le, "%Y%m%d%H%M%S"), int(uf)))
    return tout


def charger(racine):
    debut, maintenant = time.time(), datetime.now().replace(microsecond=0)
    serveur, hasard = Serveur(racine), random.Random(7)
    if any(c["application"] == APPLICATION for c in serveur.lister("connexion")):
        raise SystemExit(f"Patients d'essai déjà chargés (connexion « {APPLICATION} »).")
    print("Patients et séjours fictifs…")
    sorties = sorties_nominatives()
    for rang, etab in enumerate(sorted(serveur.lister("etablissement"), key=lambda e: e["code"]), 1):
        ufs = sorted((u for u in serveur.lister("uf", etablissement_id=etab["id"]) if u["actif"] and profil(u["libelle"])), key=lambda u: u["code"])
        if not ufs:
            continue
        d = DossierPatient(serveur, etab, ufs, rang, hasard)
        par_id = {u["id"]: u for u in ufs}
        d.historique({n: [(le, par_id[u]) for le, u in l if u in par_id] for n, l in sorties[etab["id"]].items() if any(u in par_id for _, u in l)}, maintenant)
        d.presents(maintenant)
        d.prevus(maintenant)
        d.cas_particuliers(maintenant)
        print(f"  {etab['nom_usuel'] or etab['raison_sociale']:26} {len(d.patients):5} patients, {d.envoyes:5} messages")
    print(f"  en {time.time() - debut:.0f} s")


if __name__ == "__main__":
    RACINE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8090").rstrip("/")
    connexion.se_connecter(RACINE)
    charger(RACINE)
