-- Stupéfiants commandés avec le reste par défaut : ils figurent à part sur le bon de commande (section propre, quantités
-- en toutes lettres), ce qui évite de multiplier les commandes sous le franco ou le minimum du fournisseur. Commander les
-- stupéfiants sur une commande distincte reste possible par le réglage.
update parametre
   set valeur = 'non',
       aide = 'Oui : une commande contient soit des stupéfiants, soit d''autres produits, jamais les deux. Non : ils se commandent avec le reste et figurent à part sur le bon de commande.'
 where cle = 'commande_stupefiants_a_part';

-- Commande : une commande en préparation, hors de tout achat groupé, peut rejoindre celui des commandes passées en même
-- temps qu'on la complète (franco, minimum du fournisseur). Ailleurs, l'achat groupé reste celui de la création.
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
    elsif new.achat_id is distinct from old.achat_id
          and not (old.achat_id is null and old.statut = 'brouillon' and new.statut = 'brouillon') then
        raise exception 'Une commande reste dans l''achat groupé où elle a été créée';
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
