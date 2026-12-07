-- « À risque » est une notion de médicament (liste de la PUI, et par service) : refusée aux autres types de produits.
-- Un produit dangereux de l'économat (détergent, solvant…) relève d'une autre notion, à part.

-- Règles qu'un article doit respecter selon son type de produit : message d'erreur, ou vide.
create or replace function regles_nature(a article, n nature) returns text language sql immutable as $$
    select case
        when a.liste <> 'aucune' and not n.champs_medicament then
            'Le classement (listes I, II, stupéfiants) ne s''applique qu''aux types de produits avec les champs médicament'
        when a.a_risque and not n.champs_medicament then
            '« À risque » ne concerne que les médicaments (types de produits avec les champs médicament)'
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

-- Médicament à risque d'un service : seulement un article d'un type avec les champs médicament.
create function verifier_risque_medicament() returns trigger language plpgsql as $$
begin
    if not exists (select 1 from article a join nature n on n.code = a.nature where a.id = new.article_id and n.champs_medicament) then
        raise exception '« À risque » ne concerne que les médicaments (types de produits avec les champs médicament)';
    end if;
    return new;
end $$;
create trigger medicament before insert or update on risque_service for each row execute function verifier_risque_medicament();

-- Un type qui garde des médicaments à risque par service ne perd pas ses champs médicament.
create function verifier_risque_nature() returns trigger language plpgsql as $$
begin
    if not new.champs_medicament and exists (select 1 from risque_service r join article a on a.id = r.article_id where a.nature = new.code) then
        raise exception 'Des articles de ce type sont à risque dans des services : retirez-les d''abord';
    end if;
    return new;
end $$;
create trigger risque after update of champs_medicament on nature for each row execute function verifier_risque_nature();
