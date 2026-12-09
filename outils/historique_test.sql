-- Un an d'achats et de consommations d'essai, jour après jour, pour chaque article suivi dans un magasin qui reçoit des
-- fournisseurs (article_magasin), hors DMI :
--   - consommation : sorties vers les UF de l'établissement presque chaque jour, plus fortes en hiver, prises au premier
--     périmé ; stupéfiants nominatifs (séjour, prescripteur) ;
--   - achats : sous le point de commande (seuils de l'article, sinon deux semaines de consommation), une commande par
--     fournisseur et par magasin, complétée des articles qui s'en approchent, validée et envoyée, reçue après le délai du fournisseur ; une livraison sur dix arrive
--     en deux fois ; prix reçus qui varient au fil de l'année (le PUMP bouge) ; un lot par livraison.
-- Les commandes passées dans les derniers jours restent attendues. Tout passe par les règles normales de la base, puis
-- commandes, réceptions et bons sont antidatés. BASE DE DEV SEULEMENT.
-- Lancé par groupe_test.py ; à la main, après groupe_test.py --sans-historique :
--   docker exec -i stocks-db-1 psql -U stocks -d stocks -v ON_ERROR_STOP=1 < outils/historique_test.sql
-- Validé jour par jour : chaque code (CDE, REC, SOR, MVT…) fait avancer un compteur, et des milliers de mises à jour
-- d'une même ligne dans une seule transaction ralentiraient chaque nouvelle attribution.
select setseed(0.42);

-- Articles suivis : fournisseur principal, conditionnement d'achat, consommation moyenne par jour, point de commande et
-- quantité visée.
create temp table h as
select t.id, t.magasin_id as mag, t.article_id as art, t.emplacement_principal_id as emp, m.etablissement_id as etab,
       m.type as type_mag, a.liste in ('stupefiant', 'assimile_stupefiant') as stup,
       p.fournisseur_id as frn, p.conditionnement_id as cond, coalesce(k.quantite, 1)::numeric as cont,
       coalesce(p.prix_unitaire_ht, 1)::numeric as prix, coalesce(f.delai_livraison, 3) as delai,
       t.point_commande::numeric as point, t.stock_maxi::numeric as maxi,
       0::numeric as conso, 0::numeric as stock, null::bigint as cmd, null::bigint as ligne, 0::numeric as attendu,
       null::date as livraison, null::text as refus
  from article_magasin t
  join magasin m on m.id = t.magasin_id
  join article a on a.id = t.article_id
  cross join lateral (select * from article_fournisseur x
                       where x.article_id = t.article_id and x.actif and coalesce(x.etablissement_id, m.etablissement_id) = m.etablissement_id
                       order by x.rang, x.etablissement_id nulls last limit 1) p
  join fournisseur f on f.id = p.fournisseur_id
  left join conditionnement k on k.id = p.conditionnement_id
 where t.actif and a.actif and a.nature <> 'dmi'
   and m.type <> 'service' and (m.magasin_source_id is null or m.reception_directe);

-- Consommation par jour : de quoi vider le maxi en un mois environ ; sans seuils, au hasard selon le magasin.
update h set conso = case when maxi > 0 then maxi / (22 + random() * 20)
                          when type_mag = 'economat' then 0.3 + random() * 3
                          else 0.5 + random() * 12 end;
-- Stupéfiants : rangés au coffre du magasin (le premier, s'il en a plusieurs).
update h set emp = (select e.id from emplacement e join type_emplacement t on t.code = e.type
                     where e.magasin_id = h.mag and t.securise_stupefiants order by e.id limit 1)
 where stup and emp is null;
update h set point = coalesce(point, ceil(conso * (delai + 10))),
             maxi = coalesce(maxi, ceil(conso * (delai + 35)));

create temp table h_cmd (id bigint primary key, jour date, livraison date);
create temp table h_bon (mag bigint, uf bigint, bon bigint, primary key (mag, uf));
create temp table h_uf as
select u.id, u.etablissement_id as etab, s.type = 'soins' as soins
  from uf u join service s on s.id = u.service_id where u.actif;

do $$
declare
    jour date; moment timestamptz; r record; l record; g record;
    c bigint; rec bigint; prev bigint; q numeric; reste numeric; n numeric; v_uf bigint; b bigint; arrivee date;
    saison numeric; nb_sorties int := 0; nb_rec int := 0; nb_cmd int := 0;
begin
    for jour in select current_date - d from generate_series(365, 1, -1) d loop
        saison := 1 + 0.25 * cos(2 * pi() * (extract(doy from jour) - 15) / 365);

        -- 1. Livraisons du jour : une réception par commande ; parfois en deux fois.
        prev := null;
        for r in select * from h where livraison = jour and refus is null order by cmd, art loop
            if r.cmd is distinct from prev then rec := null; prev := r.cmd; end if;
            moment := jour + time '08:30' + random() * interval '3 hours';
            n := ceil(r.attendu / r.cont);
            if random() < 0.1 and n >= 2 and r.livraison < (select livraison from h_cmd where id = r.cmd) + 5 then
                n := ceil(n * (0.4 + random() * 0.3));  -- livraison partielle, le reste suit
            end if;
            begin
                insert into mouvement (type, le, article_id, magasin_destination_id, emplacement_destination_id, fournisseur_id,
                                       commande_ligne_id, reception_id, conditionnement_id, nombre, quantite, prix_achat, prix_unitaire,
                                       lot, peremption, document)
                values ('reception', moment, r.art, r.mag, r.emp, r.frn, r.ligne, rec, r.cond,
                        case when r.cond is not null then n end, case when r.cond is null then n end,
                        case when r.cond is not null then round(r.prix * (1 + 0.08 * sin(extract(doy from jour) / 40) + 0.03 * random())::numeric, 4) end,
                        case when r.cond is null then round(r.prix * (1 + 0.08 * sin(extract(doy from jour) / 40) + 0.03 * random())::numeric, 4) end,
                        upper(substr(md5(r.id || '-' || jour), 1, 2)) || to_char(jour, 'YYDDD') || lpad(r.id::text, 4, '0'),
                        jour + (540 + random() * 360)::int,
                        'BL ' || to_char(jour, 'YYMMDD') || '-' || r.cmd)
                returning reception_id, quantite into rec, q;
                nb_rec := nb_rec + 1;
                update h set stock = stock + q, attendu = greatest(attendu - q, 0),
                             livraison = case when attendu - q > 0 then jour + 3 + (random() * 4)::int end,
                             ligne = case when attendu - q > 0 then ligne end,
                             cmd = case when attendu - q > 0 then cmd end
                 where id = r.id;
            exception when others then
                update h set refus = 'réception : ' || sqlerrm where id = r.id;
            end;
        end loop;

        -- 2. Commandes du jour : une commande par magasin et fournisseur dès qu'un article passe sous son point de commande ;
        --    elle prend aussi les articles du même fournisseur qui s'en approchent (moins d'une fois et demie le point).
        for g in select distinct etab, mag, frn, max(delai) as delai from h
                  where ligne is null and refus is null and stock <= point group by etab, mag, frn loop
            insert into commande (fournisseur_id, etablissement_id, magasin_id) values (g.frn, g.etab, g.mag) returning id into c;
            arrivee := jour + g.delai + (random() * 2)::int;
            for r in select * from h where mag = g.mag and frn = g.frn and ligne is null and refus is null and stock <= point * 1.5 loop
                begin
                    insert into commande_ligne (commande_id, article_id, conditionnement_id, nombre)
                    values (c, r.art, r.cond, greatest(1, ceil((r.maxi - r.stock) / r.cont)))
                    returning id, quantite into l;
                    update h set cmd = c, ligne = l.id, attendu = l.quantite, livraison = arrivee where id = r.id;
                exception when others then
                    update h set refus = 'commande : ' || sqlerrm where id = r.id;
                end;
            end loop;
            if exists (select 1 from commande_ligne where commande_id = c) then
                update commande set statut = 'validee' where id = c;
                update commande set envoyee_le = now() where id = c and envoyee_le is null;
                insert into h_cmd values (c, jour, arrivee);
                nb_cmd := nb_cmd + 1;
            else
                delete from commande where id = c;
            end if;
        end loop;

        -- 3. Consommation : sorties vers une UF de l'établissement, au premier périmé.
        delete from h_bon;
        for r in select * from h where stock > 0 and refus is null order by id loop
            continue when random() > case when r.type_mag = 'economat' then 0.35 else 0.6 end;
            q := least(r.stock, greatest(1, round(r.conso / case when r.type_mag = 'economat' then 0.35 else 0.6 end
                                                  * saison * (0.3 + random() * 1.4))));
            select id into v_uf from h_uf where etab = r.etab and (soins or r.type_mag = 'economat') order by random() limit 1;
            continue when v_uf is null;
            moment := jour + time '10:00' + random() * interval '8 hours';
            reste := q;
            begin
                for l in select lot, peremption, emplacement_id, quantite from stock
                          where magasin_id = r.mag and article_id = r.art and proprietaire_id = r.etab and quantite > 0
                          order by peremption nulls last, id loop
                    exit when reste <= 0;
                    b := case when r.stup then null else (select bon from h_bon where mag = r.mag and h_bon.uf = v_uf) end;
                    insert into mouvement (type, le, article_id, quantite, magasin_source_id, emplacement_source_id, uf_id, bon_id,
                                           lot, peremption, sejour, prescripteur)
                    values ('sortie', moment, r.art, least(reste, l.quantite), r.mag, l.emplacement_id, v_uf, b, l.lot, l.peremption,
                            case when r.stup then lpad((floor(random() * 900000) + 100000)::text, 8, '26') end,
                            case when r.stup then 'Dr Essai ' || chr(65 + (random() * 5)::int) end)
                    returning bon_id into b;
                    if not r.stup then
                        insert into h_bon values (r.mag, v_uf, b) on conflict do nothing;
                    end if;
                    reste := reste - least(reste, l.quantite);
                    nb_sorties := nb_sorties + 1;
                end loop;
                update h set stock = stock - (q - reste) where id = r.id;
            exception when others then
                update h set refus = 'sortie : ' || sqlerrm where id = r.id;
            end;
        end loop;
        commit;
    end loop;
    raise notice 'Historique : % articles suivis, % commandes, % lignes reçues, % lignes de sortie',
        (select count(*) from h where refus is null), nb_cmd, nb_rec, nb_sorties;
    for r in select h.refus, a.code from h join article a on a.id = h.art where h.refus is not null loop
        raise notice '  écarté : % (%)', r.code, r.refus;
    end loop;
end $$;

-- Commandes, réceptions et bons : à la date où ils ont eu lieu (le journal, immuable, garde la date du chargement).
begin;
set local session_replication_role = replica;
update commande c set cree_le = x.jour + time '07:30' + random() * interval '1 hour',
                      livraison_prevue = x.livraison
  from h_cmd x where x.id = c.id;
update commande set validee_le = cree_le + interval '20 minutes', envoyee_le = cree_le + interval '25 minutes'
 where id in (select id from h_cmd);
update bon b set le = m.le from mouvement m where m.bon_id = b.id and m.le::date < current_date and b.le::date = current_date;
update reception r set le = m.le from mouvement m where m.reception_id = r.id and m.le::date < current_date and r.le::date = current_date;
commit;
analyze mouvement;
