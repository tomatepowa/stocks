-- Le cœur du stock en étapes nommées : mêmes règles, mêmes messages, même ordre que la migration 022, une fonction par règle.
-- Chaque étape reçoit le mouvement et le rend complété, ne fait que le refuser (« verifier_ »), ou écrit ce qui en découle (« ecrire_ »).
-- `appliquer_mouvement`, à la fin, en donne la suite. Le propriétaire au départ est vide si rien ne sort, celui à l'arrivée si
-- rien n'entre : les étapes s'y fient.

create function mouvement_sort(type text) returns boolean language sql immutable as $$
    select type in ('transfert', 'deplacement', 'sortie', 'retour_fournisseur', 'destruction', 'inventaire_moins')
$$;

create function mouvement_entre(type text) returns boolean language sql immutable as $$
    select type in ('reception', 'transfert', 'deplacement', 'retour_service', 'inventaire_plus')
$$;

create function est_stupefiant(p_article bigint) returns boolean language sql stable as $$
    select liste in ('stupefiant', 'assimile_stupefiant') from article where id = p_article
$$;

-- ---------------------------------------------------------------- Ce qui est saisi

-- Saisie en conditionnements (boîtes, cartons…) : convertie en unité de stock. Conditionnement
-- choisi (commun à tout le groupe), sinon celui du prix du fournisseur, ou la délivrance de l'article ;
-- son contenu est recopié sur le mouvement.
create function etape_quantite(mvt mouvement) returns mouvement language plpgsql as $$
begin
    mvt.contenance := null;
    if mvt.nombre is not null or mvt.prix_achat is not null then
        mvt.conditionnement_id := coalesce(mvt.conditionnement_id,
            conditionnement_defaut(mvt.article_id,
                (select etablissement_id from magasin where id = coalesce(mvt.magasin_destination_id, mvt.magasin_source_id)),
                mvt.fournisseur_id, mvt.type in ('sortie', 'retour_service')));
        if mvt.conditionnement_id is null then
            raise exception 'Aucun conditionnement par défaut pour cet article : choisissez-en un, ou saisissez la quantité en unité de stock';
        end if;
        select quantite into mvt.contenance from conditionnement where id = mvt.conditionnement_id;
    else
        mvt.conditionnement_id := null;
    end if;
    if mvt.nombre is not null then
        mvt.quantite := mvt.nombre * mvt.contenance;
    end if;
    if mvt.prix_achat is not null then
        mvt.prix_unitaire := round(mvt.prix_achat / mvt.contenance, 4);
    end if;
    if mvt.quantite is null or mvt.quantite <= 0 then
        raise exception 'Quantité obligatoire (en unité de stock, ou en nombre de conditionnements)';
    end if;
    return mvt;
end $$;

-- Champs attendus selon le type, magasins et emplacements ; ce qui n'a pas de sens pour ce type est vidé.
create function etape_lieux(mvt mouvement) returns mouvement language plpgsql as $$
declare
    sortie    boolean := mouvement_sort(mvt.type);
    entree    boolean := mouvement_entre(mvt.type);
