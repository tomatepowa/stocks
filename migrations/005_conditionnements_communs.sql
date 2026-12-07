-- Conditionnements communs à tout le groupe.
--
-- « Boîte de 14 », « Carton de 10 boîtes de 14 » n'existent qu'une fois : ils ne dépendent ni d'un article, ni
-- d'un produit, ni d'un fournisseur. Leur contenu se compte en unités de stock de l'article qui s'en sert
-- (14 comprimés, 14 compresses). On les tape directement (« boîte de 14 », « 14 ») : la base les retrouve ou
-- les crée. Une fois créé, un conditionnement ne change plus ; pour un autre contenu, on en choisit un autre.
--
-- Ce qui est propre à un produit reste au produit :
--   code_barre           ce CIP ou ce GTIN, de ce produit, est sur la boîte de 14 (origine « bdpm » : à vérifier)
--   article_fournisseur  ce fournisseur vend ce produit en boîte de 14
--   article              la boîte délivrée aux services (conditionnement_delivrance_id), une par article

-- ============================================================================
-- 1. Les boîtes de même description fusionnent
-- ============================================================================

alter table conditionnement disable trigger user;
alter table article_fournisseur disable trigger user;
alter table code_barre disable trigger user;
alter table commande_ligne disable trigger user;
alter table mouvement disable trigger user;
alter table article disable trigger user;

-- Origine BDPM : désormais portée par le code-barres (le CIP lu dans la présentation officielle).
alter table code_barre add column origine text not null default 'saisie' check (origine in ('saisie', 'bdpm'));
update code_barre b set origine = 'bdpm'
  from conditionnement k where k.id = b.conditionnement_id and k.origine = 'bdpm' and k.reference_id = b.reference_id;

-- Délivrance : la boîte cochée du produit retenu devient celle de l'article.
alter table article add column conditionnement_delivrance_id bigint references conditionnement;
update article a set conditionnement_delivrance_id = (
    select k.id from conditionnement k join reference r on r.id = k.reference_id
     where r.article_id = a.id and k.delivrance and k.actif
     order by r.actif desc, r.rang, r.id limit 1);

-- Chaque boîte désigne la première de même forme, même nombre et même contenu (le contenu étant lui-même fusionné).
alter table conditionnement add column cible bigint;
update conditionnement k set cible = x.m
  from (select id, min(id) over (partition by forme_id, nombre) as m from conditionnement where contenu_id is null) x
 where x.id = k.id;
do $$
begin
    loop
        update conditionnement k set cible = x.m
          from (select k2.id, min(k2.id) over (partition by k2.forme_id, k2.nombre, c.cible) as m
                  from conditionnement k2 join conditionnement c on c.id = k2.contenu_id
                 where k2.cible is null and c.cible is not null) x
         where x.id = k.id;
        exit when not found;
    end loop;
end $$;
update conditionnement set cible = id where cible is null;

update conditionnement k set contenu_id = c.cible from conditionnement c where c.id = k.contenu_id and c.cible <> c.id;
update conditionnement k set actif = true where k.cible = k.id and exists (select 1 from conditionnement o where o.cible = k.id and o.actif);
update article_fournisseur x set conditionnement_id = k.cible from conditionnement k where k.id = x.conditionnement_id and k.cible <> k.id;
update code_barre x set conditionnement_id = k.cible from conditionnement k where k.id = x.conditionnement_id and k.cible <> k.id;
update commande_ligne x set conditionnement_id = k.cible from conditionnement k where k.id = x.conditionnement_id and k.cible <> k.id;
update mouvement x set conditionnement_id = k.cible from conditionnement k where k.id = x.conditionnement_id and k.cible <> k.id;
update article x set conditionnement_delivrance_id = k.cible from conditionnement k where k.id = x.conditionnement_delivrance_id and k.cible <> k.id;
delete from conditionnement where id <> cible;

-- ============================================================================
-- 2. La table devient un catalogue
-- ============================================================================

drop trigger a_article on conditionnement;
drop trigger a_composer on conditionnement;
drop trigger b_figer on conditionnement;
drop trigger c_delivrance on conditionnement;
drop trigger propager on conditionnement;
drop trigger verifie on conditionnement;
drop trigger libelles_conditionnements on article;
drop trigger conditionnement on article_fournisseur;
drop trigger conditionnement on code_barre;
drop trigger conditionnement_fournisseur on article_fournisseur;
drop function figer_conditionnement();
drop function conditionnement_commande(bigint);
drop function propager_conditionnement();
drop function libelles_conditionnements();
drop function conditionnement_verifie();
drop function une_delivrance();
drop function verifier_conditionnement_lien();
drop function verifier_conditionnement_fournisseur();

