-- Propriétaire du stock, magasins partagés, lots par GTIN, n° de série uniques, saisie en unité
-- d'achat, PUMP par propriétaire et verrouillé, cessions marquées, verrous de structure, heure de Paris.
--
-- Propriétaire : l'établissement à qui appartient la marchandise (comptabilité, PUMP, cessions).
-- C'est d'office l'établissement du magasin ; un magasin de PUI centrale garde aussi le stock des
-- établissements qu'elle dessert, et un magasin peut être partagé explicitement (magasin_partage).

-- ================================================================ Heure de Paris
-- Les journées du registre et des exports sont des journées de Paris, quel que soit le serveur.
do $$
begin
    execute format('alter database %I set timezone to %L', current_database(), 'Europe/Paris');
end $$;
set timezone to 'Europe/Paris';

-- ================================================================ Magasins partagés
create table magasin_partage (
    id                bigserial primary key,
    magasin_id        bigint not null references magasin,
    etablissement_id  bigint not null references etablissement,
    motif             text,
    unique (magasin_id, etablissement_id)
);
create trigger journal after insert or update or delete on magasin_partage
    for each row execute function journaliser();

-- Vrai si ce magasin peut garder du stock appartenant à cet établissement : le sien, celui des
-- établissements desservis par sa PUI (magasin de PUI), ou d'un établissement avec qui il est partagé.
create function proprietaire_admis(p_magasin bigint, p_etab bigint) returns boolean
language sql stable as $$
    select exists (
        select 1 from magasin m
         where m.id = p_magasin
           and (m.etablissement_id = p_etab
                or (m.type = 'pui' and m.pui_id is not null
                    and m.pui_id = (select pui_id from etablissement where id = p_etab))
                or exists (select 1 from magasin_partage mp where mp.magasin_id = m.id and mp.etablissement_id = p_etab)))
$$;

-- Vrai si au moins un établissement admis dans ce magasin utilise cet article.
create function article_utilisable_magasin(p_article bigint, p_magasin bigint) returns boolean
language sql stable as $$
    select exists (select 1 from etablissement e
                    where proprietaire_admis(p_magasin, e.id) and article_utilisable(p_article, e.id))
$$;

create or replace function magasin_peut_recevoir(p_magasin bigint, p_article bigint) returns boolean
language sql stable as $$
    select m.magasin_source_id is null
       and m.actif
       and m.type = case when a.nature = 'economat' then 'economat' else 'pui' end
       and (a.liste not in ('stupefiant', 'assimile_stupefiant') or m.securise_stupefiants)
       and article_utilisable_magasin(a.id, m.id)
      from magasin m, article a
     where m.id = p_magasin and a.id = p_article
$$;

create or replace function verifier_article_magasin() returns trigger language plpgsql as $$
begin
    if not article_utilisable_magasin(new.article_id, new.magasin_id) then
        raise exception 'Aucun établissement de ce magasin n''utilise cet article';
    end if;
    if new.emplacement_principal_id is not null
       and not exists (select 1 from emplacement where id = new.emplacement_principal_id and magasin_id = new.magasin_id) then
        raise exception 'L''emplacement principal n''appartient pas à ce magasin';
    end if;
    return new;
end $$;

-- ================================================================ Stock et mouvements

alter table stock add column proprietaire_id bigint references etablissement;
alter table stock disable trigger stock_par_mouvement;
update stock s set proprietaire_id = m.etablissement_id from magasin m where m.id = s.magasin_id;
alter table stock enable trigger stock_par_mouvement;
alter table stock alter column proprietaire_id set not null;
drop index stock_ligne;
create unique index stock_ligne on stock (magasin_id, coalesce(emplacement_id, 0), article_id, proprietaire_id,
    coalesce(lot, ''), coalesce(numero_serie, ''), coalesce(peremption, 'infinity'));
create index stock_proprietaire on stock (proprietaire_id, article_id);
create index stock_lot on stock (article_id, lot) where lot is not null;
create index stock_serie on stock (article_id, numero_serie) where numero_serie is not null;

