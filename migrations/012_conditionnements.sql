-- Conditionnements : un article a une seule unité de stock (comprimé, seringue, compresse…), dans
-- laquelle se comptent le stock, le PUMP, les cessions et le registre. Ses conditionnements (boîte de 30,
-- carton de 5 boîtes de 10…) disent combien d'unités de stock ils contiennent ; ils peuvent être propres à
-- un fournisseur et changer à tout moment : chaque mouvement saisi en conditionnements fige le contenu
-- utilisé, l'historique n'est jamais réécrit. Remplace les unités et coefficients fixes de l'article.

create table conditionnement (
    id              bigserial primary key,
    article_id      bigint not null references article,
    libelle         text not null check (btrim(libelle) <> ''),
    quantite        numeric(12, 3) not null check (quantite > 0),
    fournisseur_id  bigint references fournisseur,
    origine         text not null default 'saisie' check (origine in ('saisie', 'bdpm')),
    actif           boolean not null default true,
    unique nulls not distinct (article_id, fournisseur_id, libelle)
);
create index conditionnement_article on conditionnement (article_id);
create trigger journal after insert or update or delete on conditionnement for each row execute function journaliser();
comment on column conditionnement.quantite is 'Unités de stock contenues (ex. : 50 pour un carton de 5 boîtes de 10)';
comment on column conditionnement.origine is 'bdpm : déduit de la présentation officielle, à vérifier ; saisie : décrit ou vérifié par un utilisateur';

-- Un conditionnement déduit puis corrigé à la main devient une saisie (vérifiée).
create function conditionnement_verifie() returns trigger language plpgsql as $$
begin
    if new.origine = old.origine and (new.libelle, new.quantite) is distinct from (old.libelle, old.quantite) then
        new.origine := 'saisie';
    end if;
    if new.article_id <> old.article_id then
        raise exception 'Un conditionnement ne change pas d''article';
    end if;
    return new;
end $$;
create trigger verifie before update on conditionnement for each row execute function conditionnement_verifie();

-- Un lien vers un conditionnement désigne toujours un conditionnement du même article.
create function exiger_conditionnement(p_cond bigint, p_article bigint) returns void language plpgsql as $$
begin
    if p_cond is not null and not exists (select 1 from conditionnement where id = p_cond and article_id = p_article) then
        raise exception 'Ce conditionnement est celui d''un autre article';
    end if;
end $$;