drop index conditionnement_delivrance;
drop index conditionnement_article;
alter table conditionnement drop constraint conditionnement_unique;
alter table conditionnement drop column cible, drop column article_id, drop column reference_id, drop column complement,
                            drop column origine, drop column delivrance;

-- Description d'un conditionnement, au singulier ou au pluriel (quand il est contenu par plusieurs). Avec un
-- article, l'unité de stock termine la phrase (boîte de 14 comprimés) ; sans, elle est sous-entendue (boîte de 14).
create or replace function decrire_conditionnement(p_forme bigint, p_nombre numeric, p_contenu bigint, p_article bigint, p_pluriel boolean default false) returns text language plpgsql stable as $$
declare
    f   forme_conditionnement%rowtype;
    c   conditionnement%rowtype;
    nom text;
    u   text;
begin
    select * into f from forme_conditionnement where id = p_forme;
    nom := case when p_pluriel then coalesce(nullif(btrim(f.pluriel), ''), pluriel_fr(f.libelle)) else f.libelle end;
    if p_contenu is null then
        select nullif(btrim(unite_stock), '') into u from article where id = p_article;
        return nom || ' de ' || nombre_fr(p_nombre) || coalesce(' ' || case when p_nombre > 1 then pluriel_fr(u) else u end, '');
    end if;
    select * into c from conditionnement where id = p_contenu;
    u := decrire_conditionnement(c.forme_id, c.nombre, c.contenu_id, p_article, p_nombre > 1);
    return nom || ' de ' || nombre_fr(p_nombre) || ' ' || lower(left(u, 1)) || substr(u, 2);
end $$;

-- Libellé d'un conditionnement pour un article donné : avec son unité de stock.
create function libelle_conditionnement(p_cond bigint, p_article bigint) returns text language sql stable as $$
    select decrire_conditionnement(k.forme_id, k.nombre, k.contenu_id, p_article) from conditionnement k where k.id = p_cond
$$;

update conditionnement set libelle = decrire_conditionnement(forme_id, nombre, contenu_id, null);
alter table conditionnement add constraint conditionnement_unique unique nulls not distinct (forme_id, nombre, contenu_id);

-- Libellé et contenu calculés ; une description déjà connue est refusée (on la choisit).
create or replace function composer_conditionnement() returns trigger language plpgsql as $$
declare
    q numeric;
begin
    if new.forme_id is null then
        raise exception 'Choisissez la forme du conditionnement (boîte, carton, sachet…)';
    end if;
    if new.nombre is null or new.nombre <= 0 then
        raise exception 'Indiquez combien il en contient';
    end if;
    if new.contenu_id is null then
        new.quantite := new.nombre;
    else
        select quantite into q from conditionnement where id = new.contenu_id;
        new.quantite := new.nombre * q;
    end if;
    new.libelle := decrire_conditionnement(new.forme_id, new.nombre, new.contenu_id, null);
    if exists (select 1 from conditionnement where forme_id = new.forme_id and nombre = new.nombre
                  and contenu_id is not distinct from new.contenu_id and id <> coalesce(new.id, 0)) then
        raise exception 'Le conditionnement « % » existe déjà : choisissez-le', new.libelle;
    end if;
    return new;
end $$;
create trigger a_composer before insert on conditionnement for each row execute function composer_conditionnement();

-- Un conditionnement ne change pas : ce qui l'utilise (prix, codes-barres, commandes) compte sur son contenu.
create function conditionnement_fixe() returns trigger language plpgsql as $$
begin
    raise exception 'Le conditionnement « % » ne change pas : choisissez-en un autre, ou tapez sa description (boîte de 14…)', old.libelle;
end $$;
create trigger a_fixe before update of forme_id, nombre, contenu_id on conditionnement for each row
    when ((old.forme_id, old.nombre, old.contenu_id) is distinct from (new.forme_id, new.nombre, new.contenu_id))
    execute function conditionnement_fixe();

-- Le conditionnement de cette description : retrouvé, sinon créé.
create function conditionnement_trouver(p_forme bigint, p_nombre numeric, p_contenu bigint) returns bigint language plpgsql as $$
declare
    k bigint;
begin
    select id into k from conditionnement where forme_id = p_forme and nombre = p_nombre and contenu_id is not distinct from p_contenu;
    if k is null then
        insert into conditionnement (forme_id, nombre, contenu_id) values (p_forme, p_nombre, p_contenu) returning id into k;
    end if;
    return k;
end $$;

-- Conditionnement décrit en toutes lettres : « 14 » (boîte de 14), « boîte de 14 », « flacon 1 »,
-- « carton de 10 boîtes de 14 », « carton de 10 x 14 ». Retrouvé, sinon créé.
create function conditionnement_texte(p_texte text) returns bigint language plpgsql as $$
declare
    m     text[];
    f     text;
    forme bigint;
    reste text;
