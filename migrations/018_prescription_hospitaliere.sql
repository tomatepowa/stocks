-- Prescription hospitalière (PH) : prescription réservée aux médecins exerçant en établissement de santé, délivrance
-- possible en officine (à la différence de la réserve hospitalière). Nouvelle valeur de la prescription restreinte de
-- l'article, proposée d'après les conditions de délivrance de la BDPM, juste après la réserve hospitalière.

alter table article drop constraint article_prescription_restreinte_check;
alter table article add constraint article_prescription_restreinte_check check (prescription_restreinte in (
    'aucune', 'reserve_hospitaliere', 'prescription_hospitaliere', 'prescription_initiale_hospitaliere',
    'prescription_reservee_specialistes', 'surveillance_particuliere'));

-- Prescription restreinte d'une spécialité d'après ses conditions de délivrance, la plus contraignante : réserve
-- hospitalière, prescription hospitalière, prescription initiale hospitalière, prescription réservée à des
-- spécialistes, surveillance particulière ; « aucune » si rien de tout cela.
create or replace function prescription_bdpm(p_cis text) returns text language sql stable as $$
    with c as (select sans_accent(condition) as t from ref_cpd where cis = p_cis)
    select case
             when p_cis is null or not exists (select from ref_import where source = 'ref_cpd') then null
             when exists (select from c where t like 'reserve a l''usage hospitalier%') then 'reserve_hospitaliere'
             when exists (select from c where t = 'prescription hospitaliere') then 'prescription_hospitaliere'
             when exists (select from c where t like 'prescription initiale hospitaliere%') then 'prescription_initiale_hospitaliere'
             when exists (select from c where t ~ '^prescription (initiale )?(annuelle |semestrielle )?reservee (aux|a certains) (specialistes|medecins)')
               then 'prescription_reservee_specialistes'
             when exists (select from c where t like 'medicament necessitant une surveillance particuliere%') then 'surveillance_particuliere'
             when exists (select from ref_cip where cis = p_cis) then 'aucune'
           end
$$;
