-- Conditionnements actifs ou non : au fil des années, un fournisseur change sa boîte (de 10 à 20), on garde l'ancienne,
-- inactive, pour l'historique, et la nouvelle prend sa place. Un produit a au plus un conditionnement actif par
-- niveau ; les actifs forment l'emboîtement (chacun contient l'actif du dessous). Un inactif reste figé dans
-- l'emboîtement qu'il avait et n'est plus proposé ; réactivé, il reprend sa place si elle est libre.
-- Un conditionnement jamais commandé ni mouvementé se supprime : ses prix passent au niveau du dessous (le prix à
-- l'unité de stock ne change pas), ses codes-barres disparaissent avec lui. Utilisé, il ne se supprime pas.

alter table conditionnement add column actif boolean not null default true;
comment on column conditionnement.actif is 'Inactif : ancien conditionnement, gardé pour l''historique, plus proposé ni compté dans l''emboîtement';
alter table conditionnement drop constraint conditionnement_niveau;
create unique index conditionnement_niveau on conditionnement (reference_id, niveau) where actif;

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
    -- Inactif : figé dans l'emboîtement qu'il avait ; son libellé suit seulement sa forme et son nombre.
    if not new.actif then
        if tg_op = 'UPDATE' and not old.actif and new.niveau <> old.niveau then
            raise exception 'Un conditionnement inactif ne change pas de niveau : réactivez-le d''abord';
        end if;
        new.quantite := new.nombre * coalesce((select quantite from conditionnement where id = new.contenu_id), 1);
        new.libelle := decrire_conditionnement(new.forme_id, new.nombre, new.contenu_id, new.article_id);
        return new;
    end if;
    select * into d from conditionnement where reference_id = new.reference_id and actif and niveau < new.niveau and id <> coalesce(new.id, 0)
     order by niveau desc limit 1;
    -- Déplacé d'un niveau à l'autre, ou réactivé, sans changer son nombre : il garde ce qu'il contient en unités de stock.
    if tg_op = 'UPDATE' and (new.niveau <> old.niveau or not old.actif) and new.nombre = old.nombre then
        q := coalesce(d.quantite, 1);
        if old.quantite % q <> 0 then
            raise exception '« % » contient % unités de stock : pas un nombre entier de « % »', old.libelle, nombre_fr(old.quantite), d.libelle;
        end if;
        new.nombre := old.quantite / q;
    end if;
    select * into o from conditionnement where reference_id = new.reference_id and actif and niveau = new.niveau and id <> coalesce(new.id, 0);
    if found then
        -- Un conditionnement plus petit, d'une autre forme, posé à une place prise : il glisse dessous (sachet sous la
        -- boîte), ceux du dessus montent d'un cran.
        q := new.nombre * coalesce(d.quantite, 1);
        if tg_op = 'INSERT' and o.forme_id <> new.forme_id and q < o.quantite and o.quantite % q = 0 then
            if exists (select 1 from conditionnement where reference_id = new.reference_id and actif and niveau = 3) then
                raise exception 'Ce produit a déjà trois niveaux de conditionnement : « % » ne peut pas glisser sous « % »',
                    decrire_conditionnement(new.forme_id, new.nombre, d.id, new.article_id), o.libelle;
            end if;
            for x in select id from conditionnement where reference_id = new.reference_id and actif and niveau >= new.niveau order by niveau desc loop
                update conditionnement set niveau = niveau + 1 where id = x.id;
            end loop;
        elsif tg_op = 'UPDATE' and not old.actif then
            raise exception 'Le niveau % de ce produit est pris par « % » : désactivez-le d''abord, ou placez celui-ci à un autre niveau', new.niveau, o.libelle;
        else
            raise exception 'Ce produit a déjà ce niveau de conditionnement (niveau %) : % (modifiez-le, désactivez-le, ou choisissez un autre niveau)', new.niveau, o.libelle;
        end if;
    end if;
    new.contenu_id := d.id;
    new.quantite := new.nombre * coalesce(d.quantite, 1);
    new.libelle := decrire_conditionnement(new.forme_id, new.nombre, new.contenu_id, new.article_id);
    return new;
end $$;

