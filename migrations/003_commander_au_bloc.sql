-- Commander pour le bloc : il prépare et valide seul, livré chez lui ou à la pharmacie ; il corrige un prix sur sa commande et, s'il
-- le choisit, dans le tarif de son établissement. Les prix modifiés se lisent dans une vue, pour information.

-- Où arrivent les commandes d'un magasin de service qui reçoit des fournisseurs (arsenal) : chez lui, ou à la pharmacie qui le remplit.
alter table magasin add column livraison_commandes text not null default 'ici' check (livraison_commandes in ('ici', 'pharmacie'));

-- `magasin_id` : le lieu pour lequel on commande (son besoin, son périmètre) ; `livraison_id` : celui où le colis arrive. Les deux ne
-- diffèrent que pour un magasin de service livré à la pharmacie.
alter table commande add column livraison_id bigint references magasin;
alter table commande disable trigger user;  -- reprise : ni règle, ni journal
update commande set livraison_id = magasin_id;
alter table commande enable trigger user;
alter table commande alter column livraison_id set not null;
create index commande_livraison on commande (livraison_id, statut);

-- Destination de chaque ligne : le magasin qui utilisera l'article. Écrite par la base, figée à la validation : la pharmacie qui reçoit
-- le colis sait à qui va chaque ligne.
alter table commande_ligne add column magasin_id bigint references magasin;
alter table commande_ligne disable trigger user;
update commande_ligne l set magasin_id = c.magasin_id from commande c where c.id = l.commande_id;
alter table commande_ligne enable trigger user;
alter table commande_ligne alter column magasin_id set not null;
create index commande_ligne_magasin on commande_ligne (magasin_id);

-- Magasin de pharmacie qui reçoit des fournisseurs et remplit ce magasin, de proche en proche.
create function pharmacie_amont(p_magasin bigint) returns bigint language sql stable as $$
    with recursive c(id, rang) as (
        select magasin_source_id, 1 from magasin where id = p_magasin
        union all select m.magasin_source_id, c.rang + 1 from c join magasin m on m.id = c.id where c.rang < 10
    )
    select m.id from c join magasin m on m.id = c.id
     where m.type = 'pui' and m.actif and (m.magasin_source_id is null or m.reception_directe)
     order by c.rang limit 1
$$;

-- Lieux où une commande de ce magasin peut être livrée ; `prefere` : proposé d'office (préférence de la fiche du magasin).
create function livraisons_possibles(p_magasin bigint, p_etab bigint) returns table (magasin_id bigint, prefere boolean) language sql stable as $$
    with x as (
        select m.id, case when m.type = 'service' then pharmacie_amont(m.id) end as pharmacie, m.livraison_commandes
          from magasin m where m.id = p_magasin
    ), y as (
        select x.id, x.livraison_commandes, case when proprietaire_admis(x.pharmacie, p_etab) then x.pharmacie end as pharmacie from x
    )
    select y.id, y.livraison_commandes = 'ici' or y.pharmacie is null from y
    union all select y.pharmacie, y.livraison_commandes = 'pharmacie' from y where y.pharmacie is not null
$$;

-- Reçu sur une ligne : le bloc livré à la pharmacie ne voit pas la réception, mais il sait ce qui est arrivé de sa commande.
create or replace function commande_recu(p_ligne bigint) returns numeric language sql stable security definer set search_path = public as $$
    select coalesce(sum(case when type = 'reception' then quantite else -quantite end), 0)
      from mouvement where commande_ligne_id = p_ligne
$$;

-- Reçu à la pharmacie pour ces magasins et pas encore transféré : en route, pas à recommander. Sur 60 jours, au-delà le colis a trouvé
-- sa place autrement.
create function commandes_en_route(p_magasins bigint[]) returns table (article_id bigint, quantite numeric)
language sql stable security definer set search_path = public as $$
    with recu as (
        select v.article_id, l.magasin_id, c.livraison_id, min(v.le) as depuis,
               sum(case when v.type = 'reception' then v.quantite else -v.quantite end) as q
          from commande_ligne l join commande c on c.id = l.commande_id join mouvement v on v.commande_ligne_id = l.id
         where l.magasin_id = any(p_magasins) and dans_perimetre(l.magasin_id) and c.livraison_id <> l.magasin_id and v.le > now() - interval '60 days'
         group by 1, 2, 3
    )
    select r.article_id, sum(greatest(r.q - coalesce((
               select sum(t.quantite) from mouvement t
                where t.type = 'transfert' and t.article_id = r.article_id and t.magasin_destination_id = r.magasin_id
                  and t.magasin_source_id in (select magasins_commandes_ensemble(r.livraison_id)) and t.le >= r.depuis), 0), 0))
      from recu r group by 1