begin
    if sortie and mvt.magasin_source_id is null then raise exception 'Magasin de départ obligatoire pour ce mouvement'; end if;
    if entree and mvt.magasin_destination_id is null then raise exception 'Magasin d''arrivée obligatoire pour ce mouvement'; end if;
    if not sortie then mvt.magasin_source_id := null; mvt.emplacement_source_id := null; mvt.proprietaire_id := null; end if;
    if not entree then mvt.magasin_destination_id := null; mvt.emplacement_destination_id := null; mvt.proprietaire_destination_id := null; end if;
    if mvt.type = 'reception' and mvt.fournisseur_id is null then
        raise exception 'Une réception indique le fournisseur';
    end if;
    if mvt.type = 'retour_fournisseur' and mvt.fournisseur_id is null then raise exception 'Fournisseur obligatoire pour un retour'; end if;
    if mvt.type in ('sortie', 'retour_service') and mvt.uf_id is null then raise exception 'UF obligatoire pour une sortie ou un retour de service'; end if;
    if mvt.type in ('destruction', 'inventaire_plus', 'inventaire_moins') and coalesce(btrim(mvt.motif), '') = '' then
        raise exception 'Motif obligatoire pour une destruction ou un écart d''inventaire';
    end if;
    if mvt.type = 'transfert' and mvt.magasin_source_id = mvt.magasin_destination_id then
        raise exception 'Un transfert change de magasin : pour changer d''emplacement, faites un déplacement';
    end if;
    if mvt.type = 'deplacement' and (mvt.magasin_source_id <> mvt.magasin_destination_id
        or mvt.emplacement_source_id is not distinct from mvt.emplacement_destination_id) then
        raise exception 'Un déplacement reste dans le même magasin et change d''emplacement';
    end if;
    if mvt.emplacement_source_id is not null
       and not exists (select 1 from emplacement where id = mvt.emplacement_source_id and magasin_id = mvt.magasin_source_id) then
        raise exception 'L''emplacement de départ n''appartient pas au magasin de départ';
    end if;
    if mvt.emplacement_destination_id is not null
       and not exists (select 1 from emplacement where id = mvt.emplacement_destination_id and magasin_id = mvt.magasin_destination_id) then
        raise exception 'L''emplacement d''arrivée n''appartient pas au magasin d''arrivée';
    end if;
    -- Stupéfiant qui entre sans emplacement précisé : le coffre du magasin, s'il n'en a qu'un.
    if est_stupefiant(mvt.article_id) and entree and mvt.type <> 'deplacement' and mvt.emplacement_destination_id is null then
        select min(e.id) into mvt.emplacement_destination_id
          from emplacement e join type_emplacement t on t.code = e.type
         where e.magasin_id = mvt.magasin_destination_id and e.actif and t.securise_stupefiants
        having count(*) = 1;
    end if;
    return mvt;
end $$;

-- N° de série : une seule unité, et jamais deux fois en stock.
create function verifier_serie(mvt mouvement) returns void language plpgsql as $$
begin
    if mvt.numero_serie is not null then
        if mvt.quantite <> 1 then
            raise exception 'Un n° de série désigne une seule unité : quantité 1';
        end if;
        if mvt.type in ('reception', 'inventaire_plus', 'retour_service')
           and exists (select 1 from stock where article_id = mvt.article_id and numero_serie = mvt.numero_serie) then
            raise exception 'Le n° de série % de cet article est déjà en stock (%)', mvt.numero_serie,
                (select string_agg(distinct m.code || ' – ' || m.libelle, ', ') from stock s join magasin m on m.id = s.magasin_id
                  where s.article_id = mvt.article_id and s.numero_serie = mvt.numero_serie);
        end if;
    end if;
end $$;

-- Lots : un lot (article, GTIN, n°) a une seule péremption. Reprise si elle manque, refus si elle
-- diffère, complétée (registre et stock) si elle était inconnue ; lot nouveau enregistré à l'entrée.
create function etape_lot(mvt mouvement) returns mouvement language plpgsql as $$
declare
    n         integer;
    lot_ligne lot%rowtype;
begin
    if mvt.lot is not null then
        if mvt.gtin is null then
            -- Plusieurs fabricants ont ce n° de lot : la péremption ou le GTIN départage.
            select count(distinct coalesce(peremption, 'infinity')) into n from lot
             where article_id = mvt.article_id and lot = mvt.lot
               and (mvt.peremption is null or peremption is null or peremption = mvt.peremption);
            if n > 1 then
                raise exception 'Le lot % existe chez plusieurs fabricants de cet article : indiquez le GTIN ou la péremption', mvt.lot;
            end if;
        end if;
        select * into lot_ligne from lot
         where article_id = mvt.article_id and lot = mvt.lot
           and (mvt.gtin is null or coalesce(gtin, '') = mvt.gtin)
         order by (mvt.peremption is not null and peremption = mvt.peremption) desc, (peremption is not null) desc, id
         limit 1;
        if found then
            mvt.gtin := coalesce(mvt.gtin, lot_ligne.gtin);
            if mvt.peremption is null then
                mvt.peremption := lot_ligne.peremption;
            elsif lot_ligne.peremption is null then
                update lot set peremption = mvt.peremption where id = lot_ligne.id;
                perform set_config('stocks.mouvement', 'oui', true);
                perform completer_peremption_stock(mvt.article_id, mvt.lot, mvt.peremption);
                perform set_config('stocks.mouvement', '', true);
            elsif mvt.peremption <> lot_ligne.peremption then
                raise exception 'Le lot % de cet article périme le % : sa péremption ne peut pas être différente (autre fabricant ? indiquez son GTIN)',
                    mvt.lot, to_char(lot_ligne.peremption, 'DD/MM/YYYY');
            end if;
        elsif mouvement_entre(mvt.type) then
            insert into lot (article_id, gtin, lot, peremption) values (mvt.article_id, mvt.gtin, mvt.lot, mvt.peremption);
        end if;
    end if;
    return mvt;