-- Les niveaux actifs du dessus suivent. Emboîtement changé (un niveau ajouté, retiré, déplacé, désactivé ou réactivé) :
-- chacun garde ce qu'il contient en unités de stock, s'il en contient un nombre entier. Un nombre changé : les niveaux
-- du dessus gardent leur nombre (le carton de 10 boîtes suit sa boîte).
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
    if tg_op <> 'UPDATE' or new.niveau <> old.niveau or new.actif <> old.actif then
        for x in select * from conditionnement where reference_id = ref and actif order by niveau loop
            d := null;
            select * into d from conditionnement where reference_id = ref and actif and niveau < x.niveau order by niveau desc limit 1;
            q := coalesce(d.quantite, 1);
            if x.quantite % q <> 0 then
                raise exception '« % » contient % unités de stock : pas un nombre entier de « % »', x.libelle, nombre_fr(x.quantite), d.libelle;
            end if;
            update conditionnement set nombre = x.quantite / q where id = x.id;
        end loop;
    else
        for x in select id from conditionnement where reference_id = ref and actif order by niveau loop
            update conditionnement set nombre = nombre where id = x.id;
        end loop;
    end if;
    return null;
end $$;
drop trigger enchainer on conditionnement;
create trigger enchainer after insert or update of nombre, forme_id, niveau, actif or delete on conditionnement for each row execute function enchainer_niveaux();