$$;

-- Commande : modifiable en préparation, figée une fois validée ; envoi noté après la validation (d'office si l'envoi
-- n'est pas suivi).
create or replace function verifier_commande() returns trigger language plpgsql security definer as $$
declare
    m    magasin%rowtype;
    recu boolean;
begin
    if tg_op = 'DELETE' then
        if old.statut <> 'brouillon' then
            raise exception 'Seule une commande en préparation se supprime : annulez-la';
        end if;
        return old;
    end if;
    if tg_op = 'INSERT' then
        new.statut := 'brouillon';
        new.validee_le := null;
        new.envoyee_le := null;
    elsif old.statut <> 'brouillon' and (new.fournisseur_id, new.etablissement_id, new.magasin_id, new.livraison_id)
                                        is distinct from (old.fournisseur_id, old.etablissement_id, old.magasin_id, old.livraison_id) then
        raise exception 'Commande déjà validée : le fournisseur, l''établissement, le magasin et le lieu de livraison ne changent plus';
    elsif ((new.fournisseur_id, new.etablissement_id) is distinct from (old.fournisseur_id, old.etablissement_id)
           or (select type from magasin where id = new.magasin_id) <> (select type from magasin where id = old.magasin_id))
          and exists (select 1 from commande_ligne where commande_id = new.id) then
        raise exception 'La commande contient déjà des lignes pour ce fournisseur et cet établissement : faites une nouvelle commande';
    end if;
    if tg_op = 'INSERT' or (new.etablissement_id, new.magasin_id) is distinct from (old.etablissement_id, old.magasin_id) then
        select * into m from magasin where id = new.magasin_id;
        if m.magasin_source_id is not null and not m.reception_directe then
            raise exception 'Ce magasin ne reçoit pas des fournisseurs : choisissez un magasin en tête de chaîne';
        end if;
        if not proprietaire_admis(new.magasin_id, new.etablissement_id) then
            raise exception 'Ce magasin ne garde pas de stock pour cet établissement';
        end if;
        -- Autre magasin : la livraison suit sa préférence, sauf si elle vient d'être choisie.
        if tg_op = 'UPDATE' and new.magasin_id <> old.magasin_id and new.livraison_id = old.livraison_id then
            new.livraison_id := null;
        end if;
    end if;
    if tg_op = 'INSERT' or (new.etablissement_id, new.magasin_id, new.livraison_id) is distinct from (old.etablissement_id, old.magasin_id, old.livraison_id) then
        if new.livraison_id is null then
            select p.magasin_id into new.livraison_id from livraisons_possibles(new.magasin_id, new.etablissement_id) p where p.prefere;
        elsif not exists (select 1 from livraisons_possibles(new.magasin_id, new.etablissement_id) p where p.magasin_id = new.livraison_id) then
            raise exception 'La commande se livre au magasin qui commande, ou à la pharmacie qui le remplit';
        end if;
    end if;
    if tg_op = 'UPDATE' and new.statut <> old.statut then
        recu := exists (select 1 from mouvement v join commande_ligne l on l.id = v.commande_ligne_id where l.commande_id = new.id);
        if old.statut = 'annulee' then
            raise exception 'Une commande annulée ne se rouvre pas';
        elsif new.statut in ('brouillon', 'annulee') and recu then
            raise exception 'Cette commande a déjà des réceptions : soldez plutôt ce qui reste à livrer';
        elsif old.statut = 'brouillon' and new.statut not in ('validee', 'annulee') then
            raise exception 'Validez d''abord la commande';
        elsif old.statut = 'brouillon' and new.statut = 'validee' then
            if not exists (select 1 from commande_ligne where commande_id = new.id) then
                raise exception 'La commande est vide';
            end if;
            new.validee_le := now();
            new.livraison_prevue := coalesce(new.livraison_prevue,
                current_date + (select delai_livraison from fournisseur where id = new.fournisseur_id));
            -- Envoi non suivi : la commande part dès qu'elle est validée.
            if coalesce(parametre_texte('commande_suivre_envoi'), 'oui') <> 'oui' then
                new.envoyee_le := now();
            end if;
        elsif new.statut = 'brouillon' then
            -- Remise en préparation : elle repartira, validée puis envoyée de nouveau.
            new.validee_le := null;
            new.envoyee_le := null;
        end if;
    end if;
    if tg_op = 'UPDATE' and new.envoyee_le is distinct from old.envoyee_le and new.statut = old.statut then
        if new.statut = 'brouillon' then
            raise exception 'Validez d''abord la commande : seule une commande validée s''envoie';
        elsif new.statut = 'annulee' then
            raise exception 'Commande annulée : son envoi ne se modifie plus';
        elsif new.envoyee_le > now() then
            raise exception 'La date d''envoi ne peut pas être dans le futur';
        elsif new.envoyee_le < new.validee_le then
            raise exception 'La commande ne peut pas être envoyée avant d''avoir été validée';
        elsif new.envoyee_le is null and exists (select 1 from mouvement v join commande_ligne l on l.id = v.commande_ligne_id where l.commande_id = new.id) then
            raise exception 'Cette commande a déjà des réceptions : elle a forcément été envoyée';
        end if;
    end if;
    return new;
end $$;

-- Magasin changé en préparation : les lignes vont au nouveau.
create function suivre_destination() returns trigger language plpgsql security definer as $$
begin
    update commande_ligne set magasin_id = new.magasin_id where commande_id = new.id;
    return null;
end $$;
create trigger destination after update on commande for each row
    when (new.magasin_id <> old.magasin_id)
    execute function suivre_destination();

-- Lignes de commande : mêmes règles, article et conditionnement utilisables, quantité en unités de stock calculée ; le tarif
-- est celui du niveau commandé ; la destination, le magasin de la commande.
create or replace function verifier_commande_ligne() returns trigger language plpgsql security definer as $$
declare
    c    commande%rowtype;
    a    article%rowtype;
    nat  nature%rowtype;
    genre text;
    prix article_fournisseur%rowtype;
    avant article_fournisseur%rowtype;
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
        -- Contenu du conditionnement et destination figés à la validation.
        new.contenance := old.contenance;
        new.quantite := old.quantite;
        new.magasin_id := old.magasin_id;
        return new;
    end if;
    if c.statut <> 'brouillon' then
        raise exception 'Commande déjà validée : faites une nouvelle commande';
    end if;
    select * into a from article where id = new.article_id;
    select * into nat from nature where code = a.nature;
    if not article_utilisable(a.id, c.etablissement_id) then
        raise exception 'L''établissement n''utilise pas l''article %', a.code;
    end if;
    new.magasin_id := c.magasin_id;
    select type into genre from magasin where id = c.magasin_id;
    if not type_recoit(genre, nat) then
        if genre = 'service' then
            raise exception 'L''article % se commande pour la pharmacie : un magasin de service ne commande que des dispositifs médicaux', a.code;
        end if;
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
        select * into prix from prix_en_vigueur(new.article_id, c.fournisseur_id, c.etablissement_id, new.conditionnement_id);
        new.prix_unitaire := coalesce(new.prix_unitaire, prix.prix_unitaire_ht);
        new.reference_fournisseur := coalesce(new.reference_fournisseur, prix.reference_fournisseur);
    elsif new.conditionnement_id is distinct from old.conditionnement_id then
        -- Autre niveau : un prix et une référence restés ceux du tarif suivent le tarif de ce niveau.
        select * into avant from prix_en_vigueur(new.article_id, c.fournisseur_id, c.etablissement_id, old.conditionnement_id);
        select * into prix from prix_en_vigueur(new.article_id, c.fournisseur_id, c.etablissement_id, new.conditionnement_id);
        if new.prix_unitaire is not distinct from avant.prix_unitaire_ht then
            new.prix_unitaire := prix.prix_unitaire_ht;
        end if;
        if new.reference_fournisseur is not distinct from avant.reference_fournisseur then
            new.reference_fournisseur := prix.reference_fournisseur;
        end if;
    end if;
    return new;
end $$;

-- Qui reçoit le colis voit la commande, même commandée pour un autre magasin.
drop policy voir on commande;
drop policy agir on commande;
create policy voir on commande for select to stocks_limite
    using (magasin_id = any((select mes('magasins'))::bigint[]) or livraison_id = any((select mes('magasins'))::bigint[]));
create policy agir on commande for all to stocks_limite
    using (magasin_id = any((select mes('magasins'))::bigint[]) or livraison_id = any((select mes('magasins'))::bigint[]));

-- ============================================================================
-- Prix : tarif changé depuis une commande, et prix modifiés
-- ============================================================================

-- Prix trop différent de l'ancien (réglage « ecart_prix_alerte ») : refusé tant qu'il n'est pas confirmé.
create function refuser_ecart_prix(p_ancien numeric, p_nouveau numeric) returns void language plpgsql as $$
declare
    seuil numeric := coalesce(parametre_texte('ecart_prix_alerte'), '20')::numeric;
    ecart numeric;
begin
    if seuil > 0 and p_ancien > 0 and p_nouveau is not null and coalesce(current_setting('stocks.prix_confirme', true), '') <> 'oui' then
        ecart := (p_nouveau - p_ancien) / p_ancien * 100;
        if abs(ecart) > seuil then
            raise exception 'Prix très différent de l''ancien (% €, soit % %%) : vérifiez-le, puis confirmez',
                replace(p_ancien::text, '.', ','), to_char(ecart, 'FMSG999999990');
        end if;
    end if;
end $$;

create or replace function controler_tarif() returns trigger language plpgsql security definer as $$
begin
    if new.prix_unitaire_ht is distinct from old.prix_unitaire_ht then
        new.verifie_le := now();
        perform refuser_ecart_prix(old.prix_unitaire_ht, new.prix_unitaire_ht);
    end if;
    return new;
end $$;

-- Prix d'une ligne de commande reporté dans le tarif de l'établissement qui commande, pour le niveau commandé. Le prix du groupe ne
-- change pas : l'établissement reçoit le sien, au même rang (le fournisseur retenu d'office reste le même).
create function reporter_tarif(p_ligne bigint) returns bigint language plpgsql as $$
declare
    l commande_ligne%rowtype;
    c commande%rowtype;
    p article_fournisseur%rowtype;
    r bigint;
