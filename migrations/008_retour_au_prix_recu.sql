-- Retour au fournisseur selon les règles comptables (PCG, coût moyen unitaire pondéré) : c'est une réduction d'achat.
-- Il sort au coût d'achat de la réception qu'il renvoie (ce que le fournisseur rembourse : l'avoir), pas au PUMP, et
-- le PUMP du propriétaire est recalculé sans elle :
--     (valeur du stock avant le retour − quantité renvoyée × prix reçu) / quantité restante.
-- Sans réception désignée, le coût d'entrée est inconnu : le retour sort au PUMP, qui ne change pas (comme une sortie).
-- Stock vidé, ou valeur restante nulle ou négative (le moins cher déjà consommé) : le PUMP est gardé.

-- Propriétaire dont un mouvement a recalculé le PUMP : celui qui acquiert (réception, cession), ou celui qui renvoie.
alter table mouvement add column proprietaire_pump bigint generated always as (coalesce(proprietaire_destination_id, proprietaire_id)) stored;
drop index mouvement_pump;
create index mouvement_pump on mouvement (article_id, proprietaire_pump, le) where pump_apres is not null;
comment on column mouvement.pump_apres is 'PUMP de proprietaire_pump après ce mouvement, quand il l''a recalculé (réception, cession, retour au fournisseur)';

-- Après « appliquer » (ordre alphabétique des triggers), qui vient de sortir le stock, sous le même verrou de l'article.
create function valoriser_retour() returns trigger language plpgsql as $$
declare
    prix   numeric;
    reste  numeric;
    ancien numeric;
    valeur numeric;
begin
    select valeur_unitaire into prix from mouvement where id = new.retour_de_id and type = 'reception';
    if prix is null then
        return new;  -- refusé ensuite par « retour » (verifier_retour)
    end if;
    new.valeur_unitaire := prix;
    select coalesce(sum(quantite), 0) into reste from stock
     where proprietaire_id = new.proprietaire_id and article_id = new.article_id;
    select pump into ancien from valorisation where etablissement_id = new.proprietaire_id and article_id = new.article_id;
    valeur := (reste + new.quantite) * coalesce(ancien, 0) - new.quantite * prix;
    if reste > 0 and valeur > 0 then
        update valorisation set pump = round(valeur / reste, 4), maj_le = now()
         where etablissement_id = new.proprietaire_id and article_id = new.article_id;
    end if;
    return new;
end $$;
create trigger appliquer_retour before insert on mouvement for each row
    when (new.type = 'retour_fournisseur' and new.retour_de_id is not null)
    execute function valoriser_retour();

-- Historique du PUMP : le retour au prix reçu le note aussi.
create or replace function noter_pump() returns trigger language plpgsql as $$
begin
    if new.type = 'reception'
       or (new.magasin_source_id is not null and new.magasin_destination_id is not null
           and new.proprietaire_id <> new.proprietaire_destination_id) then
        select pump into new.pump_apres from valorisation
         where etablissement_id = new.proprietaire_destination_id and article_id = new.article_id;
    elsif new.type = 'retour_fournisseur' and new.retour_de_id is not null then
        select pump into new.pump_apres from valorisation
         where etablissement_id = new.proprietaire_id and article_id = new.article_id;
    else
        new.pump_apres := null;
    end if;
    return new;
end $$;
