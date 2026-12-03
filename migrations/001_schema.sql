-- Schéma complet de la base « stocks », tiré d'un pg_dump de la base construite par les migrations
-- précédentes (001 à 013, regroupées ici) : structure, fonctions et triggers des règles métier,
-- données de référence (natures, paramètres, compteurs, rôles des magasins, formes de conditionnement).
-- Les évolutions ultérieures s'ajoutent en migrations numérotées à partir de 002.

-- Le dump crée les fonctions avant les tables qu'elles lisent : pas de vérification des corps ici.
set local check_function_bodies = false;

CREATE DOMAIN tracabilite AS text
	CONSTRAINT tracabilite_check CHECK ((VALUE = ANY (ARRAY['obligatoire'::text, 'facultatif'::text, 'sans_objet'::text])));

CREATE FUNCTION appliquer_mouvement() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION article_utilisable(p_article bigint, p_etablissement bigint) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
    select exists (select 1 from article a
                   join etablissement_referentiel er
                     on er.referentiel_id = a.referentiel_id and er.nature = a.nature
                   where a.id = p_article and er.etablissement_id = p_etablissement)
$$;

CREATE FUNCTION article_utilisable_magasin(p_article bigint, p_magasin bigint) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
    select exists (select 1 from etablissement e
                    where proprietaire_admis(p_magasin, e.id) and article_utilisable(p_article, e.id))
$$;

CREATE FUNCTION attribuer_code() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
declare
    ligne   jsonb := to_jsonb(new);
    v       text := coalesce(ligne ->> 'nature', ligne ->> 'type', '');
    etab    bigint := (ligne ->> 'etablissement_id')::bigint;
    cpt     compteur%rowtype;
    numero  bigint;
    essai   text;
    pris    boolean;
begin
    if tg_op = 'UPDATE' then
        if new.code is distinct from old.code then
            raise exception 'Le code d''une fiche ne se modifie pas';
        end if;
        return new;
    end if;
    for i in 1 .. 2 loop
        select * into cpt from compteur
         where entite = tg_table_name and actif and variante in (v, '')
           and (etablissement_id is null or etablissement_id = etab)
         order by (etablissement_id is not null) desc, (variante <> '') desc
         limit 1
         for update;
        exit when found;
        -- Aucun compteur : on crée le compteur général du fichier (préfixe modifiable ensuite).
        insert into compteur (entite, variante, prefixe, longueur)
        values (tg_table_name, '', upper(left(regexp_replace(tg_table_name, '[^a-z]', '', 'g'), 3)), 5)
        on conflict do nothing;
        -- Le compteur général existait mais inactif : on le réactive plutôt que de bloquer la création.
        update compteur set actif = true
         where entite = tg_table_name and variante = '' and etablissement_id is null;
    end loop;
    loop
        update compteur set prochain = prochain + 1 where id = cpt.id returning prochain - 1 into numero;
        essai := cpt.prefixe || lpad(numero::text, cpt.longueur, '0');
        execute format('select exists (select 1 from %I where code = $1)', tg_table_name) into pris using essai;
        exit when not pris;
    end loop;
    new.code := essai;
    return new;
end $_$;

