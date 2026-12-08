-- Un an de réceptions et de sorties d'essai pour les articles qui ont des seuils, afin de voir évoluer le stock.
-- Prix des réceptions qui varient au fil de l'année (±12 %), pour voir évoluer le PUMP.
-- BASE DE DEV SEULEMENT : les mouvements passent par les règles normales, puis leurs bons sont antidatés.
-- À lancer une fois, après groupe_test.py :
--   docker cp outils/historique_test.sql stocks-db-1:/tmp/h.sql
--   docker exec stocks-db-1 psql -U stocks -f /tmp/h.sql
begin;
select setseed(0.42);
do $$
declare
    x record; jour date; moment timestamptz; q numeric; s numeric; frn bigint; uf bigint; refus int := 0; n int := 0; appro date;
begin
    for x in select t.*, m.etablissement_id as etab, coalesce(t.stock_maxi, 60) as maxi, coalesce(t.point_commande, 10) as point
               from article_magasin t join magasin m on m.id = t.magasin_id join article a on a.id = t.article_id
              where t.actif and a.nature <> 'dmi' and coalesce(a.liste, '') not in ('stupefiant', 'assimile_stupefiant')
              order by t.id loop
        begin
            select fournisseur_id into frn from article_fournisseur where article_id = x.article_id and actif order by rang limit 1;
            select id into uf from uf where etablissement_id = x.etab and actif order by random() limit 1;
            continue when frn is null or uf is null;
            s := 0; appro := current_date - 365;
            for jour in select current_date - g from generate_series(365, 1, -1) g loop
                moment := jour + time '09:00' + random() * interval '8 hours';
                if s <= x.point and appro is null then appro := jour + (2 + random() * 8)::int; end if;
                if appro = jour then
                    q := ceil(x.maxi - s);
                    insert into mouvement (type, le, article_id, quantite, magasin_destination_id, emplacement_destination_id, fournisseur_id, prix_unitaire, lot, peremption)
                    select 'reception', moment, x.article_id, q, x.magasin_id, x.emplacement_principal_id, frn, round(coalesce(min(prix_unitaire_ht), 1) * (1 + 0.12 * sin(extract(doy from jour) / 45) + 0.04 * random())::numeric, 4), 'ESSAI' || x.id, current_date + 400
                      from article_fournisseur where article_id = x.article_id and fournisseur_id = frn;
                    s := s + q; appro := null;
                elsif s > 0 and random() < 0.25 then
                    q := least(s, ceil(random() * x.maxi / 8 * (1 + 0.6 * sin(extract(doy from jour) / 58))));
                    insert into mouvement (type, le, article_id, quantite, magasin_source_id, emplacement_source_id, uf_id, lot, peremption)
                    values ('sortie', moment, x.article_id, q, x.magasin_id, x.emplacement_principal_id, uf, 'ESSAI' || x.id, current_date + 400);
                    s := s - q;
                end if;
            end loop;
            n := n + 1;
        exception when raise_exception or check_violation or not_null_violation then
            refus := refus + 1;
            raise notice 'article % : %', x.article_id, sqlerrm;
        end;
    end loop;
    raise notice '% articles avec historique, % refusés', n, refus;
end $$;
-- Bons et réceptions : à la date de leur mouvement.
set local session_replication_role = replica;
update bon b set le = m.le from mouvement m where m.bon_id = b.id and m.lot like 'ESSAI%';
update reception r set le = m.le from mouvement m where m.reception_id = r.id and m.lot like 'ESSAI%';
commit;
analyze mouvement;
