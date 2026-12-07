-- Lots et valorisation (PUMP) : écrits seulement par les mouvements, comme le stock ; un GTIN actif par niveau de
-- conditionnement d'un produit.

-- Lots et PUMP ne s'écrivent que depuis les triggers des mouvements (réception, sortie, retour…) : une écriture
-- directe, qui n'est appelée par aucun autre trigger, est refusée. Vider la table l'est toujours.
create function ecrit_par_mouvement() returns trigger language plpgsql as $$
begin
    if tg_level = 'STATEMENT' or pg_trigger_depth() < 2 then
        raise exception '% : saisissez un mouvement', tg_argv[0];
    end if;
    return coalesce(new, old);
end $$;
create trigger lot_par_mouvement before insert or update or delete on lot
    for each row execute function ecrit_par_mouvement('Un lot ne se modifie que par des mouvements');
create trigger lot_par_mouvement_truncate before truncate on lot
    for each statement execute function ecrit_par_mouvement('Un lot ne se modifie que par des mouvements');
create trigger valorisation_par_mouvement before insert or update or delete on valorisation
    for each row execute function ecrit_par_mouvement('Le PUMP ne change que par des mouvements');
create trigger valorisation_par_mouvement_truncate before truncate on valorisation
    for each statement execute function ecrit_par_mouvement('Le PUMP ne change que par des mouvements');

-- Un seul GTIN actif par niveau d'un produit (l'unité comptant pour un niveau). La boîte de la BDPM n'est qu'une
-- proposition : un niveau qui a déjà son GTIN ne reçoit pas le CIP. Quand le premier produit précis reprend le produit
-- vierge, un GTIN du vierge tombé sur un niveau qui a déjà le sien est gardé, inactif.
create function un_gtin_par_niveau() returns trigger language plpgsql as $$
declare
    autre text;
begin
    if new.type <> 'gtin' or not new.actif then
        return new;
    end if;
    select valeur into autre from code_barre
     where reference_id = new.reference_id and coalesce(conditionnement_id, 0) = coalesce(new.conditionnement_id, 0)
       and type = 'gtin' and actif and id <> coalesce(new.id, 0)
     limit 1;
    if autre is null then
        return new;
    elsif tg_op = 'INSERT' and new.origine = 'bdpm' then
        return null;
    elsif coalesce(current_setting('stocks.absorption', true), '') = 'oui' then
        new.actif := false;
        return new;
    end if;
    raise exception 'Ce niveau a déjà un GTIN : % (un GTIN par niveau ; désactivez l''ancien s''il a changé)', autre;
end $$;
create trigger codes_niveau before insert or update on code_barre for each row execute function un_gtin_par_niveau();