end $$;

-- ---------------------------------------------------------------- À qui est la marchandise

-- Propriétaire au départ : celui indiqué, sinon le seul qui a ce lot ici, sinon l'établissement du magasin.
create function etape_proprietaire_depart(mvt mouvement) returns mouvement language plpgsql as $$
declare
    n         integer;
    seul      bigint;
begin
    if not mouvement_sort(mvt.type) or mvt.proprietaire_id is not null then
        return mvt;
    end if;
    select count(distinct proprietaire_id), min(proprietaire_id) into n, seul from stock
     where magasin_id = mvt.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(mvt.emplacement_source_id, 0)
       and article_id = mvt.article_id and coalesce(lot, '') = coalesce(mvt.lot, '')
       and coalesce(numero_serie, '') = coalesce(mvt.numero_serie, '')
       and coalesce(peremption, 'infinity') = coalesce(mvt.peremption, 'infinity') and quantite > 0;
    if n > 1 then
        raise exception 'Ce lot appartient ici à plusieurs établissements (%) : précisez le propriétaire',
            (select string_agg(distinct e.code, ', ') from stock s join etablissement e on e.id = s.proprietaire_id
              where s.magasin_id = mvt.magasin_source_id and s.article_id = mvt.article_id
                and coalesce(s.lot, '') = coalesce(mvt.lot, ''));
    end if;
    mvt.proprietaire_id := coalesce(seul, (select etablissement_id from magasin where id = mvt.magasin_source_id));
    return mvt;
end $$;

-- Régime (achat, dépôt, prêt) de ce qui sort : celui précisé ; sinon celui de la réception renvoyée ; sinon l'ordre de sortie : une
-- ligne qui suffit, puis ce que dit la convention (l'achat d'abord, par défaut). Ce qui se détruit ou se cède est
-- acheté ; ce qui se rend à un fournisseur est d'abord ce qu'il a déposé ou prêté. Prêt : l'intervention la plus proche.
create function etape_regime_depart(mvt mouvement) returns mouvement language plpgsql as $$
declare
    ligne     stock%rowtype;
