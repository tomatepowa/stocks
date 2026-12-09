-- Fichiers de la BDPM (ANSM) jusqu'ici laissés de côté : conditions de prescription et de délivrance (listes I et II,
-- stupéfiants, réserve hospitalière…), disponibilité (ruptures, tensions, arrêts de commercialisation publiés par
-- l'ANSM), avis de la commission de la transparence de la HAS (SMR, ASMR), médicaments d'intérêt thérapeutique majeur.
-- Plus deux colonnes des fichiers déjà lus : agrément aux collectivités (présentation) et surveillance renforcée
-- (triangle noir, spécialité). Tout se rattache à la spécialité (CIS), comme dans la BDPM.

alter table ref_cip add column agrement_collectivites boolean;
alter table ref_cip add column surveillance_renforcee boolean;
comment on column ref_cip.agrement_collectivites is 'Présentation agréée aux collectivités (achat possible par les établissements de santé)';
comment on column ref_cip.surveillance_renforcee is 'Spécialité sous surveillance renforcée (triangle noir)';

-- Conditions de prescription et de délivrance (CIS_CPD_bdpm.txt) : plusieurs par spécialité.
create table ref_cpd (
    cis text not null,
    condition text not null,
    primary key (cis, condition)
);

-- Disponibilité des spécialités (CIS_CIP_Dispo_Spec.txt) : fiches publiées par l'ANSM. Sans CIP 13, toutes les
-- présentations commercialisées de la spécialité sont concernées.
create table ref_disponibilite (
    cis text not null,
    cip13 text,
    statut smallint not null,  -- 1 rupture de stock, 2 tension d'approvisionnement, 3 arrêt de commercialisation, 4 remise à disposition
    libelle text not null,
    debut date,
    mise_a_jour date,
    remise_dispo date,
    lien text
);
create index ref_disponibilite_cis on ref_disponibilite (cis);
create index ref_disponibilite_cip13 on ref_disponibilite (cip13);

-- Avis de la commission de la transparence (CIS_HAS_SMR_bdpm.txt, CIS_HAS_ASMR_bdpm.txt), avec le lien vers la page
-- de l'avis (HAS_LiensPageCT_bdpm.txt, par code de dossier).
create table ref_avis_has (
    cis text not null,
    avis text not null check (avis in ('SMR', 'ASMR')),
    dossier text,
    motif text,
    date_avis date,
    valeur text,
    libelle text,
    lien text
);
create index ref_avis_has_cis on ref_avis_has (cis);

-- Médicaments d'intérêt thérapeutique majeur (CIS_MITM.txt) : obligations renforcées de stock et d'information en cas
-- de rupture.
create table ref_mitm (
    cis text primary key,
    code_atc text,
    denomination text,
    titulaire text,
    exploitant text,
    publie_le date,
    lien text
);

-- Classement d'une spécialité d'après ses conditions de délivrance : stupéfiant, liste I, liste II, ou « aucune » pour
-- une spécialité connue sans liste. Null si les conditions ne sont pas importées ou la spécialité inconnue.
-- L'assimilation aux stupéfiants n'est pas dans la BDPM : un article « assimilé stupéfiant » reste à régler à la main.
create function liste_bdpm(p_cis text) returns text language sql stable as $$
    select case
             when p_cis is null or not exists (select from ref_import where source = 'ref_cpd') then null
             when exists (select from ref_cpd where cis = p_cis and condition ilike 'stup_fiants') then 'stupefiant'
             when exists (select from ref_cpd where cis = p_cis and condition ilike 'liste I') then 'liste_I'
             when exists (select from ref_cpd where cis = p_cis and condition ilike 'liste II') then 'liste_II'
             when exists (select from ref_cip where cis = p_cis) then 'aucune'
           end
$$;

-- Prescription restreinte d'une spécialité d'après ses conditions de délivrance, la plus contraignante : réserve
-- hospitalière, prescription initiale hospitalière, prescription réservée à des spécialistes, surveillance
-- particulière ; « aucune » si rien de tout cela. La prescription hospitalière (PH) n'a pas d'équivalent dans le choix
-- de l'article : elle se lit dans les conditions, sans être proposée.
create function prescription_bdpm(p_cis text) returns text language sql stable as $$
    with c as (select sans_accent(condition) as t from ref_cpd where cis = p_cis)
    select case
             when p_cis is null or not exists (select from ref_import where source = 'ref_cpd') then null
             when exists (select from c where t like 'reserve a l''usage hospitalier%') then 'reserve_hospitaliere'
             when exists (select from c where t like 'prescription initiale hospitaliere%') then 'prescription_initiale_hospitaliere'
             when exists (select from c where t ~ '^prescription (initiale )?(annuelle |semestrielle )?reservee (aux|a certains) (specialistes|medecins)')
               then 'prescription_reservee_specialistes'
             when exists (select from c where t like 'medicament necessitant une surveillance particuliere%') then 'surveillance_particuliere'
             when exists (select from ref_cip where cis = p_cis) then 'aucune'
           end
$$;

-- Fiche de disponibilité en cours d'une présentation (rupture, tension ou arrêt ; la remise à disposition ne l'est
-- plus) : celle du CIP 13, sinon celle de toute la spécialité ; la plus récente.
create function disponibilite_bdpm(p_cis text, p_cip13 text) returns ref_disponibilite language sql stable as $$
    select d.* from ref_disponibilite d
     where d.cis = p_cis and (d.cip13 is null or d.cip13 = p_cip13) and d.statut in (1, 2, 3)
     order by d.cip13 is null, d.mise_a_jour desc nulls last
     limit 1
$$;
