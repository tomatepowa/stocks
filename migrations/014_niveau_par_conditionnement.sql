-- Le niveau appartient au conditionnement du produit, plus à sa forme : un sachet est le niveau 1 d'une poudre
-- (sachet de 5 g, boîte de 10 sachets) mais une boîte est le niveau 1 de gélules en vrac. La forme ne garde qu'un
-- niveau habituel, proposé quand on ne le précise pas. Le conditionnement contient le niveau du dessous du même
-- produit (sinon des unités de stock) ; un niveau plus petit posé à une place prise glisse dessous, et ceux du
-- dessus montent d'un cran. Quand l'emboîtement change, chacun garde ce qu'il contient en unités de stock.

comment on column forme_conditionnement.niveau is 'Niveau habituel, proposé quand on crée un conditionnement de cette forme sans préciser le sien';

create or replace function composer_conditionnement() returns trigger language plpgsql as $$
declare
    d conditionnement%rowtype;
    o conditionnement%rowtype;
    x record;
    q numeric;
begin
    if new.forme_id is null then
        raise exception 'Choisissez la forme du conditionnement (boîte, carton, sachet…)';
    end if;
    if new.nombre is null or new.nombre <= 0 then
        raise exception 'Indiquez combien il en contient';
    end if;
    if tg_op = 'UPDATE' and new.reference_id <> old.reference_id and coalesce(current_setting('stocks.absorption', true), '') <> 'oui' then
        raise exception 'Un conditionnement ne change pas de produit';
    end if;
    if new.niveau is null then
        new.niveau := (select niveau from forme_conditionnement where id = new.forme_id);
    end if;
    if new.niveau not between 1 and 3 then
        raise exception 'Un conditionnement est de niveau 1, 2 ou 3';
    end if;
    select * into d from conditionnement where reference_id = new.reference_id and niveau < new.niveau and id <> coalesce(new.id, 0)
     order by niveau desc limit 1;
    -- Déplacé d'un niveau à l'autre sans changer son nombre : il garde ce qu'il contient en unités de stock.
    if tg_op = 'UPDATE' and new.niveau <> old.niveau and new.nombre = old.nombre then
        q := coalesce(d.quantite, 1);
        if old.quantite % q <> 0 then
            raise exception '« % » contient % unités de stock : pas un nombre entier de « % »', old.libelle, nombre_fr(old.quantite), d.libelle;
        end if;
        new.nombre := old.quantite / q;
    end if;
    select * into o from conditionnement where reference_id = new.reference_id and niveau = new.niveau and id <> coalesce(new.id, 0);
    if found then
        -- Un conditionnement plus petit, d'une autre forme, posé à une place prise : il glisse dessous (sachet sous la
        -- boîte), ceux du dessus montent d'un cran.
        q := new.nombre * coalesce(d.quantite, 1);
        if tg_op = 'INSERT' and o.forme_id <> new.forme_id and q < o.quantite and o.quantite % q = 0 then
            if exists (select 1 from conditionnement where reference_id = new.reference_id and niveau = 3) then
                raise exception 'Ce produit a déjà trois niveaux de conditionnement : « % » ne peut pas glisser sous « % »',
                    decrire_conditionnement(new.forme_id, new.nombre, d.id, new.article_id), o.libelle;
            end if;
            for x in select id from conditionnement where reference_id = new.reference_id and niveau >= new.niveau order by niveau desc loop
                update conditionnement set niveau = niveau + 1 where id = x.id;
            end loop;
        else
            raise exception 'Ce produit a déjà ce niveau de conditionnement (niveau %) : % (modifiez-le, ou choisissez un autre niveau)', new.niveau, o.libelle;
        end if;
    end if;
    new.contenu_id := d.id;
    new.quantite := new.nombre * coalesce(d.quantite, 1);
    new.libelle := decrire_conditionnement(new.forme_id, new.nombre, new.contenu_id, new.article_id);
    return new;
end $$;

-- Les niveaux du dessus suivent. Emboîtement changé (un niveau ajouté, retiré ou déplacé) : chacun garde ce qu'il
-- contient en unités de stock (un carton de 50 se compte désormais en 5 boîtes de 10), s'il en contient un nombre
-- entier. Un nombre changé : les niveaux du dessus gardent leur nombre (le carton de 10 boîtes suit sa boîte).
create or replace function enchainer_niveaux() returns trigger language plpgsql as $$
declare
    ref bigint := coalesce(new.reference_id, old.reference_id);
    d   conditionnement%rowtype;
    x   record;
    q   numeric;
begin
    if pg_trigger_depth() > 1 then
        return null;
    end if;
    if tg_op <> 'UPDATE' or new.niveau <> old.niveau then
        for x in select * from conditionnement where reference_id = ref order by niveau loop
            d := null;
            select * into d from conditionnement where reference_id = ref and niveau < x.niveau order by niveau desc limit 1;
            q := coalesce(d.quantite, 1);
            if x.quantite % q <> 0 then
                raise exception '« % » contient % unités de stock : pas un nombre entier de « % »', x.libelle, nombre_fr(x.quantite), d.libelle;
            end if;
            update conditionnement set nombre = x.quantite / q where id = x.id;
        end loop;
    else
        for x in select id from conditionnement where reference_id = ref order by niveau loop
            update conditionnement set nombre = nombre where id = x.id;
        end loop;
    end if;
    return null;
