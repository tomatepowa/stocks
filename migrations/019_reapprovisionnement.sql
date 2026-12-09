-- Réapprovisionnement d'après la consommation : la quantité à commander couvre un nombre de jours de besoin (délai de
-- livraison, jours à couvrir, sécurité), estimé par la consommation moyenne de l'article sur une période. Les seuils
-- (mini, point de commande, maxi) restent la méthode des articles qui en ont. La disponibilité publiée par l'ANSM
-- (ruptures, tensions, arrêts) se lit par article. L'achat groupé (ACH…) disparaît : les commandes passées ensemble se
-- retrouvent dans la liste des bons à envoyer.

insert into parametre (cle, libelle, valeur, genre, choix, aide, groupe, ordre) values
    ('reappro_periode_jours', 'Consommation moyenne sur (jours)', '90', 'entier', null,
     'Période sur laquelle se calcule la consommation moyenne par jour d''un article (sorties et transferts vers d''autres magasins, moins les retours de service). Un article plus récent se compte depuis sa première entrée.', 'Achats', 4),
    ('reappro_couverture_jours', 'Jours à couvrir par commande', '30', 'entier', null,
     'Une commande couvre ce nombre de jours de consommation, en plus du délai de livraison et de la sécurité. Se règle aussi par fournisseur (fréquence de ses commandes) et par article dans un magasin.', 'Achats', 5),
    ('reappro_securite_jours', 'Stock de sécurité (jours)', '7', 'entier', null,
     'Jours de consommation gardés en réserve. Un article est à commander quand son stock (avec ce qui est déjà commandé) ne couvre plus le délai de livraison et la sécurité.', 'Achats', 6);

alter table fournisseur add column couverture_jours integer check (couverture_jours > 0);
comment on column fournisseur.couverture_jours is 'Jours de consommation que couvre une commande chez ce fournisseur (selon la fréquence de ses commandes) ; vide : le réglage général';

alter table article_magasin
    add column methode text check (methode in ('seuils', 'consommation')),
    add column couverture_jours integer check (couverture_jours > 0),
    add column securite_jours integer check (securite_jours >= 0);
comment on column article_magasin.methode is 'Calcul du besoin : seuils (mini, point de commande, maxi) ou consommation (jours de couverture) ; vide : les seuils s''il y en a, sinon la consommation';

-- Consommation d'un ensemble de magasins (une réserve, son frigo, son coffre…), par article, en unités de stock : sorties
-- vers les UF et transferts vers un autre magasin, moins les retours de service. Ce qui circule à l'intérieur de
-- l'ensemble ne compte pas ; un transfert reçu est un approvisionnement, pas une consommation négative. `jours` : la
-- période, ramenée à l'ancienneté de l'article dans ces magasins (au moins 7 jours) pour un article récent.
create function consommations(p_magasins bigint[], p_jours integer)
returns table (article_id bigint, quantite numeric, jours integer) language sql stable as $$
    with v as (
        select v.article_id,
               case when v.type = 'retour_service' then -v.quantite else v.quantite end as q
          from mouvement v
         where v.le > now() - make_interval(days => p_jours)
           and ((v.type in ('sortie', 'transfert') and v.magasin_source_id = any(p_magasins)
                 and not coalesce(v.magasin_destination_id = any(p_magasins), false))
                or (v.type = 'retour_service' and v.magasin_destination_id = any(p_magasins)))
    )
    select v.article_id, greatest(sum(v.q), 0),
           least(p_jours, greatest(7, (select ceil(extract(epoch from now() - min(e.le)) / 86400)::integer from mouvement e
                                        where e.article_id = v.article_id
                                          and (e.magasin_destination_id = any(p_magasins) or e.magasin_source_id = any(p_magasins)))))
      from v group by v.article_id
$$;

-- Disponibilité d'un article d'après l'ANSM : la fiche la plus grave en cours parmi ses produits actifs (rupture, puis
-- arrêt de commercialisation, puis tension), avec le nombre de produits touchés sur ceux que la BDPM connaît. Tous
-- touchés : l'article manque ; certains seulement : un autre de ses produits peut le remplacer.
create function disponibilite_article(p_article bigint)
returns table (statut smallint, libelle text, debut date, remise_dispo date, mise_a_jour date, lien text, touches integer, produits integer)
language sql stable as $$
    with p as (
        select r.id, d.statut, d.libelle, d.debut, d.remise_dispo, d.mise_a_jour, d.lien
          from reference r left join lateral disponibilite_bdpm(r.cis, r.cip13) d on true
         where r.article_id = p_article and r.actif and r.cis is not null
    )
    select x.statut, x.libelle, x.debut, x.remise_dispo, x.mise_a_jour, x.lien,
           (select count(*) from p where p.statut is not null)::integer, (select count(*) from p)::integer
      from p x
     where x.statut is not null
     order by case x.statut when 1 then 1 when 3 then 2 else 3 end, x.debut
     limit 1
$$;

-- Fin de l'achat groupé.
alter table commande drop column achat_id;
drop table achat;
drop function achat_immuable();
delete from compteur where entite = 'achat';

-- Commande : modifiable en préparation, figée une fois validée ; envoi noté après la validation.
create or replace function verifier_commande() returns trigger language plpgsql as $$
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
    elsif old.statut <> 'brouillon' and (new.fournisseur_id, new.etablissement_id, new.magasin_id)
                                        is distinct from (old.fournisseur_id, old.etablissement_id, old.magasin_id) then
        raise exception 'Commande déjà validée : le fournisseur, l''établissement et le magasin ne changent plus';
    elsif ((new.fournisseur_id, new.etablissement_id) is distinct from (old.fournisseur_id, old.etablissement_id)
           or (select type from magasin where id = new.magasin_id) <> (select type from magasin where id = old.magasin_id))
          and exists (select 1 from commande_ligne where commande_id = new.id) then
        raise exception 'La commande contient déjà des lignes pour ce fournisseur et cet établissement : faites une nouvelle commande';
    end if;
    if tg_op = 'INSERT' or (new.etablissement_id, new.magasin_id) is distinct from (old.etablissement_id, old.magasin_id) then
        select * into m from magasin where id = new.magasin_id;
        if m.type = 'service' or (m.magasin_source_id is not null and not m.reception_directe) then
            raise exception 'Ce magasin ne reçoit pas des fournisseurs : choisissez un magasin en tête de chaîne';
        end if;
        if not proprietaire_admis(new.magasin_id, new.etablissement_id) then
            raise exception 'Ce magasin ne garde pas de stock pour cet établissement';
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
