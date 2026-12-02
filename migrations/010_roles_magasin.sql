-- Rôles des magasins paramétrables. Le rôle n'est plus une liste figée par une contrainte : c'est une
-- fiche du back-office (libellé, types de magasin concernés) qui porte les comportements utiles :
-- frigo (alertes de conservation, proposé aux articles réfrigérés), sécurisé d'office pour les
-- stupéfiants, type de produit rangé en priorité (proposé à la réception). Le rôle d'un magasin
-- devient facultatif.

create table role_magasin (
    id                    bigserial primary key,
    code                  text not null unique,
    libelle               text not null,
    pour_pui              boolean not null default false,
    pour_service          boolean not null default false,
    pour_economat         boolean not null default false,
    refrigere             boolean not null default false,
    securise_stupefiants  boolean not null default false,
    nature                text references nature (code),
    ordre                 integer not null default 0,
    actif                 boolean not null default true,
    constraint role_magasin_type check (pour_pui or pour_service or pour_economat)
);
-- Les rôles livrés gardent leur ancien code : les magasins existants restent valables.
insert into role_magasin (code, libelle, pour_pui, pour_service, pour_economat, refrigere, securise_stupefiants, nature, ordre) values
    ('reserve', 'Réserve', true, false, true, false, false, null, 1),
    ('depot', 'Dépôt de site', true, false, true, false, false, null, 2),
    ('coffre_stupefiants', 'Coffre des stupéfiants', true, false, false, false, true, null, 3),
    ('froid', 'Frigo', true, false, false, true, false, null, 4),
    ('dmi', 'Réserve des DMI', true, false, false, false, false, 'dmi', 5),
    ('armoire', 'Armoire de service', false, true, false, false, false, null, 6),
    ('arsenal', 'Arsenal', false, true, false, false, false, null, 7),
    ('depot_antenne', 'Dépôt d''antenne (HAD)', false, true, false, false, false, null, 8);
-- Rôles créés ensuite : code par compteur, comme toute fiche.
insert into compteur (entite, variante, prefixe, longueur) values ('role_magasin', '', 'ROL', 3);
create trigger a_code before insert on role_magasin for each row execute function attribuer_code();
create trigger a_code_fige before update of code on role_magasin for each row execute function attribuer_code();
create trigger journal after insert or update or delete on role_magasin for each row execute function journaliser();

-- Le magasin pointe vers un rôle déclaré, ou aucun.
alter table magasin drop constraint magasin_role;
alter table magasin drop constraint coffre_securise;
alter table magasin alter column role drop not null;
alter table magasin add constraint magasin_role_fk foreign key (role) references role_magasin (code);

-- Le rôle doit convenir au type du magasin ; un rôle « sécurisé d'office » coche la case des stupéfiants.
create or replace function coffre_securise() returns trigger language plpgsql as $$
declare
    r role_magasin%rowtype;
begin
    if new.role is null then
        return new;
    end if;
    select * into r from role_magasin where code = new.role;
    if not found then
        return new;  -- la clé étrangère refusera
    end if;
    if tg_op = 'INSERT' or new.role is distinct from old.role or new.type is distinct from old.type then
        if not (case new.type when 'pui' then r.pour_pui when 'service' then r.pour_service else r.pour_economat end) then
            raise exception 'Le rôle « % » ne s''applique pas à un magasin %', r.libelle,
                (case new.type when 'pui' then 'de PUI' when 'service' then 'de service' else 'd''économat' end);
        end if;
    end if;
    if not r.actif and (tg_op = 'INSERT' or new.role is distinct from old.role) then
        raise exception 'Le rôle « % » n''est plus actif', r.libelle;
    end if;
    if r.securise_stupefiants then
        new.securise_stupefiants := true;
    end if;
    return new;
end $$;

-- Modifier un rôle : pas au détriment des magasins qui le portent.
create function verifier_role_magasin() returns trigger language plpgsql as $$
declare
    n       bigint;
    exemple text;