begin
    m := regexp_match(coalesce(p_texte, ''), '^\s*(\D*?)\s*(\d+(?:[.,]\d+)?)\s*(.*)$');
    if m is null then
        raise exception 'Décrivez le conditionnement avec son contenu : « boîte de 14 », « carton de 10 boîtes de 14 »…';
    end if;
    f := btrim(regexp_replace(m[1], '(^|\s)(de|d'')\s*$', '', 'i'));
    if f = '' then
        select id into forme from forme_conditionnement where unite_normalisee(libelle) = 'boite' limit 1;
        forme := coalesce(forme, (select id from forme_conditionnement order by actif desc, ordre, id limit 1));
    else
        select id into forme from forme_conditionnement
         where unite_normalisee(f) in (unite_normalisee(libelle), unite_normalisee(coalesce(nullif(btrim(pluriel), ''), libelle)))
         order by actif desc, ordre, id limit 1;
        if forme is null then
            raise exception 'Forme de conditionnement inconnue : « % » (connues : %)', f,
                (select string_agg(lower(libelle), ', ' order by ordre, id) from forme_conditionnement where actif);
        end if;
    end if;
    -- Ce qui suit le nombre : le conditionnement contenu s'il a lui-même un nombre, sinon l'unité (ignorée).
    reste := btrim(regexp_replace(m[3], '^(de|d''|x|×|\*)\s*', '', 'i'));
    return conditionnement_trouver(forme, replace(m[2], ',', '.')::numeric,
                                   case when reste ~ '\d' then conditionnement_texte(reste) end);
end $$;

-- Conditionnements connus d'un article : ceux de ses prix, codes-barres, commandes et mouvements, sa délivrance,
-- et ce qu'ils contiennent (la boîte d'un carton).
create function conditionnements_article(p_article bigint) returns setof bigint language sql stable as $$
    with recursive k(id) as (
        select conditionnement_id from article_fournisseur where article_id = p_article and conditionnement_id is not null
        union select conditionnement_id from code_barre where article_id = p_article and conditionnement_id is not null
        union select conditionnement_id from commande_ligne where article_id = p_article and conditionnement_id is not null
        union select conditionnement_id from mouvement where article_id = p_article and conditionnement_id is not null
        union select conditionnement_delivrance_id from article where id = p_article and conditionnement_delivrance_id is not null
        union select c.contenu_id from conditionnement c join k on k.id = c.id where c.contenu_id is not null
    )
    select id from k
$$;

-- ============================================================================
-- 3. Ce qui désignait la boîte d'un produit ou d'un article
-- ============================================================================

-- Produit déduit : celui donné, sinon le produit retenu de l'article. L'article se déduit toujours du produit.
create or replace function deduire_article() returns trigger language plpgsql as $$
declare
    a bigint;
begin
    new.reference_id := coalesce(new.reference_id, reference_retenue(new.article_id));
    if new.reference_id is null then
        raise exception 'Indiquez l''article ou le produit (référence)';
    end if;
    select article_id into a from reference where id = new.reference_id;
    if new.article_id is not null and new.article_id <> a then
        raise exception 'Cette référence est celle d''un autre article';
    end if;
    new.article_id := a;
    return new;
end $$;

create or replace function verifier_code_barre() returns trigger language plpgsql as $$
begin
    new.valeur := btrim(new.valeur);
    if tg_op = 'UPDATE' and new.origine = 'bdpm' and new.conditionnement_id is distinct from old.conditionnement_id then
        new.origine := 'saisie';
    end if;
    if coalesce(current_setting('stocks.absorption', true), '') = 'oui' then
        return new;
    end if;
    perform verifier_codes(new.article_id, new.reference_id, (select referentiel_id from article where id = new.article_id),
                           array[[new.type, new.valeur]]);
    return new;
end $$;

create or replace function absorber_produit_vierge() returns trigger language plpgsql as $$
declare
    v      bigint;
    rang_v integer;
begin
    if reference_vierge(new) or not new.actif then
        return null;
    end if;
    select id, rang into v, rang_v from reference
     where article_id = new.article_id and id <> new.id and reference_absorbable(id)
     order by rang, id limit 1;
    if v is null then
        return null;
    end if;
    perform set_config('stocks.absorption', 'oui', true);
    update code_barre set reference_id = new.id where reference_id = v;
    update article_fournisseur set reference_id = new.id where reference_id = v;
    perform set_config('stocks.absorption', '', true);
    delete from reference where id = v;
    if rang_v = 1 then
        update reference set rang = 1 where id = new.id;
    end if;
    return null;
end $$;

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
        new.reference_id := (select reference_id from mouvement where id = new.retour_de_id);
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
    return new;
end $$;