-- Article : plus d'unités ni de coefficients fixes ; un conditionnement d'achat et un de délivrance
-- par défaut (vide : à l'unité de stock).
alter table article
    add column conditionnement_achat_id      bigint references conditionnement,
    add column conditionnement_delivrance_id bigint references conditionnement;
alter table article_site
    add column conditionnement_achat_id      bigint references conditionnement,
    add column conditionnement_delivrance_id bigint references conditionnement;
alter table article_fournisseur
    add column conditionnement_id bigint references conditionnement;
alter table code_barre
    add column conditionnement_id bigint references conditionnement;
alter table mouvement
    add column conditionnement_id bigint references conditionnement,
    add column nombre             numeric(14, 3) check (nombre > 0),
    add column contenance         numeric(12, 3) check (contenance > 0);
comment on column mouvement.contenance is 'Unités de stock par conditionnement au moment du mouvement (figé)';

create function verifier_conditionnements_article() returns trigger language plpgsql as $$
begin
    perform exiger_conditionnement(new.conditionnement_achat_id, new.id);
    perform exiger_conditionnement(new.conditionnement_delivrance_id, new.id);
    return new;
end $$;
create trigger conditionnements before update of conditionnement_achat_id, conditionnement_delivrance_id on article
    for each row execute function verifier_conditionnements_article();

create function verifier_conditionnements_site() returns trigger language plpgsql as $$
begin
    perform exiger_conditionnement(new.conditionnement_achat_id, new.article_id);
    perform exiger_conditionnement(new.conditionnement_delivrance_id, new.article_id);
    return new;
end $$;
create trigger conditionnements before insert or update on article_site
    for each row execute function verifier_conditionnements_site();

create function verifier_conditionnement_lien() returns trigger language plpgsql as $$
begin
    perform exiger_conditionnement(new.conditionnement_id, new.article_id);
    return new;
end $$;
create trigger conditionnement before insert or update on article_fournisseur
    for each row execute function verifier_conditionnement_lien();
create trigger conditionnement before insert or update on code_barre
    for each row execute function verifier_conditionnement_lien();

-- Prix fournisseur : vendu par conditionnement (le prix reste exprimé par unité de stock, pour comparer).
-- Le conditionnement d'un fournisseur est soit commun, soit le sien.
create function verifier_conditionnement_fournisseur() returns trigger language plpgsql as $$
begin
    if new.conditionnement_id is not null and exists (select 1 from conditionnement where id = new.conditionnement_id
                                                      and fournisseur_id is not null and fournisseur_id <> new.fournisseur_id) then
        raise exception 'Ce conditionnement est propre à un autre fournisseur';
    end if;
    return new;
end $$;
create trigger conditionnement_fournisseur before insert or update on article_fournisseur
    for each row execute function verifier_conditionnement_fournisseur();

-- Conditionnement proposé par défaut pour un mouvement : celui du prix du fournisseur (réception,
-- retour), sinon celui de l'article-site, sinon celui de l'article ; d'achat ou de délivrance.
create function conditionnement_defaut(p_article bigint, p_etab bigint, p_fournisseur bigint, p_delivrance boolean)
returns bigint language sql stable as $$
    select coalesce(
        case when not p_delivrance and p_fournisseur is not null then
            (select f.conditionnement_id from article_fournisseur f
              where f.article_id = p_article and f.fournisseur_id = p_fournisseur and f.actif and f.conditionnement_id is not null
                and (f.etablissement_id is null or f.etablissement_id = p_etab)
              order by f.etablissement_id is null, f.rang limit 1) end,
        (select case when p_delivrance then s.conditionnement_delivrance_id else s.conditionnement_achat_id end
           from article_site s where s.article_id = p_article and s.etablissement_id = p_etab),
        (select case when p_delivrance then a.conditionnement_delivrance_id else a.conditionnement_achat_id end
           from article a where a.id = p_article))
$$;

-- Présentation officielle (BDPM) → unité de stock et nombre d'unités de la boîte. Ex. :
--   « plaquette(s) PVC aluminium de 28 comprimé(s) »  → comprimé, 28
--   « 4 plaquette(s) thermoformée(s) de 7 comprimé(s) » → comprimé, 28
--   « 5 ampoule(s) en verre de 2 ml »                  → ampoule, 5 (le volume n'est pas une unité)
--   « 1 flacon(s) polyéthylène de 250 ml »             → flacon, 1
-- Les libellés abrégés (ATIH, en majuscules) ne disent pas le conditionnement : rien n'est déduit.
create function presentation_unites(p text, out unite text, out quantite numeric)
language plpgsql immutable as $$
declare
    m text[];
    n text[];
begin
    if p is null or p !~ '^\s*([0-9]+\s+)?[a-zàâçéèêëîïôûù]' then
        return;
    end if;
    m := regexp_match(p, '^\s*(?:([0-9]+)\s+)?([a-zàâçéèêëîïôûù-]+)(?:\(s\))?(.*)$');
    if m is null then
        return;
    end if;
    n := regexp_match(m[3], '(?:^|\s)de\s+([0-9]+(?:,[0-9]+)?)\s*([a-zàâçéèêëîïôûùµ]+)', 'i');
    if n is null or n[1] ~ ',' or lower(n[2]) ~ '^(ml|cl|dl|l|g|mg|kg|µg|microgrammes?|milligrammes?|grammes?|litres?|millilitres?|ui|doses?|cm|mm|m|mmol)$' then
        unite := m[2];
        quantite := coalesce(m[1]::numeric, 1);
    else
        unite := lower(n[2]);
        quantite := coalesce(m[1]::numeric, 1) * n[1]::numeric;
    end if;
    -- « 20 flacons », « de 28 comprimés » : unité au singulier.
    if unite ~ '[^s]s$' then
        unite := left(unite, -1);
    end if;
end $$;

-- Unité comparable : sans accent, sans « (s) » ni pluriel.
create function unite_normalisee(t text) returns text language sql immutable as $$
    select regexp_replace(regexp_replace(lower(sans_accent(btrim(t))), '\(s\)', '', 'g'), '[sx]$', '')
$$;

-- Article créé sans unité de stock : celle de la présentation BDPM de son CIP, sinon celle du type.
alter table article alter column unite_stock drop default;
create function unite_stock_proposee() returns trigger language plpgsql as $$
begin
    if coalesce(btrim(new.unite_stock), '') = '' then
        new.unite_stock := coalesce(
            (select (presentation_unites(p.presentation)).unite from ref_cip p where p.cip13 = new.cip13 limit 1),
            (select n.unite_stock from nature n where n.code = new.nature),
            'unité');
    end if;
    return new;
end $$;
create trigger a_unite_stock before insert on article for each row execute function unite_stock_proposee();

-- Boîte déduite de la BDPM : proposée (origine « bdpm », à vérifier) quand la présentation du CIP se
-- compte dans l'unité de stock de l'article, avec le CIP comme code-barres de la boîte. Jamais imposée :
-- rien n'est créé si l'article a déjà ce conditionnement ou ce code, ou si les unités ne concordent pas.
create function proposer_conditionnements(p_article bigint) returns bigint language plpgsql as $$
declare
    a article%rowtype;
    u record;
    lib text;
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
       or exists (select 1 from code_barre where article_id = p_article and cle_code(type, valeur) = cle_code('gtin', a.cip13)) then
        return null;
    end if;
    lib := 'Boîte de ' || trim(to_char(u.quantite, 'FM999999990.###')) || ' ' || u.unite
           || case when u.unite ~ '[sxz]$' then '' else 's' end;
    insert into conditionnement (article_id, libelle, quantite, origine)
    values (p_article, lib, u.quantite, 'bdpm')
    on conflict do nothing
    returning id into id_c;
    if id_c is null then
        return null;
    end if;
    insert into code_barre (article_id, valeur, type, conditionnement_id) values (p_article, a.cip13, 'gtin', id_c);
    if a.conditionnement_achat_id is null then
        update article set conditionnement_achat_id = id_c where id = p_article;
    end if;
    return id_c;
end $$;

create function conditionnements_officiels() returns trigger language plpgsql as $$
begin
    perform proposer_conditionnements(new.id);
    return null;
end $$;
create trigger conditionnements_officiels after insert or update of cip13 on article
    for each row execute function conditionnements_officiels();

-- Un article mouvementé garde sa nature, son référentiel et son unité de stock ; ses conditionnements,
-- eux, changent quand on veut (chaque mouvement a figé le contenu qu'il a utilisé).
create or replace function verrou_article() returns trigger language plpgsql as $$
begin
    if (new.nature, new.referentiel_id, new.unite_stock) is distinct from (old.nature, old.referentiel_id, old.unite_stock)
       and exists (select 1 from mouvement where article_id = old.id) then
        raise exception 'Cet article a des mouvements : sa nature, son référentiel et son unité de stock ne changent plus (créez un nouvel article)';
    end if;
    return new;
end $$;

-- Le code-barres d'un conditionnement compte son contenu au scan ; sans conditionnement, une unité.
alter table code_barre drop column conditionnement, drop column quantite;

-- Mouvement saisi en conditionnements : contenu figé.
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
    -- choisi, sinon celui du prix du fournisseur, de l'article-site ou de l'article ; son contenu est figé
    -- sur le mouvement (le modifier ensuite ne réécrit pas l'historique).
    new.contenance := null;
    if new.nombre is not null or new.prix_achat is not null then
        new.conditionnement_id := coalesce(new.conditionnement_id,
            conditionnement_defaut(new.article_id,
                (select etablissement_id from magasin where id = coalesce(new.magasin_destination_id, new.magasin_source_id)),
                new.fournisseur_id, new.type in ('sortie', 'retour_service')));
        if new.conditionnement_id is null then
            raise exception 'Aucun conditionnement par défaut pour cet article : choisissez-en un, ou saisissez la quantité en unité de stock';
        end if;
        select quantite into new.contenance from conditionnement
         where id = new.conditionnement_id and article_id = new.article_id;
        if new.contenance is null then
            raise exception 'Ce conditionnement est celui d''un autre article';
        end if;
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

drop function coef_achat_effectif(bigint, bigint);
alter table mouvement drop column quantite_achat;
alter table article drop column unite_achat, drop column unite_delivrance, drop column coef_achat_stock, drop column coef_stock_delivrance;
alter table article_site drop column unite_achat, drop column unite_delivrance, drop column coef_achat_stock, drop column coef_stock_delivrance;
alter table article_fournisseur drop column quantite_par_colis;
