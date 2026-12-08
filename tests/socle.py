"""Socle de la base d'essai : un groupe qui réunit les deux organisations possibles, sur lequel les cas s'appuient.

  PUI des Pins (propre, stupéfiants en contrôle strict)
    └ Clinique des Pins (MCO, avec pôles) ............ SAS Clinique des Pins
  PUI centrale du Littoral (multi-sites, contrôle souple)
    ├ Clinique du Nord (MCO, siège de la PUI) ........ SAS Cliniques du Littoral
    └ Clinique du Sud (MCO, dépôts approvisionnés par le Nord)
  PUI des Oliviers (propre) └ SMR des Oliviers ...... SAS Les Oliviers
  PUI de la Garrigue (propre) └ HAD de la Garrigue ... Association HAD de la Garrigue

Référentiels : médicaments communs aux cinq ; DM communs aux trois MCO, DM propres au SMR et à la HAD ; DMI propres
aux Pins, DMI communs au Nord et au Sud ; économat commun sauf au SMR, qui a le sien. Familles communes au groupe.

Produits réels (tests/produits.py), fournisseurs réels (titulaires et fabricants) ; grossiste, hygiène et centrale
« Test ». Prix fixes (pas de hasard) : les mêmes à chaque chargement. Aucun mouvement : les cas font le reste.

Tout ce qui est créé est rangé dans un dictionnaire `S` (clés lisibles → fiches), que les cas reçoivent.
"""
from api import creer, lire, lister, modifier, ok
import produits

PUIS = {
    "PIN": dict(libelle="PUI Clinique des Pins", cadre="propre", controle_stupefiants="strict"),
    "LIT": dict(libelle="PUI centrale du Littoral", cadre="multi_sites", controle_stupefiants="souple"),
    "OLI": dict(libelle="PUI SMR des Oliviers", cadre="propre", controle_stupefiants="strict"),
    "GAR": dict(libelle="PUI HAD de la Garrigue", cadre="propre", controle_stupefiants="strict"),
}

ENTITES = {
    "PIN": "SAS Clinique des Pins",
    "LIT": "SAS Cliniques du Littoral",
    "OLI": "SAS Les Oliviers",
    "GAR": "Association HAD de la Garrigue",
}

# court → (nom, ville, type, entité juridique, PUI, siège de sa PUI)
ETABS = {
    "PIN": ("Clinique des Pins", "Ville-Test-Nord", "MCO", "PIN", "PIN", True),
    "NOR": ("Clinique du Nord", "Ville-Test-Littoral", "MCO", "LIT", "LIT", True),
    "SUD": ("Clinique du Sud", "Ville-Test-Plage", "MCO", "LIT", "LIT", False),
    "OLI": ("SMR des Oliviers", "Ville-Test-Est", "SMR", "OLI", "OLI", True),
    "GAR": ("HAD de la Garrigue", "Ville-Test-Ouest", "HAD", "GAR", "GAR", True),
}

# Référentiel → (libellé, PUI gestionnaire, établissements, nature, contenu)
REFERENTIELS = {
    "MED-GRP": ("Médicaments du groupe", "PIN", ["PIN", "NOR", "SUD", "OLI", "GAR"], "medicament", list(produits.MEDICAMENTS)),
    "DM-MCO": ("DM des MCO", "LIT", ["PIN", "NOR", "SUD"], "dm", list(produits.DM)),
    "DM-SSR": ("DM du SMR et de la HAD", "OLI", ["OLI", "GAR"], "dm", ["pansement", "gants"]),
    "DMI-PIN": ("DMI Clinique des Pins", "PIN", ["PIN"], "dmi", ["tete_stryker", "stimulateur_biotronik", "sonde_biotronik"]),
    "DMI-LIT": ("DMI du Littoral", "LIT", ["NOR", "SUD"], "dmi", ["tige_protheos", "tige_lepine", "tete_stryker"]),
    "ECO-GRP": ("Économat du groupe", None, ["PIN", "NOR", "SUD", "GAR"], "economat", list(produits.ECONOMAT)),
    "ECO-OLI": ("Économat SMR des Oliviers", None, ["OLI"], "economat", ["papier", "savon", "detergent"]),
}

FAMILLES = {
    "medicament": {"ANTALG": "Antalgiques", "CARDIO": "Cardiologie", "HEMATO": "Anticoagulants", "SOLUTES": "Solutés et électrolytes",
                   "ANESTH": "Anesthésie", "ENDOC": "Endocrinologie", "ONCO": "Anticancéreux"},
    "dm": {"PANS": "Pansements", "INJ": "Injection", "PROT": "Protection"},
    "dmi": {"HANCHE": "Prothèses de hanche", "CARDIO": "Rythmologie"},
    "economat": {"HYG": "Hygiène", "ENTR": "Entretien", "BUR": "Bureautique"},
}
COMPTES = {"medicament": "602110", "dm": "602120", "dmi": "602130", "economat": "606300"}