create or replace function reference_commande_ligne() returns trigger language plpgsql as $$
declare
    c commande%rowtype;
begin
    select * into c from commande where id = new.commande_id;
    if tg_op = 'UPDATE' and new.reference_id is distinct from old.reference_id and c.statut <> 'brouillon' then
        raise exception 'Commande déjà validée : ses lignes ne changent plus';
    end if;
    if new.reference_id is null then
        new.reference_id := coalesce(
            (select reference_id from prix_en_vigueur(new.article_id, c.fournisseur_id, c.etablissement_id)),
            reference_retenue(new.article_id));
    end if;
    perform exiger_reference(new.reference_id, new.article_id);
    return new;
end $$;

create or replace function verifier_commande_ligne() returns trigger language plpgsql as $$
declare
    c    commande%rowtype;
    a    article%rowtype;
    circ text;
    prix article_fournisseur%rowtype;
begin
    if tg_op = 'DELETE' then
        select * into c from commande where id = old.commande_id;
        -- Introuvable : c'est la commande entière qui est supprimée.
        if found and c.statut <> 'brouillon' then
            raise exception 'Commande déjà validée : soldez la ligne au lieu de la supprimer';
        end if;
        return old;
    end if;
    select * into c from commande where id = new.commande_id for update;
    if tg_op = 'UPDATE' and c.statut <> 'brouillon' then
        if (new.commande_id, new.article_id, new.conditionnement_id, new.nombre, new.prix_unitaire)
           is distinct from (old.commande_id, old.article_id, old.conditionnement_id, old.nombre, old.prix_unitaire) then
            raise exception 'Commande déjà validée : ses lignes ne changent plus (remettez-la en préparation si rien n''est reçu)';
        end if;
        -- Contenu du conditionnement figé à la validation.
        new.contenance := old.contenance;
        new.quantite := old.quantite;
        return new;
    end if;
    if c.statut <> 'brouillon' then
        raise exception 'Commande déjà validée : faites une nouvelle commande';
    end if;
    select * into a from article where id = new.article_id;
    select circuit into circ from nature where code = a.nature;
    if not article_utilisable(a.id, c.etablissement_id) then
        raise exception 'L''établissement n''utilise pas l''article %', a.code;
    end if;
    if (select type from magasin where id = c.magasin_id) <> (case when circ = 'economat' then 'economat' else 'pui' end) then
        raise exception 'L''article % ne se reçoit pas dans ce type de magasin', a.code;
    end if;
    if coalesce(parametre_texte('commande_stupefiants_a_part'), 'oui') = 'oui' and exists (
        select 1 from commande_ligne l join article x on x.id = l.article_id
         where l.commande_id = c.id and l.id <> new.id
           and (x.liste in ('stupefiant', 'assimile_stupefiant')) <> (a.liste in ('stupefiant', 'assimile_stupefiant'))) then
        raise exception 'Les stupéfiants se commandent à part (% ne va pas avec le reste de la commande)', a.code;
    end if;
    new.contenance := coalesce((select quantite from conditionnement where id = new.conditionnement_id), 1);
    new.quantite := new.nombre * new.contenance;
    if tg_op = 'INSERT' then
        select * into prix from prix_en_vigueur(new.article_id, c.fournisseur_id, c.etablissement_id);
        new.prix_unitaire := coalesce(new.prix_unitaire, prix.prix_unitaire_ht);
        new.reference_fournisseur := coalesce(new.reference_fournisseur, prix.reference_fournisseur);
    end if;
    return new;
end $$;

drop function exiger_conditionnement(bigint, bigint);

-- Conditionnement proposé pour un mouvement. Achat : la boîte du prix de ce fournisseur (de l'établissement,
-- sinon du groupe), sinon celle du prix principal. Délivrance : celle de l'article, sinon l'unité de stock.
create or replace function conditionnement_defaut(p_article bigint, p_etab bigint, p_fournisseur bigint, p_delivrance boolean) returns bigint language sql stable as $$
    select case when p_delivrance then
        (select conditionnement_delivrance_id from article where id = p_article)
    else
        (select f.conditionnement_id from article_fournisseur f
          where f.article_id = p_article and f.actif and f.conditionnement_id is not null
            and (f.etablissement_id is null or f.etablissement_id = p_etab)
          order by (f.fournisseur_id = p_fournisseur) desc nulls last, f.etablissement_id is null, f.rang, f.id limit 1)
    end
$$;

