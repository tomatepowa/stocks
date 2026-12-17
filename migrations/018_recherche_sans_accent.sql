-- Recherche : « œ » se cherche « oe » et « æ » « ae » (« coeur » trouve « cœur », et l'inverse), comme les accents.
create or replace function sans_accent(p text) returns text language sql immutable as $$
    select replace(replace(translate(lower(coalesce(p, '')), 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'), 'œ', 'oe'), 'æ', 'ae')
$$;

-- Textes de recherche déjà enregistrés : recalculés là où la règle change.
update ref_cip set specialite = specialite where concat_ws(' ', specialite, presentation, titulaire) ~ '[œŒæÆ]';
update ref_ucd set libelle = libelle where concat_ws(' ', libelle, dci, laboratoire) ~ '[œŒæÆ]';
update ref_lpp set recherche = sans_accent(libelle || ' ' || coalesce(chapitres, '')) where concat_ws(' ', libelle, chapitres) ~ '[œŒæÆ]';
update ref_eudamed set designation = designation
 where concat_ws(' ', nom_commercial, designation, modele, reference_fabricant, fabricant) ~ '[œŒæÆ]';