CREATE FUNCTION cle_code(p_type text, p_code text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $_$
    select case
        when p_code is null or btrim(p_code) = '' then null
        when p_type in ('gtin', 'cip13', 'iud_id') and p_code ~ '^[0-9]{8,14}$' then 'GTIN:' || lpad(p_code, 14, '0')
        when p_type = 'ucd7' then 'UCD:' || p_code
        when p_type = 'ucd13' and p_code ~ '^34008[0-9]{8}$' then 'UCD:' || substr(p_code, 6, 7)
        when p_type = 'cip7' then 'CIP7:' || p_code
        else upper(p_type) || ':' || btrim(p_code)
    end
$_$;

CREATE FUNCTION cle_gs1_valide(p text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $_$
    select p ~ '^[0-9]{8,14}$'
       and (10 - (select sum(substr(p, length(p) - k, 1)::int * case when k % 2 = 1 then 3 else 1 end)
                    from generate_series(1, length(p) - 1) k) % 10) % 10 = right(p, 1)::int
$_$;

CREATE FUNCTION coffre_securise() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
    r role_magasin%rowtype;
begin
    if new.role is null then
        return new;
    end if;
    select * into r from role_magasin where code = new.role;
    if not found then
        return new;  -- la clé étrangère refusera
    end if;
    if tg_op = 'INSERT' or new.role is distinct from old.role or new.type is distinct from old.type then
        if not (case new.type when 'pui' then r.pour_pui when 'service' then r.pour_service else r.pour_economat end) then
            raise exception 'Le rôle « % » ne s''applique pas à un magasin %', r.libelle,
                (case new.type when 'pui' then 'de PUI' when 'service' then 'de service' else 'd''économat' end);
        end if;
    end if;
    if not r.actif and (tg_op = 'INSERT' or new.role is distinct from old.role) then
        raise exception 'Le rôle « % » n''est plus actif', r.libelle;
    end if;
    if r.securise_stupefiants then
        new.securise_stupefiants := true;
    end if;
    return new;
end $$;

CREATE FUNCTION completer_peremption_stock(p_article bigint, p_lot text, p_per date) RETURNS void
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION composer_conditionnement() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION conditionnement_defaut(p_article bigint, p_etab bigint, p_fournisseur bigint, p_delivrance boolean) RETURNS bigint
    LANGUAGE sql STABLE
    AS $$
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

CREATE FUNCTION conditionnement_verifie() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION conditionnements_officiels() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    perform proposer_conditionnements(new.id);
    return null;
end $$;

CREATE FUNCTION contient_mots(p_texte text, p_recherche text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
    select not exists (select 1 from regexp_split_to_table(sans_accent(p_recherche), '[\s,;]+') m
                        where m <> '' and position(m in sans_accent(p_texte)) = 0)
$$;

CREATE FUNCTION decrire_conditionnement(p_forme bigint, p_nombre numeric, p_contenu bigint, p_article bigint, p_pluriel boolean DEFAULT false) RETURNS text
    LANGUAGE plpgsql STABLE
    AS $$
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

CREATE FUNCTION exiger_conditionnement(p_cond bigint, p_article bigint) RETURNS void
    LANGUAGE plpgsql
    AS $$
begin
    if p_cond is not null and not exists (select 1 from conditionnement where id = p_cond and article_id = p_article) then
        raise exception 'Ce conditionnement est celui d''un autre article';
    end if;
end $$;

CREATE FUNCTION journal_immuable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    raise exception 'Le journal d''audit ne peut être ni modifié ni effacé';
end $$;

CREATE FUNCTION journaliser() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    if tg_op = 'DELETE' then
        insert into journal (table_nom, ligne_id, operation, avant)
        values (tg_table_name, old.id, 'suppression', to_jsonb(old));
        return old;
    elsif tg_op = 'UPDATE' then
        if to_jsonb(old) is distinct from to_jsonb(new) then
            insert into journal (table_nom, ligne_id, operation, avant, apres)
            values (tg_table_name, new.id, 'modification', to_jsonb(old), to_jsonb(new));
        end if;
        return new;
    else
        insert into journal (table_nom, ligne_id, operation, apres)
        values (tg_table_name, new.id, 'création', to_jsonb(new));
        return new;
    end if;
end $$;

CREATE FUNCTION libelles_conditionnements() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    update conditionnement set nombre = nombre where article_id = new.id and contenu_id is null;
    return null;
end $$;

CREATE FUNCTION magasin_peut_recevoir(p_magasin bigint, p_article bigint) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
    select (m.magasin_source_id is null or m.reception_directe)
       and m.actif
       and m.type = case when n.circuit = 'economat' then 'economat' else 'pui' end
       and (a.liste not in ('stupefiant', 'assimile_stupefiant') or m.securise_stupefiants)
       and article_utilisable_magasin(a.id, m.id)
      from magasin m, article a join nature n on n.code = a.nature
     where m.id = p_magasin and a.id = p_article
$$;

CREATE FUNCTION mots_trouves(p_norm text, p_recherche text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
    select coalesce(bool_and(position(m in p_norm) > 0), true)
      from regexp_split_to_table(sans_accent(p_recherche), '[\s,;]+') m where m <> ''
$$;

CREATE FUNCTION mouvement_immuable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    raise exception 'Un mouvement ne se modifie pas et ne s''efface pas : saisissez un mouvement inverse';
end $$;

CREATE FUNCTION nombre_fr(n numeric) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
    select case when n = trunc(n) then trunc(n)::text
                else replace(rtrim(n::text, '0'), '.', ',') end
$$;

CREATE FUNCTION parametre_texte(p_cle text) RETURNS text
    LANGUAGE sql STABLE
    AS $$
    select valeur from parametre where cle = p_cle
$$;

CREATE FUNCTION pluriel_fr(t text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $_$
    select case when t ~ '[sxzSXZ]$' then t else t || 's' end
$_$;

CREATE FUNCTION presentation_unites(p text, OUT unite text, OUT quantite numeric) RETURNS record
    LANGUAGE plpgsql IMMUTABLE
    AS $_$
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
end $_$;

CREATE FUNCTION propager_conditionnement() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    if (new.quantite, new.libelle) is distinct from (old.quantite, old.libelle) then
        update conditionnement set nombre = nombre where contenu_id = new.id;
    end if;
    return null;
end $$;

CREATE FUNCTION proposer_conditionnements(p_article bigint) RETURNS bigint
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION proprietaire_admis(p_magasin bigint, p_etab bigint) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
    select exists (
        select 1 from magasin m
         where m.id = p_magasin
           and (m.etablissement_id = p_etab
                or (m.type = 'pui' and m.pui_id is not null
                    and m.pui_id = (select pui_id from etablissement where id = p_etab))
                or exists (select 1 from magasin_partage mp where mp.magasin_id = m.id and mp.etablissement_id = p_etab)))
$$;

CREATE FUNCTION regle_stupefiant(p_pui bigint, p_motif text, p_message text) RETURNS void
    LANGUAGE plpgsql
    AS $$
begin
    if (select controle_stupefiants from pui where id = p_pui) is distinct from 'souple' then
        raise exception '% (contrôle strict de la PUI)', p_message;
    end if;
    if coalesce(btrim(p_motif), '') = '' then
        raise exception '% : la PUI est en contrôle souple, indiquez un motif pour passer outre', p_message;
    end if;
end $$;

CREATE TABLE article_site (
    id bigint NOT NULL,
    article_id bigint NOT NULL,
    etablissement_id bigint NOT NULL,
    code_local text,
    lot_entree tracabilite,
    lot_sortie tracabilite,
    serie_entree tracabilite,
    serie_sortie tracabilite,
    peremption_entree tracabilite,
    peremption_sortie tracabilite,
    actif boolean DEFAULT true NOT NULL,
    designation_locale text,
    famille_id bigint,
    au_livret boolean,
    a_risque boolean,
    compte_comptable text,
    observations text,
    conditionnement_achat_id bigint,
    conditionnement_delivrance_id bigint
);

CREATE TABLE nature (
    id bigint NOT NULL,
    code text NOT NULL,
    libelle text NOT NULL,
    sigle text,
    circuit text DEFAULT 'pharmacie'::text NOT NULL,
    champs_medicament boolean DEFAULT false NOT NULL,
    champs_dm boolean DEFAULT false NOT NULL,
    tracabilite_minimale text DEFAULT 'aucune'::text NOT NULL,
    sortie_nominative text DEFAULT 'facultative'::text NOT NULL,
    lot_entree tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    lot_sortie tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    serie_entree tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    serie_sortie tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    peremption_entree tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    peremption_sortie tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    conservation text DEFAULT 'ambiante'::text NOT NULL,
    unite_stock text DEFAULT 'unité'::text NOT NULL,
    compte_comptable text,
    ordre integer DEFAULT 0 NOT NULL,
    actif boolean DEFAULT true NOT NULL,
    CONSTRAINT nature_circuit_check CHECK ((circuit = ANY (ARRAY['pharmacie'::text, 'economat'::text]))),
    CONSTRAINT nature_conservation_check CHECK ((conservation = ANY (ARRAY['ambiante'::text, 'refrigere'::text, 'congele'::text]))),
    CONSTRAINT nature_sortie_nominative_check CHECK ((sortie_nominative = ANY (ARRAY['facultative'::text, 'obligatoire'::text]))),
    CONSTRAINT nature_tracabilite_minimale_check CHECK ((tracabilite_minimale = ANY (ARRAY['aucune'::text, 'lot_ou_serie'::text])))
);

CREATE FUNCTION regles_article_site(p_site article_site, p_nature nature DEFAULT NULL::nature) RETURNS text
    LANGUAGE plpgsql STABLE
    AS $$
declare
    a article%rowtype;
    n nature%rowtype;
begin
    select * into a from article where id = p_site.article_id;
    if p_nature.code is null then
        select * into n from nature where code = a.nature;
    else
        n := p_nature;
    end if;
    if p_site.famille_id is not null then
        if not exists (select 1 from famille where id = p_site.famille_id
                       and (referentiel_id is null or referentiel_id = a.referentiel_id)) then
            return 'La famille locale appartient à un autre référentiel que l''article';
        end if;
        if not exists (select 1 from famille where id = p_site.famille_id and nature = a.nature) then
            return 'La famille locale n''est pas du même type de produit que l''article';
        end if;
    end if;
    a.lot_entree        := coalesce(p_site.lot_entree, a.lot_entree);
    a.lot_sortie        := coalesce(p_site.lot_sortie, a.lot_sortie);
    a.serie_entree      := coalesce(p_site.serie_entree, a.serie_entree);
    a.serie_sortie      := coalesce(p_site.serie_sortie, a.serie_sortie);
    a.peremption_entree := coalesce(p_site.peremption_entree, a.peremption_entree);
    a.peremption_sortie := coalesce(p_site.peremption_sortie, a.peremption_sortie);
    return 'Traçabilité locale : ' || lower(left(regles_nature(a, n), 1)) || substr(regles_nature(a, n), 2);
end $$;

CREATE TABLE article (
    id bigint NOT NULL,
    referentiel_id bigint NOT NULL,
    code text NOT NULL,
    designation text NOT NULL,
    nature text NOT NULL,
    famille_id bigint,
    laboratoire_titulaire text,
    conditionnement text,
    dci text,
    dosage text,
    forme text,
    voie_administration text,
    code_atc text,
    au_livret boolean DEFAULT true NOT NULL,
    prescription_restreinte text DEFAULT 'aucune'::text NOT NULL,
    classe_dm text,
    sterile boolean DEFAULT false NOT NULL,
    usage_unique boolean DEFAULT false NOT NULL,
    ucd13 text,
    ucd7 text,
    cip13 text,
    lpp text,
    gtin text,
    liste text DEFAULT 'aucune'::text NOT NULL,
    a_risque boolean DEFAULT false NOT NULL,
    derive_sang boolean DEFAULT false NOT NULL,
    cytotoxique boolean DEFAULT false NOT NULL,
    conservation text DEFAULT 'ambiante'::text NOT NULL,
    photosensible boolean DEFAULT false NOT NULL,
    unite_stock text NOT NULL,
    lot_entree tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    lot_sortie tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    serie_entree tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    serie_sortie tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    peremption_entree tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    peremption_sortie tracabilite DEFAULT 'sans_objet'::text NOT NULL,
    compte_comptable text,
    observations text,
    actif boolean DEFAULT true NOT NULL,
    cip7 text,
    conditionnement_achat_id bigint,
    conditionnement_delivrance_id bigint,
    CONSTRAINT article_cip13_check CHECK ((cip13 ~ '^[0-9]{13}$'::text)),
    CONSTRAINT article_cip7_check CHECK ((cip7 ~ '^[0-9]{7}$'::text)),
    CONSTRAINT article_classe_dm_check CHECK ((classe_dm = ANY (ARRAY['I'::text, 'Is'::text, 'Im'::text, 'IIa'::text, 'IIb'::text, 'III'::text]))),
    CONSTRAINT article_code_atc_check CHECK ((code_atc ~ '^[A-Z]([0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?)?$'::text)),
    CONSTRAINT article_conservation_check CHECK ((conservation = ANY (ARRAY['ambiante'::text, 'refrigere'::text, 'congele'::text]))),
    CONSTRAINT article_gtin_check CHECK ((gtin ~ '^[0-9]{8,14}$'::text)),
    CONSTRAINT article_liste_check CHECK ((liste = ANY (ARRAY['aucune'::text, 'liste_I'::text, 'liste_II'::text, 'stupefiant'::text, 'assimile_stupefiant'::text]))),
    CONSTRAINT article_lpp_check CHECK ((lpp ~ '^[0-9]{7}$'::text)),
    CONSTRAINT article_prescription_restreinte_check CHECK ((prescription_restreinte = ANY (ARRAY['aucune'::text, 'reserve_hospitaliere'::text, 'prescription_initiale_hospitaliere'::text, 'prescription_reservee_specialistes'::text, 'surveillance_particuliere'::text]))),
    CONSTRAINT article_ucd13_check CHECK ((ucd13 ~ '^[0-9]{13}$'::text)),
    CONSTRAINT article_ucd7_check CHECK ((ucd7 ~ '^[0-9]{7}$'::text))
);

CREATE FUNCTION regles_nature(a article, n nature) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
    select case
        when a.liste <> 'aucune' and not n.champs_medicament then
            'Le classement (listes I, II, stupéfiants) ne s''applique qu''aux types de produits avec les champs médicament'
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

CREATE FUNCTION retrograder_principal() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    if new.rang = 1 and new.actif then
        update article_fournisseur set rang = 2
         where article_id = new.article_id
           and coalesce(etablissement_id, 0) = coalesce(new.etablissement_id, 0)
           and rang = 1 and actif and id <> new.id;
    end if;
    return new;
end $$;

CREATE FUNCTION sans_accent(p text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
    select translate(lower(coalesce(p, '')), 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿœæ', 'aaaaaaceeeeiiiinooooouuuuyyoa')
$$;

CREATE FUNCTION stock_par_mouvement() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    if coalesce(current_setting('stocks.mouvement', true), '') <> 'oui' then
        raise exception 'Le stock ne se modifie que par des mouvements';
    end if;
    return coalesce(new, old);
end $$;

CREATE FUNCTION suivre_pui_etablissement() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION tracabilite_effective(p_article bigint, p_etab bigint, p_champ text) RETURNS text
    LANGUAGE sql STABLE
    AS $$
    select coalesce(to_jsonb(s) ->> p_champ, to_jsonb(a) ->> p_champ)
      from article a
      left join article_site s on s.article_id = a.id and s.etablissement_id = p_etab
     where a.id = p_article
$$;

CREATE FUNCTION unite_normalisee(t text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $_$
    select regexp_replace(regexp_replace(lower(sans_accent(btrim(t))), '\(s\)', '', 'g'), '[sx]$', '')
$_$;

CREATE FUNCTION unite_stock_proposee() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    if coalesce(btrim(new.unite_stock), '') = '' then
        new.unite_stock := coalesce(
            (select (presentation_unites(p.presentation)).unite from ref_cip p where p.cip13 = new.cip13 limit 1),
            (select n.unite_stock from nature n where n.code = new.nature),
            'unité');
    end if;
    return new;
end $$;

CREATE FUNCTION verifier_article_magasin() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION verifier_article_nature() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
    n nature%rowtype;
    m text;
begin
    select * into n from nature where code = new.nature;
    m := regles_nature(new, n);
    if m is not null then
        raise exception '%', m;
    end if;
    return new;
end $$;

CREATE FUNCTION verifier_article_site() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
    m text := regles_article_site(new);
begin
    if m is not null then
        raise exception '%', m;
    end if;
    return new;
end $$;

CREATE FUNCTION verifier_code_barre() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    new.valeur := btrim(new.valeur);
    perform verifier_codes(new.article_id, (select referentiel_id from article where id = new.article_id),
                           array[[new.type, new.valeur]]);
    return new;
end $$;

CREATE FUNCTION verifier_codes(p_article bigint, p_referentiel bigint, p_codes text[]) RETURNS void
    LANGUAGE plpgsql
    AS $_$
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
            raise exception 'Le code % est déjà porté par l''article % dans ce référentiel', v, autre;
        end if;
    end loop;
end $_$;

CREATE FUNCTION verifier_codes_article() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    perform verifier_codes(new.id, new.referentiel_id,
        array[['gtin', new.gtin], ['cip13', new.cip13], ['cip7', new.cip7], ['ucd13', new.ucd13], ['ucd7', new.ucd7]]);
    return new;
end $$;

CREATE FUNCTION verifier_coherence() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
    src magasin%rowtype;
begin
    if tg_table_name = 'service' then
        if new.pole_id is not null
           and not exists (select 1 from pole where id = new.pole_id and etablissement_id = new.etablissement_id) then
            raise exception 'Le pôle choisi appartient à un autre établissement que le service';
        end if;
    elsif tg_table_name = 'uf' then
        if not exists (select 1 from service where id = new.service_id and etablissement_id = new.etablissement_id) then
            raise exception 'Le service choisi appartient à un autre établissement que l''UF';
        end if;
    elsif tg_table_name = 'risque_service' then
        if not article_utilisable(new.article_id, (select etablissement_id from service where id = new.service_id)) then
            raise exception 'L''établissement de ce service n''utilise pas le référentiel de cet article';
        end if;
    elsif tg_table_name = 'pui' then
        if new.etablissement_siege_id is not null
           and not exists (select 1 from etablissement where id = new.etablissement_siege_id and pui_id = new.id) then
            raise exception 'Le siège doit être un établissement desservi par cette PUI';
        end if;
    elsif tg_table_name = 'magasin' then
        if new.uf_id is not null
           and not exists (select 1 from uf where id = new.uf_id and etablissement_id = new.etablissement_id) then
            raise exception 'L''UF choisie appartient à un autre établissement que le magasin';
        end if;
        if new.type = 'economat' then
            new.pui_id := null;
        elsif new.pui_id is null then
            new.pui_id := (select pui_id from etablissement where id = new.etablissement_id);
        elsif new.pui_id is distinct from (select pui_id from etablissement where id = new.etablissement_id) then
            raise exception 'Cette PUI ne dessert pas l''établissement du magasin';
        end if;
        if new.type = 'pui' and new.pui_id is null then
            raise exception 'L''établissement du magasin n''a pas de PUI : rattachez-le d''abord à une PUI';
        end if;
        -- Magasin d'approvisionnement : un magasin de la même PUI (circuit pharmaceutique, y compris
        -- d'un site à l'autre avec une PUI centrale), ou de l'économat du même établissement.
        if new.magasin_source_id is not null then
            select * into src from magasin where id = new.magasin_source_id;
            if src.magasin_source_id = new.id then
                raise exception 'Deux magasins ne peuvent pas s''approvisionner l''un l''autre';
            end if;
            if src.type = 'service' then
                raise exception 'Une armoire de service n''approvisionne pas d''autre magasin';
            end if;
            if src.type = 'pui' and src.pui_id is distinct from new.pui_id then
                raise exception 'Le magasin d''approvisionnement dépend d''une autre PUI';
            end if;
            if src.type = 'economat' and (src.etablissement_id <> new.etablissement_id or new.type = 'pui') then
                raise exception 'Un magasin d''économat n''approvisionne que les magasins de son établissement (hors PUI)';
            end if;
        end if;
    elsif tg_table_name = 'article' then
        if new.famille_id is not null then
            if not exists (select 1 from famille where id = new.famille_id
                           and (referentiel_id is null or referentiel_id = new.referentiel_id)) then
                raise exception 'La famille choisie appartient à un autre référentiel que l''article';
            end if;
            if not exists (select 1 from famille where id = new.famille_id and nature = new.nature) then
                raise exception 'La famille choisie n''est pas de la même nature que l''article';
            end if;
        end if;
    elsif tg_table_name = 'article_site' then
        if not article_utilisable(new.article_id, new.etablissement_id) then
            raise exception 'Cet établissement n''utilise pas le référentiel de cet article pour sa nature';
        end if;
    end if;
    return new;
end $$;

CREATE FUNCTION verifier_conditionnement_fournisseur() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    if new.conditionnement_id is not null and exists (select 1 from conditionnement where id = new.conditionnement_id
                                                      and fournisseur_id is not null and fournisseur_id <> new.fournisseur_id) then
        raise exception 'Ce conditionnement est propre à un autre fournisseur';
    end if;
    return new;
end $$;

CREATE FUNCTION verifier_conditionnement_lien() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    perform exiger_conditionnement(new.conditionnement_id, new.article_id);
    return new;
end $$;

CREATE FUNCTION verifier_conditionnements_article() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    perform exiger_conditionnement(new.conditionnement_achat_id, new.id);
    perform exiger_conditionnement(new.conditionnement_delivrance_id, new.id);
    return new;
end $$;

CREATE FUNCTION verifier_conditionnements_site() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    perform exiger_conditionnement(new.conditionnement_achat_id, new.article_id);
    perform exiger_conditionnement(new.conditionnement_delivrance_id, new.article_id);
    return new;
end $$;

CREATE FUNCTION verifier_nature_articles() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
    n integer;
    exemple text;
    m text;
begin
    select count(*), min(a.code), min(regles_nature(a, new)) into n, exemple, m
      from article a where a.nature = new.code and regles_nature(a, new) is not null;
    if n > 0 then
        raise exception '% article(s) de ce type ne respectent pas ce réglage (ex. %) : %', n, exemple, m;
    end if;
    if tg_op = 'UPDATE' and new.circuit <> old.circuit
       and exists (select 1 from stock s join article a on a.id = s.article_id where a.nature = new.code) then
        raise exception 'Ce type a du stock : son circuit (pharmacie ou économat) ne change plus';
    end if;
    return new;
end $$;

CREATE FUNCTION verifier_nature_sites() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
    n integer;
    exemple text;
    m text;
begin
    select count(*), min(a.code || ' @ ' || e.code), min(regles_article_site(s, new)) into n, exemple, m
      from article_site s
      join article a on a.id = s.article_id
      join etablissement e on e.id = s.etablissement_id
     where a.nature = new.code and regles_article_site(s, new) is not null;
    if n > 0 then
        raise exception '% article(s)-site(s) de ce type ne respectent pas ce réglage (ex. %) : %', n, exemple, m;
    end if;
    return null;
end $$;

CREATE FUNCTION verifier_role_magasin() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
    n       bigint;
    exemple text;
begin
    select count(*), min(m.code) into n, exemple
      from magasin m
     where m.role = new.code
       and not (case m.type when 'pui' then new.pour_pui when 'service' then new.pour_service else new.pour_economat end);
    if n > 0 then
        raise exception '% magasin(s) de ce rôle ne sont pas d''un type coché (ex. : %) : changez d''abord leur rôle', n, exemple;
    end if;
    if new.securise_stupefiants and not old.securise_stupefiants then
        update magasin set securise_stupefiants = true where role = new.code and not securise_stupefiants;
    end if;
    return new;
end $$;

CREATE FUNCTION verifier_sites_article() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
    n integer;
    exemple text;
    m text;
begin
    select count(*), min(e.code), min(regles_article_site(s)) into n, exemple, m
      from article_site s join etablissement e on e.id = s.etablissement_id
     where s.article_id = new.id and regles_article_site(s) is not null;
    if n > 0 then
        raise exception 'Le réglage local de % établissement(s) ne respecterait plus cette fiche (ex. %) : %', n, exemple, m;
    end if;
    return null;
end $$;

CREATE FUNCTION verrou_article() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    if (new.nature, new.referentiel_id, new.unite_stock) is distinct from (old.nature, old.referentiel_id, old.unite_stock)
       and exists (select 1 from mouvement where article_id = old.id) then
        raise exception 'Cet article a des mouvements : sa nature, son référentiel et son unité de stock ne changent plus (créez un nouvel article)';
    end if;
    return new;
end $$;

CREATE FUNCTION verrou_etablissement_pui() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION verrou_lot() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    if new.lot is not null and btrim(new.lot) <> '' then
        perform pg_advisory_xact_lock(hashtextextended('lot:' || new.article_id || ':' || upper(btrim(new.lot)), 0));
    end if;
    return new;
end $$;

CREATE FUNCTION verrou_magasin() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    if (new.etablissement_id, new.pui_id, new.type) is distinct from (old.etablissement_id, old.pui_id, old.type)
       and exists (select 1 from stock where magasin_id = old.id) then
        raise exception 'Ce magasin contient du stock : son établissement, sa PUI et son type ne changent plus (videz-le d''abord)';
    end if;
    return new;
end $$;

CREATE FUNCTION verrou_referentiel_utilise() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE TABLE code_barre (
    id bigint NOT NULL,
    article_id bigint NOT NULL,
    valeur text NOT NULL,
    type text DEFAULT 'gtin'::text NOT NULL,
    actif boolean DEFAULT true NOT NULL,
    conditionnement_id bigint,
    CONSTRAINT code_barre_type_check CHECK ((type = ANY (ARRAY['gtin'::text, 'iud_id'::text, 'autre'::text])))
);

CREATE VIEW article_code AS
 SELECT a.id AS article_id,
    a.referentiel_id,
    c.type,
    c.code,
    cle_code(c.type, c.code) AS cle
   FROM (article a
     CROSS JOIN LATERAL ( VALUES ('gtin'::text,a.gtin), ('cip13'::text,a.cip13), ('cip7'::text,a.cip7), ('ucd13'::text,a.ucd13), ('ucd7'::text,a.ucd7)) c(type, code))
  WHERE (c.code IS NOT NULL)
UNION ALL
 SELECT b.article_id,
    a.referentiel_id,
    b.type,
    b.valeur AS code,
    cle_code(b.type, b.valeur) AS cle
   FROM (code_barre b
     JOIN article a ON ((a.id = b.article_id)))
  WHERE b.actif;

CREATE TABLE article_code_externe (
    id bigint NOT NULL,
    article_id bigint NOT NULL,
    source_id bigint NOT NULL,
    code_externe text NOT NULL
);

CREATE SEQUENCE article_code_externe_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE article_code_externe_id_seq OWNED BY article_code_externe.id;

CREATE TABLE article_fournisseur (
    id bigint NOT NULL,
    article_id bigint NOT NULL,
    fournisseur_id bigint NOT NULL,
    etablissement_id bigint,
    reference_fournisseur text,
    rang integer DEFAULT 1 NOT NULL,
    prix_unitaire_ht numeric(12,4),
    taux_tva numeric(5,2),
    date_debut date,
    date_fin date,
    actif boolean DEFAULT true NOT NULL,
    conditionnement_id bigint,
    CONSTRAINT article_fournisseur_check CHECK (((date_fin IS NULL) OR (date_debut IS NULL) OR (date_fin >= date_debut))),
    CONSTRAINT article_fournisseur_prix_unitaire_ht_check CHECK ((prix_unitaire_ht >= (0)::numeric)),
    CONSTRAINT article_fournisseur_rang_check CHECK ((rang >= 1)),
    CONSTRAINT article_fournisseur_taux_tva_check CHECK ((taux_tva >= (0)::numeric))
);

CREATE SEQUENCE article_fournisseur_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE article_fournisseur_id_seq OWNED BY article_fournisseur.id;

CREATE SEQUENCE article_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE article_id_seq OWNED BY article.id;

CREATE TABLE article_magasin (
    id bigint NOT NULL,
    magasin_id bigint NOT NULL,
    article_id bigint NOT NULL,
    emplacement_principal_id bigint,
    stock_mini numeric(12,3),
    stock_maxi numeric(12,3),
    point_commande numeric(12,3),
    actif boolean DEFAULT true NOT NULL,
    CONSTRAINT article_magasin_check CHECK (((stock_maxi IS NULL) OR (stock_mini IS NULL) OR (stock_maxi >= stock_mini))),
    CONSTRAINT article_magasin_point_commande_check CHECK ((point_commande >= (0)::numeric)),
    CONSTRAINT article_magasin_stock_maxi_check CHECK ((stock_maxi >= (0)::numeric)),
    CONSTRAINT article_magasin_stock_mini_check CHECK ((stock_mini >= (0)::numeric))
);

CREATE SEQUENCE article_magasin_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE article_magasin_id_seq OWNED BY article_magasin.id;

CREATE TABLE article_provenance (
    article_id bigint NOT NULL,
    champ text NOT NULL,
    source_id bigint NOT NULL,
    code_externe text NOT NULL,
    valeur jsonb,
    le timestamp with time zone DEFAULT now() NOT NULL,
    utilisateur text DEFAULT COALESCE(NULLIF(current_setting('stocks.utilisateur'::text, true), ''::text), 'système'::text) NOT NULL
);

CREATE SEQUENCE article_site_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE article_site_id_seq OWNED BY article_site.id;

CREATE TABLE catalogue_produit (
    id bigint NOT NULL,
    source_id bigint NOT NULL,
    code_externe text NOT NULL,
    designation text,
    donnees jsonb DEFAULT '{}'::jsonb NOT NULL,
    brut jsonb,
    importe_le timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE catalogue_produit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE catalogue_produit_id_seq OWNED BY catalogue_produit.id;

CREATE SEQUENCE code_barre_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE code_barre_id_seq OWNED BY code_barre.id;

CREATE TABLE compteur (
    id bigint NOT NULL,
    entite text NOT NULL,
    variante text DEFAULT ''::text NOT NULL,
    prefixe text DEFAULT ''::text NOT NULL,
    longueur integer DEFAULT 6 NOT NULL,
    prochain bigint DEFAULT 1 NOT NULL,
    actif boolean DEFAULT true NOT NULL,
    etablissement_id bigint,
    CONSTRAINT compteur_longueur_check CHECK (((longueur >= 1) AND (longueur <= 12))),
    CONSTRAINT compteur_prochain_check CHECK ((prochain >= 1))
);

CREATE SEQUENCE compteur_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE compteur_id_seq OWNED BY compteur.id;

CREATE TABLE conditionnement (
    id bigint NOT NULL,
    article_id bigint NOT NULL,
    libelle text NOT NULL,
    quantite numeric(12,3) NOT NULL,
    fournisseur_id bigint,
    origine text DEFAULT 'saisie'::text NOT NULL,
    actif boolean DEFAULT true NOT NULL,
    forme_id bigint NOT NULL,
    nombre numeric(12,3) NOT NULL,
    contenu_id bigint,
    complement text,
    CONSTRAINT conditionnement_libelle_check CHECK ((btrim(libelle) <> ''::text)),
    CONSTRAINT conditionnement_nombre_check CHECK ((nombre > (0)::numeric)),
    CONSTRAINT conditionnement_origine_check CHECK ((origine = ANY (ARRAY['saisie'::text, 'bdpm'::text]))),
    CONSTRAINT conditionnement_quantite_check CHECK ((quantite > (0)::numeric))
);

CREATE SEQUENCE conditionnement_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE conditionnement_id_seq OWNED BY conditionnement.id;

CREATE TABLE emplacement (
    id bigint NOT NULL,
    magasin_id bigint NOT NULL,
    code text NOT NULL,
    libelle text,
    actif boolean DEFAULT true NOT NULL
);

CREATE SEQUENCE emplacement_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE emplacement_id_seq OWNED BY emplacement.id;

CREATE TABLE entite_juridique (
    id bigint NOT NULL,
    code text NOT NULL,
    raison_sociale text NOT NULL,
    finess_ej text,
    siren text,
    code_societe_compta text,
    actif boolean DEFAULT true NOT NULL,
    CONSTRAINT entite_juridique_finess_ej_check CHECK ((finess_ej ~ '^[0-9AB]{9}$'::text)),
    CONSTRAINT entite_juridique_siren_check CHECK ((siren ~ '^[0-9]{9}$'::text))
);

CREATE SEQUENCE entite_juridique_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE entite_juridique_id_seq OWNED BY entite_juridique.id;

CREATE TABLE etablissement (
    id bigint NOT NULL,
    entite_juridique_id bigint NOT NULL,
    code text NOT NULL,
    raison_sociale text NOT NULL,
    nom_usuel text,
    siret text,
    finess_geographique text,
    finess_pmsi text,
    secteur_financement text DEFAULT 'ex_oqn'::text NOT NULL,
    adresse text,
    code_postal text,
    commune text,
    pui_id bigint,
    actif boolean DEFAULT true NOT NULL,
    CONSTRAINT etablissement_finess_geographique_check CHECK ((finess_geographique ~ '^[0-9AB]{9}$'::text)),
    CONSTRAINT etablissement_finess_pmsi_check CHECK ((finess_pmsi ~ '^[0-9AB]{9}$'::text)),
    CONSTRAINT etablissement_secteur_financement_check CHECK ((secteur_financement = ANY (ARRAY['ex_oqn'::text, 'ex_dg'::text]))),
    CONSTRAINT etablissement_siret_check CHECK ((siret ~ '^[0-9]{14}$'::text))
);

CREATE SEQUENCE etablissement_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE etablissement_id_seq OWNED BY etablissement.id;

CREATE TABLE etablissement_referentiel (
    id bigint NOT NULL,
    etablissement_id bigint NOT NULL,
    nature text NOT NULL,
    referentiel_id bigint NOT NULL
);

CREATE SEQUENCE etablissement_referentiel_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE etablissement_referentiel_id_seq OWNED BY etablissement_referentiel.id;

CREATE TABLE famille (
    id bigint NOT NULL,
    referentiel_id bigint,
    code text NOT NULL,
    libelle text NOT NULL,
    nature text NOT NULL,
    compte_comptable text,
    actif boolean DEFAULT true NOT NULL
);

CREATE SEQUENCE famille_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE famille_id_seq OWNED BY famille.id;

CREATE TABLE forme_conditionnement (
    id bigint NOT NULL,
    libelle text NOT NULL,
    pluriel text,
    ordre integer DEFAULT 0 NOT NULL,
    actif boolean DEFAULT true NOT NULL,
    CONSTRAINT forme_conditionnement_libelle_check CHECK ((btrim(libelle) <> ''::text))
);

CREATE SEQUENCE forme_conditionnement_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE forme_conditionnement_id_seq OWNED BY forme_conditionnement.id;

CREATE TABLE fournisseur (
    id bigint NOT NULL,
    code text NOT NULL,
    raison_sociale text NOT NULL,
    type text DEFAULT 'fournisseur'::text NOT NULL,
    siret text,
    adresse text,
    code_postal text,
    commune text,
    telephone text,
    email text,
    actif boolean DEFAULT true NOT NULL,
    CONSTRAINT fournisseur_siret_check CHECK ((siret ~ '^[0-9]{14}$'::text)),
    CONSTRAINT fournisseur_type_check CHECK ((type = ANY (ARRAY['fournisseur'::text, 'laboratoire'::text, 'grossiste'::text, 'centrale'::text])))
);

CREATE SEQUENCE fournisseur_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE fournisseur_id_seq OWNED BY fournisseur.id;

CREATE TABLE import_catalogue (
    id bigint NOT NULL,
    source_id bigint NOT NULL,
    fichier text,
    lignes integer NOT NULL,
    le timestamp with time zone DEFAULT now() NOT NULL,
    utilisateur text DEFAULT COALESCE(NULLIF(current_setting('stocks.utilisateur'::text, true), ''::text), 'système'::text) NOT NULL
);

CREATE SEQUENCE import_catalogue_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE import_catalogue_id_seq OWNED BY import_catalogue.id;

CREATE TABLE journal (
    id bigint NOT NULL,
    le timestamp with time zone DEFAULT now() NOT NULL,
    utilisateur text DEFAULT COALESCE(NULLIF(current_setting('stocks.utilisateur'::text, true), ''::text), 'système'::text) NOT NULL,
    table_nom text NOT NULL,
    ligne_id bigint,
    operation text NOT NULL,
    avant jsonb,
    apres jsonb
);

CREATE SEQUENCE journal_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE journal_id_seq OWNED BY journal.id;

CREATE TABLE lot (
    id bigint NOT NULL,
    article_id bigint NOT NULL,
    lot text NOT NULL,
    peremption date,
    cree_le timestamp with time zone DEFAULT now() NOT NULL,
    gtin text,
    CONSTRAINT lot_gtin_check CHECK ((gtin ~ '^[0-9]{8,14}$'::text))
);

CREATE SEQUENCE lot_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE lot_id_seq OWNED BY lot.id;

CREATE TABLE magasin (
    id bigint NOT NULL,
    etablissement_id bigint NOT NULL,
    code text NOT NULL,
    libelle text NOT NULL,
    type text NOT NULL,
    role text,
    uf_id bigint,
    pui_id bigint,
    magasin_source_id bigint,
    actif boolean DEFAULT true NOT NULL,
    securise_stupefiants boolean DEFAULT false NOT NULL,
    reception_directe boolean DEFAULT false NOT NULL,
    CONSTRAINT magasin_pui_economat CHECK (((type <> 'economat'::text) OR (pui_id IS NULL))),
    CONSTRAINT magasin_pui_obligatoire CHECK (((type <> 'pui'::text) OR (pui_id IS NOT NULL))),
    CONSTRAINT magasin_source_soi CHECK ((magasin_source_id IS DISTINCT FROM id)),
    CONSTRAINT magasin_type_check CHECK ((type = ANY (ARRAY['pui'::text, 'economat'::text, 'service'::text])))
);

CREATE SEQUENCE magasin_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE magasin_id_seq OWNED BY magasin.id;

CREATE TABLE magasin_partage (
    id bigint NOT NULL,
    magasin_id bigint NOT NULL,
    etablissement_id bigint NOT NULL,
    motif text
);

CREATE SEQUENCE magasin_partage_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE magasin_partage_id_seq OWNED BY magasin_partage.id;

CREATE TABLE mouvement (
    id bigint NOT NULL,
    le timestamp with time zone DEFAULT now() NOT NULL,
    utilisateur text DEFAULT COALESCE(NULLIF(current_setting('stocks.utilisateur'::text, true), ''::text), 'système'::text) NOT NULL,
    type text NOT NULL,
    article_id bigint NOT NULL,
    quantite numeric(14,3) NOT NULL,
    magasin_source_id bigint,
    emplacement_source_id bigint,
    magasin_destination_id bigint,
    emplacement_destination_id bigint,
    lot text,
    numero_serie text,
    peremption date,
    fournisseur_id bigint,
    prix_unitaire numeric(14,4),
    uf_id bigint,
    sejour text,
    prescripteur text,
    motif text,
    document text,
    valeur_unitaire numeric(14,4),
    hors_regle boolean DEFAULT false NOT NULL,
    proprietaire_id bigint,
    proprietaire_destination_id bigint,
    cession boolean DEFAULT false NOT NULL,
    gtin text,
    prix_achat numeric(14,4),
    iud text,
    conditionnement_id bigint,
    nombre numeric(14,3),
    contenance numeric(12,3),
    CONSTRAINT mouvement_contenance_check CHECK ((contenance > (0)::numeric)),
    CONSTRAINT mouvement_gtin_check CHECK ((gtin ~ '^[0-9]{8,14}$'::text)),
    CONSTRAINT mouvement_nombre_check CHECK ((nombre > (0)::numeric)),
    CONSTRAINT mouvement_prix_achat_check CHECK ((prix_achat >= (0)::numeric)),
    CONSTRAINT mouvement_prix_unitaire_check CHECK ((prix_unitaire >= (0)::numeric)),
    CONSTRAINT mouvement_quantite_check CHECK ((quantite > (0)::numeric)),
    CONSTRAINT mouvement_type_check CHECK ((type = ANY (ARRAY['reception'::text, 'transfert'::text, 'deplacement'::text, 'sortie'::text, 'retour_service'::text, 'retour_fournisseur'::text, 'destruction'::text, 'inventaire_plus'::text, 'inventaire_moins'::text])))
);

CREATE SEQUENCE mouvement_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE mouvement_id_seq OWNED BY mouvement.id;

CREATE SEQUENCE nature_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE nature_id_seq OWNED BY nature.id;

CREATE TABLE parametre (
    id bigint NOT NULL,
    cle text NOT NULL,
    libelle text NOT NULL,
    valeur text NOT NULL,
    genre text DEFAULT 'texte'::text NOT NULL,
    choix text[],
    aide text,
    groupe text DEFAULT 'Général'::text NOT NULL,
    ordre integer DEFAULT 0 NOT NULL,
    CONSTRAINT parametre_genre_check CHECK ((genre = ANY (ARRAY['texte'::text, 'entier'::text, 'booleen'::text, 'choix'::text])))
);

CREATE SEQUENCE parametre_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE parametre_id_seq OWNED BY parametre.id;

CREATE TABLE pole (
    id bigint NOT NULL,
    etablissement_id bigint NOT NULL,
    code text NOT NULL,
    libelle text NOT NULL,
    actif boolean DEFAULT true NOT NULL
);

CREATE SEQUENCE pole_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE pole_id_seq OWNED BY pole.id;

CREATE TABLE pui (
    id bigint NOT NULL,
    code text NOT NULL,
    libelle text NOT NULL,
    pharmacien_gerant text,
    etablissement_siege_id bigint,
    cadre text DEFAULT 'propre'::text NOT NULL,
    actif boolean DEFAULT true NOT NULL,
    controle_stupefiants text DEFAULT COALESCE(parametre_texte('controle_stupefiants_defaut'::text), 'strict'::text) NOT NULL,
    CONSTRAINT pui_cadre_check CHECK ((cadre = ANY (ARRAY['propre'::text, 'multi_sites'::text, 'convention'::text, 'gcs'::text]))),
    CONSTRAINT pui_controle_stupefiants_check CHECK ((controle_stupefiants = ANY (ARRAY['strict'::text, 'souple'::text])))
);

CREATE SEQUENCE pui_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE pui_id_seq OWNED BY pui.id;

CREATE TABLE ref_atc (
    code text NOT NULL,
    niveau smallint NOT NULL,
    libelle text NOT NULL,
    parent text
);

CREATE TABLE ref_cip (
    cip13 text NOT NULL,
    cip7 text,
    cis text,
    specialite text,
    presentation text,
    forme text,
    voies text,
    titulaire text,
    etat text,
    commercialise text,
    taux text,
    prix numeric(12,2),
    recherche text GENERATED ALWAYS AS (sans_accent(((((COALESCE(specialite, ''::text) || ' '::text) || COALESCE(presentation, ''::text)) || ' '::text) || COALESCE(titulaire, ''::text)))) STORED,
    libelle_atih text,
    ucd7 text
);

CREATE TABLE ref_import (
    source text NOT NULL,
    libelle text NOT NULL,
    version text,
    fichier text,
    lignes integer NOT NULL,
    importe_le timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE ref_lpp (
    code text NOT NULL,
    libelle text NOT NULL,
    chemin text,
    tarif numeric(12,2),
    tarif_depuis date,
    date_fin date,
    type_prestation text,
    indication text,
    en_sus boolean DEFAULT false NOT NULL,
    en_sus_depuis date,
    chapitres text,
    recherche text
);

CREATE TABLE ref_lpp_arbo (
    chemin text NOT NULL,
    niveau smallint NOT NULL,
    libelle text NOT NULL
);

CREATE TABLE ref_ucd (
    ucd7 text NOT NULL,
    ucd13 text NOT NULL,
    libelle text NOT NULL,
    laboratoire text,
    listes text,
    prix_ht numeric(12,3),
    inscrit_le date,
    radie_le date,
    motif_fin text,
    dci text,
    code_atc text,
    en_sus boolean DEFAULT false NOT NULL,
    en_sus_depuis date,
    recherche text GENERATED ALWAYS AS (sans_accent(((((libelle || ' '::text) || COALESCE(dci, ''::text)) || ' '::text) || COALESCE(laboratoire, ''::text)))) STORED
);

CREATE TABLE referentiel (
    id bigint NOT NULL,
    code text NOT NULL,
    libelle text NOT NULL,
    abrege text,
    pui_gestionnaire_id bigint,
    actif boolean DEFAULT true NOT NULL
);

CREATE SEQUENCE referentiel_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE referentiel_id_seq OWNED BY referentiel.id;

CREATE TABLE risque_service (
    id bigint NOT NULL,
    article_id bigint NOT NULL,
    service_id bigint NOT NULL,
    motif text
);

CREATE SEQUENCE risque_service_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE risque_service_id_seq OWNED BY risque_service.id;

CREATE TABLE role_magasin (
    id bigint NOT NULL,
    code text NOT NULL,
    libelle text NOT NULL,
    pour_pui boolean DEFAULT false NOT NULL,
    pour_service boolean DEFAULT false NOT NULL,
    pour_economat boolean DEFAULT false NOT NULL,
    refrigere boolean DEFAULT false NOT NULL,
    securise_stupefiants boolean DEFAULT false NOT NULL,
    nature text,
    ordre integer DEFAULT 0 NOT NULL,
    actif boolean DEFAULT true NOT NULL,
    CONSTRAINT role_magasin_type CHECK ((pour_pui OR pour_service OR pour_economat))
);

CREATE SEQUENCE role_magasin_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE role_magasin_id_seq OWNED BY role_magasin.id;

CREATE TABLE service (
    id bigint NOT NULL,
    etablissement_id bigint NOT NULL,
    pole_id bigint,
    code text NOT NULL,
    libelle text NOT NULL,
    type text DEFAULT 'soins'::text NOT NULL,
    actif boolean DEFAULT true NOT NULL,
    CONSTRAINT service_type_check CHECK ((type = ANY (ARRAY['soins'::text, 'medico_technique'::text, 'logistique'::text, 'administratif'::text])))
);

CREATE SEQUENCE service_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE service_id_seq OWNED BY service.id;

CREATE TABLE source_externe (
    id bigint NOT NULL,
    code text NOT NULL,
    libelle text NOT NULL,
    type text DEFAULT 'centrale'::text NOT NULL,
    fournisseur_id bigint,
    actif boolean DEFAULT true NOT NULL,
    CONSTRAINT source_externe_type_check CHECK ((type = ANY (ARRAY['centrale'::text, 'referentiel_officiel'::text, 'fournisseur'::text, 'autre'::text])))
);

CREATE SEQUENCE source_externe_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE source_externe_id_seq OWNED BY source_externe.id;

CREATE TABLE stock (
    id bigint NOT NULL,
    magasin_id bigint NOT NULL,
    emplacement_id bigint,
    article_id bigint NOT NULL,
    lot text,
    numero_serie text,
    peremption date,
    quantite numeric(14,3) NOT NULL,
    maj_le timestamp with time zone DEFAULT now() NOT NULL,
    proprietaire_id bigint NOT NULL,
    CONSTRAINT stock_quantite_check CHECK ((quantite >= (0)::numeric))
);

CREATE SEQUENCE stock_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE stock_id_seq OWNED BY stock.id;

CREATE TABLE uf (
    id bigint NOT NULL,
    etablissement_id bigint NOT NULL,
    service_id bigint NOT NULL,
    code text NOT NULL,
    libelle text NOT NULL,
    activite text NOT NULL,
    code_um text,
    centre_cout text,
    date_debut date,
    date_fin date,
    actif boolean DEFAULT true NOT NULL,
    CONSTRAINT uf_activite_check CHECK ((activite = ANY (ARRAY['MCO'::text, 'SMR'::text, 'HAD'::text, 'PSY'::text, 'autre'::text]))),
    CONSTRAINT uf_check CHECK (((date_fin IS NULL) OR (date_debut IS NULL) OR (date_fin >= date_debut)))
);

CREATE SEQUENCE uf_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE uf_id_seq OWNED BY uf.id;

CREATE TABLE valorisation (
    id bigint NOT NULL,
    etablissement_id bigint NOT NULL,
    article_id bigint NOT NULL,
    pump numeric(14,4) DEFAULT 0 NOT NULL,
    maj_le timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE valorisation_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE valorisation_id_seq OWNED BY valorisation.id;

ALTER TABLE ONLY article ALTER COLUMN id SET DEFAULT nextval('article_id_seq'::regclass);

ALTER TABLE ONLY article_code_externe ALTER COLUMN id SET DEFAULT nextval('article_code_externe_id_seq'::regclass);

ALTER TABLE ONLY article_fournisseur ALTER COLUMN id SET DEFAULT nextval('article_fournisseur_id_seq'::regclass);

ALTER TABLE ONLY article_magasin ALTER COLUMN id SET DEFAULT nextval('article_magasin_id_seq'::regclass);

ALTER TABLE ONLY article_site ALTER COLUMN id SET DEFAULT nextval('article_site_id_seq'::regclass);

ALTER TABLE ONLY catalogue_produit ALTER COLUMN id SET DEFAULT nextval('catalogue_produit_id_seq'::regclass);

ALTER TABLE ONLY code_barre ALTER COLUMN id SET DEFAULT nextval('code_barre_id_seq'::regclass);

ALTER TABLE ONLY compteur ALTER COLUMN id SET DEFAULT nextval('compteur_id_seq'::regclass);

ALTER TABLE ONLY conditionnement ALTER COLUMN id SET DEFAULT nextval('conditionnement_id_seq'::regclass);

ALTER TABLE ONLY emplacement ALTER COLUMN id SET DEFAULT nextval('emplacement_id_seq'::regclass);

ALTER TABLE ONLY entite_juridique ALTER COLUMN id SET DEFAULT nextval('entite_juridique_id_seq'::regclass);

ALTER TABLE ONLY etablissement ALTER COLUMN id SET DEFAULT nextval('etablissement_id_seq'::regclass);

ALTER TABLE ONLY etablissement_referentiel ALTER COLUMN id SET DEFAULT nextval('etablissement_referentiel_id_seq'::regclass);

ALTER TABLE ONLY famille ALTER COLUMN id SET DEFAULT nextval('famille_id_seq'::regclass);

ALTER TABLE ONLY forme_conditionnement ALTER COLUMN id SET DEFAULT nextval('forme_conditionnement_id_seq'::regclass);

ALTER TABLE ONLY fournisseur ALTER COLUMN id SET DEFAULT nextval('fournisseur_id_seq'::regclass);

ALTER TABLE ONLY import_catalogue ALTER COLUMN id SET DEFAULT nextval('import_catalogue_id_seq'::regclass);

ALTER TABLE ONLY journal ALTER COLUMN id SET DEFAULT nextval('journal_id_seq'::regclass);

ALTER TABLE ONLY lot ALTER COLUMN id SET DEFAULT nextval('lot_id_seq'::regclass);

ALTER TABLE ONLY magasin ALTER COLUMN id SET DEFAULT nextval('magasin_id_seq'::regclass);

ALTER TABLE ONLY magasin_partage ALTER COLUMN id SET DEFAULT nextval('magasin_partage_id_seq'::regclass);

ALTER TABLE ONLY mouvement ALTER COLUMN id SET DEFAULT nextval('mouvement_id_seq'::regclass);

ALTER TABLE ONLY nature ALTER COLUMN id SET DEFAULT nextval('nature_id_seq'::regclass);

ALTER TABLE ONLY parametre ALTER COLUMN id SET DEFAULT nextval('parametre_id_seq'::regclass);

ALTER TABLE ONLY pole ALTER COLUMN id SET DEFAULT nextval('pole_id_seq'::regclass);

ALTER TABLE ONLY pui ALTER COLUMN id SET DEFAULT nextval('pui_id_seq'::regclass);

ALTER TABLE ONLY referentiel ALTER COLUMN id SET DEFAULT nextval('referentiel_id_seq'::regclass);

ALTER TABLE ONLY risque_service ALTER COLUMN id SET DEFAULT nextval('risque_service_id_seq'::regclass);

ALTER TABLE ONLY role_magasin ALTER COLUMN id SET DEFAULT nextval('role_magasin_id_seq'::regclass);

ALTER TABLE ONLY service ALTER COLUMN id SET DEFAULT nextval('service_id_seq'::regclass);

ALTER TABLE ONLY source_externe ALTER COLUMN id SET DEFAULT nextval('source_externe_id_seq'::regclass);

ALTER TABLE ONLY stock ALTER COLUMN id SET DEFAULT nextval('stock_id_seq'::regclass);

ALTER TABLE ONLY uf ALTER COLUMN id SET DEFAULT nextval('uf_id_seq'::regclass);

ALTER TABLE ONLY valorisation ALTER COLUMN id SET DEFAULT nextval('valorisation_id_seq'::regclass);

INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (1, 'referentiel', '', 'REF', 3, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (2, 'pui', '', 'PUI', 3, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (3, 'entite_juridique', '', 'EJ', 3, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (4, 'etablissement', '', 'ETB', 3, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (5, 'pole', '', 'POL', 3, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (6, 'service', '', 'SRV', 4, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (7, 'uf', '', 'UF', 4, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (8, 'magasin', '', 'MAG', 3, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (9, 'emplacement', '', 'EMP', 5, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (10, 'famille', '', 'FAM', 4, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (11, 'article', 'medicament', 'MED', 6, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (12, 'article', 'dm', 'DM', 6, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (13, 'article', 'dmi', 'DMI', 6, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (14, 'article', 'economat', 'ECO', 6, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (15, 'fournisseur', '', 'FRN', 5, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (16, 'source_externe', '', 'SRC', 3, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (17, 'nature', '', 'NAT', 3, 1, true, NULL);
INSERT INTO compteur (id, entite, variante, prefixe, longueur, prochain, actif, etablissement_id) VALUES (18, 'role_magasin', '', 'ROL', 3, 1, true, NULL);

INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (1, 'Boîte', NULL, 10, true);
INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (2, 'Carton', NULL, 20, true);
INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (3, 'Sachet', NULL, 30, true);
INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (4, 'Paquet', NULL, 40, true);
INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (5, 'Étui', NULL, 50, true);
INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (6, 'Plaquette', NULL, 60, true);
INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (7, 'Flacon', NULL, 70, true);
INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (8, 'Rouleau', NULL, 80, true);
INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (9, 'Bidon', NULL, 90, true);
INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (10, 'Colis', NULL, 100, true);
INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (11, 'Lot', NULL, 110, true);
INSERT INTO forme_conditionnement (id, libelle, pluriel, ordre, actif) VALUES (12, 'Palette', NULL, 120, true);

INSERT INTO nature (id, code, libelle, sigle, circuit, champs_medicament, champs_dm, tracabilite_minimale, sortie_nominative, lot_entree, lot_sortie, serie_entree, serie_sortie, peremption_entree, peremption_sortie, conservation, unite_stock, compte_comptable, ordre, actif) VALUES (1, 'medicament', 'Médicament', 'Méd.', 'pharmacie', true, false, 'aucune', 'facultative', 'facultatif', 'facultatif', 'sans_objet', 'sans_objet', 'obligatoire', 'facultatif', 'ambiante', 'unité', NULL, 1, true);
INSERT INTO nature (id, code, libelle, sigle, circuit, champs_medicament, champs_dm, tracabilite_minimale, sortie_nominative, lot_entree, lot_sortie, serie_entree, serie_sortie, peremption_entree, peremption_sortie, conservation, unite_stock, compte_comptable, ordre, actif) VALUES (2, 'dm', 'Dispositif médical', 'DM', 'pharmacie', false, true, 'aucune', 'facultative', 'facultatif', 'facultatif', 'sans_objet', 'sans_objet', 'facultatif', 'sans_objet', 'ambiante', 'unité', NULL, 2, true);
INSERT INTO nature (id, code, libelle, sigle, circuit, champs_medicament, champs_dm, tracabilite_minimale, sortie_nominative, lot_entree, lot_sortie, serie_entree, serie_sortie, peremption_entree, peremption_sortie, conservation, unite_stock, compte_comptable, ordre, actif) VALUES (3, 'dmi', 'DMI', 'DMI', 'pharmacie', false, true, 'lot_ou_serie', 'obligatoire', 'obligatoire', 'obligatoire', 'facultatif', 'facultatif', 'obligatoire', 'facultatif', 'ambiante', 'unité', NULL, 3, true);
INSERT INTO nature (id, code, libelle, sigle, circuit, champs_medicament, champs_dm, tracabilite_minimale, sortie_nominative, lot_entree, lot_sortie, serie_entree, serie_sortie, peremption_entree, peremption_sortie, conservation, unite_stock, compte_comptable, ordre, actif) VALUES (4, 'economat', 'Économat', 'Éco.', 'economat', false, false, 'aucune', 'facultative', 'sans_objet', 'sans_objet', 'sans_objet', 'sans_objet', 'sans_objet', 'sans_objet', 'ambiante', 'unité', NULL, 4, true);

INSERT INTO parametre (id, cle, libelle, valeur, genre, choix, aide, groupe, ordre) VALUES (1, 'nom_installation', 'Nom affiché', 'Pharmacie et économat', 'texte', NULL, 'Nom du groupe ou de l''installation, affiché en haut de chaque page.', 'Général', 1);
INSERT INTO parametre (id, cle, libelle, valeur, genre, choix, aide, groupe, ordre) VALUES (2, 'alerte_peremption_mois', 'Alerte de péremption (mois)', '3', 'entier', NULL, 'Un lot qui périme dans ce délai est signalé (vue du stock).', 'Stock', 1);
INSERT INTO parametre (id, cle, libelle, valeur, genre, choix, aide, groupe, ordre) VALUES (3, 'alerte_conservation', 'Alerte de conservation', 'oui', 'booleen', NULL, 'Prévenir quand un article ambiant entre dans un frigo, ou un article réfrigéré ailleurs.', 'Stock', 2);
INSERT INTO parametre (id, cle, libelle, valeur, genre, choix, aide, groupe, ordre) VALUES (4, 'controle_stupefiants_defaut', 'Contrôle des stupéfiants d''une nouvelle PUI', 'strict', 'choix', '{strict,souple}', 'Réglage proposé à la création d''une PUI ; chaque PUI le change ensuite.', 'Stupéfiants', 1);

INSERT INTO role_magasin (id, code, libelle, pour_pui, pour_service, pour_economat, refrigere, securise_stupefiants, nature, ordre, actif) VALUES (1, 'reserve', 'Réserve', true, false, true, false, false, NULL, 1, true);
INSERT INTO role_magasin (id, code, libelle, pour_pui, pour_service, pour_economat, refrigere, securise_stupefiants, nature, ordre, actif) VALUES (2, 'depot', 'Dépôt de site', true, false, true, false, false, NULL, 2, true);
INSERT INTO role_magasin (id, code, libelle, pour_pui, pour_service, pour_economat, refrigere, securise_stupefiants, nature, ordre, actif) VALUES (3, 'coffre_stupefiants', 'Coffre des stupéfiants', true, false, false, false, true, NULL, 3, true);
INSERT INTO role_magasin (id, code, libelle, pour_pui, pour_service, pour_economat, refrigere, securise_stupefiants, nature, ordre, actif) VALUES (4, 'froid', 'Frigo', true, false, false, true, false, NULL, 4, true);
INSERT INTO role_magasin (id, code, libelle, pour_pui, pour_service, pour_economat, refrigere, securise_stupefiants, nature, ordre, actif) VALUES (5, 'dmi', 'Réserve des DMI', true, false, false, false, false, 'dmi', 5, true);
INSERT INTO role_magasin (id, code, libelle, pour_pui, pour_service, pour_economat, refrigere, securise_stupefiants, nature, ordre, actif) VALUES (6, 'armoire', 'Armoire de service', false, true, false, false, false, NULL, 6, true);
INSERT INTO role_magasin (id, code, libelle, pour_pui, pour_service, pour_economat, refrigere, securise_stupefiants, nature, ordre, actif) VALUES (7, 'arsenal', 'Arsenal', false, true, false, false, false, NULL, 7, true);
INSERT INTO role_magasin (id, code, libelle, pour_pui, pour_service, pour_economat, refrigere, securise_stupefiants, nature, ordre, actif) VALUES (8, 'depot_antenne', 'Dépôt d''antenne (HAD)', false, true, false, false, false, NULL, 8, true);

SELECT pg_catalog.setval('article_code_externe_id_seq', 1, false);

SELECT pg_catalog.setval('article_fournisseur_id_seq', 1, false);

SELECT pg_catalog.setval('article_id_seq', 1, false);

SELECT pg_catalog.setval('article_magasin_id_seq', 1, false);

SELECT pg_catalog.setval('article_site_id_seq', 1, false);

SELECT pg_catalog.setval('catalogue_produit_id_seq', 1, false);

SELECT pg_catalog.setval('code_barre_id_seq', 1, false);

SELECT pg_catalog.setval('compteur_id_seq', 18, true);

SELECT pg_catalog.setval('conditionnement_id_seq', 1, false);

SELECT pg_catalog.setval('emplacement_id_seq', 1, false);

SELECT pg_catalog.setval('entite_juridique_id_seq', 1, false);

SELECT pg_catalog.setval('etablissement_id_seq', 1, false);

SELECT pg_catalog.setval('etablissement_referentiel_id_seq', 1, false);

SELECT pg_catalog.setval('famille_id_seq', 1, false);

SELECT pg_catalog.setval('forme_conditionnement_id_seq', 12, true);

SELECT pg_catalog.setval('fournisseur_id_seq', 1, false);

SELECT pg_catalog.setval('import_catalogue_id_seq', 1, false);

SELECT pg_catalog.setval('journal_id_seq', 1, false);

SELECT pg_catalog.setval('lot_id_seq', 1, false);

SELECT pg_catalog.setval('magasin_id_seq', 1, false);

SELECT pg_catalog.setval('magasin_partage_id_seq', 1, false);

SELECT pg_catalog.setval('mouvement_id_seq', 1, false);

SELECT pg_catalog.setval('nature_id_seq', 4, true);

SELECT pg_catalog.setval('parametre_id_seq', 4, true);

SELECT pg_catalog.setval('pole_id_seq', 1, false);

SELECT pg_catalog.setval('pui_id_seq', 1, false);

SELECT pg_catalog.setval('referentiel_id_seq', 1, false);

SELECT pg_catalog.setval('risque_service_id_seq', 1, false);

SELECT pg_catalog.setval('role_magasin_id_seq', 8, true);

SELECT pg_catalog.setval('service_id_seq', 1, false);

SELECT pg_catalog.setval('source_externe_id_seq', 1, false);

SELECT pg_catalog.setval('stock_id_seq', 1, false);

SELECT pg_catalog.setval('uf_id_seq', 1, false);

SELECT pg_catalog.setval('valorisation_id_seq', 1, false);

ALTER TABLE ONLY article_code_externe
    ADD CONSTRAINT article_code_externe_article_id_source_id_key UNIQUE (article_id, source_id);

ALTER TABLE ONLY article_code_externe
    ADD CONSTRAINT article_code_externe_pkey PRIMARY KEY (id);

ALTER TABLE ONLY article_code_externe
    ADD CONSTRAINT article_code_externe_source_id_code_externe_key UNIQUE (source_id, code_externe);

ALTER TABLE ONLY article_fournisseur
    ADD CONSTRAINT article_fournisseur_pkey PRIMARY KEY (id);

ALTER TABLE ONLY article_magasin
    ADD CONSTRAINT article_magasin_magasin_id_article_id_key UNIQUE (magasin_id, article_id);

ALTER TABLE ONLY article_magasin
    ADD CONSTRAINT article_magasin_pkey PRIMARY KEY (id);

ALTER TABLE ONLY article
    ADD CONSTRAINT article_pkey PRIMARY KEY (id);

ALTER TABLE ONLY article_provenance
    ADD CONSTRAINT article_provenance_pkey PRIMARY KEY (article_id, champ);

ALTER TABLE ONLY article
    ADD CONSTRAINT article_referentiel_id_code_key UNIQUE (referentiel_id, code);

ALTER TABLE ONLY article_site
    ADD CONSTRAINT article_site_article_id_etablissement_id_key UNIQUE (article_id, etablissement_id);

ALTER TABLE ONLY article_site
    ADD CONSTRAINT article_site_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalogue_produit
    ADD CONSTRAINT catalogue_produit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY catalogue_produit
    ADD CONSTRAINT catalogue_produit_source_id_code_externe_key UNIQUE (source_id, code_externe);

ALTER TABLE ONLY code_barre
    ADD CONSTRAINT code_barre_article_id_valeur_key UNIQUE (article_id, valeur);

ALTER TABLE ONLY code_barre
    ADD CONSTRAINT code_barre_pkey PRIMARY KEY (id);

ALTER TABLE ONLY compteur
    ADD CONSTRAINT compteur_pkey PRIMARY KEY (id);

ALTER TABLE ONLY conditionnement
    ADD CONSTRAINT conditionnement_article_id_fournisseur_id_libelle_key UNIQUE NULLS NOT DISTINCT (article_id, fournisseur_id, libelle);

ALTER TABLE ONLY conditionnement
    ADD CONSTRAINT conditionnement_pkey PRIMARY KEY (id);

ALTER TABLE ONLY emplacement
    ADD CONSTRAINT emplacement_magasin_id_code_key UNIQUE (magasin_id, code);

ALTER TABLE ONLY emplacement
    ADD CONSTRAINT emplacement_pkey PRIMARY KEY (id);

ALTER TABLE ONLY entite_juridique
    ADD CONSTRAINT entite_juridique_code_key UNIQUE (code);

ALTER TABLE ONLY entite_juridique
    ADD CONSTRAINT entite_juridique_pkey PRIMARY KEY (id);

ALTER TABLE ONLY etablissement
    ADD CONSTRAINT etablissement_code_key UNIQUE (code);

ALTER TABLE ONLY etablissement
    ADD CONSTRAINT etablissement_pkey PRIMARY KEY (id);

ALTER TABLE ONLY etablissement_referentiel
    ADD CONSTRAINT etablissement_referentiel_pkey PRIMARY KEY (id);

ALTER TABLE ONLY etablissement_referentiel
    ADD CONSTRAINT etablissement_referentiel_unique UNIQUE (etablissement_id, nature, referentiel_id);

ALTER TABLE ONLY famille
    ADD CONSTRAINT famille_pkey PRIMARY KEY (id);

ALTER TABLE ONLY famille
    ADD CONSTRAINT famille_referentiel_id_code_key UNIQUE (referentiel_id, code);

ALTER TABLE ONLY forme_conditionnement
    ADD CONSTRAINT forme_conditionnement_libelle_key UNIQUE (libelle);

ALTER TABLE ONLY forme_conditionnement
    ADD CONSTRAINT forme_conditionnement_pkey PRIMARY KEY (id);

ALTER TABLE ONLY fournisseur
    ADD CONSTRAINT fournisseur_code_key UNIQUE (code);

ALTER TABLE ONLY fournisseur
    ADD CONSTRAINT fournisseur_pkey PRIMARY KEY (id);

ALTER TABLE ONLY import_catalogue
    ADD CONSTRAINT import_catalogue_pkey PRIMARY KEY (id);

ALTER TABLE ONLY journal
    ADD CONSTRAINT journal_pkey PRIMARY KEY (id);

ALTER TABLE ONLY lot
    ADD CONSTRAINT lot_pkey PRIMARY KEY (id);

ALTER TABLE ONLY magasin
    ADD CONSTRAINT magasin_etablissement_id_code_key UNIQUE (etablissement_id, code);

ALTER TABLE ONLY magasin_partage
    ADD CONSTRAINT magasin_partage_magasin_id_etablissement_id_key UNIQUE (magasin_id, etablissement_id);

ALTER TABLE ONLY magasin_partage
    ADD CONSTRAINT magasin_partage_pkey PRIMARY KEY (id);

ALTER TABLE ONLY magasin
    ADD CONSTRAINT magasin_pkey PRIMARY KEY (id);

ALTER TABLE ONLY mouvement
    ADD CONSTRAINT mouvement_pkey PRIMARY KEY (id);

ALTER TABLE ONLY nature
    ADD CONSTRAINT nature_code_key UNIQUE (code);

ALTER TABLE ONLY nature
    ADD CONSTRAINT nature_pkey PRIMARY KEY (id);

ALTER TABLE ONLY parametre
    ADD CONSTRAINT parametre_cle_key UNIQUE (cle);

ALTER TABLE ONLY parametre
    ADD CONSTRAINT parametre_pkey PRIMARY KEY (id);

ALTER TABLE ONLY pole
    ADD CONSTRAINT pole_etablissement_id_code_key UNIQUE (etablissement_id, code);

ALTER TABLE ONLY pole
    ADD CONSTRAINT pole_pkey PRIMARY KEY (id);

ALTER TABLE ONLY pui
    ADD CONSTRAINT pui_code_key UNIQUE (code);

ALTER TABLE ONLY pui
    ADD CONSTRAINT pui_pkey PRIMARY KEY (id);

ALTER TABLE ONLY ref_atc
    ADD CONSTRAINT ref_atc_pkey PRIMARY KEY (code);

ALTER TABLE ONLY ref_cip
    ADD CONSTRAINT ref_cip_pkey PRIMARY KEY (cip13);

ALTER TABLE ONLY ref_import
    ADD CONSTRAINT ref_import_pkey PRIMARY KEY (source);

ALTER TABLE ONLY ref_lpp_arbo
    ADD CONSTRAINT ref_lpp_arbo_pkey PRIMARY KEY (chemin);

ALTER TABLE ONLY ref_lpp
    ADD CONSTRAINT ref_lpp_pkey PRIMARY KEY (code);

ALTER TABLE ONLY ref_ucd
    ADD CONSTRAINT ref_ucd_pkey PRIMARY KEY (ucd7);

ALTER TABLE ONLY referentiel
    ADD CONSTRAINT referentiel_code_key UNIQUE (code);

ALTER TABLE ONLY referentiel
    ADD CONSTRAINT referentiel_pkey PRIMARY KEY (id);

ALTER TABLE ONLY risque_service
    ADD CONSTRAINT risque_service_article_id_service_id_key UNIQUE (article_id, service_id);

ALTER TABLE ONLY risque_service
    ADD CONSTRAINT risque_service_pkey PRIMARY KEY (id);

ALTER TABLE ONLY role_magasin
    ADD CONSTRAINT role_magasin_code_key UNIQUE (code);

ALTER TABLE ONLY role_magasin
    ADD CONSTRAINT role_magasin_pkey PRIMARY KEY (id);

ALTER TABLE ONLY service
    ADD CONSTRAINT service_etablissement_id_code_key UNIQUE (etablissement_id, code);

ALTER TABLE ONLY service
    ADD CONSTRAINT service_pkey PRIMARY KEY (id);

ALTER TABLE ONLY source_externe
    ADD CONSTRAINT source_externe_code_key UNIQUE (code);

ALTER TABLE ONLY source_externe
    ADD CONSTRAINT source_externe_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock
    ADD CONSTRAINT stock_pkey PRIMARY KEY (id);

ALTER TABLE ONLY uf
    ADD CONSTRAINT uf_etablissement_id_code_key UNIQUE (etablissement_id, code);

ALTER TABLE ONLY uf
    ADD CONSTRAINT uf_pkey PRIMARY KEY (id);

ALTER TABLE ONLY valorisation
    ADD CONSTRAINT valorisation_etablissement_id_article_id_key UNIQUE (etablissement_id, article_id);

ALTER TABLE ONLY valorisation
    ADD CONSTRAINT valorisation_pkey PRIMARY KEY (id);

CREATE INDEX article_fournisseur_article ON article_fournisseur USING btree (article_id);

CREATE UNIQUE INDEX article_fournisseur_principal ON article_fournisseur USING btree (article_id, COALESCE(etablissement_id, (0)::bigint)) WHERE ((rang = 1) AND actif);

CREATE INDEX catalogue_produit_designation ON catalogue_produit USING btree (source_id, lower(designation));

CREATE UNIQUE INDEX compteur_portee ON compteur USING btree (entite, variante, COALESCE(etablissement_id, (0)::bigint));

CREATE INDEX conditionnement_article ON conditionnement USING btree (article_id);

CREATE UNIQUE INDEX famille_code_commune ON famille USING btree (code) WHERE (referentiel_id IS NULL);

CREATE INDEX journal_ligne ON journal USING btree (table_nom, ligne_id);

CREATE UNIQUE INDEX lot_cle ON lot USING btree (article_id, COALESCE(gtin, ''::text), lot);

CREATE INDEX mouvement_article ON mouvement USING btree (article_id, le);

CREATE INDEX mouvement_cession ON mouvement USING btree (le) WHERE cession;

CREATE INDEX mouvement_destination ON mouvement USING btree (magasin_destination_id, le);

CREATE INDEX mouvement_hors_regle ON mouvement USING btree (le) WHERE hors_regle;

CREATE INDEX mouvement_lot ON mouvement USING btree (article_id, lot) WHERE (lot IS NOT NULL);

CREATE INDEX mouvement_source ON mouvement USING btree (magasin_source_id, le);

CREATE INDEX ref_cip_cip7 ON ref_cip USING btree (cip7);

CREATE INDEX ref_cip_specialite ON ref_cip USING btree (lower(specialite));

CREATE INDEX ref_cip_ucd7 ON ref_cip USING btree (ucd7);

CREATE INDEX ref_lpp_libelle ON ref_lpp USING btree (lower(libelle));

CREATE INDEX ref_ucd_libelle ON ref_ucd USING btree (lower(libelle));

CREATE INDEX stock_article ON stock USING btree (article_id, magasin_id);

CREATE UNIQUE INDEX stock_ligne ON stock USING btree (magasin_id, COALESCE(emplacement_id, (0)::bigint), article_id, proprietaire_id, COALESCE(lot, ''::text), COALESCE(numero_serie, ''::text), COALESCE(peremption, 'infinity'::date));

CREATE INDEX stock_lot ON stock USING btree (article_id, lot) WHERE (lot IS NOT NULL);

CREATE INDEX stock_proprietaire ON stock USING btree (proprietaire_id, article_id);

CREATE INDEX stock_serie ON stock USING btree (article_id, numero_serie) WHERE (numero_serie IS NOT NULL);

CREATE TRIGGER a_code BEFORE INSERT ON article FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON emplacement FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON entite_juridique FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON etablissement FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON famille FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON fournisseur FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON magasin FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON nature FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON pole FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON pui FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON referentiel FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON role_magasin FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON service FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON source_externe FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code BEFORE INSERT ON uf FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON article FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON emplacement FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON entite_juridique FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON etablissement FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON famille FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON fournisseur FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON magasin FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON nature FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON pole FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON pui FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON referentiel FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON role_magasin FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON service FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON source_externe FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_code_fige BEFORE UPDATE OF code ON uf FOR EACH ROW EXECUTE FUNCTION attribuer_code();

CREATE TRIGGER a_composer BEFORE INSERT OR UPDATE ON conditionnement FOR EACH ROW EXECUTE FUNCTION composer_conditionnement();

CREATE TRIGGER a_principal BEFORE INSERT OR UPDATE OF rang, actif, article_id, etablissement_id ON article_fournisseur FOR EACH ROW EXECUTE FUNCTION retrograder_principal();

CREATE TRIGGER a_unite_stock BEFORE INSERT ON article FOR EACH ROW EXECUTE FUNCTION unite_stock_proposee();

CREATE TRIGGER a_verrou_lot BEFORE INSERT ON mouvement FOR EACH ROW EXECUTE FUNCTION verrou_lot();

CREATE TRIGGER appliquer BEFORE INSERT ON mouvement FOR EACH ROW EXECUTE FUNCTION appliquer_mouvement();

CREATE TRIGGER b_coffre_securise BEFORE INSERT OR UPDATE ON magasin FOR EACH ROW EXECUTE FUNCTION coffre_securise();

CREATE TRIGGER codes BEFORE INSERT OR UPDATE OF gtin, cip13, cip7, ucd13, ucd7, referentiel_id ON article FOR EACH ROW EXECUTE FUNCTION verifier_codes_article();

CREATE TRIGGER codes BEFORE INSERT OR UPDATE ON code_barre FOR EACH ROW EXECUTE FUNCTION verifier_code_barre();

CREATE TRIGGER coherence BEFORE INSERT OR UPDATE ON article FOR EACH ROW EXECUTE FUNCTION verifier_coherence();

CREATE TRIGGER coherence BEFORE INSERT OR UPDATE ON article_magasin FOR EACH ROW EXECUTE FUNCTION verifier_article_magasin();

CREATE TRIGGER coherence BEFORE INSERT OR UPDATE ON article_site FOR EACH ROW EXECUTE FUNCTION verifier_coherence();

CREATE TRIGGER coherence BEFORE INSERT OR UPDATE ON magasin FOR EACH ROW EXECUTE FUNCTION verifier_coherence();

CREATE TRIGGER coherence BEFORE INSERT OR UPDATE ON pui FOR EACH ROW EXECUTE FUNCTION verifier_coherence();

CREATE TRIGGER coherence BEFORE INSERT OR UPDATE ON risque_service FOR EACH ROW EXECUTE FUNCTION verifier_coherence();

CREATE TRIGGER coherence BEFORE INSERT OR UPDATE ON service FOR EACH ROW EXECUTE FUNCTION verifier_coherence();

CREATE TRIGGER coherence BEFORE INSERT OR UPDATE ON uf FOR EACH ROW EXECUTE FUNCTION verifier_coherence();

CREATE TRIGGER conditionnement BEFORE INSERT OR UPDATE ON article_fournisseur FOR EACH ROW EXECUTE FUNCTION verifier_conditionnement_lien();

CREATE TRIGGER conditionnement BEFORE INSERT OR UPDATE ON code_barre FOR EACH ROW EXECUTE FUNCTION verifier_conditionnement_lien();

CREATE TRIGGER conditionnement_fournisseur BEFORE INSERT OR UPDATE ON article_fournisseur FOR EACH ROW EXECUTE FUNCTION verifier_conditionnement_fournisseur();

CREATE TRIGGER conditionnements BEFORE UPDATE OF conditionnement_achat_id, conditionnement_delivrance_id ON article FOR EACH ROW EXECUTE FUNCTION verifier_conditionnements_article();

CREATE TRIGGER conditionnements BEFORE INSERT OR UPDATE ON article_site FOR EACH ROW EXECUTE FUNCTION verifier_conditionnements_site();

CREATE TRIGGER conditionnements_officiels AFTER INSERT OR UPDATE OF cip13 ON article FOR EACH ROW EXECUTE FUNCTION conditionnements_officiels();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON article FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON article_code_externe FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON article_fournisseur FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON article_magasin FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON article_site FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON code_barre FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON compteur FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON conditionnement FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON emplacement FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON entite_juridique FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON etablissement FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON etablissement_referentiel FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON famille FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON forme_conditionnement FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON fournisseur FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON magasin FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON magasin_partage FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON nature FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON parametre FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON pole FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON pui FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON referentiel FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON risque_service FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON role_magasin FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON service FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON source_externe FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal AFTER INSERT OR DELETE OR UPDATE ON uf FOR EACH ROW EXECUTE FUNCTION journaliser();

CREATE TRIGGER journal_immuable BEFORE DELETE OR UPDATE ON journal FOR EACH ROW EXECUTE FUNCTION journal_immuable();

CREATE TRIGGER journal_immuable_truncate BEFORE TRUNCATE ON journal FOR EACH STATEMENT EXECUTE FUNCTION journal_immuable();

CREATE TRIGGER libelles_conditionnements AFTER UPDATE OF unite_stock ON article FOR EACH ROW EXECUTE FUNCTION libelles_conditionnements();

CREATE TRIGGER mouvement_immuable BEFORE DELETE OR UPDATE ON mouvement FOR EACH ROW EXECUTE FUNCTION mouvement_immuable();

CREATE TRIGGER mouvement_immuable_truncate BEFORE TRUNCATE ON mouvement FOR EACH STATEMENT EXECUTE FUNCTION mouvement_immuable();

CREATE TRIGGER nature_regles BEFORE INSERT OR UPDATE ON article FOR EACH ROW EXECUTE FUNCTION verifier_article_nature();

CREATE TRIGGER propager AFTER UPDATE ON conditionnement FOR EACH ROW EXECUTE FUNCTION propager_conditionnement();

CREATE TRIGGER regles_locales BEFORE INSERT OR UPDATE ON article_site FOR EACH ROW EXECUTE FUNCTION verifier_article_site();

CREATE TRIGGER sites AFTER UPDATE ON article FOR EACH ROW EXECUTE FUNCTION verifier_sites_article();

CREATE TRIGGER stock_par_mouvement BEFORE INSERT OR DELETE OR UPDATE ON stock FOR EACH ROW EXECUTE FUNCTION stock_par_mouvement();

CREATE TRIGGER suivre_pui AFTER UPDATE OF pui_id ON etablissement FOR EACH ROW EXECUTE FUNCTION suivre_pui_etablissement();

CREATE TRIGGER verifie BEFORE UPDATE ON conditionnement FOR EACH ROW EXECUTE FUNCTION conditionnement_verifie();

CREATE TRIGGER verrou BEFORE UPDATE ON article FOR EACH ROW EXECUTE FUNCTION verrou_article();

CREATE TRIGGER verrou BEFORE DELETE OR UPDATE ON etablissement_referentiel FOR EACH ROW EXECUTE FUNCTION verrou_referentiel_utilise();

CREATE TRIGGER verrou BEFORE UPDATE ON magasin FOR EACH ROW EXECUTE FUNCTION verrou_magasin();

CREATE TRIGGER verrou AFTER UPDATE ON nature FOR EACH ROW EXECUTE FUNCTION verifier_nature_articles();

CREATE TRIGGER verrou AFTER UPDATE ON role_magasin FOR EACH ROW EXECUTE FUNCTION verifier_role_magasin();

CREATE TRIGGER verrou_pui BEFORE UPDATE OF pui_id ON etablissement FOR EACH ROW EXECUTE FUNCTION verrou_etablissement_pui();

CREATE TRIGGER verrou_sites AFTER UPDATE ON nature FOR EACH ROW EXECUTE FUNCTION verifier_nature_sites();

ALTER TABLE ONLY article_code_externe
    ADD CONSTRAINT article_code_externe_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY article_code_externe
    ADD CONSTRAINT article_code_externe_source_id_fkey FOREIGN KEY (source_id) REFERENCES source_externe(id);

ALTER TABLE ONLY article
    ADD CONSTRAINT article_conditionnement_achat_id_fkey FOREIGN KEY (conditionnement_achat_id) REFERENCES conditionnement(id);

ALTER TABLE ONLY article
    ADD CONSTRAINT article_conditionnement_delivrance_id_fkey FOREIGN KEY (conditionnement_delivrance_id) REFERENCES conditionnement(id);

ALTER TABLE ONLY article
    ADD CONSTRAINT article_famille_id_fkey FOREIGN KEY (famille_id) REFERENCES famille(id);

ALTER TABLE ONLY article_fournisseur
    ADD CONSTRAINT article_fournisseur_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY article_fournisseur
    ADD CONSTRAINT article_fournisseur_conditionnement_id_fkey FOREIGN KEY (conditionnement_id) REFERENCES conditionnement(id);

ALTER TABLE ONLY article_fournisseur
    ADD CONSTRAINT article_fournisseur_etablissement_id_fkey FOREIGN KEY (etablissement_id) REFERENCES etablissement(id);

ALTER TABLE ONLY article_fournisseur
    ADD CONSTRAINT article_fournisseur_fournisseur_id_fkey FOREIGN KEY (fournisseur_id) REFERENCES fournisseur(id);

ALTER TABLE ONLY article_magasin
    ADD CONSTRAINT article_magasin_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY article_magasin
    ADD CONSTRAINT article_magasin_emplacement_principal_id_fkey FOREIGN KEY (emplacement_principal_id) REFERENCES emplacement(id);

ALTER TABLE ONLY article_magasin
    ADD CONSTRAINT article_magasin_magasin_id_fkey FOREIGN KEY (magasin_id) REFERENCES magasin(id);

ALTER TABLE ONLY article
    ADD CONSTRAINT article_nature_fk FOREIGN KEY (nature) REFERENCES nature(code);

ALTER TABLE ONLY article_provenance
    ADD CONSTRAINT article_provenance_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY article_provenance
    ADD CONSTRAINT article_provenance_source_id_fkey FOREIGN KEY (source_id) REFERENCES source_externe(id);

ALTER TABLE ONLY article
    ADD CONSTRAINT article_referentiel_id_fkey FOREIGN KEY (referentiel_id) REFERENCES referentiel(id);

ALTER TABLE ONLY article_site
    ADD CONSTRAINT article_site_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY article_site
    ADD CONSTRAINT article_site_conditionnement_achat_id_fkey FOREIGN KEY (conditionnement_achat_id) REFERENCES conditionnement(id);

ALTER TABLE ONLY article_site
    ADD CONSTRAINT article_site_conditionnement_delivrance_id_fkey FOREIGN KEY (conditionnement_delivrance_id) REFERENCES conditionnement(id);

ALTER TABLE ONLY article_site
    ADD CONSTRAINT article_site_etablissement_id_fkey FOREIGN KEY (etablissement_id) REFERENCES etablissement(id);

ALTER TABLE ONLY article_site
    ADD CONSTRAINT article_site_famille_id_fkey FOREIGN KEY (famille_id) REFERENCES famille(id);

ALTER TABLE ONLY catalogue_produit
    ADD CONSTRAINT catalogue_produit_source_id_fkey FOREIGN KEY (source_id) REFERENCES source_externe(id);

ALTER TABLE ONLY code_barre
    ADD CONSTRAINT code_barre_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY code_barre
    ADD CONSTRAINT code_barre_conditionnement_id_fkey FOREIGN KEY (conditionnement_id) REFERENCES conditionnement(id);

ALTER TABLE ONLY compteur
    ADD CONSTRAINT compteur_etablissement_id_fkey FOREIGN KEY (etablissement_id) REFERENCES etablissement(id);

ALTER TABLE ONLY conditionnement
    ADD CONSTRAINT conditionnement_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY conditionnement
    ADD CONSTRAINT conditionnement_contenu_id_fkey FOREIGN KEY (contenu_id) REFERENCES conditionnement(id);

ALTER TABLE ONLY conditionnement
    ADD CONSTRAINT conditionnement_forme_id_fkey FOREIGN KEY (forme_id) REFERENCES forme_conditionnement(id);

ALTER TABLE ONLY conditionnement
    ADD CONSTRAINT conditionnement_fournisseur_id_fkey FOREIGN KEY (fournisseur_id) REFERENCES fournisseur(id);

ALTER TABLE ONLY emplacement
    ADD CONSTRAINT emplacement_magasin_id_fkey FOREIGN KEY (magasin_id) REFERENCES magasin(id);

ALTER TABLE ONLY etablissement
    ADD CONSTRAINT etablissement_entite_juridique_id_fkey FOREIGN KEY (entite_juridique_id) REFERENCES entite_juridique(id);

ALTER TABLE ONLY etablissement
    ADD CONSTRAINT etablissement_pui_id_fkey FOREIGN KEY (pui_id) REFERENCES pui(id);

ALTER TABLE ONLY etablissement_referentiel
    ADD CONSTRAINT etablissement_referentiel_etablissement_id_fkey FOREIGN KEY (etablissement_id) REFERENCES etablissement(id);

ALTER TABLE ONLY etablissement_referentiel
    ADD CONSTRAINT etablissement_referentiel_nature_fk FOREIGN KEY (nature) REFERENCES nature(code);

ALTER TABLE ONLY etablissement_referentiel
    ADD CONSTRAINT etablissement_referentiel_referentiel_id_fkey FOREIGN KEY (referentiel_id) REFERENCES referentiel(id);

ALTER TABLE ONLY famille
    ADD CONSTRAINT famille_nature_fk FOREIGN KEY (nature) REFERENCES nature(code);

ALTER TABLE ONLY famille
    ADD CONSTRAINT famille_referentiel_id_fkey FOREIGN KEY (referentiel_id) REFERENCES referentiel(id);

ALTER TABLE ONLY import_catalogue
    ADD CONSTRAINT import_catalogue_source_id_fkey FOREIGN KEY (source_id) REFERENCES source_externe(id);

ALTER TABLE ONLY lot
    ADD CONSTRAINT lot_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY magasin
    ADD CONSTRAINT magasin_etablissement_id_fkey FOREIGN KEY (etablissement_id) REFERENCES etablissement(id);

ALTER TABLE ONLY magasin
    ADD CONSTRAINT magasin_magasin_source_id_fkey FOREIGN KEY (magasin_source_id) REFERENCES magasin(id);

ALTER TABLE ONLY magasin_partage
    ADD CONSTRAINT magasin_partage_etablissement_id_fkey FOREIGN KEY (etablissement_id) REFERENCES etablissement(id);

ALTER TABLE ONLY magasin_partage
    ADD CONSTRAINT magasin_partage_magasin_id_fkey FOREIGN KEY (magasin_id) REFERENCES magasin(id);

ALTER TABLE ONLY magasin
    ADD CONSTRAINT magasin_pui_id_fkey FOREIGN KEY (pui_id) REFERENCES pui(id);

ALTER TABLE ONLY magasin
    ADD CONSTRAINT magasin_role_fk FOREIGN KEY (role) REFERENCES role_magasin(code);

ALTER TABLE ONLY magasin
    ADD CONSTRAINT magasin_uf_id_fkey FOREIGN KEY (uf_id) REFERENCES uf(id);

ALTER TABLE ONLY mouvement
    ADD CONSTRAINT mouvement_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY mouvement
    ADD CONSTRAINT mouvement_conditionnement_id_fkey FOREIGN KEY (conditionnement_id) REFERENCES conditionnement(id);

ALTER TABLE ONLY mouvement
    ADD CONSTRAINT mouvement_emplacement_destination_id_fkey FOREIGN KEY (emplacement_destination_id) REFERENCES emplacement(id);

ALTER TABLE ONLY mouvement
    ADD CONSTRAINT mouvement_emplacement_source_id_fkey FOREIGN KEY (emplacement_source_id) REFERENCES emplacement(id);

ALTER TABLE ONLY mouvement
    ADD CONSTRAINT mouvement_fournisseur_id_fkey FOREIGN KEY (fournisseur_id) REFERENCES fournisseur(id);

ALTER TABLE ONLY mouvement
    ADD CONSTRAINT mouvement_magasin_destination_id_fkey FOREIGN KEY (magasin_destination_id) REFERENCES magasin(id);

ALTER TABLE ONLY mouvement
    ADD CONSTRAINT mouvement_magasin_source_id_fkey FOREIGN KEY (magasin_source_id) REFERENCES magasin(id);

ALTER TABLE ONLY mouvement
    ADD CONSTRAINT mouvement_proprietaire_destination_id_fkey FOREIGN KEY (proprietaire_destination_id) REFERENCES etablissement(id);

ALTER TABLE ONLY mouvement
    ADD CONSTRAINT mouvement_proprietaire_id_fkey FOREIGN KEY (proprietaire_id) REFERENCES etablissement(id);

ALTER TABLE ONLY mouvement
    ADD CONSTRAINT mouvement_uf_id_fkey FOREIGN KEY (uf_id) REFERENCES uf(id);

ALTER TABLE ONLY pole
    ADD CONSTRAINT pole_etablissement_id_fkey FOREIGN KEY (etablissement_id) REFERENCES etablissement(id);

ALTER TABLE ONLY pui
    ADD CONSTRAINT pui_etablissement_siege_id_fkey FOREIGN KEY (etablissement_siege_id) REFERENCES etablissement(id);

ALTER TABLE ONLY referentiel
    ADD CONSTRAINT referentiel_pui_gestionnaire_id_fkey FOREIGN KEY (pui_gestionnaire_id) REFERENCES pui(id);

ALTER TABLE ONLY risque_service
    ADD CONSTRAINT risque_service_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY risque_service
    ADD CONSTRAINT risque_service_service_id_fkey FOREIGN KEY (service_id) REFERENCES service(id);

ALTER TABLE ONLY role_magasin
    ADD CONSTRAINT role_magasin_nature_fkey FOREIGN KEY (nature) REFERENCES nature(code);

ALTER TABLE ONLY service
    ADD CONSTRAINT service_etablissement_id_fkey FOREIGN KEY (etablissement_id) REFERENCES etablissement(id);

ALTER TABLE ONLY service
    ADD CONSTRAINT service_pole_id_fkey FOREIGN KEY (pole_id) REFERENCES pole(id);

ALTER TABLE ONLY source_externe
    ADD CONSTRAINT source_externe_fournisseur_id_fkey FOREIGN KEY (fournisseur_id) REFERENCES fournisseur(id);

ALTER TABLE ONLY stock
    ADD CONSTRAINT stock_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY stock
    ADD CONSTRAINT stock_emplacement_id_fkey FOREIGN KEY (emplacement_id) REFERENCES emplacement(id);

ALTER TABLE ONLY stock
    ADD CONSTRAINT stock_magasin_id_fkey FOREIGN KEY (magasin_id) REFERENCES magasin(id);

ALTER TABLE ONLY stock
    ADD CONSTRAINT stock_proprietaire_id_fkey FOREIGN KEY (proprietaire_id) REFERENCES etablissement(id);

ALTER TABLE ONLY uf
    ADD CONSTRAINT uf_etablissement_id_fkey FOREIGN KEY (etablissement_id) REFERENCES etablissement(id);

ALTER TABLE ONLY uf
    ADD CONSTRAINT uf_service_id_fkey FOREIGN KEY (service_id) REFERENCES service(id);

ALTER TABLE ONLY valorisation
    ADD CONSTRAINT valorisation_article_id_fkey FOREIGN KEY (article_id) REFERENCES article(id);

ALTER TABLE ONLY valorisation
    ADD CONSTRAINT valorisation_etablissement_id_fkey FOREIGN KEY (etablissement_id) REFERENCES etablissement(id);
