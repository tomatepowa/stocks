-- Fichiers de facturation des médicaments en sus : référentiels des accès dérogatoires et des coûteux de la HAD, ce à quoi
-- se rattache chaque délivrance (liste en sus, liste du SMR, accès dérogatoire, coûteux), formats des FICHCOMP, n° de facture
-- d'un séjour. Formats : classeurs « formats_mco_2026 », « formats_smr_2026 » et « formats_had_2026_0 » de l'ATIH.

-- Indications des accès précoces (AAP), compassionnels (AAC) et du cadre de prescription compassionnelle (CPC), par UCD.
create table ref_acces_derogatoire (
    ucd7 text not null,
    code text not null,           -- N, C, R, D ou I, puis 6 caractères, tel que publié
    ucd13 text,
    produit text not null,
    libelle text not null,
    debut date,
    fin date,
    primary key (ucd7, code)
);

-- Médicaments coûteux de la HAD, hors liste en sus et hors accès dérogatoires (liste du ministère, publiée par l'ATIH).
create table ref_couteux_had (
    ucd7 text primary key,
    ucd13 text,
    libelle text not null,
    dci text,
    debut date
);

insert into collecte_source (source, libelle, ordre, rythme_jours)
    select 'hors_liste', 'Accès dérogatoires et coûteux de la HAD', max(ordre) + 1, 7 from collecte_source;
insert into collecte_referentiel (referentiel, source, libelle, ordre, application)
    select v.r, 'hors_liste', v.l, (select max(ordre) from collecte_referentiel) + v.n, 'validation'
      from (values ('ref_acces_derogatoire', 'Accès précoces et compassionnels (AAP, AAC, CPC)', 1),
                   ('ref_couteux_had', 'Médicaments coûteux de la HAD', 2)) v(r, l, n);
insert into collecte_fichier (motif, exemple, sources, automatique, adresse) values
    ('lst_ref_fichcomp_aap_aac_medatu_\d{6}\.csv', 'lst_ref_fichcomp_aap_aac_medatu_112026.csv', '{hors_liste}', true,
     'https://www.atih.sante.fr/medicament-en-aap-aac-et-cpc-ex-atu-et-post-atu'),
    ('fichcomp_had_\d{4}_vdef_\d{4}\.xlsx', 'fichcomp_had_2026_vdef_0204.xlsx', '{hors_liste}', true,
     'https://www.atih.sante.fr/recueillir-les-donnees/guides-et-documentations/specialites-pharmaceutiques-en-had-2026');

insert into parametre (cle, libelle, valeur, genre, choix, aide, groupe, ordre) values
    ('prix_en_sus', 'Prix facturé des médicaments en sus', 'achat', 'choix', '{achat,pump}',
     'Achat : prix de la réception du lot délivré (sans elle, dernier prix payé). Pump : prix moyen pondéré au moment de la sortie. Hors taxes dans le stock, TTC dans les fichiers.',
     'Médicaments en sus', 2),
    ('tva_en_sus', 'TVA par défaut des médicaments en sus (%)', '2,1', 'texte', null,
     'Pour un produit dont aucun prix fournisseur ne donne le taux.', 'Médicaments en sus', 3),
    ('fichcomp_regroupement', 'Lignes des fichiers de facturation', 'administration', 'choix', '{administration,sejour}',
     'Administration : une ligne par jour, séjour, UCD et indication. Sejour : une seule ligne par séjour, UCD et indication, à la date de la dernière délivrance. Se change aussi au moment de l''export.',
     'Médicaments en sus', 4);

-- Codes des accès dérogatoires : aussi en R (cadre de prescription compassionnelle) et en D.
alter table mouvement drop constraint mouvement_indication_forme;
alter table mouvement add constraint mouvement_indication_forme check (indication ~ '^[ISNCRD][A-Z0-9]{6}$');

-- UCD d'un produit (sans produit désigné : du premier produit de l'article qui en a une).
create function ucd_produit(p_article bigint, p_reference bigint) returns text language sql stable as $$
    select coalesce(r.ucd7, substr(r.ucd13, 6, 7)) from reference r
     where r.article_id = p_article and (p_reference is null or r.id = p_reference) and coalesce(r.ucd7, r.ucd13) is not null
     order by r.actif desc, r.id limit 1
$$;

