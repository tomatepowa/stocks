-- Sauvegardes : pg_restore travaille sans schéma par défaut. Une fonction lue par une colonne calculée, un index ou une
-- contrainte doit nommer le schéma des fonctions qu'elle appelle, sinon sa table (ici ref_eudamed) n'est pas restaurée.
create or replace function cles_di(p_di text, p_unite text, p_conditionnements text[]) returns text[] language sql immutable as $$
    select coalesce(array_agg(distinct public.cle_code('iud_id', x)) filter (where x is not null and btrim(x) <> ''), '{}')
      from unnest(array[p_di, p_unite] || coalesce(p_conditionnements, '{}')) x
$$;