begin
    select * into l from commande_ligne where id = p_ligne;
    if not found then
        raise exception 'Ligne de commande inconnue';
    elsif l.prix_unitaire is null then
        raise exception 'Indiquez d''abord le prix de la ligne';
    end if;
    select * into c from commande where id = l.commande_id;
    select * into p from prix_en_vigueur(l.article_id, c.fournisseur_id, c.etablissement_id, l.conditionnement_id);
    if p.prix_unitaire_ht = l.prix_unitaire then
        return p.id;
    end if;
    perform set_config('stocks.prix_commande', c.id::text, true);
    if p.etablissement_id is not null and (p.conditionnement_id is null or p.conditionnement_id is not distinct from l.conditionnement_id) then
        update article_fournisseur set prix_unitaire_ht = l.prix_unitaire where id = p.id;
        r := p.id;
    else
        perform refuser_ecart_prix(p.prix_unitaire_ht, l.prix_unitaire);
        insert into article_fournisseur (article_id, fournisseur_id, etablissement_id, reference_id, conditionnement_id, prix_unitaire_ht,
                                         reference_fournisseur, taux_tva, date_fin, rang)
        values (l.article_id, c.fournisseur_id, c.etablissement_id, l.reference_id, l.conditionnement_id, l.prix_unitaire,
                coalesce(l.reference_fournisseur, p.reference_fournisseur), p.taux_tva, p.date_fin,
                case when exists (select 1 from article_fournisseur x where x.article_id = l.article_id and x.etablissement_id = c.etablissement_id
                                     and x.rang = 1 and x.actif) then greatest(coalesce(p.rang, 2), 2)
                     when p.id is not null then p.rang
                     when exists (select 1 from article_fournisseur x where x.article_id = l.article_id and x.actif
                                     and (x.etablissement_id is null or x.etablissement_id = c.etablissement_id)) then 2
                     else 1 end)
        returning id into r;
    end if;
    perform set_config('stocks.prix_commande', '', true);
    return r;
