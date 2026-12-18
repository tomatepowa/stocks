-- Profils livrés, droits sensibles et périmètre des droits.
-- Un profil donné sur un périmètre (une entité juridique, un établissement, une PUI, un magasin) n'ouvre que ses lignes : le serveur travaille
-- alors sous le rôle `stocks_limite`, à qui les politiques ci-dessous ne montrent que ce qui est dans ses listes (`stocks.mes_…`). Une requête
-- nouvelle est donc filtrée sans rien écrire. Donné « partout », rien n'est filtré.

-- ============================================================================
-- Périmètre d'un profil
-- ============================================================================

alter table compte_profil drop constraint compte_profil_partout;
alter table compte_profil add constraint compte_profil_perimetre check (
    perimetre in ('partout', 'entite_juridique', 'etablissement', 'pui', 'magasin') and (perimetre = 'partout') = (perimetre_id is null));

create function verifier_perimetre() returns trigger language plpgsql as $$
begin
    if not (case new.perimetre
        when 'entite_juridique' then exists (select 1 from entite_juridique where id = new.perimetre_id)
        when 'etablissement' then exists (select 1 from etablissement where id = new.perimetre_id)
        when 'pui' then exists (select 1 from pui where id = new.perimetre_id)
        when 'magasin' then exists (select 1 from magasin where id = new.perimetre_id)
        else true end) then
        raise exception 'Périmètre : le lieu choisi n''existe pas';
    end if;
    return new;
end $$;
create trigger perimetre before insert or update on compte_profil for each row execute function verifier_perimetre();

create function libelle_perimetre(p_genre text, p_id bigint) returns text language sql stable as $$
    select case p_genre
        when 'partout' then 'partout'
        when 'entite_juridique' then (select raison_sociale from entite_juridique where id = p_id)
        when 'etablissement' then (select code || ' – ' || coalesce(nom_usuel, raison_sociale) from etablissement where id = p_id)
        when 'pui' then (select code || ' – ' || libelle from pui where id = p_id)
        when 'magasin' then (select m.code || ' – ' || m.libelle from magasin m where m.id = p_id) end
$$;

-- Ce qu'ouvre un périmètre ; null : tout.
-- `magasins` : leur stock, leurs mouvements, leurs commandes ; `etablissements` : leurs séjours, leurs prix, leur livret ;
-- `entiers` : établissements compris en entier (leur structure, et ce qu'un autre délivre à leurs UF) ; `puis` : PUI comprises en entier ;
-- `proprietaires` : ceux dont on lit le PUMP, donc aussi le siège de la PUI dont dépend un magasin.
create function portee(p_genre text, p_id bigint) returns json language sql stable as $$
    with e as (
        select id from etablissement where (p_genre = 'etablissement' and id = p_id) or (p_genre = 'entite_juridique' and entite_juridique_id = p_id)
    ), m as (
        select id, etablissement_id, pui_id from magasin
         where (p_genre = 'magasin' and id = p_id) or (p_genre = 'pui' and pui_id = p_id) or etablissement_id in (select id from e)
            or id in (select s.magasin_id from magasin_partage s where s.etablissement_id in (select id from e))
    ), p as (
        select id from pui where (p_genre = 'pui' and id = p_id)
            or (exists (select 1 from etablissement x where x.pui_id = pui.id and x.id in (select id from e))
                and not exists (select 1 from etablissement x where x.pui_id = pui.id and x.id not in (select id from e)))
    ), t as (
        select id from e
        union select etablissement_id from m where p_genre = 'magasin'
        union select id from etablissement where p_genre = 'pui' and pui_id = p_id
        union select etablissement_siege_id from pui where p_genre = 'pui' and id = p_id and etablissement_siege_id is not null
    )
    select case when p_genre <> 'partout' then json_build_object(
        'magasins', array(select id from m), 'etablissements', array(select id from t), 'entiers', array(select id from e), 'puis', array(select id from p),
        'proprietaires', array(select id from t union select x.etablissement_siege_id from pui x join m on m.pui_id = x.id
                                where x.etablissement_siege_id is not null)) end
$$;

-- Liste en vigueur pour la demande en cours (`magasins`, `etablissements`…) ; null : pas de limite.
create function mes(p_liste text) returns bigint[] language sql stable parallel safe as $$
    select nullif(current_setting('stocks.mes_' || p_liste, true), '')::bigint[]
$$;

-- Pour un calcul qui suit un mouvement jusqu'à son autre magasin, hors du périmètre.
create function dans_perimetre(p_magasin bigint) returns boolean language sql stable parallel safe as $$
    select mes('magasins') is null or p_magasin = any(mes('magasins'))
$$;

-- ============================================================================
-- Rôle limité et politiques
-- ============================================================================

-- Un rôle vaut pour tout le serveur PostgreSQL : une autre base a pu le créer. À créer aussi avant de restaurer une sauvegarde ailleurs.
do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'stocks_limite') then
        create role stocks_limite nologin;
    end if;
    if not pg_has_role(session_user, 'stocks_limite', 'member') then
        execute format('grant stocks_limite to %I', session_user);
    end if;
