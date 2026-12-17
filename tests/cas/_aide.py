"""Aides communes aux cas."""
from api import lire


def lien(entite, fiche, texte=None):
    """Lien vers une fiche, pour la page « Cas d'essai » : adresse lisible par le code quand il existe."""
    code = fiche.get("code")
    return {"texte": texte or " ".join(x for x in (code, fiche.get("designation") or fiche.get("libelle")
                                                   or fiche.get("raison_sociale")) if x),
            "href": f"#{entite}/{code or fiche['id']}"}


def page(href, texte):
    """Lien vers une page outil (#registre, #vue_stock…)."""
    return {"texte": texte, "href": href}


def relire(entite, fiche):
    return lire(entite, fiche["id"])


PEREMPTION = "2029-06-30"


def dans_base(*commande, entree=None):
    """Commande lancée dans le conteneur de la base (`db`) : code de retour, sortie et erreurs."""
    import os
    import pathlib
    import subprocess
    # STOCKS_DB : autre base du conteneur stocks-db-1 (serveur d'essai lancé à côté, sur une base à lui).
    ici = ["docker", "exec", "-i", "stocks-db-1"] if os.environ.get("STOCKS_DB") else ["docker", "compose", "exec", "-T", "db"]
    return subprocess.run([*ici, *commande], cwd=pathlib.Path(__file__).resolve().parents[2], capture_output=True, input=entree or b"")


def psql(requete):
    """Requête passée directement à la base : code de retour, sortie et erreurs de psql."""
    import os
    return dans_base("psql", "-U", "stocks", "-d", os.environ.get("STOCKS_DB", "stocks"), "-At", "-v", "ON_ERROR_STOP=1", "-c", requete)


def sql(requete):
    """Valeur rendue par une requête, pour ce que l'API n'expose pas."""
    r = psql(requete)
    r.check_returncode()
    return r.stdout.decode("utf-8").strip()


def recevoir(S, mag, article, quantite, fournisseur, prix, document, **ligne):
    """Réception d'une ligne dans un magasin (clé de S["mag"]) ; rend le mouvement créé."""
    from api import ok
    return ok("/reception", {"magasin_destination_id": S["mag"][mag]["id"] if isinstance(mag, str) else mag,
                             "fournisseur_id": fournisseur, "document": document,
                             "lignes": [{"article_id": article, "quantite": quantite, "prix_unitaire": prix, **ligne}]})[0]


def nouvel_article(S, code, nom, unite, ref="MED-GRP", famille="medicament:SOLUTES", **plus):
    """Article propre à un cas (sa désignation commence par le code du cas) : son stock n'est touché que par lui."""
    from api import creer
    nature = {"MED": "medicament", "DM-": "dm", "DMI": "dmi", "ECO": "economat"}[ref[:3]]
    return creer("article", referentiel_id=S["ref"][ref]["id"], nature=nature, famille_id=S["fam"][famille]["id"],
                 designation=f"{code} {nom}", unite_stock=unite, **plus)


def sortir(S, mag, uf, article, quantite, lot=None, **ligne):
    """Sortie vers une UF (clés de S) ; rend le mouvement créé."""
    from api import ok
    return ok("/bon", {"type": "sortie", "uf_id": S["uf"][uf]["id"], **{k: ligne.pop(k) for k in ("sejour", "prescripteur", "bon_id", "motif") if k in ligne},
                       "lignes": [{"article_id": article, "quantite": quantite, "magasin_source_id": S["mag"][mag]["id"],
                                   **({"lot": lot} if lot else {}), **ligne}]})[0]


# Lots attendus d'un retour de service ou d'un inventaire, tels que l'écran les propose (web/compter.js, sans le dessin).
ATTENDUS = """
const $ = () => ({ addEventListener() {}, focus() {}, textContent: "" });
const esc = (s) => s, codeHtml = (c) => c;
const attendus = [];
const ajouterLotCompte = (g, x) => { if (x) attendus.push(x); return {}; };
"""


def lots_attendus(type_, article_id, magasin_id, uf_id=None):
    """[(lot, quantité attendue)] proposés par l'écran de comptage (`chargerAttendus`)."""
    from front import scenario
    return [tuple(x) for x in scenario(f"""
      const g = {{ _article: await api("/api/e/article/{article_id}"), _conds: [] }};
      const form = {{ _type: "{type_}", elements: {{ magasin_destination_id: {{ value: "{magasin_id}" }}, uf_id: {{ value: "{uf_id or ''}" }} }} }};
      await chargerAttendus(form, g);
      return attendus.map((x) => [x.lot, Number(x.quantite)]);""",
        [("preparer.js", "alerteConservation"), ("preparer.js", "memeConditionnement"), ("preparer.js", "unitesProposees"), ("compter.js", "chargerAttendus")], prelude=ATTENDUS)]


def lots_proposes(type_, article_id, magasin_id, quantite, etab_id=None):
    """[(lot, quantité)] que l'écran de préparation d'un bon prend d'office (`chargerStockBon` puis `repartirBon`)."""
    from front import scenario
    return [tuple(x) for x in scenario(f"""
      const form = {{ _type: "{type_}", _etab: {etab_id or 'null'}, elements: {{ depuis: {{ value: "{magasin_id}" }} }} }};
      const tr = {{ _p: {{ article: await api("/api/e/article/{article_id}") }}, _q: {quantite} }};
      await chargerStockBon(form, tr);
      return repartirBon(form, tr).prises.map((p) => [p.l.lot, p.q]);""",
        [("preparer.js", "alerteConservation"), ("preparer.js", "chargerIndications"), ("preparer.js", "chargerStockBon"), ("preparer.js", "perime"),
         ("preparer.js", "prisDOffice"), ("preparer.js", "repartirBon")],
        prelude="const quantiteBon = (tr) => tr._q, $ = () => ({});")]
