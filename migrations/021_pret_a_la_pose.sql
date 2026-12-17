-- Un DMI prêté (kit de tailles, ancillaire) n'entre pas en stock : seul celui qui est posé est saisi, au moment de la pose ou
-- après, en une fois (entrée en prêt puis sortie nominative, achetée au tarif du fournisseur ; POST /api/pose_pret). Plus de
-- date de retour. La date de pose se saisit : le bon et la réception prennent la date de leur mouvement.

alter table reception drop constraint reception_retour_prevu;
alter table reception drop column retour_prevu;
alter table stock drop column retour_prevu;
alter table mouvement drop column retour_prevu;

-- Réception saisie comme un simple mouvement : son numéro, son régime et la date du mouvement.
create or replace function numeroter_reception() returns trigger language plpgsql as $$
begin
    if new.type <> 'reception' then
        new.reception_id := null;
    elsif new.reception_id is null and new.fournisseur_id is not null then
        insert into reception (fournisseur_id, etablissement_id, magasin_id, document, regime, le)
        select new.fournisseur_id, m.etablissement_id, m.id, new.document, coalesce(new.regime, 'propre'), new.le
          from magasin m where m.id = new.magasin_destination_id
        returning id into new.reception_id;
    end if;
    return new;
end $$;

-- Numéro du bon, ou ajout d'une ligne à un bon du jour ; un nouveau bon prend la date de son mouvement (pose saisie après coup).
create or replace function numeroter_bon() returns trigger language plpgsql as $$
declare
    b     bon%rowtype;
    genre text := case when new.type like 'inventaire%' then 'inventaire' else new.type end;
    -- Seul ce qui a un sens pour ce type de mouvement compte.
    dest  bigint := case when new.type = 'transfert' then new.magasin_destination_id end;
    uf    bigint := case when new.type in ('sortie', 'retour_service') then new.uf_id end;
    sej   text := case when new.type in ('sortie', 'retour_service') then nullif(btrim(new.sejour), '') end;
    frn   bigint := case when new.type = 'retour_fournisseur' then new.fournisseur_id end;
    mag   magasin%rowtype;
begin
    if new.type = 'reception' then
        new.bon_id := null;
        return new;
    end if;
    select * into mag from magasin
     where id = case when new.type in ('retour_service', 'inventaire_plus') then new.magasin_destination_id else new.magasin_source_id end;
    if not found then return new; end if;  -- magasin manquant : refusé ensuite, avec le bon message
    if new.bon_id is null then
        insert into bon (type, etablissement_id, magasin_id, magasin_destination_id, uf_id, sejour, fournisseur_id, le)
        values (genre, mag.etablissement_id, mag.id, dest, uf, sej, frn, new.le)
        returning id into new.bon_id;
        return new;
    end if;
    select * into b from bon where id = new.bon_id;
    if not found then
        raise exception 'Bon inconnu';
    elsif b.type <> genre then
        raise exception 'Le bon % est d''un autre type', b.code;
    elsif b.le::date <> new.le::date then
        raise exception 'Le bon % date d''un autre jour : laissez le bon vide pour en ouvrir un nouveau', b.code;
    elsif b.etablissement_id <> mag.etablissement_id then
        raise exception 'Le bon % est celui d''un autre établissement', b.code;
    elsif (b.magasin_destination_id, b.uf_id, b.sejour, b.fournisseur_id) is distinct from (dest, uf, sej, frn) then
        raise exception 'Le bon % a un autre destinataire (UF, séjour, magasin ou fournisseur) : laissez le bon vide pour en ouvrir un nouveau', b.code;
    end if;
    return new;
end $$;