end $$;
drop trigger enchainer on conditionnement;
create trigger enchainer after insert or update of nombre, forme_id, niveau or delete on conditionnement for each row execute function enchainer_niveaux();

-- Conditionnement d'un produit décrit en toutes lettres : « 14 » (son premier niveau, sinon une boîte de 14),
-- « boîte de 14 », « flacon 1 », « carton de 10 » (10 du niveau du dessous), « carton de 10 boîtes de 14 »,
-- « boîte de 10 sachets de 5 », « 10 x 14 ». Le niveau : celui au-dessus du conditionnement décrit dedans, sinon
-- le niveau habituel de la forme. Retrouvé, sinon créé (un plus petit glisse sous celui qui tient sa place) ; un
-- niveau déjà là, de même forme et d'un autre contenu, est refusé (il se modifie sur sa fiche).
create or replace function conditionnement_texte(p_texte text, p_reference bigint) returns bigint language plpgsql as $$
declare
    m       text[];
    f       text;
    forme   bigint;
    niv     smallint;
    n       numeric;
    reste   text;
    dessous conditionnement%rowtype;
    k       conditionnement%rowtype;
    id_k    bigint;
begin
    if p_reference is null then
        raise exception 'Indiquez l''article ou le produit du conditionnement';
    end if;
    m := regexp_match(coalesce(p_texte, ''), '^\s*(\D*?)\s*(\d+(?:[.,]\d+)?)\s*(.*)$');
    if m is null then
        raise exception 'Décrivez le conditionnement avec son contenu : « boîte de 14 », « carton de 10 boîtes de 14 »…';
    end if;
    n := replace(m[2], ',', '.')::numeric;
    f := btrim(regexp_replace(m[1], '(^|\s)(de|d'')\s*$', '', 'i'));
    -- Ce qui suit le nombre : le niveau contenu s'il a lui-même un nombre, sinon l'unité (ignorée).
    reste := btrim(regexp_replace(m[3], '^(de|d''|x|×|\*)\s*', '', 'i'));
    if reste ~ '\d' then
        -- En deux temps : une requête qui le créerait ne verrait pas le conditionnement créé.
        id_k := conditionnement_texte(reste, p_reference);
        select * into dessous from conditionnement where id = id_k;
        niv := dessous.niveau + 1;
        if niv > 3 then
            raise exception 'Ce produit a déjà trois niveaux de conditionnement : rien ne peut contenir « % »', dessous.libelle;
        end if;
    end if;
    if f <> '' then
        select id, coalesce(niv, niveau) into forme, niv from forme_conditionnement
         where unite_normalisee(f) in (unite_normalisee(libelle), unite_normalisee(coalesce(nullif(btrim(pluriel), ''), libelle)))
         order by actif desc, ordre, id limit 1;
        if forme is null then
            raise exception 'Forme de conditionnement inconnue : « % » (connues : %)', f,
                (select string_agg(lower(libelle), ', ' order by niveau, ordre, id) from forme_conditionnement where actif);
        end if;
    elsif dessous.id is not null then
        -- « 10 x 14 » : une forme habituelle du niveau au-dessus de celui décrit.
        select id into forme from forme_conditionnement
         order by niveau = niv desc, niveau > dessous.niveau desc, niveau, actif desc, ordre, id limit 1;
    else
        -- Un nombre seul : le premier niveau du produit s'il a ce contenu, sinon une boîte.
        select * into k from conditionnement where reference_id = p_reference and niveau = 1;
        if found and k.nombre = n then
            return k.id;
        end if;
        select id, niveau into forme, niv from forme_conditionnement where niveau = 1
         order by unite_normalisee(libelle) = 'boite' desc, actif desc, ordre, id limit 1;
    end if;
    if dessous.id is null then
        -- Sans dire ce qu'elle contient : la même forme déjà là, à n'importe quel niveau.
        select * into k from conditionnement where reference_id = p_reference and forme_id = forme order by niveau limit 1;
        if found then
            if k.nombre = n then
                return k.id;
            end if;
            raise exception 'Ce produit a déjà « % » (niveau %) : modifiez-le sur sa fiche si son contenu a changé', k.libelle, k.niveau;
        end if;
        -- Sinon au-dessus des formes habituellement plus petites (un carton au-dessus d'une boîte de niveau 2) ; à
        -- niveau habituel égal (un sachet et une boîte), le plus petit glisse dessous.
        loop
            select * into k from conditionnement where reference_id = p_reference and niveau = niv;
            exit when not found or (select niveau from forme_conditionnement where id = k.forme_id)
                                   >= (select niveau from forme_conditionnement where id = forme);
            niv := niv + 1;
        end loop;
        if niv > 3 then
            raise exception 'Ce produit a déjà trois niveaux de conditionnement : décrivez ce qu''il contient, ou modifiez un niveau sur sa fiche';
        end if;
    else
        -- À sa place au-dessus du conditionnement décrit dedans.
        select * into k from conditionnement where reference_id = p_reference and niveau = niv;
        if found and k.forme_id = forme and k.nombre = n then
            return k.id;
        end if;
        if found and k.forme_id = forme then
            raise exception 'Ce produit a déjà « % » à ce niveau : modifiez-le sur sa fiche si son contenu a changé', k.libelle;
        end if;
    end if;
    insert into conditionnement (reference_id, forme_id, nombre, niveau) values (p_reference, forme, n, niv) returning id into id_k;
    return id_k;
end $$;
