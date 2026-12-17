-- Hors réception, c'est le lot qui dit le produit (celui qui l'a fait entrer), avant le code lu et le conditionnement : sortir un
-- lot d'un fabricant avec la boîte d'un autre était accepté, et le mouvement portait le mauvais produit. C'est maintenant refusé.
-- Lot inconnu, ou le même numéro chez deux produits : déduit comme avant.
create or replace function designer_reference() returns trigger language plpgsql as $$
declare
    n integer;
    r bigint;
begin
    if new.type <> 'reception' and new.retour_de_id is null and nullif(btrim(new.lot), '') is not null then
        select min(reference_id), count(distinct reference_id) into r, n from lot
         where article_id = new.article_id and lot = btrim(new.lot) and reference_id is not null
           and (nullif(btrim(new.gtin), '') is null or coalesce(gtin, '') = btrim(new.gtin));
        if n = 1 then
            if new.reference_id <> r or exists (select 1 from conditionnement where id = new.conditionnement_id and reference_id <> r) then
                raise exception 'Le lot % est du produit % : choisissez ce produit et un de ses conditionnements, ou saisissez la quantité en unités',
                    btrim(new.lot), (select code || coalesce(' (' || laboratoire || ')', '') from reference where id = r);
            end if;
            new.reference_id := r;
        end if;
    end if;
    if new.reference_id is null and nullif(btrim(new.gtin), '') is not null then
        select min(reference_id), count(distinct reference_id) into r, n from article_code
         where article_id = new.article_id and reference_id is not null and cle = cle_code('gtin', btrim(new.gtin));
        if n = 1 then new.reference_id := r; end if;
    end if;
    if new.reference_id is null then
        new.reference_id := coalesce(
            (select reference_id from conditionnement where id = new.conditionnement_id),
            (select reference_id from mouvement where id = new.retour_de_id));
    end if;
    if new.reference_id is null and nullif(btrim(new.lot), '') is not null then
        select min(reference_id), count(distinct reference_id) into r, n from lot
         where article_id = new.article_id and lot = btrim(new.lot) and reference_id is not null
           and (nullif(btrim(new.gtin), '') is null or coalesce(gtin, '') = btrim(new.gtin));
        if n = 1 then new.reference_id := r; end if;
    end if;
    if new.reference_id is null and new.type = 'reception' then
        new.reference_id := coalesce(
            (select reference_id from commande_ligne where id = new.commande_ligne_id),
            (select reference_id from prix_en_vigueur(new.article_id, new.fournisseur_id,
                coalesce(new.proprietaire_destination_id, (select etablissement_id from magasin where id = new.magasin_destination_id)))));
    end if;
    if new.reference_id is null then
        select min(id), count(*) into r, n from reference where article_id = new.article_id and actif;
        if n = 1 then new.reference_id := r; end if;
    end if;
    perform exiger_reference(new.reference_id, new.article_id);
    if new.conditionnement_id is not null then
        if not exists (select 1 from conditionnement where id = new.conditionnement_id and article_id = new.article_id) then
            raise exception 'Ce conditionnement est celui d''un autre article';
        end if;
        if new.reference_id is not null
           and exists (select 1 from conditionnement where id = new.conditionnement_id and reference_id <> new.reference_id) then
            raise exception 'Ce conditionnement est celui d''un autre produit de l''article';
        end if;
    elsif new.nombre is not null and new.type in ('sortie', 'retour_service') and new.reference_id is not null then
        new.conditionnement_id := (select k.id from conditionnement k join article a on a.id = new.article_id
                                    where k.reference_id = new.reference_id and k.niveau = a.niveau_delivrance and k.actif);
    end if;
    return new;
end $$;