-- Ce à quoi se rattache une délivrance : « liste » (en sus, commune), « liste_smr », « derogatoire », « couteux » (HAD) ;
-- nul : rien à déclarer. Le code noté sur la sortie l'emporte : une même UCD peut être en sus pour une indication et en accès
-- dérogatoire pour une autre (ZIRABEV).
create function rubrique_en_sus(p_ucd7 text, p_indication text, p_activite text, p_jour date) returns text language sql stable as $$
    select case
        when p_ucd7 is null or p_activite not in ('MCO', 'SMR', 'HAD') then null
        when left(p_indication, 1) in ('N', 'C', 'R', 'D') then 'derogatoire'
        when left(p_indication, 1) = 'I' and exists (select 1 from ref_acces_derogatoire d where d.ucd7 = p_ucd7 and d.code = p_indication)
             and not exists (select 1 from ref_indication i where i.ucd7 = p_ucd7 and i.code = p_indication) then 'derogatoire'
        when p_activite = 'SMR' and left(p_indication, 1) = 'S' then 'liste_smr'
        when exists (select 1 from ref_ucd u where u.ucd7 = p_ucd7 and u.en_sus) then 'liste'
        when p_activite = 'SMR' and en_sus_smr(p_ucd7, p_jour) then 'liste_smr'
        when left(p_indication, 1) = 'I' then 'liste'
        when p_activite = 'HAD' and exists (select 1 from ref_couteux_had h where h.ucd7 = p_ucd7 and coalesce(h.debut, p_jour) <= p_jour) then 'couteux'
    end
$$;

-- Sorties vers les UF de MCO, SMR et HAD, et leurs retours, des produits qui peuvent relever d'un de ces cas.
create view delivrance_en_sus as
    with concerne as materialized (
        select ucd7 from ref_ucd where en_sus union select ucd7 from ref_indication where champ = 'SMR'
        union select ucd7 from ref_couteux_had union select ucd7 from ref_acces_derogatoire
    ), produit as materialized (
        select r.id, coalesce(r.ucd7, substr(r.ucd13, 6, 7)) as ucd7,
               exists (select 1 from concerne c where c.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7))) as concerne
          from reference r where coalesce(r.ucd7, r.ucd13) is not null
    )
    select m.*, p.ucd7, f.activite, f.etablissement_id, rubrique_en_sus(p.ucd7, m.indication, f.activite, m.le::date) as rubrique
      from mouvement m join uf f on f.id = m.uf_id and f.activite in ('MCO', 'SMR', 'HAD')
      join produit p on p.id = coalesce(m.reference_id, (select min(r.id) from reference r
             where r.article_id = m.article_id and coalesce(r.ucd7, r.ucd13) is not null)) and (p.concerne or m.indication is not null)
     where m.type in ('sortie', 'retour_service');

-- Indication d'une sortie : celle du produit, dans la liste de l'activité servie ou parmi ses accès dérogatoires.
create or replace function verifier_indication() returns trigger language plpgsql as $$
declare
    activite_uf text := (select activite from uf where id = new.uf_id);
    champs      text[] := champs_indication(activite_uf);
    en_sus      text := ucd_en_sus(new.article_id, new.reference_id, activite_uf, new.le::date);
    u           text := ucd_produit(new.article_id, new.reference_id);
begin
    new.indication := upper(nullif(btrim(new.indication), ''));
    if new.indication is not null and new.type <> 'sortie' then
        raise exception 'L''indication se note sur une sortie vers une UF';
    end if;
    if new.type <> 'sortie' then
        return new;
    end if;
    -- Une forme fausse est refusée par la contrainte, avec son propre message.
    if new.indication ~ '^[ISNCRD][A-Z0-9]{6}$' and u is not null
       and not exists (select 1 from ref_acces_derogatoire where ucd7 = u and code = new.indication) then
        if left(new.indication, 1) in ('I', 'S') then
            if en_sus is not null and exists (select 1 from ref_indication where champ = any (champs))
               and not exists (select 1 from ref_indication where champ = any (champs) and code = new.indication and ucd7 in (u, '*')) then
                raise exception 'L''indication % n''est pas celle de ce médicament (UCD %) dans le référentiel des indications en sus', new.indication, u;
            end if;
        elsif exists (select 1 from ref_acces_derogatoire) then
            raise exception 'L''indication % n''est pas celle de ce médicament (UCD %) dans le référentiel des accès dérogatoires (AAP, AAC, CPC)', new.indication, u;
        end if;
    end if;
    if tg_op = 'INSERT' and en_sus is not null and (select valeur from parametre where cle = 'indication_en_sus') = 'obligatoire'
       and (new.indication is null or coalesce(btrim(new.sejour), '') = '') then
        raise exception 'Médicament en sus : séjour (ou IPP) et indication obligatoires';
    end if;
    return new;
