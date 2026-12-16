-- Indications des médicaments en sus (référentiel national : ATIH pour le MCO, ministère de la santé pour le SMR) et code
-- de l'indication sur les sorties : c'est lui, avec l'UCD et le séjour, qui ouvre la prise en charge en sus.

create table ref_indication (
    champ text not null check (champ in ('MCO', 'SMR')),
    code text not null,           -- I + 6 chiffres (MCO, valable aussi en SMR et en HAD), S + 6 chiffres (SMR)
    ucd7 text not null,           -- « * » : code valable pour tous (hors référentiel, recherche)
    libelle text not null,
    classe text,                  -- domaine (cancer, maladie rare…), quand la source le donne
    inscription text not null,    -- tel que publié : oui, non, ou * (renvoi de la source)
    debut date,
    fin date,
    primary key (champ, code, ucd7)
);
create index ref_indication_ucd7 on ref_indication (ucd7);

update collecte_source set ordre = ordre + 1 where ordre >= 3;
insert into collecte_source (source, libelle, ordre, rythme_jours) values ('indications', 'Indications de la liste en sus', 3, 7);
update collecte_referentiel set ordre = ordre + 1 where ordre >= 9;
insert into collecte_referentiel (referentiel, source, libelle, ordre, application) values
    ('ref_indication', 'indications', 'Indications des médicaments en sus', 9, 'validation');
insert into collecte_fichier (motif, exemple, sources, automatique, adresse) values
    ('REFERENTIEL_UCD_INDICATION_LES_COMPLET_RTU_\d{6}\.csv', 'REFERENTIEL_UCD_INDICATION_LES_COMPLET_RTU_112026.csv', '{indications}', true,
     'https://www.atih.sante.fr/unites-communes-de-dispensation-prises-en-charge-en-sus'),
    ('Referentiel LES SMR \d+\.xlsx', 'Referentiel LES SMR 112026.xlsx', '{indications}', true,
     'https://sante.gouv.fr/referentiel-des-indications-des-specialites-pharmaceutiques-inscrites-sur-la-liste-en-sus');

insert into parametre (cle, libelle, valeur, genre, choix, aide, groupe, ordre) values
    ('indication_en_sus', 'Indication des médicaments en sus', 'signaler', 'choix', '{signaler,obligatoire,non}',
     'À la sortie d''un médicament en sus vers une UF de MCO, SMR ou HAD. Signaler : le séjour ou l''indication qui manque est rappelé à la relecture, et l''indication se complète après coup (page « Produits en sus délivrés »). Obligatoire : la sortie est refusée sans eux. Non : rien n''est demandé.',
     'Médicaments en sus', 1);

alter table mouvement add column indication text
    constraint mouvement_indication_forme check (indication ~ '^[ISNC][A-Z0-9]{6}$');

-- UCD en sus d'un produit (ou, sans produit désigné, de l'article : un article en sus n'a qu'une UCD) ; nul : pas en sus.
create function ucd_en_sus(p_article bigint, p_reference bigint) returns text language sql stable as $$
    select u.ucd7 from reference r join ref_ucd u on u.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7))
     where r.article_id = p_article and (p_reference is null or r.id = p_reference) and u.en_sus
     order by r.actif desc, r.id limit 1
$$;

-- Listes d'indications utilisables selon l'activité de l'UF : une inscription en MCO vaut aussi en HAD et en SMR.
create function champs_indication(p_activite text) returns text[] language sql immutable as $$
    select case when p_activite in ('MCO', 'HAD') then '{MCO}'::text[] when p_activite = 'SMR' then '{SMR,MCO}'::text[] else '{}'::text[] end
$$;

-- Indication d'une sortie : celle du produit, dans la liste de l'activité servie. Les codes des accès dérogatoires (hors
-- liste en sus) ne sont pas dans le référentiel : seule leur forme est vérifiée.
create function verifier_indication() returns trigger language plpgsql as $$
declare
    u      text := ucd_en_sus(new.article_id, new.reference_id);
    champs text[] := champs_indication((select activite from uf where id = new.uf_id));
begin
    new.indication := upper(nullif(btrim(new.indication), ''));
    if new.indication is not null and new.type <> 'sortie' then
        raise exception 'L''indication se note sur une sortie vers une UF';
    end if;
    if new.type <> 'sortie' or u is null or champs = '{}' then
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
create trigger indication before insert or update of indication on mouvement for each row execute function verifier_indication();

-- Un mouvement ne se modifie pas, sauf le code de son indication : il sert à la facturation, sans toucher au stock ni au
-- registre. Il se complète ou se corrige après coup ; le journal garde l'ancien et le nouveau.
create or replace function mouvement_immuable() returns trigger language plpgsql as $$
begin
    if tg_op = 'UPDATE' and new.indication is not null
       and to_jsonb(new) - '{indication,proprietaire_pump}'::text[] = to_jsonb(old) - '{indication,proprietaire_pump}'::text[] then
        return new;
    end if;
    raise exception 'Un mouvement ne se modifie pas et ne s''efface pas : saisissez un mouvement inverse';
end $$;
create trigger journal after update on mouvement for each row execute function journaliser();
