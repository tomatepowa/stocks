-- À l'écran, la table `reference` s'appelle « produit » (produit précis d'un laboratoire ou d'un fabricant) ;
-- « référence » est réservé aux codes de catalogue (référence fournisseur, référence fabricant). Messages repris.

create or replace function exiger_reference(p_reference bigint, p_article bigint) returns void language plpgsql as $$
begin
    if p_reference is not null and not exists (select 1 from reference where id = p_reference and article_id = p_article) then
        raise exception 'Ce produit est celui d''un autre article';
    end if;
end $$;

create or replace function verifier_reference() returns trigger language plpgsql as $$
declare
    a         article%rowtype;
    confirme  boolean := coalesce(current_setting('stocks.confirme', true), '') = 'oui';
    neuve     boolean := tg_op = 'INSERT' or (new.actif and not old.actif);
    u         record;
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
    end if;
    return new;
end $$;

create or replace function verifier_codes(p_article bigint, p_reference bigint, p_referentiel bigint, p_codes text[]) returns void language plpgsql as $_$
declare
    i int;
    t text;
    v text;
    autre text;
begin
    for i in 1 .. coalesce(array_length(p_codes, 1), 0) loop
        t := p_codes[i][1];
        v := p_codes[i][2];
        continue when v is null or btrim(v) = '';
        if t in ('gtin', 'cip13', 'ucd13') and not cle_gs1_valide(v) then
            raise exception 'Code % invalide : % (chiffres ou clé de contrôle)', upper(t), v;
        end if;
        if t = 'iud_id' and v ~ '^[0-9]{8,14}$' and not cle_gs1_valide(v) then
            raise exception 'IUD-ID invalide : % (clé de contrôle GS1)', v;
        end if;
        select a.code || ' – ' || a.designation into autre
          from article_code ac join article a on a.id = ac.article_id
         where ac.referentiel_id = p_referentiel and ac.article_id <> p_article and ac.cle = cle_code(t, v)
         limit 1;
        if autre is not null then
            raise exception 'Le code % est déjà porté par l''article % dans ce référentiel (un produit n''appartient qu''à un article)', v, autre;
        end if;
        select r.code || coalesce(' – ' || r.designation, '') into autre
          from article_code ac join reference r on r.id = ac.reference_id
         where ac.article_id = p_article and ac.reference_id <> coalesce(p_reference, 0)
           and ac.cle = cle_code(t, v) and ac.cle not like 'UCD:%'
         limit 1;
        if autre is not null then
            raise exception 'Le code % est déjà celui du produit % de cet article', v, autre;
        end if;
    end loop;
end $_$;

create or replace function verifier_references_article() returns trigger language plpgsql as $$
begin
    if not references_multiples(new.id) and (select count(*) from reference where article_id = new.id and actif) > 1 then
        raise exception 'Cet article a plusieurs produits actifs : désactivez-en d''abord pour n''en garder qu''une';
    end if;
    return null;
end $$;

create or replace function verifier_references_nature() returns trigger language plpgsql as $$
declare
    exemple text;
begin
    if not new.references_multiples then
        select min(a.code) into exemple from article a
         where a.nature = new.code and a.references_multiples is null
           and (select count(*) from reference r where r.article_id = a.id and r.actif) > 1;
        if exemple is not null then
            raise exception 'Des articles de ce type ont plusieurs produits actifs (ex. %) : réglez-les d''abord un par un', exemple;
        end if;
    end if;
    return null;
end $$;

create or replace function deduire_article() returns trigger language plpgsql as $$
declare
    a bigint;
begin
    if tg_table_name <> 'conditionnement' then
        if new.reference_id is null then
            new.reference_id := (select reference_id from conditionnement where id = new.conditionnement_id);
        end if;
    end if;
    new.reference_id := coalesce(new.reference_id, reference_retenue(new.article_id));
    if new.reference_id is null then
        raise exception 'Indiquez l''article ou le produit';
    end if;
    select article_id into a from reference where id = new.reference_id;
    if new.article_id is not null and new.article_id <> a then
        raise exception 'Ce produit est celui d''un autre article';
    end if;
    new.article_id := a;
    if tg_table_name <> 'conditionnement' and coalesce(current_setting('stocks.absorption', true), '') <> 'oui' then
        if exists (select 1 from conditionnement where id = new.conditionnement_id and reference_id <> new.reference_id) then
            raise exception 'Ce conditionnement est celui d''un autre produit de l''article';
        end if;
    end if;
    return new;