end $$;
grant usage on schema public to stocks_limite;
grant select, insert, update, delete on all tables in schema public to stocks_limite;
grant usage on all sequences in schema public to stocks_limite;
alter default privileges in schema public grant select, insert, update, delete on tables to stocks_limite;
alter default privileges in schema public grant usage on sequences to stocks_limite;
revoke all on compte_secret, session, essai_connexion, programme_jeton, connexion_jeton, _migration from stocks_limite;
revoke insert, update, delete on compte, compte_profil, profil, profil_droit, programme, parametre, journal from stocks_limite;

-- Les règles voient toute la base, quel que soit le périmètre de la personne (un transfert entre chez le voisin, un PUMP se calcule sur
-- tout le stock) : toute fonction de trigger est `security definer` (cas PER04).
do $$ declare f record; begin
    for f in select oid::regprocedure as nom from pg_proc where pronamespace = 'public'::regnamespace and prorettype = 'trigger'::regtype loop
        execute format('alter function %s security definer', f.nom);
    end loop;
end $$;

-- Une vue montre les lignes de qui la lit, pas celles de son propriétaire (même cas).
alter view article_code set (security_invoker = true);
alter view delivrance_en_sus set (security_invoker = true);
alter view suivi_depot set (security_invoker = true);

-- Deux exceptions, sans patient ni stock : ce qu'un lot a coûté et d'où il vient, et l'historique d'un PUMP, où que la réception ait eu lieu.
create view entree_recue as
    select id, le, reception_id, article_id, reference_id, lot, numero_serie, gtin, iud, prix_unitaire, fournisseur_id, proprietaire_destination_id
      from mouvement where type = 'reception';
create view pump_historique as
    select id, le, article_id, proprietaire_pump, pump_apres from mouvement
     where pump_apres is not null and ((select mes('proprietaires')) is null or proprietaire_pump = any((select mes('proprietaires'))::bigint[]));

-- Politiques : `voir` (lire) et `agir` (écrire). Table par table, la condition sur la ligne `t`.
do $$
declare
    r record;
    mag constant text := '%s = any((select mes(''magasins''))::bigint[])';
    etab constant text := '%s = any((select mes(''etablissements''))::bigint[])';
    entier constant text := '%s = any((select mes(''entiers''))::bigint[])';
    uf_mienne constant text := 'uf_id in (select u.id from uf u where u.etablissement_id = any((select mes(''entiers''))::bigint[]))';