begin
    if mvt.regime is null and mvt.retour_de_id is not null then
        select regime, pret_id into mvt.regime, mvt.pret_id from mouvement where id = mvt.retour_de_id;
    end if;
    select s.* into ligne from stock s left join reception p on p.id = s.pret_id
     where s.magasin_id = mvt.magasin_source_id and coalesce(s.emplacement_id, 0) = coalesce(mvt.emplacement_source_id, 0)
       and s.article_id = mvt.article_id and s.proprietaire_id = mvt.proprietaire_id and coalesce(s.lot, '') = coalesce(mvt.lot, '')
       and coalesce(s.numero_serie, '') = coalesce(mvt.numero_serie, '')
       and coalesce(s.peremption, 'infinity') = coalesce(mvt.peremption, 'infinity') and s.quantite > 0
       and (mvt.regime is null or s.regime = mvt.regime) and (mvt.deposant_id is null or s.deposant_id = mvt.deposant_id)
       and (mvt.pret_id is null or s.pret_id = mvt.pret_id)
     order by case when mvt.type = 'destruction'
                     or (mvt.type = 'transfert' and (coalesce(mvt.proprietaire_destination_id, mvt.proprietaire_id) <> mvt.proprietaire_id
                                                     or not proprietaire_admis(mvt.magasin_destination_id, mvt.proprietaire_id)))
                   then s.regime = 'propre'
                   when mvt.type = 'retour_fournisseur' then s.deposant_id is not distinct from mvt.fournisseur_id
                   else true end desc,
              s.regime = 'pret',  -- un prêt attend son intervention : jamais pris s'il y a autre chose
              s.quantite >= mvt.quantite desc,
              rang_sortie(s.magasin_id, s.article_id, s.lot, s.regime, s.deposant_id), p.intervention_le, s.id
     limit 1;
    mvt.regime := coalesce(ligne.regime, mvt.regime, 'propre');
    mvt.deposant_id := case when mvt.regime <> 'propre' then coalesce(ligne.deposant_id, mvt.deposant_id) end;
    mvt.pret_id := case when mvt.regime = 'pret' then coalesce(ligne.pret_id, mvt.pret_id) end;
    if mvt.regime <> 'propre' and mvt.deposant_id is null then
        raise exception 'Fournisseur déposant obligatoire pour du stock en dépôt ou en prêt';
    end if;
    return mvt;
end $$;

-- Réception : le régime du colis ; le fournisseur en est le déposant.
create function etape_regime_reception(mvt mouvement) returns mouvement language plpgsql as $$
declare
    rec       reception%rowtype;
begin
    select * into rec from reception where id = mvt.reception_id;
    if mvt.regime is not null and mvt.regime <> rec.regime then
        raise exception 'Une ligne du colis n''a pas le régime du colis (achat, dépôt ou prêt)';
    end if;
    mvt.regime := coalesce(rec.regime, mvt.regime, 'propre');
    mvt.deposant_id := case when mvt.regime <> 'propre' then mvt.fournisseur_id end;
    mvt.pret_id := case when mvt.regime = 'pret' then mvt.reception_id end;
    if mvt.regime <> 'propre' and mvt.commande_ligne_id is not null then
        raise exception 'Une commande est un achat : ce qui arrive en dépôt ou en prêt ne la sert pas';
    end if;
    return mvt;
end $$;

-- Régime du mouvement, selon qu'il prend du stock, reçoit un colis, ou remet en stock.
create function etape_regime(mvt mouvement) returns mouvement language plpgsql as $$
begin
    if mouvement_sort(mvt.type) then
        return etape_regime_depart(mvt);
    elsif mvt.type = 'reception' then
        return etape_regime_reception(mvt);
    end if;
    -- Retour d'un service, écart d'inventaire en plus : du stock propre.
    if coalesce(mvt.regime, 'propre') <> 'propre' then
        raise exception 'Seuls une réception, un transfert ou un déplacement font entrer du stock en dépôt ou en prêt';
    end if;
    mvt.regime := 'propre';
    mvt.deposant_id := null;
    mvt.pret_id := null;
    return mvt;
end $$;

-- Prix à la réception ; ce qui est en dépôt ou en prêt ne suit pas les règles du stock acheté.
create function verifier_depot(mvt mouvement) returns void language plpgsql as $$
declare
    propre    boolean := mvt.regime = 'propre';
    nat       nature%rowtype;
begin
    select n.* into nat from article a join nature n on n.code = a.nature where a.id = mvt.article_id;
    if mvt.type = 'reception' and propre and mvt.prix_unitaire is null then
        raise exception 'Une réception indique le prix unitaire (sauf en dépôt ou en prêt)';
    end if;
    if not propre then
        if mvt.type = 'reception' and not nat.depot_pret then
            raise exception 'Un article de type « % » ne se reçoit pas en dépôt ni en prêt (réglage du type de produit)', nat.libelle;
        end if;
        if mvt.type = 'destruction' then
            raise exception 'Un produit en dépôt ou en prêt ne se détruit pas : rendez-le à son fournisseur, ou déclarez sa pose';
        end if;
        if mvt.type = 'retour_fournisseur' and mvt.fournisseur_id is distinct from mvt.deposant_id then
            raise exception 'Un produit en dépôt ou en prêt se rend au fournisseur qui l''a déposé (%)',
                (select code || ' – ' || raison_sociale from fournisseur where id = mvt.deposant_id);
        end if;
    end if;
