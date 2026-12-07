-- Produit dangereux de l'économat (détergent, solvant, désinfectant de surface…) : notion à part du médicament
-- « à risque ». Pictogrammes de danger du règlement CLP (SGH01 à SGH09) et fiche de données de sécurité (FDS).
alter table article
    add column produit_dangereux boolean not null default false,
    add column pictogrammes text check (pictogrammes ~ '^SGH0[1-9](, SGH0[1-9])*$'),
    add column fds text;

-- Règles qu'un article doit respecter selon son type de produit : message d'erreur, ou vide.
create or replace function regles_nature(a article, n nature) returns text language sql immutable as $$
    select case
        when a.liste <> 'aucune' and not n.champs_medicament then
            'Le classement (listes I, II, stupéfiants) ne s''applique qu''aux types de produits avec les champs médicament'
        when a.a_risque and not n.champs_medicament then
            '« À risque » ne concerne que les médicaments (types de produits avec les champs médicament)'
        when a.produit_dangereux and n.circuit <> 'economat' then
            '« Produit dangereux » ne concerne que les types de produits de l''économat (pour un médicament : « à risque »)'
        when a.derive_sang and not n.champs_medicament then
            'Un médicament dérivé du sang doit être d''un type de produit avec les champs médicament'
        when a.derive_sang and (a.lot_entree <> 'obligatoire' or a.lot_sortie <> 'obligatoire') then
            'Médicament dérivé du sang : n° de lot obligatoire à l''entrée et à la sortie'
        when a.classe_dm is not null and not n.champs_dm then
            'La classe de DM ne s''applique qu''aux types de produits avec les champs dispositif médical'
        when n.tracabilite_minimale = 'lot_ou_serie'
             and not ((a.lot_entree = 'obligatoire' or a.serie_entree = 'obligatoire')
                      and (a.lot_sortie = 'obligatoire' or a.serie_sortie = 'obligatoire')) then
            format('Le type « %s » impose une traçabilité de bout en bout : n° de lot ou de série obligatoire à l''entrée et à la sortie', n.libelle)
    end
$$;

-- Pictogrammes tapés librement (« sgh5 sgh07 ») : rangés en « SGH05, SGH07 ». Un pictogramme ou une FDS fait le
-- produit dangereux.
create function ranger_pictogrammes() returns trigger language plpgsql as $_$
declare
    x text;
    codes text[] := '{}';
begin
    new.fds := nullif(btrim(new.fds), '');
    if nullif(btrim(new.pictogrammes), '') is null then
        new.pictogrammes := null;
    else
        foreach x in array regexp_split_to_array(upper(btrim(new.pictogrammes)), '[^A-Z0-9]+') loop
            continue when x = '';
            if x !~ '^(SGH)?0?[1-9]$' then
                raise exception 'Pictogramme de danger inconnu : « % » (SGH01 à SGH09)', x;
            end if;
            x := 'SGH0' || right(x, 1);
            if not x = any(codes) then codes := codes || x; end if;
        end loop;
        new.pictogrammes := (select string_agg(c, ', ' order by c) from unnest(codes) c);
    end if;
    if new.pictogrammes is not null or new.fds is not null then
        new.produit_dangereux := true;
    end if;
    return new;
end $_$;
create trigger a_pictogrammes before insert or update on article for each row execute function ranger_pictogrammes();
