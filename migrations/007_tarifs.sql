-- Tarifs des fournisseurs : un écart important avec l'ancien prix doit être confirmé (faute de frappe), et un prix payé
-- différent du tarif reste à vérifier jusqu'à ce qu'on change le tarif ou qu'on décide de le garder.

insert into parametre (cle, libelle, valeur, genre, aide, groupe, ordre)
values ('ecart_prix_alerte', 'Écart de prix à confirmer (%)', '20', 'entier',
        'Un tarif, un prix commandé ou un prix reçu qui s''écarte davantage du prix connu doit être confirmé. 0 : jamais.', 'Achats', 2);

alter table article_fournisseur add column verifie_le timestamptz;
alter table article_fournisseur alter column verifie_le set default now();

create function controler_tarif() returns trigger
    language plpgsql as $$
declare
    seuil numeric := coalesce(parametre_texte('ecart_prix_alerte'), '20')::numeric;
    ecart numeric;
begin
    if new.prix_unitaire_ht is not distinct from old.prix_unitaire_ht then
        return new;
    end if;
    new.verifie_le := now();
    if seuil > 0 and old.prix_unitaire_ht > 0 and new.prix_unitaire_ht is not null
       and coalesce(current_setting('stocks.prix_confirme', true), '') <> 'oui' then
        ecart := (new.prix_unitaire_ht - old.prix_unitaire_ht) / old.prix_unitaire_ht * 100;
        if abs(ecart) > seuil then
            raise exception 'Prix très différent de l''ancien (% €, soit % %%) : vérifiez-le, puis confirmez',
                replace(old.prix_unitaire_ht::text, '.', ','), to_char(ecart, 'FMSG999999990');
        end if;
    end if;
    return new;
end $$;
create trigger controle_tarif before update on article_fournisseur for each row execute function controler_tarif();

-- Tarifs dont le dernier prix payé diffère et n'a pas encore été vérifié. `p_magasin` : reçus dans ce lieu (vide : partout).
create function tarifs_a_verifier(p_magasin bigint) returns table (tarif_id bigint, prix numeric, le timestamptz, reception_id bigint)
    language sql stable as $$
    select x.id, x.prix_unitaire, x.le, x.reception_id
      from (select distinct on (t.id) t.id, t.prix_unitaire_ht, t.verifie_le, k.quantite as contenance, v.prix_unitaire, v.le, v.reception_id
              from mouvement v
              join lateral prix_en_vigueur(v.article_id, v.fournisseur_id, v.proprietaire_destination_id) t on true
              left join conditionnement k on k.id = coalesce(t.conditionnement_id, v.conditionnement_id)
             where v.type = 'reception' and v.le > now() - interval '1 year'
               and (p_magasin is null or v.magasin_destination_id in (select magasins_commandes_ensemble(p_magasin)))
             order by t.id, v.id desc) x
     where x.le > coalesce(x.verifie_le, '-infinity')
       -- Au demi-centime près sur le conditionnement : un arrondi n'est pas un écart.
       and (x.prix_unitaire_ht is null or abs(x.prix_unitaire - x.prix_unitaire_ht) > greatest(0.00005, case when x.contenance > 1 then 0.005 / x.contenance else 0 end))
$$;