# Services : (clé, libellé, type, pôle, UF (clé, libellé, activité))
SERVICES = {
    "MCO": [("ORTHO", "Chirurgie orthopédique", "soins", "CHIR", ("ORTHO", "Hospitalisation orthopédie", "MCO")),
            ("MED", "Médecine polyvalente", "soins", "MED", ("MED", "Hospitalisation médecine", "MCO")),
            ("BLOC", "Bloc opératoire", "medico_technique", "CHIR", ("BLOC", "Salles d'opération", "MCO")),
            ("PHARMA", "Pharmacie", "logistique", None, ("PHARMA", "Pharmacie à usage intérieur", "autre")),
            ("LOG", "Hôtellerie et logistique", "logistique", None, ("LOG", "Économat et magasin", "autre"))],
    "SMR": [("SMR", "SMR polyvalent", "soins", None, ("SMR", "Hospitalisation complète SMR", "SMR")),
            ("PHARMA", "Pharmacie", "logistique", None, ("PHARMA", "Pharmacie à usage intérieur", "autre")),
            ("LOG", "Hôtellerie et logistique", "logistique", None, ("LOG", "Économat et magasin", "autre"))],
    "HAD": [("NORD", "Antenne Nord", "soins", None, ("NORD", "HAD secteur Nord", "HAD")),
            ("SUD", "Antenne Sud", "soins", None, ("SUD", "HAD secteur Sud", "HAD")),
            ("PHARMA", "Pharmacie", "logistique", None, ("PHARMA", "Pharmacie à usage intérieur", "autre")),
            ("LOG", "Hôtellerie et logistique", "logistique", None, ("LOG", "Économat et magasin", "autre"))],
}
POLES = {"PIN": {"CHIR": "Pôle chirurgie", "MED": "Pôle médecine"}}  # les autres n'en ont pas

# Prix d'achat HT par unité de stock (fixes), et taux de TVA par nature.
PRIX = {"para500": 0.021, "para500_sachet": 0.09, "para_perf": 1.05, "furo40": 0.03, "enox4000": 2.4, "kcl": 0.32,
        "morphine": 0.62, "oxycodone": 0.41, "midazolam": 0.58, "rocuronium": 2.9, "insuline": 6.8,
        "bevacizumab_mvasi": 178.5, "bevacizumab_zirabev": 172.0,
        "pansement": 1.9, "compresse": 0.04, "seringue10": 0.11, "gants": 4.2,
        "papier": 0.28, "savon": 2.15, "detergent": 11.4, "sacs": 1.6, "ramette": 3.9}
TVA = {"medicament": 2.1, "dm": 20, "dmi": 5.5, "economat": 20}
# Conditionnements d'achat tapés en toutes lettres (DM, économat).
ACHAT = {"pansement": "boîte de 10", "compresse": "carton de 5 boîtes de 100", "seringue10": "boîte de 100",
         "gants": "carton de 10", "papier": "colis de 48", "savon": "carton de 12", "detergent": "carton de 4",
         "sacs": "carton de 20", "ramette": "carton de 5"}