-- Boîte de la BDPM pour un produit avec un CIP : le CIP devient le code-barres de la boîte commune de ce contenu
-- (« boîte de 30 »), marqué à vérifier.
create or replace function proposer_conditionnements(p_reference bigint) returns bigint language plpgsql as $$
declare
    r reference%rowtype;
    a article%rowtype;
    u record;
    id_c bigint;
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
    id_c := conditionnement_trouver(
        coalesce((select id from forme_conditionnement where unite_normalisee(libelle) = 'boite' limit 1),
                 (select id from forme_conditionnement order by actif desc, ordre, id limit 1)),
        u.quantite, null);
    insert into code_barre (reference_id, valeur, type, conditionnement_id, origine) values (r.id, r.cip13, 'gtin', id_c, 'bdpm');
    return id_c;
end $$;

-- Mouvement : un conditionnement est commun à tous les articles ; son contenu se compte dans l'unité de stock de l'article.
create or replace function appliquer_mouvement() returns trigger language plpgsql as $$
declare
    art        article%rowtype;
    src        magasin%rowtype;
    dst        magasin%rowtype;
    entree     boolean;
    sortie     boolean;
    stup       boolean;
    prop_src   bigint;
    prop_dst   bigint;
    uf_etab    bigint;
    n          integer;
    dispo      numeric;
    pump_src   numeric;
    pump_dst   numeric;
    qte_dst    numeric;
    lot_ligne  lot%rowtype;
    nat        nature%rowtype;