end $$;

-- Un article « à risque » dans des services reste un médicament : changer son type pour un type sans les champs
-- médicament est refusé tant qu'il l'est (la règle sur le type lui-même est dans `verifier_risque_nature`).
create function verifier_risque_article() returns trigger language plpgsql as $$
begin
    if new.nature is distinct from old.nature
       and not exists (select 1 from nature n where n.code = new.nature and n.champs_medicament)
       and exists (select 1 from risque_service r where r.article_id = new.id) then
        raise exception '« À risque » ne concerne que les médicaments : cet article l''est dans des services, retirez-le d''abord';
    end if;
    return new;
end $$;
create trigger risque_service after update of nature on article for each row execute function verifier_risque_article();

-- Pluriel des unités : « rouleau » → « rouleaux », « jeu » → « jeux » (sauf bleu, pneu, landau, sarrau).
create or replace function pluriel_fr(t text) returns text language sql immutable as $_$
    select case
        when t ~ '[sxzSXZ]$' then t
        when t ~* '(eau|au|eu)$' and t !~* '(bleu|pneu|landau|sarrau|émeu)$' then t || 'x'
        else t || 's'
    end
$_$;

-- Quantité d'une composition, comparable : « 500,00 mg » = « 500 mg », « 1 g » = « 1000 mg » ; rapportée à sa
-- référence quand c'en est une quantité (« 1000 mg / 100 ml » = « 10 mg / 1 ml » = « 10mg/ml »). Une référence en
-- mots (« une gélule ») n'entre pas : la forme compare déjà. Ce qui ne se lit pas reste tel quel, sans espaces.
create function dosage_comparable(p_dosage text, p_reference text) returns text language plpgsql immutable as $_$
declare
    d text[];
    r text[];
    v numeric;
    u text;
    rv numeric;
    ru text;
begin
    d := regexp_match(lower(btrim(coalesce(p_dosage, ''))), '^([0-9]+(?:[.,][0-9]+)?)\s*([a-zµ]+)?\s*$');
    if d is null then
        return lower(regexp_replace(replace(coalesce(p_dosage, ''), ',', '.'), '\s+', '', 'g'))
               || case when p_reference ~ '[0-9]' then '/' || lower(regexp_replace(replace(p_reference, ',', '.'), '\s+', '', 'g')) else '' end;
    end if;
    v := replace(d[1], ',', '.')::numeric;
    u := coalesce(d[2], '');
    -- Masses en mg, volumes en ml.
    case u
        when 'g' then v := v * 1000; u := 'mg';
        when 'µg', 'microgrammes', 'microgramme', 'mcg' then v := v / 1000; u := 'mg';
        when 'l' then v := v * 1000; u := 'ml';
        else null;
    end case;
    r := regexp_match(lower(btrim(coalesce(p_reference, ''))), '^([0-9]+(?:[.,][0-9]+)?)\s*([a-zµ]+)');
    if r is not null then
        rv := replace(r[1], ',', '.')::numeric;
        ru := r[2];
        case ru
            when 'l' then rv := rv * 1000; ru := 'ml';
            when 'g' then rv := rv * 1000; ru := 'mg';
            else null;
        end case;
        if rv > 0 then
            return trim_scale(round(v / rv, 6))::text || u || '/' || ru;
        end if;
    end if;
    return trim_scale(round(v, 6))::text || u;
end $_$;

-- Composition comparable d'une spécialité : chaque substance (la fraction thérapeutique quand elle existe, pour
-- ne pas distinguer deux sels) et son dosage comparable (`dosage_comparable`).
create or replace function composition_cis(p_cis text) returns text language sql stable as $_$
    select string_agg(distinct x.cle, ' + ' order by x.cle)
      from (select c.code_substance || ' ' || dosage_comparable(c.dosage, c.reference_dosage) as cle
              from ref_composition c
             where c.cis = p_cis
               and (c.nature = 'FT' or not exists (select 1 from ref_composition f where f.cis = c.cis and f.nature = 'FT'
                                                                                     and f.liaison is not distinct from c.liaison))) x
$_$;