end $$;

-- UF d'un établissement admis dans le magasin (le sien, ou desservi par la même PUI).
create function verifier_uf(mvt mouvement) returns void language plpgsql as $$
declare
    uf_etab   bigint := (select etablissement_id from uf where id = mvt.uf_id);
begin
    if mvt.uf_id is null then
        return;
    end if;
    if not proprietaire_admis(coalesce(mvt.magasin_source_id, mvt.magasin_destination_id), uf_etab) then
        raise exception 'L''UF appartient à un établissement que ce magasin ne dessert pas';
    end if;
    if not article_utilisable(mvt.article_id, uf_etab) then
        raise exception 'L''établissement de cette UF n''utilise pas cet article';
    end if;
end $$;

-- Propriétaire à l'arrivée : celui indiqué, sinon le même si ce magasin l'admet, sinon l'établissement qui y utilise l'article.
create function etape_proprietaire_arrivee(mvt mouvement) returns mouvement language plpgsql as $$
declare
    n         integer;
    seul      bigint;
    dst       magasin%rowtype;
    uf_etab   bigint := (select etablissement_id from uf where id = mvt.uf_id);
begin
    if not mouvement_entre(mvt.type) then
        return mvt;
    end if;
    select * into dst from magasin where id = mvt.magasin_destination_id;
    if mvt.proprietaire_destination_id is null then
        if mvt.type = 'deplacement' then
            mvt.proprietaire_destination_id := mvt.proprietaire_id;
        elsif mvt.type = 'transfert' and proprietaire_admis(dst.id, mvt.proprietaire_id) then
            mvt.proprietaire_destination_id := mvt.proprietaire_id;
        elsif mvt.type = 'retour_service' and article_utilisable(mvt.article_id, uf_etab) then
            mvt.proprietaire_destination_id := uf_etab;
        elsif article_utilisable(mvt.article_id, dst.etablissement_id) then
            mvt.proprietaire_destination_id := dst.etablissement_id;
        else
            select count(*), min(e.id) into n, seul from etablissement e
             where proprietaire_admis(dst.id, e.id) and article_utilisable(mvt.article_id, e.id);
            if n = 0 then
                raise exception 'Aucun établissement de ce magasin n''utilise cet article';
            elsif n > 1 then
                raise exception 'Plusieurs établissements desservis par ce magasin utilisent cet article : précisez le propriétaire';
            end if;
            mvt.proprietaire_destination_id := seul;
        end if;
    end if;
    if mvt.type = 'deplacement' and mvt.proprietaire_destination_id <> mvt.proprietaire_id then
        raise exception 'Un déplacement ne change pas de propriétaire : faites un transfert';
    end if;
    if not proprietaire_admis(dst.id, mvt.proprietaire_destination_id) then
        raise exception 'Ce magasin ne garde pas de stock pour %', (select code || ' – ' || coalesce(nom_usuel, raison_sociale)
                                                                   from etablissement where id = mvt.proprietaire_destination_id);
    end if;
    if not article_utilisable(mvt.article_id, mvt.proprietaire_destination_id) then
        raise exception 'L''établissement propriétaire à l''arrivée (%) n''utilise pas cet article',
            (select code from etablissement where id = mvt.proprietaire_destination_id);
    end if;
    if mvt.regime <> 'propre' and mouvement_sort(mvt.type) and mvt.proprietaire_destination_id <> mvt.proprietaire_id then
        raise exception 'Un produit en dépôt ou en prêt reste à l''établissement qui l''a reçu : il ne se cède pas';
    end if;
    return mvt;
end $$;

-- Cession : la marchandise change de propriétaire (transfert entre établissements, ou délivrance à
-- l'UF d'un autre établissement desservi par la même PUI).
create function etape_cession(mvt mouvement) returns mouvement language plpgsql as $$
declare
    uf_etab   bigint := (select etablissement_id from uf where id = mvt.uf_id);