end $$;

-- N° de facture d'un séjour, donné par le logiciel de facturation : demandé par les FICHCOMP de la HAD privée. Un séjour
-- facturé en plusieurs fois a un n° par période.
create table facture_sejour (
    etablissement_id bigint not null references etablissement,
    sejour text not null,
    du date not null,
    au date not null check (au >= du),
    facture text not null constraint facture_sejour_forme check (facture ~ '^[0-9]{1,9}$' and facture !~ '^0+$'),
    primary key (etablissement_id, sejour, du)
);

-- Enregistrements des FICHCOMP : champs dans l'ordre, [nom, taille]. Un nouveau format s'ajoute avec sa date d'effet.
-- Sans format pour son activité et son secteur, une délivrance passe par la facture du séjour (RSF H, bordereau S3404).
create table fichcomp_format (
    activite text not null check (activite in ('MCO', 'SMR', 'HAD')),
    secteur text not null check (secteur in ('ex_dg', 'ex_oqn')),
    rubrique text not null check (rubrique in ('liste', 'liste_smr', 'derogatoire', 'couteux')),
    depuis date not null,
    type text not null check (type ~ '^[0-9]{2}$'),
    libelle text not null,
    indication text not null check (indication in ('obligatoire', 'facultative', 'absente')),
    champs jsonb not null,
    primary key (activite, secteur, rubrique, depuis)
);
insert into fichcomp_format (activite, secteur, rubrique, depuis, type, libelle, indication, champs)
select v.a, v.s, v.r, '2024-03-01', v.t, v.l, v.i, case v.f
    when 'dg' then '[["finess",9],["type",2],["sejour",20],["date",8],["ucd",15],["nombre",10],["montant",10],["centre",1],["indication",7],["vide",23]]'
    when 'dg_couteux' then '[["finess",9],["type",2],["sejour",20],["date",8],["ucd",15],["nombre",10],["montant",10],["centre",1],["vide",30]]'
    when 'oqn' then '[["finess",9],["type",2],["entree",9],["facture",9],["date",8],["ucd",15],["nombre",10],["montant",10],["centre",1],["indication",7],["vide",23]]'
    when 'oqn_couteux' then '[["finess",9],["type",2],["entree",9],["facture",9],["date",8],["ucd",15],["nombre",10],["montant",10],["centre",1],["vide",30]]'
    when 'smr' then '[["finess",9],["type",2],["sejour",20],["date",8],["ucd",15],["nombre",10],["montant",10],["indication",7],["vide",23]]'
  end::jsonb
  from (values
    ('MCO', 'ex_dg',  'liste',       '06', 'LES',       'obligatoire', 'dg'),
    ('MCO', 'ex_dg',  'derogatoire', '09', 'MED AP-AC', 'obligatoire', 'dg'),
    ('HAD', 'ex_dg',  'liste',       '06', 'LES',       'obligatoire', 'dg'),
    ('HAD', 'ex_dg',  'derogatoire', '09', 'MED AP-AC', 'obligatoire', 'dg'),
    ('HAD', 'ex_dg',  'couteux',     '11', 'MCHL',      'absente',     'dg_couteux'),
    ('HAD', 'ex_oqn', 'derogatoire', '09', 'MED AP-AC', 'obligatoire', 'oqn'),
    ('HAD', 'ex_oqn', 'couteux',     '11', 'MCHL',      'absente',     'oqn_couteux'),
    ('SMR', 'ex_dg',  'liste',       '17', 'LES',       'facultative', 'smr'),
    ('SMR', 'ex_dg',  'derogatoire', '18', 'MED AP-AC', 'facultative', 'smr'),
    ('SMR', 'ex_dg',  'liste_smr',   '19', 'LES SMR',   'facultative', 'smr')) v(a, s, r, t, l, i, f);
