"""Le périmètre tient dans la base : ce qui garantit qu'une table, une vue ou une règle ajoutée plus tard n'y échappe pas."""
from api import ok
from cas._aide import page, sql
from cas._comptes import Poste, compte, livre

CODE = "PER04"
TITRE = "Limité à toutes les entités juridiques, on voit exactement ce que voit « partout » ; aucune table, vue ni règle nouvelle n'échappe au périmètre"
THEME = "Périmètre"
A_VOIR = ["Comptes et profils : « per04 » a tous les droits, donnés entité juridique par entité juridique"]

# Tables qui nomment un lieu et se lisent en entier, parce qu'elles ne disent rien de son activité.
COMMUNES = {"compteur", "connexion", "uf_externe"}


def construire(S):
    compte("per04", "Toutes Entités", "PER04", *(livre("Tous les droits", "entite_juridique", e) for e in S["ej"].values()))
    compte("per04-rien", "Aucun Lieu", "PER04", livre("Direction", "magasin", S["mag"]["GAR:DEP-SUD"]))
    return {"_liens": [page("#comptes", "Comptes et profils")]}


def verifier(S, R):
    p = Poste().connecter("per04")
    assert set(p("/moi")[1]["droits"]) >= {"StockLire", "Delivrer", "PatientsLire"}
    for e in ok("/schema")["entites"]:
        if e["nom"] in ("connexion", "uf_externe"):
            continue  # échanges avec les autres logiciels : partout, ou rien
        statut, r = p(f"/e/{e['nom']}")
        tout = ok(f"/e/{e['nom']}")
        if e["nom"] == "patient":  # annoncé sans séjour : à aucun lieu, donc à personne qui est limité
            venus = set(sql("select string_agg(p.id::text, ' ') from patient p where exists (select 1 from sejour s where s.patient_id in (p.id, p.fusionne_dans_id))").split())
            assert len(venus) < len(tout)
            tout = [x for x in tout if str(x["id"]) in venus]
        assert statut == 200 and [x["id"] for x in r] == [x["id"] for x in tout], (e["nom"], statut, len(r), len(tout))
    for chemin in ("/vue_stock", "/evolution/valeur?jours=400", "/cessions?du=2026-01-01&au=2030-01-01"):
        statut, r = p(chemin)
        assert statut == 200 and r == ok(chemin), chemin

    assert sql("select string_agg(oid::regprocedure::text, ', ') from pg_proc where pronamespace = 'public'::regnamespace "
               "and prorettype = 'trigger'::regtype and not prosecdef") == "", "une règle voit toute la base : security definer (025_perimetre.sql)"
    vues = set(sql("select c.relname from pg_class c where relkind = 'v' and relnamespace = 'public'::regnamespace "
                   "and not coalesce('security_invoker=true' = any(reloptions), false)").split())
    assert vues == {"entree_recue", "pump_historique"}, "une vue se lit avec les droits de qui la lit : security_invoker (025_perimetre.sql)"
    sans = set(sql("select distinct c.relname from pg_class c join pg_attribute a on a.attrelid = c.oid where relkind = 'r' and not relrowsecurity "
                   "and relnamespace = 'public'::regnamespace and attnum > 0 and not attisdropped "
                   "and attname ~ '^(magasin|magasin_source|magasin_destination|etablissement|pui|uf|sejour|mouvement|reception|bon|commande)_id$'").split())
    assert sans <= COMMUNES, f"tables sans politique de périmètre : {sans - COMMUNES}"
    secrets = sql("select string_agg(t, ' ') from unnest(array['compte_secret', 'session', 'programme_jeton', 'connexion_jeton', 'essai_connexion']) t "
                  "where has_table_privilege('stocks_limite', t, 'select')")
    assert secrets == "", secrets
