"""Produits réels de la base d'essai, choisis une fois pour toutes dans les référentiels officiels (BDPM, UCD,
LPP). Aucun code n'est inventé : chacun figure dans l'extrait `tests/referentiels/`, tiré des fichiers publics
par `outils/extrait_referentiels.py`.

Chaque médicament : clé → présentations (CIP 13), la première étant la référence retenue ; les suivantes sont
d'autres boîtes ou d'autres laboratoires qui servent aux cas (équivalents, unité différente, autre UCD).
"""

# Médicaments : clé → (désignation de l'article, unité de stock, CIP 13 de ses présentations, réglages)
MEDICAMENTS = {
    # Simple, des dizaines de génériques équivalents (même composition, même forme).
    "para500": ("Paracétamol 500 mg gélule", "gélule",
                ["3400932922277",   # PARACETAMOL BIOGARAN, plaquette de 16
                 "3400934507786",   # DOLIPRANE, plaquette de 16
                 "3400936275508"],  # PARACETAMOL VIATRIS, plaquette de 16 : dosage écrit « 500,00 mg » dans la BDPM
                dict(dci="Paracétamol", dosage="500 mg", forme="Gélule", voie_administration="Orale", code_atc="N02BE01",
                     famille="ANTALG")),
    # Même DCI, autre forme et autre unité : jamais équivalent à la gélule.
    "para500_sachet": ("Paracétamol 500 mg poudre en sachet", "sachet",
                       ["3400932331536"],  # DOLIPRANE 500 mg sachet-dose, boîte de 12
                       dict(dci="Paracétamol", dosage="500 mg", forme="Poudre pour solution buvable", voie_administration="Orale",
                            code_atc="N02BE01", famille="ANTALG")),
    "para_perf": ("Paracétamol 1 g/100 mL perfusion", "flacon",
                  ["3400958308123",   # PARACETAMOL B. BRAUN, 10 flacons de 100 mL
                   "3400958007804"],  # PARACETAMOL KABI, 10 flacons de 100 mL
                  dict(dci="Paracétamol", dosage="10 mg/mL", forme="Solution pour perfusion", voie_administration="IV",
                       code_atc="N02BE01", famille="ANTALG", liste="liste_I",
                       prescription_restreinte="reserve_hospitaliere")),
    # Deux boîtes du même produit (30 et 90 comprimés).
    "furo40": ("Furosémide 40 mg comprimé", "comprimé",
               ["3400936476769",   # FUROSEMIDE ARROW, boîte de 30
                "3400937394383"],  # FUROSEMIDE ARROW, boîte de 90
               dict(dci="Furosémide", dosage="40 mg", forme="Comprimé sécable", voie_administration="Orale", code_atc="C03CA01",
                    famille="CARDIO", liste="liste_II")),
    # Seringues : boîtes de 2, 6, 10 ; un générique du même groupe.
    "enox4000": ("Énoxaparine 4 000 UI/0,4 mL seringue", "seringue",
                 ["3400936468665",   # LOVENOX, 2 seringues
                  "3400936468726",   # LOVENOX, 6 seringues
                  "3400930154069",   # LOVENOX, 10 seringues
                  "3400930199718"],  # ENOXAPARINE ARROW, 2 seringues
                 dict(dci="Énoxaparine", dosage="4 000 UI/0,4 mL", forme="Solution injectable en seringue", voie_administration="SC",
                      code_atc="B01AB05", famille="HEMATO", liste="liste_I", a_risque=True)),
    # Électrolyte concentré : à risque dans certains services seulement.
    "kcl": ("Chlorure de potassium 10 % ampoule de 10 mL", "ampoule",
            ["3400956654192"],  # CHLORURE DE POTASSIUM PROAMP 0,10 g/mL, 50 ampoules
            dict(dci="Chlorure de potassium", dosage="0,10 g/mL", forme="Solution à diluer pour perfusion",
                 voie_administration="IV", famille="SOLUTES", liste="liste_I")),
    # Stupéfiants et assimilés.
    "morphine": ("Morphine 1 mg/mL ampoule", "ampoule",
                 ["3400936901988",   # MORPHINE (CHLORHYDRATE) RENAUDIN, 10 ampoules
                  "3400935620699"],  # MORPHINE (SULFATE) LAVOISIER, 10 ampoules : autre sel
                 dict(dci="Morphine", dosage="1 mg/mL", forme="Solution injectable", voie_administration="IV",
                      code_atc="N02AA01", famille="ANTALG", liste="stupefiant", a_risque=True)),
    "oxycodone": ("Oxycodone 10 mg comprimé LP", "comprimé",
                  ["3400935420909"],  # OXYCONTIN LP 10 mg, boîte de 28
                  dict(dci="Oxycodone", dosage="10 mg", forme="Comprimé à libération prolongée", voie_administration="Orale",
                       code_atc="N02AA05", famille="ANTALG", liste="stupefiant", a_risque=True)),
    "midazolam": ("Midazolam 5 mg/5 mL ampoule", "ampoule",
                  ["3400930206454"],  # MIDAZOLAM VIATRIS 1 mg/mL, 10 ampoules de 5 mL
                  dict(dci="Midazolam", dosage="1 mg/mL", forme="Solution injectable", voie_administration="IV",
                       code_atc="N05CD08", famille="ANESTH", liste="assimile_stupefiant", a_risque=True)),
    # Frigo.
    "rocuronium": ("Rocuronium 50 mg/5 mL flacon", "flacon",
                   ["3400955076551"],  # ROCURONIUM KABI, 10 flacons
                   dict(dci="Rocuronium", dosage="10 mg/mL", forme="Solution injectable", voie_administration="IV",
                        famille="ANESTH", liste="liste_I", conservation="refrigere",
                        prescription_restreinte="reserve_hospitaliere")),
    "insuline": ("Insuline humaine rapide 100 UI/mL flacon", "flacon",
                 ["3400936120112"],  # ACTRAPID, flacon de 10 mL
                 dict(dci="Insuline humaine", dosage="100 UI/mL", forme="Solution injectable", voie_administration="SC",
                      code_atc="A10AB01", famille="ENDOC", liste="liste_II", conservation="refrigere", a_risque=True)),
    # En sus : une seule UCD par article (deux biosimilaires = deux articles) ; le princeps n'est pas en sus.
    "bevacizumab_mvasi": ("Bévacizumab 100 mg/4 mL (MVASI)", "flacon",
                          ["3400955066194"],  # MVASI 25 mg/mL, flacon de 4 mL, UCD en sus
                          dict(dci="Bévacizumab", dosage="25 mg/mL", forme="Solution à diluer pour perfusion", voie_administration="IV",
                               famille="ONCO", liste="liste_I", conservation="refrigere", cytotoxique=False,
                               prescription_restreinte="reserve_hospitaliere")),
    "bevacizumab_zirabev": ("Bévacizumab 100 mg/4 mL (ZIRABEV)", "flacon",
                            ["3400955062387",   # ZIRABEV 25 mg/mL, flacon de 4 mL, UCD en sus
                             "3400956620074"],  # AVASTIN 25 mg/mL, flacon de 4 mL : autre UCD, pas en sus
                            dict(dci="Bévacizumab", dosage="25 mg/mL", forme="Solution à diluer pour perfusion", voie_administration="IV",
                                 famille="ONCO", liste="liste_I", conservation="refrigere",
                                 prescription_restreinte="reserve_hospitaliere")),
}

