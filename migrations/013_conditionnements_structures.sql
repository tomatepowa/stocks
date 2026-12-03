-- Conditionnements décrits plutôt que nommés : une forme (boîte, carton, sachet… paramétrable), un
-- nombre, et ce qu'elle contient (l'unité de stock, ou un autre conditionnement du même article). Le
-- libellé et le nombre d'unités de stock contenues sont calculés par la base :
--   Boîte · 10 · (unité de stock compresse)  → « Boîte de 10 compresses », 10
--   Carton · 5 · Boîte de 10 compresses      → « Carton de 5 boîtes de 10 compresses », 50
-- Fini les libellés libres (« bte 10 », « Boite de 10 », « carton ») qui se ressemblent sans se reconnaître.

create table forme_conditionnement (
    id       bigserial primary key,
    libelle  text not null unique check (btrim(libelle) <> ''),
    pluriel  text,
    ordre    integer not null default 0,
    actif    boolean not null default true
);
create trigger journal after insert or update or delete on forme_conditionnement for each row execute function journaliser();
comment on column forme_conditionnement.pluriel is 'Vide : le libellé suivi d''un « s » (sauf s, x, z final)';

insert into forme_conditionnement (libelle, ordre) values
    ('Boîte', 10), ('Carton', 20), ('Sachet', 30), ('Paquet', 40), ('Étui', 50), ('Plaquette', 60),
    ('Flacon', 70), ('Rouleau', 80), ('Bidon', 90), ('Colis', 100), ('Lot', 110), ('Palette', 120);

-- Pluriel simple : « boîte » → « boîtes », « colis » → « colis ».
create function pluriel_fr(t text) returns text language sql immutable as $$
    select case when t ~ '[sxzSXZ]$' then t else t || 's' end
$$;

-- Nombre à la française, sans zéros inutiles : 10.000 → « 10 », 2.500 → « 2,5 ».
create function nombre_fr(n numeric) returns text language sql immutable as $$
    select case when n = trunc(n) then trunc(n)::text
                else replace(rtrim(n::text, '0'), '.', ',') end
$$;

-- Description d'un conditionnement, au singulier ou au pluriel (quand il est contenu par plusieurs).
create function decrire_conditionnement(p_forme bigint, p_nombre numeric, p_contenu bigint, p_article bigint,
                                        p_pluriel boolean default false)
returns text language plpgsql stable as $$
declare
    f   forme_conditionnement%rowtype;
    c   conditionnement%rowtype;
    nom text;
    u   text;
begin
    select * into f from forme_conditionnement where id = p_forme;
    nom := case when p_pluriel then coalesce(nullif(btrim(f.pluriel), ''), pluriel_fr(f.libelle)) else f.libelle end;
    if p_contenu is null then
        select btrim(unite_stock) into u from article where id = p_article;
        return nom || ' de ' || nombre_fr(p_nombre) || ' ' || case when p_nombre > 1 then pluriel_fr(u) else u end;
    end if;
    select * into c from conditionnement where id = p_contenu;
    u := decrire_conditionnement(c.forme_id, c.nombre, c.contenu_id, p_article, p_nombre > 1);
    return nom || ' de ' || nombre_fr(p_nombre) || ' ' || lower(left(u, 1)) || substr(u, 2);
end $$;

alter table conditionnement
    add column forme_id   bigint references forme_conditionnement,
    add column nombre     numeric(12, 3) check (nombre > 0),
    add column contenu_id bigint references conditionnement,
    add column complement text;
comment on column conditionnement.nombre is 'Nombre d''unités de stock, ou de conditionnements contenus (contenu_id)';
comment on column conditionnement.complement is 'Complément libre ajouté au libellé : hospitalier, stérile, modèle…';

-- Reprise des conditionnements existants : la forme d'après le premier mot du libellé ; sinon « Lot »,
-- l'ancien libellé gardé en précision.
update conditionnement k set
    nombre = k.quantite,
    forme_id = coalesce(
        (select f.id from forme_conditionnement f
          where unite_normalisee(f.libelle) = unite_normalisee(split_part(btrim(k.libelle), ' ', 1))),
        (select f.id from forme_conditionnement f where f.libelle = 'Lot'));
update conditionnement k set complement = k.libelle
 where forme_id = (select f.id from forme_conditionnement f where f.libelle = 'Lot')
   and unite_normalisee(split_part(btrim(k.libelle), ' ', 1)) <> 'lot';
alter table conditionnement alter column forme_id set not null, alter column nombre set not null;

-- Libellé et contenu calculés ; contenu du même article, sans boucle ; doublon refusé clairement.
create function composer_conditionnement() returns trigger language plpgsql as $$
declare
    c       conditionnement%rowtype;
    p       bigint;
    n       integer := 0;