-- Supprimer un conditionnement : refusé s'il a été commandé ou mouvementé (l'historique le désigne) ; sinon ses prix
-- passent au niveau du dessous (à l'unité s'il n'y en a pas), ses codes-barres disparaissent avec lui, et un ancien
-- conditionnement qui le contenait contient désormais ce qu'il contenait. La reprise d'un produit vierge (qui déplace
-- d'abord codes et prix) passe outre.
create function supprimer_conditionnement() returns trigger language plpgsql as $$
declare
    n_cmd integer;
    n_mvt integer;
    dessous bigint;
begin
    if pg_trigger_depth() > 1 then
        return old;
    end if;
    select count(*) into n_cmd from commande_ligne where conditionnement_id = old.id;
    select count(*) into n_mvt from mouvement where conditionnement_id = old.id;
    if n_cmd + n_mvt > 0 then
        raise exception '« % » a déjà servi (%) : il ne se supprime pas, l''historique le désigne. Désactivez-le (il ne sera plus proposé), ou corrigez sa forme, son contenu ou son niveau',
            old.libelle, concat_ws(', ', case when n_cmd > 0 then n_cmd || case when n_cmd > 1 then ' lignes de commande' else ' ligne de commande' end end,
                                         case when n_mvt > 0 then n_mvt || case when n_mvt > 1 then ' mouvements' else ' mouvement' end end);
    end if;
    dessous := case when old.actif then (select id from conditionnement where reference_id = old.reference_id and actif and niveau < old.niveau
                                          order by niveau desc limit 1)
                    else old.contenu_id end;
    update article_fournisseur set conditionnement_id = dessous where conditionnement_id = old.id;
    delete from code_barre where conditionnement_id = old.id;
    update conditionnement set contenu_id = old.contenu_id, nombre = nombre * old.nombre where contenu_id = old.id and not actif;
    return old;
end $$;
create trigger a_supprimer before delete on conditionnement for each row execute function supprimer_conditionnement();

-- Les fonctions qui choisissent un conditionnement par son niveau ne voient que les actifs.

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
        select * into k from conditionnement where reference_id = p_reference and niveau = 1 and actif;
        if found and k.nombre = n then
            return k.id;
        end if;
        select id, niveau into forme, niv from forme_conditionnement where niveau = 1
         order by unite_normalisee(libelle) = 'boite' desc, actif desc, ordre, id limit 1;
    end if;
    if dessous.id is null then
        -- Sans dire ce qu'elle contient : la même forme déjà là, à n'importe quel niveau.
        select * into k from conditionnement where reference_id = p_reference and forme_id = forme and actif order by niveau limit 1;
        if found then
            if k.nombre = n then
                return k.id;
            end if;
            raise exception 'Ce produit a déjà « % » (niveau %) : modifiez-le sur sa fiche si son contenu a changé', k.libelle, k.niveau;
        end if;
        -- Sinon au-dessus des formes habituellement plus petites (un carton au-dessus d'une boîte de niveau 2) ; à
        -- niveau habituel égal (un sachet et une boîte), le plus petit glisse dessous.
        loop
            select * into k from conditionnement where reference_id = p_reference and niveau = niv and actif;
            exit when not found or (select niveau from forme_conditionnement where id = k.forme_id)
                                   >= (select niveau from forme_conditionnement where id = forme);
            niv := niv + 1;
        end loop;
        if niv > 3 then
            raise exception 'Ce produit a déjà trois niveaux de conditionnement : décrivez ce qu''il contient, ou modifiez un niveau sur sa fiche';
        end if;
    else
        -- À sa place au-dessus du conditionnement décrit dedans.
        select * into k from conditionnement where reference_id = p_reference and niveau = niv and actif;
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

create or replace function proposer_conditionnements(p_reference bigint) returns bigint language plpgsql as $$
declare
    r reference%rowtype;
    a article%rowtype;
    u record;
    k conditionnement%rowtype;
begin
    select * into r from reference where id = p_reference;
    select * into a from article where id = r.article_id;
    if r.cip13 is null then
        return null;
    end if;
    select (presentation_unites(p.presentation)).* into u from ref_cip p where p.cip13 = r.cip13 limit 1;
    if u.unite is null or u.quantite <= 1 or unite_normalisee(u.unite) <> unite_normalisee(a.unite_stock) then
        return null;
    end if;
    if exists (select 1 from code_barre where article_id = a.id and cle_code(type, valeur) = cle_code('gtin', r.cip13)) then
        return null;
    end if;
    select * into k from conditionnement where reference_id = r.id and niveau = 1 and actif;
    if not found then
        insert into conditionnement (reference_id, forme_id, nombre)
        values (r.id, (select id from forme_conditionnement where niveau = 1
                        order by unite_normalisee(libelle) = 'boite' desc, actif desc, ordre, id limit 1), u.quantite)
        returning * into k;
    elsif k.quantite <> u.quantite then
        return null;
    end if;
    insert into code_barre (reference_id, valeur, type, conditionnement_id, origine) values (r.id, r.cip13, 'gtin', k.id, 'bdpm');
    return k.id;
end $$;

create or replace function conditionnement_defaut(p_article bigint, p_etab bigint, p_fournisseur bigint, p_delivrance boolean) returns bigint language sql stable as $$
    select case when p_delivrance then
        (select k.id from conditionnement k join reference r on r.id = k.reference_id join article a on a.id = r.article_id
          where r.article_id = p_article and r.actif and k.actif and k.niveau = a.niveau_delivrance
          order by r.rang, r.id limit 1)
    else
        (select f.conditionnement_id from article_fournisseur f
          where f.article_id = p_article and f.actif and f.conditionnement_id is not null
            and (f.etablissement_id is null or f.etablissement_id = p_etab)
          order by (f.fournisseur_id = p_fournisseur) desc nulls last, f.etablissement_id is null, f.rang, f.id limit 1)
    end
$$;

create or replace function designer_reference() returns trigger language plpgsql as $$
declare
    n integer;
    r bigint;
begin
    if new.reference_id is null and nullif(btrim(new.gtin), '') is not null then
        select min(reference_id), count(distinct reference_id) into r, n from article_code
         where article_id = new.article_id and reference_id is not null and cle = cle_code('gtin', btrim(new.gtin));
        if n = 1 then new.reference_id := r; end if;
    end if;
    if new.reference_id is null then
        new.reference_id := coalesce(
            (select reference_id from conditionnement where id = new.conditionnement_id),
            (select reference_id from mouvement where id = new.retour_de_id));
    end if;
    if new.reference_id is null and nullif(btrim(new.lot), '') is not null then
        select min(reference_id), count(distinct reference_id) into r, n from lot
         where article_id = new.article_id and lot = btrim(new.lot) and reference_id is not null
           and (nullif(btrim(new.gtin), '') is null or coalesce(gtin, '') = btrim(new.gtin));
        if n = 1 then new.reference_id := r; end if;
    end if;
    if new.reference_id is null and new.type = 'reception' then
        new.reference_id := coalesce(
            (select reference_id from commande_ligne where id = new.commande_ligne_id),
            (select reference_id from prix_en_vigueur(new.article_id, new.fournisseur_id,
                coalesce(new.proprietaire_destination_id, (select etablissement_id from magasin where id = new.magasin_destination_id)))));
    end if;
    if new.reference_id is null then
        select min(id), count(*) into r, n from reference where article_id = new.article_id and actif;
        if n = 1 then new.reference_id := r; end if;
    end if;
    perform exiger_reference(new.reference_id, new.article_id);
    if new.conditionnement_id is not null then
        if not exists (select 1 from conditionnement where id = new.conditionnement_id and article_id = new.article_id) then
            raise exception 'Ce conditionnement est celui d''un autre article';
        end if;
        if new.reference_id is not null
           and exists (select 1 from conditionnement where id = new.conditionnement_id and reference_id <> new.reference_id) then
            raise exception 'Ce conditionnement est celui d''un autre produit de l''article';
        end if;
    elsif new.nombre is not null and new.type in ('sortie', 'retour_service') and new.reference_id is not null then
        new.conditionnement_id := (select k.id from conditionnement k join article a on a.id = new.article_id
                                    where k.reference_id = new.reference_id and k.niveau = a.niveau_delivrance and k.actif);
    end if;
    return new;
end $$;