begin
    for r in select * from (values
        -- Stock et documents : ceux de mes magasins, et ce qui a été délivré à mes UF par un autre.
        ('stock', format(mag, 'magasin_id'), format(mag, 'magasin_id')),
        ('mouvement', format(mag, 'magasin_source_id') || ' or ' || format(mag, 'magasin_destination_id') || ' or ' || uf_mienne, null),
        ('reception', format(mag, 'magasin_id') || ' or exists (select 1 from stock s where s.pret_id = reception.id)', format(mag, 'magasin_id')),
        ('bon', format(mag, 'magasin_id') || ' or ' || format(mag, 'magasin_destination_id') || ' or ' || uf_mienne, format(mag, 'magasin_id')),
        ('commande', format(mag, 'magasin_id'), format(mag, 'magasin_id')),
        ('commande_ligne', 'exists (select 1 from commande c where c.id = commande_id)', 'exists (select 1 from commande c where c.id = commande_id)'),
        ('convention_depot', format(mag, 'magasin_id'), format(mag, 'magasin_id')),
        ('convention_depot_ligne', 'exists (select 1 from convention_depot c where c.id = convention_id)',
            'exists (select 1 from convention_depot c where c.id = convention_id)'),
        ('valorisation', format('%s = any((select mes(''proprietaires''))::bigint[])', 'etablissement_id'), 'false'),
        -- Patients et facturation.
        ('sejour', format(etab, 'etablissement_id'), 'false'),
        ('sejour_mouvement', 'exists (select 1 from sejour s where s.id = sejour_id)', 'false'),
        -- Un patient se voit dès qu'un de ses séjours est à moi, avec ceux-là seulement ; une ancienne identité, si la gardée se voit.
        ('patient', 'exists (select 1 from sejour s where s.patient_id in (patient.id, patient.fusionne_dans_id))', 'false'),
        ('facture_sejour', format(etab, 'etablissement_id'), format(etab, 'etablissement_id')),
        ('facturation_envoi', 'exists (select 1 from mouvement m where m.id = mouvement_id)', 'exists (select 1 from mouvement m where m.id = mouvement_id)'),
        -- Prix : ceux du groupe se lisent, mais ne se changent que partout.
        ('article_fournisseur', 'etablissement_id is null or ' || format(etab, 'etablissement_id'), format(etab, 'etablissement_id')),
        -- Livret, seuils, dotations et structure : tout se lit, chacun ne change que les siens.
        ('article_site', 'true', format(etab, 'etablissement_id')),
        ('article_magasin', 'true', format(mag, 'magasin_id')),
        ('dotation', 'true', 'uf_id in (select u.id from uf u where u.etablissement_id = any((select mes(''etablissements''))::bigint[]))'),
        ('risque_service', 'true', 'service_id in (select s.id from service s where s.etablissement_id = any((select mes(''etablissements''))::bigint[]))'),
        ('entite_juridique', 'true', 'false'),
        ('compte_entite', 'true', 'false'),
        ('pui', 'true', 'id = any((select mes(''puis''))::bigint[])'),
        ('etablissement', 'true', format(entier, 'id')),
        ('etablissement_referentiel', 'true', format(entier, 'etablissement_id')),
        ('pole', 'true', format(entier, 'etablissement_id')),
        ('service', 'true', format(entier, 'etablissement_id')),
        ('uf', 'true', format(entier, 'etablissement_id')),
        ('magasin', 'true', format(mag, 'id') || ' or ' || format(entier, 'etablissement_id') || ' or pui_id = any((select mes(''puis''))::bigint[])'),
        ('magasin_partage', 'true', format(mag, 'magasin_id')),
        ('emplacement', 'true', format(mag, 'magasin_id'))
    ) x(nom, voir, agir) loop
        execute format('alter table %I enable row level security', r.nom);
        execute format('create policy voir on %I for select to stocks_limite using (%s)', r.nom, r.voir);
        if r.agir <> 'false' then
            execute format('create policy agir on %I for all to stocks_limite using (%s)', r.nom, r.agir);
        end if;
    end loop;
