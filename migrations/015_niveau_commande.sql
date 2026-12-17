-- Un article se commande dans n'importe quel niveau de son produit (la boîte, le carton…), pas seulement celui du tarif.

-- Prix en vigueur d'un article chez un fournisseur : celui de l'établissement, sinon celui du groupe ; s'il en a
-- plusieurs, d'abord celui du niveau demandé (prix au carton), sinon le premier (tous sont par unité de stock).
drop function prix_en_vigueur(bigint, bigint, bigint);
create function prix_en_vigueur(p_article bigint, p_fournisseur bigint, p_etab bigint, p_conditionnement bigint default null) returns setof article_fournisseur language sql stable as $$
    select f.* from article_fournisseur f
     where f.article_id = p_article and f.fournisseur_id = p_fournisseur and f.actif
       and (f.etablissement_id is null or f.etablissement_id = p_etab)
       and current_date between coalesce(f.date_debut, '-infinity') and coalesce(f.date_fin, 'infinity')
     order by f.etablissement_id is null, coalesce(f.conditionnement_id = p_conditionnement, false) desc, f.rang, f.id
     limit 1
$$;

-- Tarifs à vérifier : le prix payé se compare au tarif du niveau reçu.
create or replace function tarifs_a_verifier(p_magasin bigint) returns table(tarif_id bigint, prix numeric, le timestamptz, reception_id bigint) language sql stable as $$
    select x.id, x.prix_unitaire, x.le, x.reception_id
      from (select distinct on (t.id) t.id, t.prix_unitaire_ht, t.verifie_le, k.quantite as contenance, v.prix_unitaire, v.le, v.reception_id
              from mouvement v
              join lateral prix_en_vigueur(v.article_id, v.fournisseur_id, v.proprietaire_destination_id, v.conditionnement_id) t on true
              left join conditionnement k on k.id = coalesce(t.conditionnement_id, v.conditionnement_id)
             where v.type = 'reception' and v.le > now() - interval '1 year'
               and (p_magasin is null or v.magasin_destination_id in (select magasins_commandes_ensemble(p_magasin)))
             order by t.id, v.id desc) x
     where x.le > coalesce(x.verifie_le, '-infinity')
       -- Au demi-centime près sur le conditionnement : un arrondi n'est pas un écart.
       and (x.prix_unitaire_ht is null or abs(x.prix_unitaire - x.prix_unitaire_ht) > greatest(0.00005, case when x.contenance > 1 then 0.005 / x.contenance else 0 end))
$$;

-- Lignes de commande : le tarif est celui du niveau commandé.
create or replace function verifier_commande_ligne() returns trigger language plpgsql as $$
declare
    c    commande%rowtype;
    a    article%rowtype;
    circ text;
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
        -- Contenu du conditionnement figé à la validation.
        new.contenance := old.contenance;
        new.quantite := old.quantite;
        return new;
    end if;
    if c.statut <> 'brouillon' then
        raise exception 'Commande déjà validée : faites une nouvelle commande';
    end if;
    select * into a from article where id = new.article_id;
    select circuit into circ from nature where code = a.nature;
    if not article_utilisable(a.id, c.etablissement_id) then
        raise exception 'L''établissement n''utilise pas l''article %', a.code;
    end if;
    if (select type from magasin where id = c.magasin_id) <> (case when circ = 'economat' then 'economat' else 'pui' end) then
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
