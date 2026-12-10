-- Même unité, autre contenance : un flacon de 4 ml n'est pas un flacon de 16 ml (AVASTIN 100 mg et 400 mg, même
-- spécialité, même unité « flacon »). Deux produits d'un article dont les présentations BDPM disent une contenance
-- différente pour l'unité de stock se confirment, comme un produit non équivalent ou une autre unité : sinon le stock,
-- le PUMP et la consommation de l'article mêlent les deux. Rien à confirmer si l'article se compte dans l'unité de la
-- contenance (en ml, en mg) ou si les présentations ne disent pas de contenance (comprimés, gélules).

-- Contenance de l'unité d'une présentation officielle, ramenée au ml ou au mg. Ex. :
--   « 1 flacon(s) en verre de 4 ml »                 → 4 ml
--   « 2 seringue(s) préremplie(s) en verre de 0,4 ml » → 0,4 ml
--   « 1 flacon(s) de 1 l »                           → 1000 ml
--   « plaquette(s) PVC de 28 comprimé(s) »           → rien
create function presentation_contenance(p text, out volume numeric, out unite text) returns record language plpgsql immutable as $_$
declare
    n text[];
begin
    n := regexp_match(coalesce(p, ''), '(?:^|\s)de\s+([0-9]+(?:[,.][0-9]+)?)\s*(ml|cl|dl|l|mg|g|kg|µg|mcg)(?![a-zàâçéèêëîïôûù])', 'i');
    if n is null then
        return;
    end if;
    volume := replace(n[1], ',', '.')::numeric;
    case lower(n[2])
        when 'ml' then unite := 'ml';
        when 'cl' then unite := 'ml'; volume := volume * 10;
        when 'dl' then unite := 'ml'; volume := volume * 100;
        when 'l'  then unite := 'ml'; volume := volume * 1000;
        when 'mg' then unite := 'mg';
        when 'g'  then unite := 'mg'; volume := volume * 1000;
        when 'kg' then unite := 'mg'; volume := volume * 1000000;
        else           unite := 'mg'; volume := volume / 1000;
    end case;
    volume := trim_scale(volume);
end $_$;

-- Règles d'une référence : article fixe, une seule si l'article l'exige, une seule UCD pour un médicament en sus,
-- même unité et produit équivalent d'après la BDPM (sinon à confirmer).
create or replace function verifier_reference() returns trigger language plpgsql as $$
declare
    a         article%rowtype;
    confirme  boolean := coalesce(current_setting('stocks.confirme', true), '') = 'oui';
    neuve     boolean := tg_op = 'INSERT' or (new.actif and not old.actif);
    u         record;
    c         record;
    autres    text;
    nom       text := coalesce(new.designation, new.cip13, new.ucd7, 'ce produit');
begin
    if tg_op = 'UPDATE' and new.article_id <> old.article_id then
        raise exception 'Un produit ne change pas d''article (le regroupement d''articles se fera par un bon de reclassement)';
    end if;
    select * into a from article where id = new.article_id;
    if not new.actif then
        return new;
    end if;
    if neuve and not references_multiples(a.id)
       and exists (select 1 from reference r where r.article_id = a.id and r.actif and r.id <> coalesce(new.id, 0)
                      and not (reference_absorbable(r.id) and not reference_vierge(new))) then
        raise exception 'L''article % n''admet qu''un produit (réglage « Plusieurs produits » de l''article ou de son type) : créez un article à part, ou désactivez l''autre produit', a.code;
    end if;
    if new.ucd7 is not null and (neuve or new.ucd7 is distinct from old.ucd7) then
        select string_agg(distinct r.ucd7, ', ') into autres
          from reference r where r.article_id = a.id and r.actif and r.id <> coalesce(new.id, 0)
           and r.ucd7 is not null and r.ucd7 <> new.ucd7
           and exists (select 1 from ref_ucd x where x.ucd7 in (r.ucd7, new.ucd7) and x.en_sus);
        if autres is not null then
            raise exception 'Médicament en sus : une seule UCD par article, car la facturation (FICHCOMP) se fait à l''UCD délivrée (l''article a déjà l''UCD %). Créez un article à part', autres;
        end if;
    end if;
    if new.cip13 is not null and (neuve or new.cip13 is distinct from old.cip13) then
        -- Unité de la présentation officielle : l'article la prend tant qu'il n'a ni mouvement, ni commande, ni autre CIP.
        select (presentation_unites(p.presentation)).* into u from ref_cip p where p.cip13 = new.cip13 limit 1;
        if u.unite is not null and unite_normalisee(u.unite) <> unite_normalisee(a.unite_stock) then
            if not exists (select 1 from mouvement where article_id = a.id)
               and not exists (select 1 from commande_ligne where article_id = a.id)
               and not exists (select 1 from reference where article_id = a.id and actif and cip13 is not null and id <> coalesce(new.id, 0)) then
                update article set unite_stock = u.unite where id = a.id;
            elsif not confirme then
                raise exception 'À confirmer : % se compte en « % », l''article % en « % ». Le stock de l''article reste compté en « % » : est-ce bien la même chose ?',
                    nom, u.unite, a.code, a.unite_stock, a.unite_stock;
            end if;
        end if;
        -- Produits équivalents ? Seulement si la composition des spécialités est importée.
        if new.cis is not null and not confirme and exists (select 1 from ref_composition) then
            select string_agg(coalesce(r.designation, r.code), ', ') into autres
              from reference r where r.article_id = a.id and r.actif and r.id <> coalesce(new.id, 0)
               and r.cis is not null and equivalence_cis(r.cis, new.cis) is null;
            if autres is not null then
                raise exception 'À confirmer : d''après la BDPM, % n''est pas équivalent à % (ni même groupe générique, ni mêmes substances, dosages et forme). Sont-ils vraiment interchangeables dans le stock de l''article % ?',
                    nom, autres, a.code;
            end if;
        end if;
        -- Même unité, autre contenance ? (sauf si l'article se compte dans l'unité de la contenance : ml, mg)
        select (presentation_contenance(p.presentation)).* into c from ref_cip p where p.cip13 = new.cip13 limit 1;
        if c.volume is not null and not confirme and unite_normalisee(a.unite_stock) <> c.unite then
            select string_agg(format('%s (%s %s)', coalesce(r.designation, r.code), replace(x.volume::text, '.', ','), x.unite), ', ')
              into autres
              from reference r
              join lateral (select (presentation_contenance(p.presentation)).* from ref_cip p where p.cip13 = r.cip13 limit 1) x on true
             where r.article_id = a.id and r.actif and r.id <> coalesce(new.id, 0) and r.cip13 is not null
               and x.volume is not null and (x.volume, x.unite) is distinct from (c.volume, c.unite);
            if autres is not null then
                raise exception 'À confirmer : d''après la BDPM, % contient % % par « % », l''article % a déjà %. Son stock compterait les deux comme un même « % » : créez plutôt un article à part, sauf s''ils sont vraiment interchangeables',
                    nom, replace(c.volume::text, '.', ','), c.unite, a.unite_stock, a.code, autres, a.unite_stock;
            end if;
        end if;
    end if;
    return new;
end $$;
