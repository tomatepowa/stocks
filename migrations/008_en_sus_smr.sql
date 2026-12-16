-- Liste en sus propre au SMR : un médicament sorti de la liste du MCO (ref_ucd.en_sus) peut y rester inscrit. Être « en sus »
-- dépend donc de l'activité de l'UF servie, et de la date de la sortie.

-- UCD inscrite ce jour-là sur la liste en sus propre au SMR (au moins une de ses indications S prise en charge).
create function en_sus_smr(p_ucd7 text, p_jour date default current_date) returns boolean language sql stable as $$
    select exists (select 1 from ref_indication i
                    where i.ucd7 = p_ucd7 and i.champ = 'SMR' and i.inscription <> 'non'
                      and coalesce(i.debut, p_jour) <= p_jour and coalesce(i.fin, p_jour) >= p_jour)
$$;

-- UCD en sus d'un produit (sans produit désigné : de l'article) pour une activité ; nul : pas en sus. MCO et HAD : liste commune ;
-- SMR : liste commune, ou la sienne ; psychiatrie et autres : aucune liste.
drop function ucd_en_sus(bigint, bigint);
create function ucd_en_sus(p_article bigint, p_reference bigint, p_activite text, p_jour date default current_date)
returns text language sql stable as $$
    select u.ucd7 from reference r join ref_ucd u on u.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7))
     where r.article_id = p_article and (p_reference is null or r.id = p_reference)
       and (p_activite in ('MCO', 'HAD', 'SMR') and u.en_sus or p_activite = 'SMR' and en_sus_smr(u.ucd7, p_jour))
     order by r.actif desc, r.id limit 1
$$;

-- Indication d'une sortie : celle du produit, dans la liste de l'activité servie. Les codes des accès dérogatoires (hors
-- liste en sus) ne sont pas dans le référentiel : seule leur forme est vérifiée.
create or replace function verifier_indication() returns trigger language plpgsql as $$
declare
    activite_uf text := (select activite from uf where id = new.uf_id);
    champs      text[] := champs_indication(activite_uf);
    u           text := ucd_en_sus(new.article_id, new.reference_id, activite_uf, new.le::date);
begin
    new.indication := upper(nullif(btrim(new.indication), ''));
    if new.indication is not null and new.type <> 'sortie' then
        raise exception 'L''indication se note sur une sortie vers une UF';
    end if;
    if new.type <> 'sortie' or u is null then
        return new;
    end if;
    if new.indication is not null and left(new.indication, 1) in ('I', 'S')
       and exists (select 1 from ref_indication where champ = any (champs))
       and not exists (select 1 from ref_indication where champ = any (champs) and code = new.indication and ucd7 in (u, '*')) then
        raise exception 'L''indication % n''est pas celle de ce médicament (UCD %) dans le référentiel des indications en sus', new.indication, u;
    end if;
    if tg_op = 'INSERT' and (select valeur from parametre where cle = 'indication_en_sus') = 'obligatoire'
       and (new.indication is null or coalesce(btrim(new.sejour), '') = '') then
        raise exception 'Médicament en sus : séjour (ou IPP) et indication obligatoires';
    end if;
    return new;
end $$;