begin
    select count(*), min(m.code) into n, exemple
      from magasin m
     where m.role = new.code
       and not (case m.type when 'pui' then new.pour_pui when 'service' then new.pour_service else new.pour_economat end);
    if n > 0 then
        raise exception '% magasin(s) de ce rôle ne sont pas d''un type coché (ex. : %) : changez d''abord leur rôle', n, exemple;
    end if;
    if new.securise_stupefiants and not old.securise_stupefiants then
        update magasin set securise_stupefiants = true where role = new.code and not securise_stupefiants;
    end if;
    return new;
end $$;
create trigger verrou after update on role_magasin for each row execute function verifier_role_magasin();

-- Cohérence des magasins : plus de rôle imposé par défaut (le reste est inchangé).
create or replace function verifier_coherence() returns trigger language plpgsql as $$
declare
    src magasin%rowtype;
begin
    if tg_table_name = 'service' then
        if new.pole_id is not null
           and not exists (select 1 from pole where id = new.pole_id and etablissement_id = new.etablissement_id) then
            raise exception 'Le pôle choisi appartient à un autre établissement que le service';
        end if;
    elsif tg_table_name = 'uf' then
        if not exists (select 1 from service where id = new.service_id and etablissement_id = new.etablissement_id) then
            raise exception 'Le service choisi appartient à un autre établissement que l''UF';
        end if;
    elsif tg_table_name = 'risque_service' then
        if not article_utilisable(new.article_id, (select etablissement_id from service where id = new.service_id)) then
            raise exception 'L''établissement de ce service n''utilise pas le référentiel de cet article';
        end if;
    elsif tg_table_name = 'pui' then
        if new.etablissement_siege_id is not null
           and not exists (select 1 from etablissement where id = new.etablissement_siege_id and pui_id = new.id) then
            raise exception 'Le siège doit être un établissement desservi par cette PUI';
        end if;
    elsif tg_table_name = 'magasin' then
        if new.uf_id is not null
           and not exists (select 1 from uf where id = new.uf_id and etablissement_id = new.etablissement_id) then
            raise exception 'L''UF choisie appartient à un autre établissement que le magasin';
        end if;
        if new.type = 'economat' then
            new.pui_id := null;
        elsif new.pui_id is null then
            new.pui_id := (select pui_id from etablissement where id = new.etablissement_id);
        elsif new.pui_id is distinct from (select pui_id from etablissement where id = new.etablissement_id) then
            raise exception 'Cette PUI ne dessert pas l''établissement du magasin';
        end if;
        if new.type = 'pui' and new.pui_id is null then
            raise exception 'L''établissement du magasin n''a pas de PUI : rattachez-le d''abord à une PUI';
        end if;
        -- Magasin d'approvisionnement : un magasin de la même PUI (circuit pharmaceutique, y compris
        -- d'un site à l'autre avec une PUI centrale), ou de l'économat du même établissement.
        if new.magasin_source_id is not null then
            select * into src from magasin where id = new.magasin_source_id;
            if src.magasin_source_id = new.id then
                raise exception 'Deux magasins ne peuvent pas s''approvisionner l''un l''autre';
            end if;
            if src.type = 'service' then
                raise exception 'Une armoire de service n''approvisionne pas d''autre magasin';
            end if;
            if src.type = 'pui' and src.pui_id is distinct from new.pui_id then
                raise exception 'Le magasin d''approvisionnement dépend d''une autre PUI';
            end if;
            if src.type = 'economat' and (src.etablissement_id <> new.etablissement_id or new.type = 'pui') then
                raise exception 'Un magasin d''économat n''approvisionne que les magasins de son établissement (hors PUI)';
            end if;
        end if;
    elsif tg_table_name = 'article' then
        if new.famille_id is not null then
            if not exists (select 1 from famille where id = new.famille_id
                           and (referentiel_id is null or referentiel_id = new.referentiel_id)) then
                raise exception 'La famille choisie appartient à un autre référentiel que l''article';
            end if;
            if not exists (select 1 from famille where id = new.famille_id and nature = new.nature) then
                raise exception 'La famille choisie n''est pas de la même nature que l''article';
            end if;
        end if;
    elsif tg_table_name = 'article_site' then
        if not article_utilisable(new.article_id, new.etablissement_id) then
            raise exception 'Cet établissement n''utilise pas le référentiel de cet article pour sa nature';
        end if;
    end if;
    return new;
end $$;