end $$;

-- Prix modifiés, pour information : un prix de commande différent du tarif (noté à la validation), un tarif changé. Rempli par la base.
create table prix_modifie (
    id bigint generated by default as identity primary key,
    le timestamptz not null default now(),
    utilisateur text not null default coalesce(nullif(current_setting('stocks.utilisateur', true), ''), 'système'),
    origine text not null check (origine in ('commande', 'tarif')),
    article_id bigint not null references article on delete cascade,
    reference_id bigint references reference on delete set null,
    fournisseur_id bigint not null references fournisseur on delete cascade,
    etablissement_id bigint references etablissement,  -- vide : tout le groupe
    magasin_id bigint references magasin,              -- magasin de la commande
    commande_id bigint references commande on delete set null,
    ancien numeric(14,4) not null,
    nouveau numeric(14,4) not null,
    ecart numeric generated always as (case when ancien > 0 then round((nouveau - ancien) / ancien * 100, 1) end) stored  -- en %
);
create index prix_modifie_le on prix_modifie (le);
create index prix_modifie_article on prix_modifie (article_id);
create index prix_modifie_commande on prix_modifie (commande_id);
alter table prix_modifie enable row level security;
create policy voir on prix_modifie for select to stocks_limite
    using (etablissement_id is null or etablissement_id = any((select mes('etablissements'))::bigint[]));