begin
    mvt.cession := coalesce(mouvement_entre(mvt.type) and mouvement_sort(mvt.type) and mvt.proprietaire_id <> mvt.proprietaire_destination_id, false)
                or coalesce(mvt.type = 'sortie' and uf_etab <> mvt.proprietaire_id, false)
                or coalesce(mvt.type = 'retour_service' and uf_etab <> mvt.proprietaire_destination_id, false);
    return mvt;
end $$;

-- ---------------------------------------------------------------- Règles du circuit, des stupéfiants, de la traçabilité

-- Réception fournisseur : en tête de chaîne, dans un magasin du bon type.
create function verifier_reception(mvt mouvement) returns void language plpgsql as $$
declare
    dst       magasin%rowtype;
    nat       nature%rowtype;
begin
    if mvt.type <> 'reception' then
        return;
    end if;
    select * into dst from magasin where id = mvt.magasin_destination_id;
    select n.* into nat from article a join nature n on n.code = a.nature where a.id = mvt.article_id;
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
end $$;

-- Stupéfiants : rangés dans un coffre (emplacement sécurisé), sortie nominative (voir regle_stupefiant).
create function etape_stupefiant(mvt mouvement) returns mouvement language plpgsql as $$
declare
    ecart     text;  -- règle non suivie
begin
    if est_stupefiant(mvt.article_id) is not true then
        return mvt;
    end if;
    if mouvement_entre(mvt.type) and not coalesce((select t.securise_stupefiants from emplacement e join type_emplacement t on t.code = e.type
                                 where e.id = mvt.emplacement_destination_id), false) then
        perform regle_stupefiant((select pui_id from magasin where id = mvt.magasin_destination_id), mvt.motif,
            'Un stupéfiant se range dans un coffre : choisissez un emplacement sécurisé pour les stupéfiants');
        mvt.hors_regle := true;
    end if;
    if mvt.type = 'sortie' and (coalesce(btrim(mvt.sejour), '') = '' or coalesce(btrim(mvt.prescripteur), '') = '') then
        mvt.etat_administration := nullif(btrim(mvt.etat_administration), '');
        ecart := case when mvt.etat_administration is null then 'Sortie de stupéfiant : séjour (ou IPP) et prescripteur obligatoires'
                      else refus_renouvellement(mvt.article_id, mvt.uf_id, mvt.etat_administration, mvt.quantite) end;
        if ecart is not null then
            perform regle_stupefiant((select pui_id from magasin where id = mvt.magasin_source_id), mvt.motif, ecart);
            mvt.hors_regle := true;
        end if;
    end if;
    return mvt;
end $$;

