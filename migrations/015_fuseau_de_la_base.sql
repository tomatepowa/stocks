-- Fuseau de la base elle-même : toute connexion (serveur, outils, tests, psql) compte les jours à l'heure de Paris.
-- Sans lui, seule la connexion du serveur l'était : entre minuit et une heure (deux en été), « aujourd'hui » n'était
-- pas le même jour pour une requête directe et pour l'API.
do $$ begin
    execute format('alter database %I set timezone = %L', current_database(), 'Europe/Paris');
end $$;