alter table mouvement
    add column proprietaire_id             bigint references etablissement,  -- au départ
    add column proprietaire_destination_id bigint references etablissement,  -- à l'arrivée
    add column cession                     boolean not null default false,
    add column gtin                        text check (gtin ~ '^[0-9]{8,14}$'),
    add column quantite_achat              numeric(14, 3) check (quantite_achat > 0),
    add column prix_achat                  numeric(14, 4) check (prix_achat >= 0);
alter table mouvement disable trigger mouvement_immuable;
update mouvement mv set
    proprietaire_id = (select etablissement_id from magasin where id = mv.magasin_source_id),
    proprietaire_destination_id = (select etablissement_id from magasin where id = mv.magasin_destination_id);
update mouvement set cession = true
 where proprietaire_id is not null and proprietaire_destination_id is not null
   and proprietaire_id <> proprietaire_destination_id;
alter table mouvement enable trigger mouvement_immuable;
create index mouvement_lot on mouvement (article_id, lot) where lot is not null;
create index mouvement_cession on mouvement (le) where cession;

-- PUMP : par propriétaire (la table garde son nom de colonne etablissement_id).
-- Lots : un même n° de lot peut exister chez deux fabricants (GTIN différents) de l'article.
alter table lot add column gtin text check (gtin ~ '^[0-9]{8,14}$');
alter table lot drop constraint lot_article_id_lot_key;
create unique index lot_cle on lot (article_id, coalesce(gtin, ''), lot);

-- Un lot reçoit sa péremption après coup : les lignes de stock « sans péremption » de ce lot la
-- prennent, et fusionnent avec une ligne identique qui l'avait déjà.
create function completer_peremption_stock(p_article bigint, p_lot text, p_per date) returns void
language plpgsql as $$
declare
    l stock%rowtype;
begin
    for l in select * from stock where article_id = p_article and lot = p_lot and peremption is null for update loop
        update stock set quantite = quantite + l.quantite, maj_le = now()
         where magasin_id = l.magasin_id and coalesce(emplacement_id, 0) = coalesce(l.emplacement_id, 0)
           and article_id = l.article_id and proprietaire_id = l.proprietaire_id and lot = l.lot
           and coalesce(numero_serie, '') = coalesce(l.numero_serie, '') and peremption = p_per;
        if found then
            delete from stock where id = l.id;
        else
            update stock set peremption = p_per, maj_le = now() where id = l.id;
        end if;
    end loop;
end $$;

-- ================================================================ Mouvements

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
begin
    sortie := new.type in ('transfert', 'deplacement', 'sortie', 'retour_fournisseur', 'destruction', 'inventaire_moins');
    entree := new.type in ('reception', 'transfert', 'deplacement', 'retour_service', 'inventaire_plus');
    select * into art from article where id = new.article_id;
    stup := art.liste in ('stupefiant', 'assimile_stupefiant');
    new.hors_regle := false;
    new.cession := false;
    new.lot := nullif(btrim(new.lot), '');
    new.numero_serie := nullif(btrim(new.numero_serie), '');
    new.gtin := nullif(btrim(new.gtin), '');

    -- Saisie en unité d'achat (boîte, carton…) : convertie en unité de stock.
    if new.quantite_achat is not null then
        new.quantite := new.quantite_achat * art.coef_achat_stock;
    end if;
    if new.prix_achat is not null then
        new.prix_unitaire := round(new.prix_achat / art.coef_achat_stock, 4);
    end if;
    if new.quantite is null or new.quantite <= 0 then
        raise exception 'Quantité obligatoire (en unité de stock, ou en unité d''achat)';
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
        if dst.magasin_source_id is not null then
            raise exception 'Ce magasin est approvisionné par %, pas par un fournisseur : recevez en amont, puis transférez',
                (select code || ' – ' || libelle from magasin where id = dst.magasin_source_id);
        end if;
        if art.nature = 'economat' and dst.type <> 'economat' then
            raise exception 'Un article d''économat se reçoit dans un magasin d''économat';
        end if;
        if art.nature <> 'economat' and dst.type <> 'pui' then
            raise exception 'Un produit de santé se reçoit dans un magasin de PUI, pas dans une armoire de service ni à l''économat';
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

-- ================================================================ Verrous de structure

