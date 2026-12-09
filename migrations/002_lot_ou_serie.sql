-- Traçabilité « lot ou série » (ex. : DMI) vérifiée à chaque ligne : au moins l'un des deux, à l'entrée et à la sortie.
-- L'article n'a plus à rendre l'un d'eux obligatoire : il suffit que l'un des deux puisse être saisi, de chaque côté.
-- Un produit livré tantôt en lot, tantôt en série se règle donc « facultatif » pour les deux.

create or replace function regles_nature(a article, n nature) returns text language sql immutable as $$
    select case
        when a.liste <> 'aucune' and not n.champs_medicament then
            'Le classement (listes I, II, stupéfiants) ne s''applique qu''aux types de produits avec les champs médicament'
        when a.a_risque and not n.champs_medicament then
            '« À risque » ne concerne que les médicaments (types de produits avec les champs médicament)'
        when a.produit_dangereux and n.circuit <> 'economat' then
            '« Produit dangereux » ne concerne que les types de produits de l''économat (pour un médicament : « à risque »)'
        when a.derive_sang and not n.champs_medicament then
            'Un médicament dérivé du sang doit être d''un type de produit avec les champs médicament'
        when a.derive_sang and (a.lot_entree <> 'obligatoire' or a.lot_sortie <> 'obligatoire') then
            'Médicament dérivé du sang : n° de lot obligatoire à l''entrée et à la sortie'
        when a.classe_dm is not null and not n.champs_dm then
            'La classe de DM ne s''applique qu''aux types de produits avec les champs dispositif médical'
        when n.tracabilite_minimale = 'lot_ou_serie'
             and not ((a.lot_entree <> 'sans_objet' or a.serie_entree <> 'sans_objet')
                      and (a.lot_sortie <> 'sans_objet' or a.serie_sortie <> 'sans_objet')) then
            format('Le type « %s » impose une traçabilité de bout en bout : n° de lot ou de série à saisir à l''entrée et à la sortie (l''un des deux au moins ne peut pas être « sans objet »)', n.libelle)
    end
$$;

-- À chaque ligne d'un article dont le type impose « lot ou série » : l'un des deux au moins.
-- Les réglages obligatoires de l'article (lot, série) restent vérifiés à part, par appliquer_mouvement.
create function verifier_lot_ou_serie() returns trigger language plpgsql as $$
declare
    nat nature%rowtype;
begin
    select n.* into nat from article a join nature n on n.code = a.nature where a.id = new.article_id;
    if nat.tracabilite_minimale = 'lot_ou_serie'
       and nullif(btrim(new.lot), '') is null and nullif(btrim(new.numero_serie), '') is null then
        if new.type in ('reception', 'inventaire_plus', 'retour_service') then
            raise exception 'Type « % » : n° de lot ou n° de série obligatoire à l''entrée (l''un des deux au moins)', nat.libelle;
        elsif new.type in ('sortie', 'destruction', 'retour_fournisseur') then
            raise exception 'Type « % » : n° de lot ou n° de série obligatoire à la sortie (l''un des deux au moins)', nat.libelle;
        end if;
    end if;
    return new;
end $$;

create trigger a_lot_ou_serie before insert on mouvement for each row execute function verifier_lot_ou_serie();