-- Commande validée : ses prix différents du tarif (au demi-centime près sur le conditionnement) ; remise en préparation ou annulée :
-- ils n'ont plus cours.
create function noter_prix_commande() returns trigger language plpgsql security definer as $$
begin
    if new.statut in ('brouillon', 'annulee') then
        delete from prix_modifie where commande_id = new.id and origine = 'commande';
    elsif old.statut = 'brouillon' then
        insert into prix_modifie (origine, article_id, reference_id, fournisseur_id, etablissement_id, magasin_id, commande_id, ancien, nouveau)
        select 'commande', l.article_id, l.reference_id, new.fournisseur_id, new.etablissement_id, l.magasin_id, new.id, t.prix_unitaire_ht, l.prix_unitaire
          from commande_ligne l
          join lateral prix_en_vigueur(l.article_id, new.fournisseur_id, new.etablissement_id, l.conditionnement_id) t on true
         where l.commande_id = new.id
           and abs(l.prix_unitaire - t.prix_unitaire_ht) > greatest(0.00005, case when l.contenance > 1 then 0.005 / l.contenance else 0 end)
         order by l.id;
    end if;
    return null;
end $$;
create trigger prix_modifies after update on commande for each row
    when (new.statut <> old.statut)
    execute function noter_prix_commande();

-- Tarif changé ; un premier prix d'établissement se compare à celui du groupe, qu'il remplace pour lui.
create function noter_prix_tarif() returns trigger language plpgsql security definer as $$
declare
    ancien numeric;
    cde    commande%rowtype;
begin
    if not new.actif or new.prix_unitaire_ht is null then
        return null;
    elsif tg_op = 'UPDATE' then
        ancien := old.prix_unitaire_ht;
    elsif new.etablissement_id is not null then
        select prix_unitaire_ht into ancien from prix_en_vigueur(new.article_id, new.fournisseur_id, null, new.conditionnement_id);
    end if;
    if ancien is null or ancien = new.prix_unitaire_ht then
        return null;
    end if;
    select * into cde from commande where id = nullif(current_setting('stocks.prix_commande', true), '')::bigint;
    insert into prix_modifie (origine, article_id, reference_id, fournisseur_id, etablissement_id, magasin_id, commande_id, ancien, nouveau)
    values ('tarif', new.article_id, new.reference_id, new.fournisseur_id, new.etablissement_id, cde.magasin_id, cde.id, ancien, new.prix_unitaire_ht);
    return null;
end $$;
create trigger prix_modifie after insert or update of prix_unitaire_ht on article_fournisseur for each row execute function noter_prix_tarif();

-- ============================================================================
-- Droits et profils
-- ============================================================================

-- Reporter un prix de commande dans le tarif : qui tient les tarifs, et le bloc, qui commande seul.
insert into profil_droit (profil_id, droit) select profil_id, 'TarifsCommander' from profil_droit where droit = 'TarifsGerer' on conflict do nothing;
insert into profil_droit (profil_id, droit)
select p.id, d from profil p, unnest(array['PrixLire', 'CommandesLire', 'CommandesPreparer', 'CommandesValider', 'TarifsCommander']) d where p.libelle = 'Bloc opératoire'
on conflict do nothing;
update profil set description = 'Commander pour l''arsenal, prix compris, réceptionner (achat, dépôt, prêt) et rendre au fournisseur ; poser un DMI ; stock et inventaire de l''arsenal.'
 where libelle = 'Bloc opératoire' and description = 'Réceptionner à l''arsenal (achat, dépôt, prêt) et rendre au fournisseur ; poser un DMI ; stock et inventaire de l''arsenal.';
update metier set description = 'DM et DMI de l''arsenal : commandes, réception, dépôt et prêt, stock, inventaire, poses, traçabilité.'
 where code = 'bloc' and description = 'DM et DMI de l''arsenal : réception, dépôt et prêt, stock, inventaire, poses, traçabilité. Les commandes passent par la pharmacie.';