# DMI : clé → (code LPP en sus, fabricant tel qu'écrit dans la LPP, famille)
DMI = {
    "tige_protheos": ("8136319", "PROTHEOS", "HANCHE"),
    "tige_lepine": ("8154270", "GROUPE LEPINE", "HANCHE"),
    "tete_stryker": ("8133835", "STRYKER", "HANCHE"),
    "stimulateur_biotronik": ("8410105", "BIOTRONIK", "CARDIO"),
    "sonde_biotronik": ("8410134", "BIOTRONIK", "CARDIO"),
}

# DM : clé → (désignation, unité, code LPP générique ou None, famille, réglages)
DM = {
    "pansement": ("Pansement hydrocellulaire 10 x 10 cm", "pansement", "1306400", "PANS",
                  dict(sterile=True, classe_dm="IIb", lot_entree="obligatoire", peremption_entree="obligatoire")),
    "compresse": ("Compresse stérile non tissée 10 x 10 cm", "compresse", None, "PANS",
                  dict(sterile=True, classe_dm="IIa", lot_entree="obligatoire", peremption_entree="obligatoire")),
    "seringue10": ("Seringue 10 mL Luer lock", "seringue", None, "INJ", dict(sterile=True, classe_dm="IIa")),
    "gants": ("Gants d'examen nitrile taille M", "boîte", None, "PROT", dict(classe_dm="I")),
}

# Économat : clé → (désignation, unité, famille)
ECONOMAT = {
    "papier": ("Papier toilette, rouleau", "rouleau", "HYG"),
    "savon": ("Savon doux liquide, flacon 500 mL", "flacon", "HYG"),
    "detergent": ("Détergent désinfectant sols, bidon 5 L", "bidon", "ENTR"),
    "sacs": ("Sacs poubelle 50 L, rouleau de 25", "rouleau", "ENTR"),
    "ramette": ("Papier A4, ramette de 500 feuilles", "ramette", "BUR"),
}


def tous_les_cip():
    return [c for _, _, cips, _ in MEDICAMENTS.values() for c in cips]


def tous_les_lpp():
    return [c for c, _, _ in DMI.values()] + [d[2] for d in DM.values() if d[2]]
