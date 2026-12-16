"""Une sauvegarde (pg_dump) se restaure entière, sans erreur : restaurée dans une base à côté, chaque table y est la même.
pg_restore travaille sans schéma par défaut : une fonction lue par une colonne calculée, un index ou une contrainte doit
donc nommer `public.` les fonctions qu'elle appelle (`cles_di`, migration 013)."""
import os

from cas._aide import dans_base, psql, sql

CODE = "SQL04"
TITRE = "Sauvegarde restaurée sans erreur, chaque table à l'identique (dont EUDAMED)"
THEME = "Règles de la base"
A_VOIR = ["README, « Sauvegarder et restaurer la base » : la procédure à suivre"]
COPIE = "stocks_sauvegarde_essai"

# Nombre de lignes et empreinte du contenu de chaque table, et nombre d'objets de la base.
EMPREINTE = """set timezone = 'Europe/Paris';
select string_agg(format('select %L, count(*), coalesce(sum(hashtextextended(t::text, 0)), 0) from %I t', tablename, tablename), ' union all ' order by tablename)
    || ' union all select ''(fonctions)'', count(*), 0 from pg_proc where pronamespace = ''public''::regnamespace'
    || ' union all select ''(triggers)'', count(*), 0 from pg_trigger where not tgisinternal'
    || ' union all select ''(index)'', count(*), 0 from pg_indexes where schemaname = ''public'''
    || ' union all select ''(contraintes)'', count(*), 0 from pg_constraint where connamespace = ''public''::regnamespace'
  from pg_tables where schemaname = 'public' \\gexec
"""


def empreinte(base):
    r = dans_base("psql", "-U", "stocks", "-d", base, "-qAt", "-v", "ON_ERROR_STOP=1", entree=EMPREINTE.encode())
    assert r.returncode == 0, r.stderr.decode()
    return dict(ligne.split("|", 1) for ligne in r.stdout.decode().split())


def construire(S):
    return {}


def verifier(S, R):
    base = os.environ.get("STOCKS_DB", "stocks")
    assert int(sql("select count(*) from ref_eudamed where cles <> '{}'")) > 0, "sans dispositif EUDAMED, l'essai ne prouve rien"
    menage = f"dropdb -U stocks --if-exists --force {COPIE}; rm -f /tmp/{COPIE}"
    try:
        avant = empreinte(base)
        r = dans_base("sh", "-c", f"{menage}; pg_dump -U stocks -Fc -f /tmp/{COPIE} {base} && createdb -U stocks {COPIE}"
                                  f" && pg_restore -U stocks -d {COPIE} --exit-on-error /tmp/{COPIE}")
        assert r.returncode == 0, r.stderr.decode()[:2000]
        apres = empreinte(COPIE)
        assert len(avant) > 50 and "ref_eudamed" in avant
        assert apres == avant, {t: (avant.get(t), apres.get(t)) for t in avant.keys() | apres.keys() if avant.get(t) != apres.get(t)}
    finally:
        dans_base("sh", "-c", menage)
    assert psql(f"select 1 from pg_database where datname = '{COPIE}'").stdout.strip() == b""