def charger():
    S = {"pui": {}, "ej": {}, "etab": {}, "ref": {}, "fam": {}, "srv": {}, "uf": {}, "mag": {}, "emp": {},
         "four": {}, "art": {}, "prod": {}, "prix": {}}

    # ---------------------------------------------------------------- Fournisseurs
    titulaires = set()
    for cle, (_, _, cips, _) in produits.MEDICAMENTS.items():
        for cip in cips:
            r = [x for x in ok(f"/officiel/recherche?type=cip&q={cip}&limite=5") if x["cip13"] == cip]
            assert r, f"CIP {cip} absent des référentiels importés"
            titulaires.add(r[0]["titulaire"].strip())
    for _, fab, _ in produits.DMI.values():
        titulaires.add(fab)
    for nom in sorted(titulaires):
        S["four"][nom] = creer("fournisseur", raison_sociale=nom, type="laboratoire" if nom not in
                               {f for _, f, _ in produits.DMI.values()} else "fournisseur", delai_livraison=3)
    S["four"]["grossiste"] = creer("fournisseur", raison_sociale="Grossiste-répartiteur Test", type="grossiste", delai_livraison=1,
                                   minimum_commande=150, franco_port=300)
    S["four"]["dm"] = creer("fournisseur", raison_sociale="Fournisseur DM Test", type="fournisseur", delai_livraison=5)
    S["four"]["hygiene"] = creer("fournisseur", raison_sociale="Fournisseur hygiène Test", type="fournisseur", delai_livraison=7,
                                 minimum_commande=200)
    S["four"]["centrale"] = creer("fournisseur", raison_sociale="Centrale d'achat Test", type="centrale")

    # ---------------------------------------------------------------- Organisation
    for k, p in PUIS.items():
        S["pui"][k] = creer("pui", pharmacien_gerant=f"Pharmacien gérant {k.title()}", **p)
    for k, nom in ENTITES.items():
        S["ej"][k] = creer("entite_juridique", raison_sociale=nom, code_societe_compta=f"S{len(S['ej']) + 1:02d}")
    for k, (nom, ville, typ, ej, pui, siege) in ETABS.items():
        e = S["etab"][k] = creer("etablissement", entite_juridique_id=S["ej"][ej]["id"], raison_sociale=nom, nom_usuel=nom,
                                 commune=ville, pui_id=S["pui"][pui]["id"], secteur_financement="ex_oqn")
        e["_type"] = typ
        if siege:
            modifier("pui", S["pui"][pui]["id"], etablissement_siege_id=e["id"])
        for entite, suffixe, longueur in [("service", "SRV", 2), ("uf", "UF", 3), ("magasin", "MAG", 2), ("pole", "POL", 1)]:
            creer("compteur", entite=entite, prefixe=f"{k}-{suffixe}", longueur=longueur, prochain=1, etablissement_id=e["id"])

    # ---------------------------------------------------------------- Familles, référentiels
    for nature, fams in FAMILLES.items():
        for k, lib in fams.items():
            S["fam"][f"{nature}:{k}"] = creer("famille", libelle=lib, nature=nature, compte_comptable=COMPTES[nature])
    for code, (lib, gest, etabs, nature, _) in REFERENTIELS.items():
        S["ref"][code] = creer("referentiel", abrege=code, libelle=lib, pui_gestionnaire_id=S["pui"][gest]["id"] if gest else None)
        for e in etabs:
            creer("etablissement_referentiel", etablissement_id=S["etab"][e]["id"], nature=nature, referentiel_id=S["ref"][code]["id"])

    # ---------------------------------------------------------------- Structure de chaque établissement
    for k, e in S["etab"].items():
        poles = {p: creer("pole", etablissement_id=e["id"], libelle=lib) for p, lib in POLES.get(k, {}).items()}
        for sk, lib, typ, pole, (uk, ulib, act) in SERVICES[e["_type"]]:
            srv = S["srv"][f"{k}:{sk}"] = creer("service", etablissement_id=e["id"], libelle=lib, type=typ,
                                                pole_id=poles[pole]["id"] if pole in poles else None)
            S["uf"][f"{k}:{uk}"] = creer("uf", etablissement_id=e["id"], service_id=srv["id"], libelle=ulib, activite=act,
                                         centre_cout=f"{k}-{uk}")

        def magasin(mk, lib, role, emplacements=(), uf=None, source=None, speciaux=(), **plus):
            m = S["mag"][f"{k}:{mk}"] = creer("magasin", etablissement_id=e["id"], libelle=lib, role=role,
                                              uf_id=S["uf"][f"{k}:{uf}"]["id"] if uf else None,
                                              magasin_source_id=S["mag"][source]["id"] if source else None, **plus)
            for i, empl in enumerate(emplacements):
                S["emp"][f"{k}:{mk}:{i + 1}"] = creer("emplacement", magasin_id=m["id"], libelle=empl)
            # Emplacements spéciaux : clés « PIN:FRIGO », « PIN:COFFRE », « PIN:DMI ».
            for cle, libelle, type_ in speciaux:
                S["emp"][f"{k}:{cle}"] = creer("emplacement", magasin_id=m["id"], libelle=libelle, type=type_)
            return m

        siege = ETABS[k][5]
        dmi = [("DMI", "Réserve des DMI", "dmi")] if e["_type"] == "MCO" or not siege else []
        if siege:
            magasin("RES", "Pharmacie", "reserve", ["Allée A, étagère 1", "Allée A, étagère 2", "Allée B, étagère 1"],
                    speciaux=[("FRIGO", "Frigo", "frigo"), ("COFFRE", "Coffre", "coffre"), *dmi])
        else:  # site d'une PUI centrale : dépôt approvisionné par le siège
            magasin("RES", "Dépôt PUI", "depot", ["Étagère 1"], source="NOR:RES",
                    speciaux=[("FRIGO", "Frigo", "frigo"), ("COFFRE", "Coffre", "coffre"), *dmi])
        magasin("ECO", "Magasin de l'économat", "economat", ["Travée 1", "Travée 2"])
        if e["_type"] == "MCO":
            magasin("ARM-ORTHO", "Armoire chirurgie orthopédique", "armoire", uf="ORTHO", source=f"{k}:RES")
            magasin("ARM-MED", "Armoire médecine polyvalente", "armoire", uf="MED", source=f"{k}:RES")
            magasin("ARSENAL", "Arsenal du bloc opératoire", "arsenal", ["Rayon 1", "Rayon 2"], uf="BLOC", source=f"{k}:RES")
        elif e["_type"] == "SMR":
            magasin("ARM-SMR", "Armoire SMR polyvalent", "armoire", uf="SMR", source=f"{k}:RES")
        else:
            magasin("DEP-NORD", "Dépôt antenne Nord", "depot_antenne", uf="NORD", source=f"{k}:RES")
            magasin("DEP-SUD", "Dépôt antenne Sud", "depot_antenne", uf="SUD", source=f"{k}:RES")

    # ---------------------------------------------------------------- Articles, produits, prix
    for code, (_, _, _, nature, cles) in REFERENTIELS.items():
        for cle in cles:
            article(S, code, nature, cle)

    # Articles-sites : référencement en masse de chaque établissement.
    for k, e in S["etab"].items():
        for nature in ("medicament", "dm", "dmi", "economat"):
            ok(f"/etablissement/{e['id']}/referencer", {"nature": nature})

    # Électrolyte concentré à risque en médecine et au SMR seulement.
    kcl = S["art"]["MED-GRP:kcl"]
    for srv in ("PIN:MED", "NOR:MED", "SUD:MED", "OLI:SMR"):
        creer("risque_service", article_id=kcl["id"], service_id=S["srv"][srv]["id"], motif="Électrolyte concentré")

    # Seuils de stock dans les magasins des sièges (préparation des commandes).
    for etab in ("PIN", "NOR", "OLI", "GAR"):
        for mag, cles in SEUILS.items():
            if f"{etab}:{mag}" not in S["mag"] and f"{etab}:{mag}" not in S["emp"]:
                continue
            for cle, (mini, point, maxi) in cles.items():
                ref = "ECO-OLI" if etab == "OLI" and mag == "ECO" else ("ECO-GRP" if mag == "ECO" else "MED-GRP")
                # Frigo et coffre : seuils de la pharmacie, avec l'emplacement spécial comme emplacement habituel.
                empl = S["emp"].get(f"{etab}:{mag}") if mag in ("FRIGO", "COFFRE") else None
                if f"{ref}:{cle}" in S["art"]:
                    creer("article_magasin", magasin_id=S["mag"][f"{etab}:{'RES' if empl else mag}"]["id"], article_id=S["art"][f"{ref}:{cle}"]["id"],
                          stock_mini=mini, point_commande=point, stock_maxi=maxi, emplacement_principal_id=empl["id"] if empl else None)
    return S