end $$;
-- Un mouvement se fait depuis chez soi (ou y entre, s'il vient du dehors) ; son indication se complète par qui le voit (facturation).
create policy agir on mouvement for insert to stocks_limite
    with check (coalesce(magasin_source_id, magasin_destination_id) = any((select mes('magasins'))::bigint[]));
create policy completer on mouvement for update to stocks_limite using (
    magasin_source_id = any((select mes('magasins'))::bigint[]) or magasin_destination_id = any((select mes('magasins'))::bigint[])
    or uf_id in (select u.id from uf u where u.etablissement_id = any((select mes('entiers'))::bigint[])));

-- ============================================================================
-- Droits sensibles, vérifiés sur le mouvement lui-même : quel que soit l'écran ou la route
-- ============================================================================

-- `stocks.interdits` : droits sensibles qui manquent à la personne (vide pour le serveur lui-même).
create function exiger_droit(p_droit text, p_libelle text) returns void language plpgsql as $$
begin
    if p_droit = any(string_to_array(coalesce(current_setting('stocks.interdits', true), ''), ',')) then
        raise exception 'Vous n''avez pas le droit de : %', p_libelle using errcode = 'insufficient_privilege';
    end if;
end $$;

create function droits_stupefiant() returns trigger language plpgsql security definer as $$
begin
    if est_stupefiant(new.article_id) then
        perform exiger_droit('StupefiantsManier', 'recevoir, délivrer ou déplacer des stupéfiants');
        if new.type = 'destruction' then
            perform exiger_droit('StupefiantsDetruire', 'détruire des stupéfiants');
        end if;
        if new.hors_regle then
            perform exiger_droit('PasserOutre', 'passer outre une règle des stupéfiants');
        end if;
    end if;
    return new;
end $$;
-- Après `appliquer_mouvement`, qui dit si le mouvement est hors règle.
create trigger droits_stupefiant before insert on mouvement for each row execute function droits_stupefiant();

-- ============================================================================
-- Profils livrés : des modèles, que chaque client modifie (voir docs/profils_et_droits.md)
-- ============================================================================

with modele(libelle, description, droits) as (values
    ('Pharmacien gérant', 'Tout le circuit pharmacie, réglages de la PUI et stupéfiants compris.',
     'Ouvrir ArticlesLire ArticlesGerer LivretGerer PuiRegler JournalLire StockLire ValeurLire RegistreLire Receptionner Delivrer Transferer RetournerFournisseur Detruire Compter PoserPret ConventionsGerer StupefiantsManier StupefiantsDetruire PasserOutre PrixLire TarifsGerer FournisseursGerer CommandesLire CommandesPreparer CommandesValider PatientsLire FacturationLire FacturationGerer ReferentielsLire ReferentielsGerer'),
    ('Pharmacien', 'Adjoint ou remplaçant : comme le gérant, sans les réglages de la PUI.',
     'Ouvrir ArticlesLire ArticlesGerer LivretGerer JournalLire StockLire ValeurLire RegistreLire Receptionner Delivrer Transferer RetournerFournisseur Detruire Compter PoserPret ConventionsGerer StupefiantsManier StupefiantsDetruire PasserOutre PrixLire TarifsGerer FournisseursGerer CommandesLire CommandesPreparer CommandesValider PatientsLire FacturationLire FacturationGerer ReferentielsLire ReferentielsGerer'),
    ('Préparateur', 'Réceptionner, délivrer, transférer, compter, préparer une commande ; stupéfiants dans les règles.',
     'Ouvrir ArticlesLire JournalLire StockLire RegistreLire Receptionner Delivrer Transferer RetournerFournisseur Compter PoserPret StupefiantsManier PrixLire CommandesLire CommandesPreparer PatientsLire FacturationLire ReferentielsLire'),
    ('Magasinier', 'Réceptionner, ranger, transférer, compter ; ni stupéfiants, ni commandes, ni patients.',
     'Ouvrir ArticlesLire StockLire Receptionner Transferer Compter ReferentielsLire'),
    ('Acheteur', 'Commandes, fournisseurs, tarifs et ruptures.',
     'Ouvrir ArticlesLire JournalLire StockLire PrixLire TarifsGerer FournisseursGerer CommandesLire CommandesPreparer CommandesValider ReferentielsLire'),
    ('Bloc opératoire', 'Poser un DMI, prêté ou non ; stock et inventaire de l''arsenal.',
     'Ouvrir ArticlesLire StockLire Delivrer Compter PoserPret PatientsLire ReferentielsLire'),
    ('Cadre de service', 'Voir le stock de l''armoire, les dotations et les consommations.', 'Ouvrir ArticlesLire StockLire'),
    ('Soignant', 'Voir l''armoire ; déclarer une sortie ou un retour.', 'Ouvrir ArticlesLire StockLire Delivrer'),
    ('Responsable économat', 'Tout le circuit économat, tarifs compris.',
     'Ouvrir ArticlesLire ArticlesGerer LivretGerer JournalLire StockLire ValeurLire Receptionner Delivrer Transferer RetournerFournisseur Detruire Compter PrixLire TarifsGerer FournisseursGerer CommandesLire CommandesPreparer CommandesValider'),
    ('Agent d''économat', 'Réceptionner, distribuer, compter, préparer une commande.',
     'Ouvrir ArticlesLire StockLire Receptionner Delivrer Transferer Compter PrixLire CommandesLire CommandesPreparer'),
    ('Facturation, DIM', 'Produits en sus, indications, FICHCOMP, envoi à la facturation.',
     'Ouvrir ArticlesLire StockLire PatientsLire FacturationLire FacturationGerer ReferentielsLire'),
    ('Comptabilité', 'Valeur du stock, cessions, achats et comptes, en lecture.',
     'Ouvrir ArticlesLire JournalLire StockLire ValeurLire PrixLire CommandesLire'),
    ('Commissaire aux comptes', 'Lire la valeur, les mouvements, les inventaires et le journal ; donner une date de fin au compte.',
     'Ouvrir ArticlesLire JournalLire StockLire ValeurLire'),
    ('Direction', 'Lire les tableaux de bord et les valeurs.', 'Ouvrir ArticlesLire StockLire ValeurLire'),
    ('Administrateur fonctionnel', 'Structure, magasins, types, compteurs, paramètres, référentiels ; aucun mouvement de stock.',
     'Ouvrir ArticlesLire ArticlesGerer LivretGerer StructureGerer ReglagesGerer JournalLire FournisseursGerer ReferentielsLire ReferentielsGerer EchangesGerer'),
    ('Administrateur des comptes', 'Créer les comptes et leur donner des profils.', 'Ouvrir ComptesGerer')
), cree as (
    insert into profil (libelle, description) select libelle, description from modele returning id, libelle
)
insert into profil_droit (profil_id, droit) select c.id, d from cree c join modele m using (libelle), unnest(string_to_array(m.droits, ' ')) d;

-- ============================================================================
-- Dernier administrateur : gérer les comptes ne vaut que partout
-- ============================================================================

create or replace function verifier_dernier_administrateur() returns trigger language plpgsql security definer as $$
begin
    perform pg_advisory_xact_lock(7713);
    if not exists (
        select 1 from compte c
          join compte_secret s on s.compte_id = c.id
          join compte_profil cp on cp.compte_id = c.id and cp.perimetre = 'partout'
          join profil p on p.id = cp.profil_id
         where c.actif and c.fin_le is null
           and (p.tous_droits or exists (select 1 from profil_droit d where d.profil_id = p.id and d.droit = 'ComptesGerer'))
    ) then
        raise exception 'Plus personne ne pourrait gérer les comptes : il doit rester un compte actif, sans date de fin, qui en a le droit partout';
    end if;
    return null;
end $$;
