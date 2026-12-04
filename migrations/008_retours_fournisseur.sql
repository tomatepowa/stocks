-- Retour au fournisseur d'une réception ou d'une commande entière : chaque ligne renvoyée désigne la ligne reçue, pour
-- savoir ce qui a déjà été renvoyé. Lié en plus à la ligne de commande, le retour attend un remplacement.

alter table mouvement add column retour_de_id bigint references mouvement;
create index mouvement_retour_de on mouvement (retour_de_id) where retour_de_id is not null;

-- Déjà renvoyé sur une ligne reçue, en unités de stock.
create function reception_renvoye(p_mouvement bigint) returns numeric
    language sql stable as $$
    select coalesce(sum(quantite), 0) from mouvement where retour_de_id = p_mouvement
$$;

create function verifier_retour() returns trigger
    language plpgsql as $$
declare
    r mouvement%rowtype;
begin
    select * into r from mouvement where id = new.retour_de_id;
    if new.type <> 'retour_fournisseur' or r.type <> 'reception' then
        raise exception 'Seul un retour au fournisseur désigne la réception qu''il renvoie';
    end if;
    if (r.article_id, r.fournisseur_id, r.proprietaire_destination_id, r.lot, r.numero_serie)
       is distinct from (new.article_id, new.fournisseur_id, new.proprietaire_id, new.lot, new.numero_serie) then
        raise exception 'Ce qui est renvoyé ne correspond pas à ce qui a été reçu (article, fournisseur, propriétaire ou lot)';
    end if;
    if new.quantite > r.quantite - reception_renvoye(r.id) then
        raise exception 'Retour supérieur à ce qui a été reçu et pas encore renvoyé (reste : %)', r.quantite - reception_renvoye(r.id);
    end if;
    if new.commande_ligne_id is not null then
        if new.commande_ligne_id is distinct from r.commande_ligne_id then
            raise exception 'Cette réception ne sert pas cette ligne de commande';
        end if;
        if (select soldee from commande_ligne where id = new.commande_ligne_id) then
            raise exception 'La commande n''attend plus cet article : renvoyez-le sans remplacement, ou remettez-le en attente sur la commande';
        end if;
    end if;
    return new;
end $$;
-- Après « appliquer », qui complète le mouvement et le met à la file de l'article.
create trigger retour before insert on mouvement for each row
    when (new.retour_de_id is not null) execute function verifier_retour();
