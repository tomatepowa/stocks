-- Lien présentation (CIP) → UCD, établi à l'import par le libellé ATIH commun aux deux référentiels
-- (le libellé d'une UCD est celui de ses présentations, sans le conditionnement).
alter table ref_cip add column if not exists libelle_atih text;
alter table ref_cip add column if not exists ucd7 text;
create index if not exists ref_cip_ucd7 on ref_cip (ucd7);