-- Un magasin qui contient du stock ne change ni d'établissement, ni de PUI, ni de type.
create function verrou_magasin() returns trigger language plpgsql as $$
begin
    if (new.etablissement_id, new.pui_id, new.type) is distinct from (old.etablissement_id, old.pui_id, old.type)
       and exists (select 1 from stock where magasin_id = old.id) then
        raise exception 'Ce magasin contient du stock : son établissement, sa PUI et son type ne changent plus (videz-le d''abord)';
    end if;
    return new;
end $$;
-- « v » : après le contrôle de cohérence, qui complète la PUI.
create trigger verrou before update on magasin for each row execute function verrou_magasin();

-- Un article mouvementé garde sa nature, son référentiel, son unité de stock et ses coefficients.
create function verrou_article() returns trigger language plpgsql as $$
begin
    if (new.nature, new.referentiel_id, new.unite_stock, new.coef_achat_stock, new.coef_stock_delivrance)
       is distinct from (old.nature, old.referentiel_id, old.unite_stock, old.coef_achat_stock, old.coef_stock_delivrance)
       and exists (select 1 from mouvement where article_id = old.id) then
        raise exception 'Cet article a des mouvements : sa nature, son référentiel, son unité de stock et ses coefficients ne changent plus (créez un nouvel article)';
    end if;
    return new;
end $$;
create trigger verrou before update on article for each row execute function verrou_article();

-- Changer la PUI d'un établissement : jamais pour le siège de sa PUI, ni avec du stock ; ses magasins
-- suivent, et les approvisionnements devenus d'une autre PUI sont détachés.
create function verrou_etablissement_pui() returns trigger language plpgsql as $$
begin
    if new.pui_id is not distinct from old.pui_id then
        return new;
    end if;
    if exists (select 1 from pui where id = old.pui_id and etablissement_siege_id = old.id) then
        raise exception 'Cet établissement est le siège de sa PUI : changez d''abord le siège de la PUI';
    end if;
    if exists (select 1 from stock s join magasin m on m.id = s.magasin_id
                where m.type <> 'economat' and (m.etablissement_id = old.id or s.proprietaire_id = old.id)) then
        raise exception 'Cet établissement a du stock pharmaceutique : videz-le ou cédez-le avant de changer de PUI';
    end if;
    if new.pui_id is null and exists (select 1 from magasin where etablissement_id = old.id and type = 'pui') then
        raise exception 'Cet établissement a des magasins de PUI : il ne peut pas rester sans PUI';
    end if;
    return new;
end $$;
create function suivre_pui_etablissement() returns trigger language plpgsql as $$
begin
    if new.pui_id is not distinct from old.pui_id then
        return null;
    end if;
    -- Approvisionnements croisés devenus d'une autre PUI : détachés.
    update magasin set magasin_source_id = null
     where magasin_source_id in (select id from magasin where etablissement_id = new.id and type = 'pui')
       and etablissement_id <> new.id;
    update magasin m
       set pui_id = new.pui_id,
           magasin_source_id = case when m.magasin_source_id in (select id from magasin where type = 'pui' and etablissement_id <> new.id)
                                    then null else m.magasin_source_id end
     where m.etablissement_id = new.id and m.type <> 'economat';
    return null;
end $$;
create trigger verrou_pui before update of pui_id on etablissement
    for each row execute function verrou_etablissement_pui();
create trigger suivre_pui after update of pui_id on etablissement
    for each row execute function suivre_pui_etablissement();

-- Un établissement ne cesse d'utiliser un référentiel que lorsqu'il n'en a plus de stock.
create function verrou_referentiel_utilise() returns trigger language plpgsql as $$
begin
    if tg_op = 'UPDATE' and (new.etablissement_id, new.nature, new.referentiel_id)
                            is not distinct from (old.etablissement_id, old.nature, old.referentiel_id) then
        return new;
    end if;
    if exists (select 1 from stock s join article a on a.id = s.article_id
                where s.proprietaire_id = old.etablissement_id and a.referentiel_id = old.referentiel_id
                  and a.nature = old.nature and s.quantite > 0) then
        raise exception 'Il reste du stock de ce référentiel à cet établissement : sortez-le ou cédez-le avant de le retirer';
    end if;
    return coalesce(new, old);
end $$;
create trigger verrou before update or delete on etablissement_referentiel
    for each row execute function verrou_referentiel_utilise();
