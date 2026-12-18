-- Comptes dont le mot de passe est tenu par un annuaire du client (OIDC ou LDAP). `reference_externe` : ce qui y désigne la personne sans
-- changer ; notée à sa première connexion, puis exigée : un identifiant réattribué à quelqu'un d'autre n'ouvre pas ce compte.

alter table compte drop constraint compte_origine;
alter table compte add constraint compte_origine check (origine in ('local', 'oidc', 'ldap') and (origine <> 'local' or reference_externe is null));

create function changer_origine() returns trigger language plpgsql security definer as $$
begin
    new.reference_externe := null;
    return new;
end $$;
create trigger changer_origine before update on compte for each row when (old.origine <> new.origine) execute function changer_origine();

-- L'ancien mot de passe ne vaut plus rien, ni les sessions qu'il a ouvertes.
create function oublier_secret() returns trigger language plpgsql security definer as $$
begin
    delete from compte_secret where compte_id = new.id;
    delete from session where compte_id = new.id;
    return null;
end $$;
create trigger oublier_secret after update on compte for each row when (old.origine <> new.origine) execute function oublier_secret();
