-- Magasin par défaut d'un établissement : celui qu'un transfert propose quand on choisit un autre site (un pour la pharmacie,
-- un pour l'économat). Facultatif : sans magasin désigné, la base prend la tête de chaîne, puis l'ordre des rôles.
alter table magasin add column par_defaut boolean not null default false;

-- Un seul par établissement et par type : en désigner un retire l'ancien. Une armoire de service n'est jamais celui d'un site.
-- (Après a_role_approvisionnement, qui déduit le type du rôle.)
create function magasin_par_defaut() returns trigger language plpgsql as $$
begin
    new.par_defaut := coalesce(new.par_defaut, false) and new.actif and new.type <> 'service';
    if new.par_defaut then
        update magasin set par_defaut = false
         where etablissement_id = new.etablissement_id and type = new.type and par_defaut and id is distinct from new.id;
    end if;
    return new;
end $$;
create trigger par_defaut before insert or update on magasin for each row execute function magasin_par_defaut();
create unique index magasin_par_defaut_unique on magasin (etablissement_id, type) where par_defaut;

create function magasin_defaut(p_etab bigint, p_type text) returns bigint language sql stable as $$
    select m.id from magasin m join role_magasin r on r.code = m.role
     where m.etablissement_id = p_etab and m.type = p_type and m.actif
     order by m.par_defaut desc, m.magasin_source_id is not null, r.ordre, m.id
     limit 1
$$;