begin
    sortie := new.type in ('transfert', 'deplacement', 'sortie', 'retour_fournisseur', 'destruction', 'inventaire_moins');
    entree := new.type in ('reception', 'transfert', 'deplacement', 'retour_service', 'inventaire_plus');
    select * into art from article where id = new.article_id;
    select * into nat from nature where code = art.nature;
    stup := art.liste in ('stupefiant', 'assimile_stupefiant');
    new.hors_regle := false;
    new.cession := false;
    new.lot := nullif(btrim(new.lot), '');
    new.numero_serie := nullif(btrim(new.numero_serie), '');
    new.gtin := nullif(btrim(new.gtin), '');

    -- Saisie en conditionnements (boîtes, cartons…) : convertie en unité de stock. Conditionnement
    -- choisi (commun à tout le groupe), sinon celui du prix du fournisseur, ou la délivrance de l'article ;
    -- son contenu est recopié sur le mouvement.
    new.contenance := null;
    if new.nombre is not null or new.prix_achat is not null then
        new.conditionnement_id := coalesce(new.conditionnement_id,
            conditionnement_defaut(new.article_id,
                (select etablissement_id from magasin where id = coalesce(new.magasin_destination_id, new.magasin_source_id)),
                new.fournisseur_id, new.type in ('sortie', 'retour_service')));
        if new.conditionnement_id is null then
            raise exception 'Aucun conditionnement par défaut pour cet article : choisissez-en un, ou saisissez la quantité en unité de stock';
        end if;
        select quantite into new.contenance from conditionnement where id = new.conditionnement_id;
    else
        new.conditionnement_id := null;
    end if;
    if new.nombre is not null then
        new.quantite := new.nombre * new.contenance;
    end if;
    if new.prix_achat is not null then
        new.prix_unitaire := round(new.prix_achat / new.contenance, 4);
    end if;
    if new.quantite is null or new.quantite <= 0 then
        raise exception 'Quantité obligatoire (en unité de stock, ou en nombre de conditionnements)';
    end if;

    -- Champs attendus selon le type.
    if sortie and new.magasin_source_id is null then raise exception 'Magasin de départ obligatoire pour ce mouvement'; end if;
    if entree and new.magasin_destination_id is null then raise exception 'Magasin d''arrivée obligatoire pour ce mouvement'; end if;
    if not sortie then new.magasin_source_id := null; new.emplacement_source_id := null; new.proprietaire_id := null; end if;
    if not entree then new.magasin_destination_id := null; new.emplacement_destination_id := null; new.proprietaire_destination_id := null; end if;
    if new.type = 'reception' and (new.fournisseur_id is null or new.prix_unitaire is null) then
        raise exception 'Une réception indique le fournisseur et le prix unitaire';
    end if;
    if new.type = 'retour_fournisseur' and new.fournisseur_id is null then raise exception 'Fournisseur obligatoire pour un retour'; end if;
    if new.type in ('sortie', 'retour_service') and new.uf_id is null then raise exception 'UF obligatoire pour une sortie ou un retour de service'; end if;
    if new.type in ('destruction', 'inventaire_plus', 'inventaire_moins') and coalesce(btrim(new.motif), '') = '' then
        raise exception 'Motif obligatoire pour une destruction ou un écart d''inventaire';
    end if;
    if new.type = 'transfert' and new.magasin_source_id = new.magasin_destination_id then
        raise exception 'Un transfert change de magasin : pour changer d''emplacement, faites un déplacement';
    end if;
    if new.type = 'deplacement' and (new.magasin_source_id <> new.magasin_destination_id
        or new.emplacement_source_id is not distinct from new.emplacement_destination_id) then
        raise exception 'Un déplacement reste dans le même magasin et change d''emplacement';
    end if;
    select * into src from magasin where id = new.magasin_source_id;
    select * into dst from magasin where id = new.magasin_destination_id;
    if new.emplacement_source_id is not null
       and not exists (select 1 from emplacement where id = new.emplacement_source_id and magasin_id = new.magasin_source_id) then
        raise exception 'L''emplacement de départ n''appartient pas au magasin de départ';
    end if;
    if new.emplacement_destination_id is not null
       and not exists (select 1 from emplacement where id = new.emplacement_destination_id and magasin_id = new.magasin_destination_id) then
        raise exception 'L''emplacement d''arrivée n''appartient pas au magasin d''arrivée';
    end if;

    -- N° de série : une seule unité, et jamais deux fois en stock.
    if new.numero_serie is not null then
        if new.quantite <> 1 then
            raise exception 'Un n° de série désigne une seule unité : quantité 1';
        end if;
        if new.type in ('reception', 'inventaire_plus', 'retour_service')
           and exists (select 1 from stock where article_id = new.article_id and numero_serie = new.numero_serie) then
            raise exception 'Le n° de série % de cet article est déjà en stock (%)', new.numero_serie,
                (select string_agg(distinct m.code || ' – ' || m.libelle, ', ') from stock s join magasin m on m.id = s.magasin_id
                  where s.article_id = new.article_id and s.numero_serie = new.numero_serie);
        end if;
    end if;

    -- Lots : un lot (article, GTIN, n°) a une seule péremption. Reprise si elle manque, refus si elle
    -- diffère, complétée (registre et stock) si elle était inconnue ; lot nouveau enregistré à l'entrée.
    if new.lot is not null then
        if new.gtin is null then
            -- Plusieurs fabricants ont ce n° de lot : la péremption ou le GTIN départage.
            select count(distinct coalesce(peremption, 'infinity')) into n from lot
             where article_id = new.article_id and lot = new.lot
               and (new.peremption is null or peremption is null or peremption = new.peremption);
            if n > 1 then
                raise exception 'Le lot % existe chez plusieurs fabricants de cet article : indiquez le GTIN ou la péremption', new.lot;
            end if;
        end if;
        select * into lot_ligne from lot
         where article_id = new.article_id and lot = new.lot
           and (new.gtin is null or coalesce(gtin, '') = new.gtin)
         order by (new.peremption is not null and peremption = new.peremption) desc, (peremption is not null) desc, id
         limit 1;
        if found then
            new.gtin := coalesce(new.gtin, lot_ligne.gtin);
            if new.peremption is null then
                new.peremption := lot_ligne.peremption;
            elsif lot_ligne.peremption is null then
                update lot set peremption = new.peremption where id = lot_ligne.id;
                perform set_config('stocks.mouvement', 'oui', true);
                perform completer_peremption_stock(new.article_id, new.lot, new.peremption);
                perform set_config('stocks.mouvement', '', true);
            elsif new.peremption <> lot_ligne.peremption then
                raise exception 'Le lot % de cet article périme le % : sa péremption ne peut pas être différente (autre fabricant ? indiquez son GTIN)',
                    new.lot, to_char(lot_ligne.peremption, 'DD/MM/YYYY');
            end if;
        elsif entree then
            insert into lot (article_id, gtin, lot, peremption) values (new.article_id, new.gtin, new.lot, new.peremption);
        end if;
    end if;

    -- Propriétaire au départ : celui indiqué, sinon le seul qui a ce lot ici, sinon l'établissement du magasin.
    if sortie then
        if new.proprietaire_id is null then
            select count(distinct proprietaire_id), min(proprietaire_id) into n, prop_src from stock
             where magasin_id = new.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(new.emplacement_source_id, 0)
               and article_id = new.article_id and coalesce(lot, '') = coalesce(new.lot, '')
               and coalesce(numero_serie, '') = coalesce(new.numero_serie, '')
               and coalesce(peremption, 'infinity') = coalesce(new.peremption, 'infinity') and quantite > 0;
            if n > 1 then
                raise exception 'Ce lot appartient ici à plusieurs établissements (%) : précisez le propriétaire',
                    (select string_agg(distinct e.code, ', ') from stock s join etablissement e on e.id = s.proprietaire_id
                      where s.magasin_id = new.magasin_source_id and s.article_id = new.article_id
                        and coalesce(s.lot, '') = coalesce(new.lot, ''));
            end if;
            new.proprietaire_id := coalesce(prop_src, src.etablissement_id);
        end if;
        prop_src := new.proprietaire_id;
    end if;

    -- UF : d'un établissement admis dans le magasin (le sien, ou desservi par la même PUI).
    if new.uf_id is not null then
        select etablissement_id into uf_etab from uf where id = new.uf_id;
        if not proprietaire_admis(coalesce(new.magasin_source_id, new.magasin_destination_id), uf_etab) then
            raise exception 'L''UF appartient à un établissement que ce magasin ne dessert pas';
        end if;
        if not article_utilisable(new.article_id, uf_etab) then
            raise exception 'L''établissement de cette UF n''utilise pas cet article';
        end if;
    end if;

    -- Propriétaire à l'arrivée.
    if entree then
        if new.proprietaire_destination_id is null then
            if new.type = 'deplacement' then
                new.proprietaire_destination_id := prop_src;
            elsif new.type = 'transfert' and proprietaire_admis(dst.id, prop_src) then
                new.proprietaire_destination_id := prop_src;
            elsif new.type = 'retour_service' and article_utilisable(new.article_id, uf_etab) then
                new.proprietaire_destination_id := uf_etab;
            elsif article_utilisable(new.article_id, dst.etablissement_id) then
                new.proprietaire_destination_id := dst.etablissement_id;
            else
                select count(*), min(e.id) into n, prop_dst from etablissement e
                 where proprietaire_admis(dst.id, e.id) and article_utilisable(new.article_id, e.id);
                if n = 0 then
                    raise exception 'Aucun établissement de ce magasin n''utilise cet article';
                elsif n > 1 then
                    raise exception 'Plusieurs établissements desservis par ce magasin utilisent cet article : précisez le propriétaire';
                end if;
                new.proprietaire_destination_id := prop_dst;
            end if;
        end if;
        prop_dst := new.proprietaire_destination_id;
        if new.type = 'deplacement' and prop_dst <> prop_src then
            raise exception 'Un déplacement ne change pas de propriétaire : faites un transfert';
        end if;
        if not proprietaire_admis(dst.id, prop_dst) then
            raise exception 'Ce magasin ne garde pas de stock pour %', (select code || ' – ' || coalesce(nom_usuel, raison_sociale)
                                                                       from etablissement where id = prop_dst);
        end if;
        if not article_utilisable(new.article_id, prop_dst) then
            raise exception 'L''établissement propriétaire à l''arrivée (%) n''utilise pas cet article',
                (select code from etablissement where id = prop_dst);
        end if;
    end if;
    -- Cession : la marchandise change de propriétaire (transfert entre établissements, ou délivrance à
    -- l'UF d'un autre établissement desservi par la même PUI).
    new.cession := coalesce(entree and sortie and prop_src <> prop_dst, false)
                or coalesce(new.type = 'sortie' and uf_etab <> prop_src, false)
                or coalesce(new.type = 'retour_service' and uf_etab <> prop_dst, false);

    -- Réception fournisseur : en tête de chaîne, dans un magasin du bon type.
    if new.type = 'reception' then
        if dst.magasin_source_id is not null and not dst.reception_directe then
            raise exception 'Ce magasin est approvisionné par % : recevez en amont puis transférez, ou cochez « Reçoit aussi des fournisseurs » sur sa fiche',
                (select code || ' – ' || libelle from magasin where id = dst.magasin_source_id);
        end if;
        if nat.circuit = 'economat' and dst.type <> 'economat' then
            raise exception 'Un article de type « % » se reçoit dans un magasin d''économat', nat.libelle;
        end if;
        if nat.circuit = 'pharmacie' and dst.type <> 'pui' then
            raise exception 'Un article de type « % » se reçoit dans un magasin de PUI, pas dans une armoire de service ni à l''économat', nat.libelle;
        end if;
    end if;
    -- Stupéfiants : stockage dans un magasin sécurisé, sortie nominative (voir regle_stupefiant).
    if stup then
        if entree and not coalesce(dst.securise_stupefiants, false) then
            perform regle_stupefiant(dst.pui_id, new.motif,
                'Un stupéfiant ne va que dans un magasin sécurisé pour les stupéfiants');
            new.hors_regle := true;
        end if;
        if new.type = 'sortie' and (coalesce(btrim(new.sejour), '') = '' or coalesce(btrim(new.prescripteur), '') = '') then
            perform regle_stupefiant(src.pui_id, new.motif,
                'Sortie de stupéfiant : séjour (ou IPP) et prescripteur obligatoires');
            new.hors_regle := true;
        end if;
    end if;

    -- Sortie nominative imposée par le type de produit (ex. : DMI, traçabilité jusqu'au patient).
    if new.type = 'sortie' and nat.sortie_nominative = 'obligatoire' and coalesce(btrim(new.sejour), '') = '' then
        raise exception 'Sortie nominative obligatoire pour le type « % » : indiquez le séjour ou l''IPP', nat.libelle;
    end if;

    -- Traçabilité, selon le propriétaire.
    if new.type in ('reception', 'inventaire_plus', 'retour_service') then
        if tracabilite_effective(new.article_id, prop_dst, 'lot_entree') = 'obligatoire' and new.lot is null then
            raise exception 'N° de lot obligatoire à l''entrée pour cet article'; end if;
        if tracabilite_effective(new.article_id, prop_dst, 'serie_entree') = 'obligatoire' and new.numero_serie is null then
            raise exception 'N° de série obligatoire à l''entrée pour cet article'; end if;
        if tracabilite_effective(new.article_id, prop_dst, 'peremption_entree') = 'obligatoire' and new.peremption is null then
            raise exception 'Date de péremption obligatoire à l''entrée pour cet article'; end if;
    end if;
    if new.type in ('sortie', 'destruction', 'retour_fournisseur') then
        if tracabilite_effective(new.article_id, prop_src, 'lot_sortie') = 'obligatoire' and new.lot is null then
            raise exception 'N° de lot obligatoire à la sortie pour cet article'; end if;
        if tracabilite_effective(new.article_id, prop_src, 'serie_sortie') = 'obligatoire' and new.numero_serie is null then
            raise exception 'N° de série obligatoire à la sortie pour cet article'; end if;
    end if;

    -- Un mouvement à la fois par article : le PUMP lu puis réécrit ne se croise pas avec un autre.
    perform pg_advisory_xact_lock(7104, new.article_id::integer);

    -- Valorisation : prix de la réception, sinon PUMP du propriétaire au départ (ou à l'arrivée).
    select pump into pump_src from valorisation where etablissement_id = prop_src and article_id = new.article_id;
    new.valeur_unitaire := case when new.type = 'reception' then new.prix_unitaire
                                else coalesce(pump_src, (select pump from valorisation
                                                         where etablissement_id = prop_dst and article_id = new.article_id), 0) end;
    -- PUMP du propriétaire qui acquiert : réception, ou cession entre établissements.
    if new.type = 'reception' or coalesce(entree and sortie and prop_src <> prop_dst, false) then
        select coalesce(sum(quantite), 0) into qte_dst from stock
         where proprietaire_id = prop_dst and article_id = new.article_id;
        select pump into pump_dst from valorisation where etablissement_id = prop_dst and article_id = new.article_id;
        insert into valorisation (etablissement_id, article_id, pump)
        values (prop_dst, new.article_id,
                round((qte_dst * coalesce(pump_dst, 0) + new.quantite * new.valeur_unitaire) / (qte_dst + new.quantite), 4))
        on conflict (etablissement_id, article_id) do update set pump = excluded.pump, maj_le = now();
    end if;

    -- Stock : la ligne de départ doit exister et suffire.
    perform set_config('stocks.mouvement', 'oui', true);
    if sortie then
        select quantite into dispo from stock
         where magasin_id = new.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(new.emplacement_source_id, 0)
           and article_id = new.article_id and proprietaire_id = prop_src and coalesce(lot, '') = coalesce(new.lot, '')
           and coalesce(numero_serie, '') = coalesce(new.numero_serie, '')
           and coalesce(peremption, 'infinity') = coalesce(new.peremption, 'infinity')
         for update;
        if coalesce(dispo, 0) < new.quantite then
            raise exception 'Stock insuffisant pour ce lot à cet emplacement (disponible : %)', coalesce(dispo, 0);
        end if;
        update stock set quantite = quantite - new.quantite, maj_le = now()
         where magasin_id = new.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(new.emplacement_source_id, 0)
           and article_id = new.article_id and proprietaire_id = prop_src and coalesce(lot, '') = coalesce(new.lot, '')
           and coalesce(numero_serie, '') = coalesce(new.numero_serie, '')
           and coalesce(peremption, 'infinity') = coalesce(new.peremption, 'infinity');
        delete from stock where quantite = 0 and magasin_id = new.magasin_source_id and article_id = new.article_id;
    end if;
    if entree then
        insert into stock (magasin_id, emplacement_id, article_id, proprietaire_id, lot, numero_serie, peremption, quantite)
        values (new.magasin_destination_id, new.emplacement_destination_id, new.article_id, prop_dst,
                new.lot, new.numero_serie, new.peremption, new.quantite)
        on conflict (magasin_id, coalesce(emplacement_id, 0), article_id, proprietaire_id, coalesce(lot, ''),
                     coalesce(numero_serie, ''), coalesce(peremption, 'infinity'))
        do update set quantite = stock.quantite + excluded.quantite, maj_le = now();
    end if;
    perform set_config('stocks.mouvement', '', true);
    return new;
end $$;

alter table conditionnement enable trigger user;
alter table article_fournisseur enable trigger user;
alter table code_barre enable trigger user;
alter table commande_ligne enable trigger user;
alter table mouvement enable trigger user;
alter table article enable trigger user;