-- Sortie nominative imposée par le type de produit (ex. : DMI, traçabilité jusqu'au patient), puis lot, n° de série et
-- péremption, selon le propriétaire.
create function verifier_tracabilite(mvt mouvement) returns void language plpgsql as $$
declare
    nat       nature%rowtype;
begin
    select n.* into nat from article a join nature n on n.code = a.nature where a.id = mvt.article_id;
    if mvt.type = 'sortie' and nat.sortie_nominative = 'obligatoire' and coalesce(btrim(mvt.sejour), '') = '' then
        raise exception 'Sortie nominative obligatoire pour le type « % » : indiquez le séjour ou l''IPP', nat.libelle;
    end if;
    if mvt.type in ('reception', 'inventaire_plus', 'retour_service') then
        if tracabilite_effective(mvt.article_id, mvt.proprietaire_destination_id, 'lot_entree') = 'obligatoire' and mvt.lot is null then
            raise exception 'N° de lot obligatoire à l''entrée pour cet article'; end if;
        if tracabilite_effective(mvt.article_id, mvt.proprietaire_destination_id, 'serie_entree') = 'obligatoire' and mvt.numero_serie is null then
            raise exception 'N° de série obligatoire à l''entrée pour cet article'; end if;
        if tracabilite_effective(mvt.article_id, mvt.proprietaire_destination_id, 'peremption_entree') = 'obligatoire' and mvt.peremption is null then
            raise exception 'Date de péremption obligatoire à l''entrée pour cet article'; end if;
    end if;
    if mvt.type in ('sortie', 'destruction', 'retour_fournisseur') then
        if tracabilite_effective(mvt.article_id, mvt.proprietaire_id, 'lot_sortie') = 'obligatoire' and mvt.lot is null then
            raise exception 'N° de lot obligatoire à la sortie pour cet article'; end if;
        if tracabilite_effective(mvt.article_id, mvt.proprietaire_id, 'serie_sortie') = 'obligatoire' and mvt.numero_serie is null then
            raise exception 'N° de série obligatoire à la sortie pour cet article'; end if;
    end if;
end $$;

-- ---------------------------------------------------------------- Valeur et stock

-- Valorisation : prix de la réception, sinon PUMP du propriétaire au départ (ou à l'arrivée).
-- Dépôt, prêt : rien ne vaut tant que ce n'est pas posé. La pose (sortie vers une UF) est l'achat, au tarif du
-- déposant (ou au prix indiqué) ; elle ne touche pas au PUMP, qui ne concerne que le stock propre.
create function etape_valeur(mvt mouvement) returns mouvement language plpgsql as $$
declare
    pump_src  numeric;
begin
    select pump into pump_src from valorisation where etablissement_id = mvt.proprietaire_id and article_id = mvt.article_id;
    if mvt.regime <> 'propre' then
        if mvt.type = 'sortie' then
            mvt.prix_unitaire := coalesce(mvt.prix_unitaire,
                (select t.prix_unitaire_ht from prix_en_vigueur(mvt.article_id, mvt.deposant_id, mvt.proprietaire_id, mvt.conditionnement_id) t));
            if mvt.prix_unitaire is null then
                raise exception 'Pose d''un produit en dépôt : aucun tarif de % pour cet article ; renseignez-le (Tarifs des fournisseurs)',
                    (select code || ' – ' || raison_sociale from fournisseur where id = mvt.deposant_id);
            end if;
            mvt.valeur_unitaire := mvt.prix_unitaire;
        else
            mvt.valeur_unitaire := 0;
            mvt.prix_unitaire := null;  -- reçu, déplacé ou rendu : rien n'est payé
            mvt.prix_achat := null;
        end if;
    else
        if mvt.type <> 'reception' then mvt.prix_unitaire := null; end if;  -- une sortie de stock propre vaut le PUMP
        mvt.valeur_unitaire := case when mvt.type = 'reception' then mvt.prix_unitaire
                                    else coalesce(pump_src, (select pump from valorisation
                                                             where etablissement_id = mvt.proprietaire_destination_id and article_id = mvt.article_id), 0) end;
    end if;
    return mvt;
end $$;

-- PUMP du propriétaire qui acquiert : réception, ou cession entre établissements ; stock propre seulement.
create function ecrire_pump(mvt mouvement) returns void language plpgsql as $$
declare
    pump_dst  numeric;
    qte_dst   numeric;
begin
    if mvt.regime = 'propre' and (mvt.type = 'reception' or coalesce(mouvement_entre(mvt.type) and mouvement_sort(mvt.type) and mvt.proprietaire_id <> mvt.proprietaire_destination_id, false)) then
        select coalesce(sum(quantite), 0) into qte_dst from stock
         where proprietaire_id = mvt.proprietaire_destination_id and article_id = mvt.article_id and regime = 'propre';
        select pump into pump_dst from valorisation where etablissement_id = mvt.proprietaire_destination_id and article_id = mvt.article_id;
        insert into valorisation (etablissement_id, article_id, pump)
        values (mvt.proprietaire_destination_id, mvt.article_id,
                round((qte_dst * coalesce(pump_dst, 0) + mvt.quantite * mvt.valeur_unitaire) / (qte_dst + mvt.quantite), 4))
        on conflict (etablissement_id, article_id) do update set pump = excluded.pump, maj_le = now();
    end if;
end $$;

-- Stock : la ligne de départ doit exister et suffire ; ce qui entre rejoint la ligne de même lot, même propriétaire, même régime.
create function ecrire_stock(mvt mouvement) returns void language plpgsql as $$
declare
    dispo     numeric;
begin
    perform set_config('stocks.mouvement', 'oui', true);
    if mouvement_sort(mvt.type) then
        select quantite into dispo from stock
         where magasin_id = mvt.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(mvt.emplacement_source_id, 0)
           and article_id = mvt.article_id and proprietaire_id = mvt.proprietaire_id and coalesce(lot, '') = coalesce(mvt.lot, '')
           and coalesce(numero_serie, '') = coalesce(mvt.numero_serie, '')
           and coalesce(peremption, 'infinity') = coalesce(mvt.peremption, 'infinity')
           and regime = mvt.regime and deposant_id is not distinct from mvt.deposant_id
           and pret_id is not distinct from mvt.pret_id
         for update;
        if coalesce(dispo, 0) < mvt.quantite then
            raise exception 'Stock insuffisant pour ce lot à cet emplacement (disponible : %)', coalesce(dispo, 0);
        end if;
        update stock set quantite = quantite - mvt.quantite, maj_le = now()
         where magasin_id = mvt.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(mvt.emplacement_source_id, 0)
           and article_id = mvt.article_id and proprietaire_id = mvt.proprietaire_id and coalesce(lot, '') = coalesce(mvt.lot, '')
           and coalesce(numero_serie, '') = coalesce(mvt.numero_serie, '')
           and coalesce(peremption, 'infinity') = coalesce(mvt.peremption, 'infinity')
           and regime = mvt.regime and deposant_id is not distinct from mvt.deposant_id
           and pret_id is not distinct from mvt.pret_id;
        delete from stock where quantite = 0 and magasin_id = mvt.magasin_source_id and article_id = mvt.article_id;
    end if;
    if mouvement_entre(mvt.type) then
        insert into stock (magasin_id, emplacement_id, article_id, proprietaire_id, lot, numero_serie, peremption, quantite,
                           regime, deposant_id, pret_id)
        values (mvt.magasin_destination_id, mvt.emplacement_destination_id, mvt.article_id, mvt.proprietaire_destination_id,
                mvt.lot, mvt.numero_serie, mvt.peremption, mvt.quantite, mvt.regime, mvt.deposant_id, mvt.pret_id)
        on conflict (magasin_id, coalesce(emplacement_id, 0), article_id, proprietaire_id, regime, coalesce(deposant_id, 0), coalesce(pret_id, 0),
                     coalesce(lot, ''), coalesce(numero_serie, ''), coalesce(peremption, 'infinity'))
        do update set quantite = stock.quantite + excluded.quantite, maj_le = now();
    end if;
    perform set_config('stocks.mouvement', '', true);
end $$;

-- ---------------------------------------------------------------- La suite des étapes

-- Un mouvement est écrit : les étapes s'enchaînent dans cet ordre (il décide du premier message quand plusieurs règles refusent).
create or replace function appliquer_mouvement() returns trigger language plpgsql as $$
begin
    new.hors_regle := false;
    new.lot := nullif(btrim(new.lot), '');
    new.numero_serie := nullif(btrim(new.numero_serie), '');
    new.gtin := nullif(btrim(new.gtin), '');

    new := etape_quantite(new);
    new := etape_lieux(new);
    perform verifier_serie(new);
    new := etape_lot(new);

    new := etape_proprietaire_depart(new);
    new := etape_regime(new);
    perform verifier_depot(new);
    perform verifier_uf(new);
    new := etape_proprietaire_arrivee(new);
    new := etape_cession(new);

    perform verifier_reception(new);
    new := etape_stupefiant(new);
    perform verifier_tracabilite(new);

    -- Un mouvement à la fois par article : le PUMP lu puis réécrit ne se croise pas avec un autre.
    perform pg_advisory_xact_lock(7104, new.article_id::integer);
    new := etape_valeur(new);
    perform ecrire_pump(new);
    perform ecrire_stock(new);
    return new;
end $$;