create or replace function appliquer_mouvement() returns trigger language plpgsql as $$
declare
    ecart      text;  -- règle des stupéfiants non suivie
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
    rec        reception%rowtype;
    propre     boolean;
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
    if new.type = 'reception' and new.fournisseur_id is null then
        raise exception 'Une réception indique le fournisseur';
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
    -- Stupéfiant qui entre sans emplacement précisé : le coffre du magasin, s'il n'en a qu'un.
    if stup and entree and new.type <> 'deplacement' and new.emplacement_destination_id is null then
        select min(e.id) into new.emplacement_destination_id
          from emplacement e join type_emplacement t on t.code = e.type
         where e.magasin_id = new.magasin_destination_id and e.actif and t.securise_stupefiants
        having count(*) = 1;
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
        -- Régime (propre, dépôt, prêt) : celui précisé, sinon celui de ce lot ici.
        select count(distinct (regime, deposant_id)), min(regime), min(deposant_id)
          into n, rec.regime, rec.fournisseur_id from stock
         where magasin_id = new.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(new.emplacement_source_id, 0)
           and article_id = new.article_id and proprietaire_id = prop_src and coalesce(lot, '') = coalesce(new.lot, '')
           and coalesce(numero_serie, '') = coalesce(new.numero_serie, '')
           and coalesce(peremption, 'infinity') = coalesce(new.peremption, 'infinity') and quantite > 0
           and (new.regime is null or regime = new.regime) and (new.deposant_id is null or deposant_id = new.deposant_id);
        if n > 1 then
            raise exception 'Ce lot est ici à la fois en stock propre et en dépôt ou en prêt : précisez lequel sort';
        end if;
        new.regime := coalesce(rec.regime, new.regime, 'propre');
        new.deposant_id := case when new.regime <> 'propre' then coalesce(rec.fournisseur_id, new.deposant_id) end;
        if new.regime <> 'propre' and new.deposant_id is null then
            raise exception 'Fournisseur déposant obligatoire pour du stock en dépôt ou en prêt';
        end if;
    elsif new.type = 'reception' then
        -- Réception : le régime du colis ; le fournisseur en est le déposant.
        select * into rec from reception where id = new.reception_id;
        if new.regime is not null and new.regime <> rec.regime then
            raise exception 'Une ligne du colis n''a pas le régime du colis (achat, dépôt ou prêt)';
        end if;
        new.regime := coalesce(rec.regime, new.regime, 'propre');
        new.deposant_id := case when new.regime <> 'propre' then new.fournisseur_id end;
    else
        -- Retour d'un service, écart d'inventaire en plus : du stock propre.
        if coalesce(new.regime, 'propre') <> 'propre' then
            raise exception 'Seuls une réception, un transfert ou un déplacement font entrer du stock en dépôt ou en prêt';
        end if;
        new.regime := 'propre';
        new.deposant_id := null;
    end if;
    propre := new.regime = 'propre';
    if new.type = 'reception' and propre and new.prix_unitaire is null then
        raise exception 'Une réception indique le prix unitaire (sauf en dépôt ou en prêt)';
    end if;
    if not propre then
        if new.type = 'reception' and not nat.depot_pret then
            raise exception 'Un article de type « % » ne se reçoit pas en dépôt ni en prêt (réglage du type de produit)', nat.libelle;
        end if;
        if new.type = 'destruction' then
            raise exception 'Un produit en dépôt ou en prêt ne se détruit pas : rendez-le à son fournisseur, ou déclarez sa pose';
        end if;
        if new.type = 'retour_fournisseur' and new.fournisseur_id is distinct from new.deposant_id then
            raise exception 'Un produit en dépôt ou en prêt se rend au fournisseur qui l''a déposé (%)',
                (select code || ' – ' || raison_sociale from fournisseur where id = new.deposant_id);
        end if;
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
        if not propre and sortie and prop_dst <> prop_src then
            raise exception 'Un produit en dépôt ou en prêt reste à l''établissement qui l''a reçu : il ne se cède pas';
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
    -- Stupéfiants : rangés dans un coffre (emplacement sécurisé), sortie nominative (voir regle_stupefiant).
    if stup then
        if entree and not coalesce((select t.securise_stupefiants from emplacement e join type_emplacement t on t.code = e.type
                                     where e.id = new.emplacement_destination_id), false) then
            perform regle_stupefiant(dst.pui_id, new.motif,
                'Un stupéfiant se range dans un coffre : choisissez un emplacement sécurisé pour les stupéfiants');
            new.hors_regle := true;
        end if;
        if new.type = 'sortie' and (coalesce(btrim(new.sejour), '') = '' or coalesce(btrim(new.prescripteur), '') = '') then
            new.etat_administration := nullif(btrim(new.etat_administration), '');
            ecart := case when new.etat_administration is null then 'Sortie de stupéfiant : séjour (ou IPP) et prescripteur obligatoires'
                          else refus_renouvellement(new.article_id, new.uf_id, new.etat_administration, new.quantite) end;
            if ecart is not null then
                perform regle_stupefiant(src.pui_id, new.motif, ecart);
                new.hors_regle := true;
            end if;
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
    -- Dépôt, prêt : rien ne vaut tant que ce n'est pas posé. La pose (sortie vers une UF) est l'achat, au tarif du
    -- déposant (ou au prix indiqué) ; elle ne touche pas au PUMP, qui ne concerne que le stock propre.
    select pump into pump_src from valorisation where etablissement_id = prop_src and article_id = new.article_id;
    if not propre then
        if new.type = 'sortie' then
            new.prix_unitaire := coalesce(new.prix_unitaire,
                (select t.prix_unitaire_ht from prix_en_vigueur(new.article_id, new.deposant_id, prop_src, new.conditionnement_id) t));
            if new.prix_unitaire is null then
                raise exception 'Pose d''un produit en dépôt : aucun tarif de % pour cet article ; renseignez-le (Tarifs des fournisseurs)',
                    (select code || ' – ' || raison_sociale from fournisseur where id = new.deposant_id);
            end if;
            new.valeur_unitaire := new.prix_unitaire;
        else
            new.valeur_unitaire := 0;
            new.prix_unitaire := null;  -- reçu, déplacé ou rendu : rien n'est payé
            new.prix_achat := null;
        end if;
    else
        if new.type <> 'reception' then new.prix_unitaire := null; end if;  -- une sortie de stock propre vaut le PUMP
        new.valeur_unitaire := case when new.type = 'reception' then new.prix_unitaire
                                    else coalesce(pump_src, (select pump from valorisation
                                                             where etablissement_id = prop_dst and article_id = new.article_id), 0) end;
    end if;
    -- PUMP du propriétaire qui acquiert : réception, ou cession entre établissements ; stock propre seulement.
    if propre and (new.type = 'reception' or coalesce(entree and sortie and prop_src <> prop_dst, false)) then
        select coalesce(sum(quantite), 0) into qte_dst from stock
         where proprietaire_id = prop_dst and article_id = new.article_id and regime = 'propre';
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
           and regime = new.regime and deposant_id is not distinct from new.deposant_id
         for update;
        if coalesce(dispo, 0) < new.quantite then
            raise exception 'Stock insuffisant pour ce lot à cet emplacement (disponible : %)', coalesce(dispo, 0);
        end if;
        update stock set quantite = quantite - new.quantite, maj_le = now()
         where magasin_id = new.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(new.emplacement_source_id, 0)
           and article_id = new.article_id and proprietaire_id = prop_src and coalesce(lot, '') = coalesce(new.lot, '')
           and coalesce(numero_serie, '') = coalesce(new.numero_serie, '')
           and coalesce(peremption, 'infinity') = coalesce(new.peremption, 'infinity')
           and regime = new.regime and deposant_id is not distinct from new.deposant_id;
        delete from stock where quantite = 0 and magasin_id = new.magasin_source_id and article_id = new.article_id;
    end if;
    if entree then
        insert into stock (magasin_id, emplacement_id, article_id, proprietaire_id, lot, numero_serie, peremption, quantite,
                           regime, deposant_id)
        values (new.magasin_destination_id, new.emplacement_destination_id, new.article_id, prop_dst,
                new.lot, new.numero_serie, new.peremption, new.quantite, new.regime, new.deposant_id)
        on conflict (magasin_id, coalesce(emplacement_id, 0), article_id, proprietaire_id, regime, coalesce(deposant_id, 0),
                     coalesce(lot, ''), coalesce(numero_serie, ''), coalesce(peremption, 'infinity'))
        do update set quantite = stock.quantite + excluded.quantite, maj_le = now();
    end if;
    perform set_config('stocks.mouvement', '', true);
    return new;
end $$;

-- Un prêt ne reste jamais en stock : à la fin de la transaction, ce qui est entré en prêt doit être sorti (posé).
create function pret_pose() returns trigger language plpgsql as $$
begin
    if exists (select 1 from stock where id = new.id and regime = 'pret' and quantite > 0) then
        raise exception 'Un DMI prêté n''entre pas en stock : saisissez seulement sa pose (Pose d''un DMI prêté)';
    end if;
    return null;
end $$;
create constraint trigger pret_pose after insert or update on stock deferrable initially deferred
    for each row when (new.regime = 'pret') execute function pret_pose();