begin
    new.complement := nullif(btrim(new.complement), '');
    if new.forme_id is null then
        raise exception 'Choisissez la forme du conditionnement (boîte, carton, sachet…)';
    end if;
    if new.nombre is null or new.nombre <= 0 then
        raise exception 'Indiquez combien il en contient';
    end if;
    if new.contenu_id is null then
        new.quantite := new.nombre;
    else
        if new.contenu_id = new.id then
            raise exception 'Un conditionnement ne se contient pas lui-même';
        end if;
        select * into c from conditionnement where id = new.contenu_id;
        if c.article_id is distinct from new.article_id then
            raise exception 'Ce conditionnement est celui d''un autre article';
        end if;
        p := c.contenu_id;
        while p is not null and n < 50 loop
            if p = new.id then
                raise exception 'Boucle : ce conditionnement contient déjà celui-ci';
            end if;
            select contenu_id into p from conditionnement where id = p;
            n := n + 1;
        end loop;
        new.quantite := new.nombre * c.quantite;
    end if;
    new.libelle := decrire_conditionnement(new.forme_id, new.nombre, new.contenu_id, new.article_id)
                   || coalesce(' (' || new.complement || ')', '');
    if exists (select 1 from conditionnement
                where article_id = new.article_id and fournisseur_id is not distinct from new.fournisseur_id
                  and libelle = new.libelle and id <> coalesce(new.id, 0)) then
        raise exception 'Cet article a déjà ce conditionnement : %', new.libelle
            using hint = 'Ajoutez une précision pour les distinguer, ou rendez-le propre à un fournisseur';
    end if;
    return new;
end $$;
create trigger a_composer before insert or update on conditionnement
    for each row execute function composer_conditionnement();

-- Déduit de la BDPM : devient une saisie (vérifiée) dès qu'on change sa description.
create or replace function conditionnement_verifie() returns trigger language plpgsql as $$
begin
    if new.origine = old.origine and (new.forme_id, new.nombre, new.contenu_id, new.complement)
                                     is distinct from (old.forme_id, old.nombre, old.contenu_id, old.complement) then
        new.origine := 'saisie';
    end if;
    if new.article_id <> old.article_id then
        raise exception 'Un conditionnement ne change pas d''article';
    end if;
    return new;
end $$;

-- Le contenu d'une boîte change : les cartons qui la contiennent suivent (libellé et unités).
create function propager_conditionnement() returns trigger language plpgsql as $$
begin
    if (new.quantite, new.libelle) is distinct from (old.quantite, old.libelle) then
        update conditionnement set nombre = nombre where contenu_id = new.id;
    end if;
    return null;
end $$;
create trigger propager after update on conditionnement
    for each row execute function propager_conditionnement();

-- L'unité de stock de l'article change (avant tout mouvement) : les libellés suivent.
create function libelles_conditionnements() returns trigger language plpgsql as $$
begin
    update conditionnement set nombre = nombre where article_id = new.id and contenu_id is null;
    return null;
end $$;
create trigger libelles_conditionnements after update of unite_stock on article
    for each row execute function libelles_conditionnements();

-- Libellés existants recalculés (les conditionnements simples d'abord, les cartons suivent).
update conditionnement set nombre = nombre where contenu_id is null;

-- Boîte déduite de la BDPM : forme « Boîte » (ou la première forme), libellé calculé.
create or replace function proposer_conditionnements(p_article bigint) returns bigint language plpgsql as $$
declare
    a article%rowtype;
    u record;
    id_c bigint;
begin
    select * into a from article where id = p_article;
    if a.cip13 is null then
        return null;
    end if;
    select (presentation_unites(p.presentation)).* into u from ref_cip p where p.cip13 = a.cip13 limit 1;
    if u.unite is null or u.quantite <= 1 or unite_normalisee(u.unite) <> unite_normalisee(a.unite_stock) then
        return null;
    end if;
    if exists (select 1 from conditionnement where article_id = p_article and origine = 'bdpm')
       or exists (select 1 from code_barre where article_id = p_article and cle_code(type, valeur) = cle_code('gtin', a.cip13))
       or exists (select 1 from conditionnement where article_id = p_article and contenu_id is null
                     and fournisseur_id is null and nombre = u.quantite) then
        return null;
    end if;
    insert into conditionnement (article_id, forme_id, nombre, origine)
    values (p_article,
            coalesce((select id from forme_conditionnement where unite_normalisee(libelle) = 'boite' limit 1),
                     (select id from forme_conditionnement order by actif desc, ordre, id limit 1)),
            u.quantite, 'bdpm')
    returning id into id_c;
    insert into code_barre (article_id, valeur, type, conditionnement_id) values (p_article, a.cip13, 'gtin', id_c);
    if a.conditionnement_achat_id is null then
        update article set conditionnement_achat_id = id_c where id = p_article;
    end if;
    return id_c;
end $$;
