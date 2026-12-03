-- Un conditionnement déjà commandé ne change plus (la commande dirait autre chose que ce qui a été commandé), pas
-- plus que l'unité de stock de l'article. On en crée un autre, et on désactive l'ancien.

create index commande_ligne_conditionnement on commande_ligne (conditionnement_id);

-- Première commande où figure ce conditionnement, ou un autre qui le contient (la boîte d'un carton commandé).
create function conditionnement_commande(p_cond bigint) returns text
    language sql stable as $$
    with recursive k as (
        select p_cond as id
        union
        select c.id from conditionnement c join k on c.contenu_id = k.id
    )
    select c.code from commande_ligne l join commande c on c.id = l.commande_id
     where l.conditionnement_id in (select id from k) order by c.id limit 1
$$;

create function figer_conditionnement() returns trigger
    language plpgsql as $$
declare
    cde text;
begin
    cde := conditionnement_commande(old.id);
    if cde is not null then
        raise exception 'Ce conditionnement figure sur la commande % : il ne change plus. Créez-en un nouveau, puis décochez « Actif » sur celui-ci', cde;
    end if;
    return new;
end $$;
create trigger b_figer before update on conditionnement for each row
    when ((old.forme_id, old.nombre, old.contenu_id, old.complement, old.fournisseur_id)
          is distinct from (new.forme_id, new.nombre, new.contenu_id, new.complement, new.fournisseur_id))
    execute function figer_conditionnement();

create or replace function verrou_article() returns trigger
    language plpgsql as $$
begin
    if (new.nature, new.referentiel_id, new.unite_stock) is distinct from (old.nature, old.referentiel_id, old.unite_stock)
       and (exists (select 1 from mouvement where article_id = old.id)
            or exists (select 1 from commande_ligne where article_id = old.id)) then
        raise exception 'Cet article a des mouvements ou des commandes : sa nature, son référentiel et son unité de stock ne changent plus (créez un nouvel article)';
    end if;
    return new;
end $$;