# Seuils (mini, point de commande, maxi) en unités de stock, par magasin des sièges.
SEUILS = {
    "RES": {"para500": (160, 320, 960), "furo40": (60, 90, 300), "enox4000": (20, 40, 120), "kcl": (50, 100, 300),
            "para_perf": (20, 40, 100)},
    "FRIGO": {"rocuronium": (10, 20, 40), "insuline": (2, 4, 10)},
    "COFFRE": {"morphine": (10, 20, 50), "oxycodone": (28, 28, 84), "midazolam": (10, 20, 40)},
    "ECO": {"papier": (48, 96, 288), "savon": (12, 24, 48), "detergent": (4, 8, 16)},
}


def article(S, ref_code, nature, cle):
    ref = S["ref"][ref_code]
    cle_art = f"{ref_code}:{cle}"
    if nature == "medicament":
        designation, unite, cips, reglages = produits.MEDICAMENTS[cle]
        r = dict(reglages)
        fam = S["fam"]["medicament:" + r.pop("famille")]
        stup = r.get("liste") in ("stupefiant", "assimile_stupefiant")
        a = creer("article", referentiel_id=ref["id"], nature="medicament", famille_id=fam["id"], designation=designation,
                  unite_stock=unite, lot_entree="obligatoire", peremption_entree="obligatoire",
                  lot_sortie="obligatoire" if stup else "facultatif", **r)
        # Première présentation : la référence retenue. Les autres boîtes du même CIS s'ajoutent à cette référence
        # (niveau déduit de la BDPM) ; une présentation d'une autre spécialité est un autre produit. Les produits que
        # la BDPM ne dit pas équivalents sont laissés aux cas qui les essaient (confirmation demandée).
        refs = []
        for i, cip in enumerate(cips):
            if (cle in ("morphine", "bevacizumab_zirabev", "furo40", "enox4000") and i > 0) or (cle == "para500" and i > 1):
                continue  # autre sel, autre UCD, autres boîtes, dosage mal écrit : réservés aux cas
            # Paracétamol perfusion : la BDPM écrit « 1000 mg/100 ml » et « 10 mg/1 ml », que la base ne rapproche pas
            # encore (anomalie suivie par ART90) ; le pharmacien confirme qu'ils sont interchangeables.
            refs.append(creer("reference", article_id=a["id"], cip13=cip, _confirme=True if cle == "para_perf" and i else None))
        S["prod"][cle_art] = refs
        four = [S["four"][x["laboratoire"].strip()] for x in refs]
        for i, (prod, f) in enumerate(zip(refs, four)):
            boite = boite_bdpm(prod["id"])
            contenance = float(lire("conditionnement", boite)["quantite"]) if boite else 1
            prix = round(PRIX[cle] * contenance * (1 if i == 0 else 0.92), 4)
            S["prix"][f"{cle_art}:{i}"] = creer("article_fournisseur", reference_id=prod["id"], conditionnement_id=boite,
                                                fournisseur_id=f["id"], rang=1 if i == 0 else 2 + i, prix_unitaire_ht=prix,
                                                taux_tva=TVA[nature])
            if i == 0 and not cle.startswith("bevacizumab"):
                S["prix"][f"{cle_art}:grossiste"] = creer("article_fournisseur", reference_id=prod["id"], conditionnement_id=boite,
                                                          fournisseur_id=S["four"]["grossiste"]["id"], rang=2,
                                                          prix_unitaire_ht=round(prix * 1.04, 4), taux_tva=TVA[nature])
    elif nature == "dmi":
        lpp, fab, fam = produits.DMI[cle]
        libelle = [x for x in ok(f"/officiel/recherche?type=lpp&q={lpp}&limite=5") if x["code"] == lpp][0]
        a = creer("article", referentiel_id=ref["id"], nature="dmi", famille_id=S["fam"]["dmi:" + fam]["id"],
                  designation=libelle["libelle"], sterile=True, usage_unique=True, classe_dm="III", unite_stock="unité",
                  lot_entree="obligatoire", lot_sortie="obligatoire", serie_entree="obligatoire", serie_sortie="obligatoire",
                  peremption_entree="obligatoire")
        S["prod"][cle_art] = [creer("reference", article_id=a["id"], lpp=lpp, laboratoire=fab)]
        S["prix"][f"{cle_art}:0"] = creer("article_fournisseur", article_id=a["id"], fournisseur_id=S["four"][fab]["id"], rang=1,
                                          prix_unitaire_ht=round(float(libelle["tarif"]) * 0.93, 2), taux_tva=TVA["dmi"])
    else:
        if nature == "dm":
            designation, unite, lpp, fam, reglages = produits.DM[cle]
            four = S["four"]["dm"]
        else:
            designation, unite, fam = produits.ECONOMAT[cle]
            lpp, reglages, four = None, {}, S["four"]["hygiene"]
        a = creer("article", referentiel_id=ref["id"], nature=nature, famille_id=S["fam"][f"{nature}:{fam}"]["id"],
                  designation=designation, unite_stock=unite, **({"usage_unique": True} if nature == "dm" else {}), **reglages)
        if lpp:
            creer("reference", article_id=a["id"], lpp=lpp)
        S["prod"][cle_art] = lister("reference", article_id=a["id"])
        k = ok("/conditionnement", {"texte": ACHAT[cle], "article_id": a["id"]})
        S["prix"][f"{cle_art}:0"] = creer("article_fournisseur", article_id=a["id"], fournisseur_id=four["id"], rang=1,
                                          conditionnement_id=k["id"], prix_unitaire_ht=round(PRIX[cle] * float(k["quantite"]), 4),
                                          taux_tva=TVA[nature])
    S["art"][cle_art] = ok(f"/e/article/{a['id']}")
    return S["art"][cle_art]


def boite_bdpm(reference_id):
    """Boîte d'un produit déduite de la BDPM (celle de son CIP), ou None si elle ne se compte pas dans l'unité de stock."""
    l = lister("code_barre", reference_id=reference_id, origine="bdpm", limit=1)
    return l[0]["conditionnement_id"] if l else None
