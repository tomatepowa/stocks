-- Réception directe au bloc : un arsenal reçoit des fournisseurs (achat, dépôt, prêt), et ce qui y est reçu y reste.

-- Rôles de service dont les magasins reçoivent des dispositifs médicaux des fournisseurs. Leur PUI en reste responsable : ces
-- magasins gardent un magasin amont, les médicaments n'y arrivent que par lui, et les commandes se livrent à la pharmacie.
alter table role_magasin add column recoit_fournisseurs boolean not null default false;

-- Le rôle donne le type du magasin ; l'approvisionnement dit d'où vient la marchandise, le magasin amont s'il y en a un.
create or replace function role_et_approvisionnement() returns trigger language plpgsql security definer as $$
declare
    r    role_magasin%rowtype;
    tait boolean := new.approvisionnement is null;  -- écrit sans dire l'approvisionnement
begin
    select * into r from role_magasin where code = new.role;
    if not found then
        raise exception 'Choisissez le rôle du magasin (réserve de pharmacie, armoire de service, magasin d''économat…)';
    end if;
    if not r.actif and (tg_op = 'INSERT' or new.role is distinct from old.role) then
        raise exception 'Le rôle « % » n''est plus actif', r.libelle;
    end if;
    new.type := r.type;
    -- Déduit du magasin amont choisi (ou retiré).
    if new.approvisionnement is null or (tg_op = 'UPDATE' and new.approvisionnement = old.approvisionnement
                                          and new.magasin_source_id is distinct from old.magasin_source_id) then
        new.approvisionnement := case when new.magasin_source_id is null then 'fournisseurs'
                                      when new.approvisionnement = 'les_deux' then 'les_deux' else 'magasin' end;
    end if;
    -- Un magasin de service a toujours un magasin amont. Il ne reçoit aussi des fournisseurs que si son rôle le permet : d'office
    -- alors, sauf si sa fiche dit « un autre magasin ».
    if new.type = 'service' then
        if not r.recoit_fournisseurs then
            new.approvisionnement := 'magasin';
        elsif tait or new.approvisionnement = 'fournisseurs'
              or (tg_op = 'UPDATE' and new.role <> old.role and new.approvisionnement = old.approvisionnement) then
            new.approvisionnement := 'les_deux';
        end if;
    end if;
    if new.approvisionnement = 'fournisseurs' then
        new.magasin_source_id := null;
    elsif new.magasin_source_id is null then
        raise exception 'Indiquez le magasin qui approvisionne celui-ci';
    end if;
    return new;
end $$;

-- Réception permise ou retirée au rôle : ses magasins suivent.
create function suivre_role_magasin() returns trigger language plpgsql security definer as $$
begin
    update magasin set approvisionnement = case when new.recoit_fournisseurs then 'les_deux' else 'magasin' end
     where role = new.code and type = 'service';
    return null;
end $$;
create trigger reception after update on role_magasin for each row
    when (new.recoit_fournisseurs is distinct from old.recoit_fournisseurs)
    execute function suivre_role_magasin();

update role_magasin set recoit_fournisseurs = true where code = 'arsenal';

-- Magasin qui reçoit un type de produit : l'économat pour son circuit ; la pharmacie pour le sien, et un magasin de service pour
-- les seuls dispositifs médicaux.
create function type_recoit(p_type text, n nature) returns boolean language sql immutable as $$
    select case when n.circuit = 'economat' then p_type = 'economat'
                else p_type = 'pui' or (p_type = 'service' and n.champs_dm) end
$$;

create or replace function magasin_peut_recevoir(p_magasin bigint, p_article bigint) returns boolean language sql stable as $$
    select (m.magasin_source_id is null or m.reception_directe)
       and m.actif
       and type_recoit(m.type, n)
       and (a.liste not in ('stupefiant', 'assimile_stupefiant') or magasin_a_coffre(m.id))
       and article_utilisable_magasin(a.id, m.id)
      from magasin m, article a join nature n on n.code = a.nature
     where m.id = p_magasin and a.id = p_article
$$;

-- Réception fournisseur : dans un magasin qui en reçoit, et du bon type.
create or replace function verifier_reception(mvt mouvement) returns void language plpgsql as $$
declare
    dst       magasin%rowtype;
    nat       nature%rowtype;
begin
    if mvt.type <> 'reception' then
        return;
    end if;
    select * into dst from magasin where id = mvt.magasin_destination_id;
    select n.* into nat from article a join nature n on n.code = a.nature where a.id = mvt.article_id;
    if dst.magasin_source_id is not null and not dst.reception_directe then
        raise exception 'Ce magasin est approvisionné par % : recevez en amont puis transférez, ou cochez « Reçoit aussi des fournisseurs » sur sa fiche',
            (select code || ' – ' || libelle from magasin where id = dst.magasin_source_id);
    end if;
    if not type_recoit(dst.type, nat) then
        if nat.circuit = 'economat' then
            raise exception 'Un article de type « % » se reçoit dans un magasin d''économat', nat.libelle;
        elsif dst.type = 'service' then
            raise exception 'Un article de type « % » se reçoit à la pharmacie : un magasin de service ne reçoit des fournisseurs que des dispositifs médicaux', nat.libelle;
        end if;
        raise exception 'Un article de type « % » se reçoit dans un magasin de PUI, pas à l''économat', nat.libelle;
    end if;
end $$;

-- Ce qu'un fournisseur laisse en dépôt dans ce magasin, par sa convention ou par celle du magasin qui le remplit, avec ce qui est en
-- dépôt en tout. `security definer` : le bloc qui reçoit ne voit pas la convention de la pharmacie, mais elle vaut pour lui (sans
-- elle, un dépôt entrerait comme un achat). Rien d'un magasin hors du périmètre.
create function conventions_du_magasin(p_magasin bigint, p_fournisseur bigint)
returns table (article_id bigint, reference_id bigint, convention_id bigint, convention text, convenu numeric, depot numeric)
language sql stable security definer set search_path = public as $$
    select l.article_id, l.reference_id, k.id, k.code, l.quantite, coalesce(s.ecart + s.convenu, 0)
      from convention_depot k
      join convention_depot_ligne l on l.convention_id = k.id
      left join suivi_depot s on s.convention_id = k.id and s.reference_id = l.reference_id
     where k.fournisseur_id = p_fournisseur and dans_perimetre(p_magasin) and convention_du_produit(p_magasin, l.reference_id) = l.id
$$;

-- Le bloc réceptionne et rend au fournisseur.
insert into profil_droit (profil_id, droit)
select p.id, d from profil p, unnest(array['Receptionner', 'RetournerFournisseur']) d where p.libelle = 'Bloc opératoire'
on conflict do nothing;
update profil set description = 'Réceptionner à l''arsenal (achat, dépôt, prêt) et rendre au fournisseur ; poser un DMI ; stock et inventaire de l''arsenal.'
 where libelle = 'Bloc opératoire' and description = 'Poser un DMI, prêté ou non ; stock et inventaire de l''arsenal.';
update metier set description = 'DM et DMI de l''arsenal : réception, dépôt et prêt, stock, inventaire, poses, traçabilité. Les commandes passent par la pharmacie.'
 where code = 'bloc' and description = 'DM et DMI de l''arsenal : stock, inventaire, poses, traçabilité. Les commandes passent par la pharmacie.';
