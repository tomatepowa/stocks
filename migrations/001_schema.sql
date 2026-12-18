-- Schéma complet de la base « stocks », rangé par thème :
--   1. outils (textes, codes, unités)
--   2. tables
--   3. données de référence (types de produits, réglages, compteurs, rôles, types d'emplacement, formes)
--   4. règles métier : chaque fonction est suivie des triggers qui l'utilisent
--   5. périmètre : ce que voit et écrit un profil donné sur un lieu
-- Les triggers d'un même moment s'exécutent par ordre alphabétique : leur nom fixe leur ordre.
-- Les évolutions s'ajoutent en migrations numérotées à partir de 002.

-- Des fonctions lisent des tables créées plus loin : pas de vérification des corps ici.
set local check_function_bodies = false;

-- Recherche approchée (trigrammes) dans les grands référentiels.
create extension if not exists pg_trgm;

-- Fuseau de la base elle-même : toute connexion (serveur, outils, tests, psql) compte les jours à l'heure de Paris.
do $$ begin
    execute format('alter database %I set timezone = %L', current_database(), 'Europe/Paris');
end $$;

-- ============================================================================
-- 1. Outils
-- ============================================================================

-- Valeur d'un réglage du back-office.
create function parametre_texte(p_cle text) returns text language sql stable as $$
    select valeur from parametre where cle = p_cle
$$;

-- Texte de recherche normalisé : minuscules, sans accents ; « œ » se cherche « oe » et « æ » « ae » (« coeur » trouve « cœur »).
create function sans_accent(p text) returns text language sql immutable as $$
    select replace(replace(translate(lower(coalesce(p, '')), 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'), 'œ', 'oe'), 'æ', 'ae')
$$;

-- Recherche : tous les mots cherchés figurent dans le texte, dans n'importe quel ordre.
create function contient_mots(p_texte text, p_recherche text) returns boolean language sql immutable as $$
    select not exists (select 1 from regexp_split_to_table(sans_accent(p_recherche), '[\s,;]+') m
                        where m <> '' and position(m in sans_accent(p_texte)) = 0)
$$;

-- Même recherche, sur un texte déjà normalisé (colonnes « recherche »).
create function mots_trouves(p_norm text, p_recherche text) returns boolean language sql immutable as $$
    select coalesce(bool_and(position(m in p_norm) > 0), true)
      from regexp_split_to_table(sans_accent(p_recherche), '[\s,;]+') m where m <> ''
$$;

-- Clé de contrôle GS1 (EAN, GTIN, CIP 13) : modulo 10, poids 3 et 1 depuis la droite.
create function cle_gs1_valide(p text) returns boolean language sql immutable as $_$
    select p ~ '^[0-9]{8,14}$'
       and (10 - (select sum(substr(p, length(p) - k, 1)::int * case when k % 2 = 1 then 3 else 1 end)
                    from generate_series(1, length(p) - 1) k) % 10) % 10 = right(p, 1)::int
$_$;

-- Clé de rapprochement : GTIN, EAN et CIP 13 sur 14 chiffres ; UCD par son code à 7 chiffres
-- (l'UCD 13 s'écrit 34008 + UCD 7 + clé de contrôle).
create function cle_code(p_type text, p_code text) returns text language sql immutable as $_$
    select case
        when p_code is null or btrim(p_code) = '' then null
        when p_type in ('gtin', 'cip13', 'iud_id') and p_code ~ '^[0-9]{8,14}$' then 'GTIN:' || lpad(p_code, 14, '0')
        when p_type = 'ucd7' then 'UCD:' || p_code
        when p_type = 'ucd13' and p_code ~ '^34008[0-9]{8}$' then 'UCD:' || substr(p_code, 6, 7)
        when p_type = 'cip7' then 'CIP7:' || p_code
        else upper(p_type) || ':' || btrim(p_code)
    end
$_$;

-- Nombre à la française, sans zéros inutiles : 10.000 → « 10 », 2.500 → « 2,5 ».
create function nombre_fr(n numeric) returns text language sql immutable as $$
    select case when n = trunc(n) then trunc(n)::text
                else replace(rtrim(n::text, '0'), '.', ',') end
$$;

-- Pluriel des unités : « boîte » → « boîtes », « colis » → « colis », « rouleau » → « rouleaux », « jeu » → « jeux »
-- (sauf bleu, pneu, landau, sarrau).
create function pluriel_fr(t text) returns text language sql immutable as $_$
    select case
        when t ~ '[sxzSXZ]$' then t
        when t ~* '(eau|au|eu)$' and t !~* '(bleu|pneu|landau|sarrau|émeu)$' then t || 'x'
        else t || 's'
    end
$_$;

-- Unité comparable : sans accent, sans « (s) » ni pluriel.
create function unite_normalisee(t text) returns text language sql immutable as $_$
    select regexp_replace(regexp_replace(lower(sans_accent(btrim(t))), '\(s\)', '', 'g'), '[sx]$', '')
$_$;

-- Présentation officielle (BDPM) → unité de stock et nombre d'unités de la boîte. Ex. :
--   « plaquette(s) PVC aluminium de 28 comprimé(s) »  → comprimé, 28
--   « 4 plaquette(s) thermoformée(s) de 7 comprimé(s) » → comprimé, 28
--   « 5 ampoule(s) en verre de 2 ml »                  → ampoule, 5 (le volume n'est pas une unité)
--   « 1 flacon(s) polyéthylène de 250 ml »             → flacon, 1
-- Les libellés abrégés (ATIH, en majuscules) ne disent pas le conditionnement : rien n'est déduit.
create function presentation_unites(p text, out unite text, out quantite numeric) returns record language plpgsql immutable as $_$
declare
    m text[];
    n text[];
begin
    if p is null or p !~ '^\s*([0-9]+\s+)?[a-zàâçéèêëîïôûù]' then
        return;
    end if;
    m := regexp_match(p, '^\s*(?:([0-9]+)\s+)?([a-zàâçéèêëîïôûù-]+)(?:\(s\))?(.*)$');
    if m is null then
        return;
    end if;
    n := regexp_match(m[3], '(?:^|\s)de\s+([0-9]+(?:,[0-9]+)?)\s*([a-zàâçéèêëîïôûùµ]+)', 'i');
    if n is null or n[1] ~ ',' or lower(n[2]) ~ '^(ml|cl|dl|l|g|mg|kg|µg|microgrammes?|milligrammes?|grammes?|litres?|millilitres?|ui|doses?|cm|mm|m|mmol)$' then
        unite := m[2];
        quantite := coalesce(m[1]::numeric, 1);
    else
        unite := lower(n[2]);
        quantite := coalesce(m[1]::numeric, 1) * n[1]::numeric;
    end if;
    -- « 20 flacons », « de 28 comprimés » : unité au singulier.
    if unite ~ '[^s]s$' then
        unite := left(unite, -1);
    end if;
end $_$;

-- Clé de contrôle GS1 d'un code sans sa clé (UCD 13 : 34008 + UCD 7 + clé).
create function cle_gs1(p text) returns text language sql immutable as $$
    select ((10 - (select sum(substr(p, length(p) + 1 - k, 1)::int * case when k % 2 = 1 then 3 else 1 end)
                     from generate_series(1, length(p)) k) % 10) % 10)::text
$$;

-- Clés de rapprochement des identifiants d'un dispositif EUDAMED (IUD-ID principal, de l'unité d'utilisation, des
-- conditionnements) : mêmes clés que les codes des articles (`cle_code`), un GTIN-13 lu retrouve un DI à 14 chiffres.
-- Elle nomme `public.` : pg_restore travaille sans schéma par défaut, et une fonction lue par une colonne calculée, un index
-- ou une contrainte doit le préciser, sinon sa table n'est pas restaurée.
create function cles_di(p_di text, p_unite text, p_conditionnements text[]) returns text[] language sql immutable as $$
    select coalesce(array_agg(distinct public.cle_code('iud_id', x)) filter (where x is not null and btrim(x) <> ''), '{}')
      from unnest(array[p_di, p_unite] || coalesce(p_conditionnements, '{}')) x
$$;

-- Réglage de traçabilité d'un champ (lot, n° de série, péremption), en entrée ou en sortie.
create domain tracabilite as text check (value in ('obligatoire', 'facultatif', 'sans_objet'));

-- ============================================================================
-- 2. Tables : réglages
-- ============================================================================

-- Réglages généraux, modifiables dans le back-office.
create table parametre (
    id bigint generated by default as identity primary key,
    cle text not null unique,
    libelle text not null,
    valeur text not null,
    genre text not null default 'texte' check (genre in ('texte', 'entier', 'booleen', 'choix')),
    choix text[],
    aide text,
    groupe text not null default 'Général',
    ordre integer not null default 0
);

-- Types de produits (médicament, DM, DMI, économat…) : circuit, champs affichés, traçabilité imposée et proposée.
create table nature (
    id bigint generated by default as identity primary key,
    code text not null unique,
    libelle text not null,
    sigle text,
    circuit text not null default 'pharmacie' check (circuit in ('pharmacie', 'economat')),
    champs_medicament boolean not null default false,
    champs_dm boolean not null default false,
    tracabilite_minimale text not null default 'aucune' check (tracabilite_minimale in ('aucune', 'lot_ou_serie')),
    sortie_nominative text not null default 'facultative' check (sortie_nominative in ('facultative', 'obligatoire')),
    lot_entree tracabilite not null default 'sans_objet',
    lot_sortie tracabilite not null default 'sans_objet',
    serie_entree tracabilite not null default 'sans_objet',
    serie_sortie tracabilite not null default 'sans_objet',
    peremption_entree tracabilite not null default 'sans_objet',
    peremption_sortie tracabilite not null default 'sans_objet',
    conservation text not null default 'ambiante' check (conservation in ('ambiante', 'refrigere', 'congele')),
    unite_stock text not null default 'unité',
    compte_comptable text,
    ordre integer not null default 0,
    actif boolean not null default true,
    -- Filet sur les codes de ses articles et de ses référentiels, pour les reconnaître d'un coup d'œil. Palette
    -- fermée de tons sourds (pas de saisie libre) : la couleur dit le type, l'abrégé du référentiel dit lequel.
    couleur text check (couleur in ('bleu', 'cyan', 'vert', 'violet', 'rose', 'ocre', 'brun', 'ardoise')),
    references_multiples boolean not null default true,  -- plusieurs produits par article (les DMI n'en ont qu'un)
    depot_pret boolean not null default false  -- se reçoit en dépôt ou en prêt
);

-- Formes de conditionnement proposées (boîte, carton, sachet…). Le niveau appartient au conditionnement du produit,
-- pas à sa forme (un sachet est le niveau 1 d'une poudre, une boîte celui de gélules en vrac) : la forme n'a qu'un
-- niveau habituel (1 boîte, flacon, sachet… ; 2 carton ; 3 palette), proposé quand on ne précise pas le sien.
create table forme_conditionnement (
    id bigint generated by default as identity primary key,
    libelle text not null unique check (btrim(libelle) <> ''),
    pluriel text,
    ordre integer not null default 0,
    actif boolean not null default true,
    niveau smallint not null default 1 check (niveau between 1 and 3)
);

-- Rôles des magasins (réserve de pharmacie, dépôt, armoire de service, économat…) : le rôle donne le type du
-- magasin, un seul choix à faire.
create table role_magasin (
    id bigint generated by default as identity primary key,
    code text not null unique,
    libelle text not null,
    ordre integer not null default 0,
    actif boolean not null default true,
    type text not null check (type in ('pui', 'economat', 'service'))
);

-- Emplacements spéciaux d'un magasin (frigo, congélateur, coffre des stupéfiants, réserve des DMI) : leurs propriétés
-- guident le rangement (frigo pour un produit réfrigéré, coffre pour un stupéfiant, réserve d'un type de produit) ;
-- les règles suivent ces propriétés, jamais le code. Ranger au frigo de la pharmacie est un changement d'emplacement.
create table type_emplacement (
    id bigint generated by default as identity primary key,
    code text not null unique,
    libelle text not null,
    conservation text check (conservation in ('refrigere', 'congele')),
    securise_stupefiants boolean not null default false,
    nature text references nature (code),
    ordre integer not null default 0,
    actif boolean not null default true
);

-- Statut d'un article : où il en est, et ce qu'on peut encore en faire (commander, réceptionner, délivrer). Paramétrable ;
-- les règles suivent ses propriétés, jamais un code. `article.actif` en est déduit : faux pour un statut qui archive.
create table statut_article (
    id bigint generated by default as identity primary key,
    code text not null unique,
    libelle text not null unique,
    commandable boolean not null default true,
    receptionnable boolean not null default true,
    delivrable boolean not null default true,     -- sortie vers une UF, transfert vers une armoire de service
    remplacement boolean not null default false,  -- demande l'article qui le remplace
    archive boolean not null default false,       -- plus proposé nulle part ; suppose un stock épuisé
    ordre integer not null default 100,
    actif boolean not null default true,
    constraint statut_article_archive check (not (archive and (commandable or receptionnable or delivrable)))
);

-- Métiers : la pharmacie (PUI), l'économat et le bloc opératoire sont trois métiers séparés, la comptabilité et le
-- commissaire aux comptes en sont deux autres. Chacun a son écran : un menu à sa mesure, ses types de produits, ses lieux
-- de travail, un accueil qui montre son travail. Ce n'est pas un droit : tout reste accessible (« Tout le menu »,
-- Ctrl K) ; le métier se choisit sur le poste, comme le lieu de travail. Paramétrable comme les autres listes.
create table metier (
    id bigint generated by default as identity primary key,
    code text not null unique,
    libelle text not null check (btrim(libelle) <> ''),
    description text,
    -- Menu proposé : modèle tenu par l'écran (complet, pharmacie, économat, bloc, comptabilité).
    menu text not null default 'complet' check (menu in ('complet', 'pharmacie', 'economat', 'bloc', 'comptabilite')),
    ordre integer not null default 0,
    actif boolean not null default true
);

-- Types de produits d'un métier : listes d'articles, de stock et de mouvements ouvertes sur eux. Aucun : tous.
create table metier_nature (
    id bigint generated by default as identity primary key,
    metier_id bigint not null references metier on delete cascade,
    nature text not null references nature (code),
    unique (metier_id, nature)
);

-- Rôles des magasins où un métier travaille (lieux de travail proposés). Aucun : les pharmacies et les économats.
create table metier_role (
    id bigint generated by default as identity primary key,
    metier_id bigint not null references metier on delete cascade,
    role text not null references role_magasin (code),
    unique (metier_id, role)
);

-- ============================================================================
-- 2. Tables : organisation
-- ============================================================================

-- Société qui porte un ou plusieurs établissements, et sa comptabilité (export vers Sage).
create table entite_juridique (
    id bigint generated by default as identity primary key,
    code text not null unique,
    raison_sociale text not null,
    finess_ej text check (finess_ej ~ '^[0-9AB]{9}$'),
    siren text check (siren ~ '^[0-9]{9}$'),
    code_societe_compta text,
    actif boolean not null default true
);

-- PUI : propre à un établissement, ou centrale (plusieurs établissements rattachés à la même PUI).
-- Siège : l'établissement titulaire de l'autorisation, où la PUI est implantée.
-- Cadre : PUI de l'établissement, multi-sites (même entité juridique), convention ou GCS.
create table pui (
    id bigint generated by default as identity primary key,
    code text not null unique,
    libelle text not null,
    pharmacien_gerant text,
    etablissement_siege_id bigint,
    cadre text not null default 'propre' check (cadre in ('propre', 'multi_sites', 'convention', 'gcs')),
    controle_stupefiants text not null default coalesce(parametre_texte('controle_stupefiants_defaut'), 'strict') check (controle_stupefiants in ('strict', 'souple')),
    actif boolean not null default true
);

-- Établissement géographique (FINESS ET).
create table etablissement (
    id bigint generated by default as identity primary key,
    entite_juridique_id bigint not null references entite_juridique,
    code text not null unique,
    raison_sociale text not null,
    nom_usuel text,
    siret text check (siret ~ '^[0-9]{14}$'),
    finess_geographique text check (finess_geographique ~ '^[0-9AB]{9}$'),
    finess_pmsi text check (finess_pmsi ~ '^[0-9AB]{9}$'),
    secteur_financement text not null default 'ex_oqn' check (secteur_financement in ('ex_oqn', 'ex_dg')),
    adresse text,
    code_postal text,
    commune text,
    pui_id bigint references pui,
    actif boolean not null default true
);
alter table pui add foreign key (etablissement_siege_id) references etablissement;

-- Regroupement facultatif de services (beaucoup de cliniques n'en ont pas).
create table pole (
    id bigint generated by default as identity primary key,
    etablissement_id bigint not null references etablissement,
    code text not null,
    libelle text not null,
    actif boolean not null default true,
    unique (etablissement_id, code)
);

-- Service d'un établissement, dans un pôle ou non.
create table service (
    id bigint generated by default as identity primary key,
    etablissement_id bigint not null references etablissement,
    pole_id bigint references pole,
    code text not null,
    libelle text not null,
    type text not null default 'soins' check (type in ('soins', 'medico_technique', 'logistique', 'administratif')),
    actif boolean not null default true,
    unique (etablissement_id, code)
);

-- Unité fonctionnelle : maille des consommations, de l'activité PMSI et de l'analytique.
create table uf (
    id bigint generated by default as identity primary key,
    etablissement_id bigint not null references etablissement,
    service_id bigint not null references service,
    code text not null,
    libelle text not null,
    activite text not null check (activite in ('MCO', 'SMR', 'HAD', 'PSY', 'autre')),
    code_um text,
    centre_cout text,
    date_debut date,
    date_fin date,
    actif boolean not null default true,
    unique (etablissement_id, code),
    check (date_fin is null or date_debut is null or date_fin >= date_debut)
);

-- Magasin : lieu de stock. Magasin de PUI : PUI obligatoire ; armoire de service : PUI qui
-- l'approvisionne ; économat : aucune PUI. Type donné par le rôle ; magasin d'approvisionnement : de la
-- même PUI (même d'un autre site), ou l'économat de l'établissement.
create table magasin (
    id bigint generated by default as identity primary key,
    etablissement_id bigint not null references etablissement,
    code text not null,
    libelle text not null,
    type text not null check (type in ('pui', 'economat', 'service')),
    role text not null constraint magasin_role_fk references role_magasin (code),
    pui_id bigint references pui,
    uf_id bigint references uf,
    magasin_source_id bigint references magasin,
    actif boolean not null default true,
    -- D'où vient la marchandise : des fournisseurs, d'un autre magasin (magasin_source_id), ou des deux.
    approvisionnement text not null check (approvisionnement in ('fournisseurs', 'magasin', 'les_deux')),
    reception_directe boolean generated always as (approvisionnement = 'les_deux') stored,
    -- Celui qu'un transfert propose quand on choisit un autre site (un pour la pharmacie, un pour l'économat). Facultatif :
    -- sans lui, la tête de chaîne, puis l'ordre des rôles (`magasin_defaut`).
    par_defaut boolean not null default false,
    unique (etablissement_id, code),
    constraint magasin_pui_economat check (type <> 'economat' or pui_id is null),
    constraint magasin_pui_obligatoire check (type <> 'pui' or pui_id is not null),
    constraint magasin_source_soi check (magasin_source_id is distinct from id)
);
create unique index magasin_par_defaut_unique on magasin (etablissement_id, type) where par_defaut;

-- Autres établissements dont un magasin peut garder le stock.
create table magasin_partage (
    id bigint generated by default as identity primary key,
    magasin_id bigint not null references magasin,
    etablissement_id bigint not null references etablissement,
    motif text,
    unique (magasin_id, etablissement_id)
);

-- Emplacements d'un magasin (facultatifs), spéciaux ou non (frigo, coffre…).
create table emplacement (
    id bigint generated by default as identity primary key,
    magasin_id bigint not null references magasin,
    code text not null,
    libelle text,
    actif boolean not null default true,
    type text constraint emplacement_type_fk references type_emplacement (code) on update cascade,
    unique (magasin_id, code)
);

-- ============================================================================
-- 2. Tables : codes et journal
-- ============================================================================

-- Compteurs des codes : préfixe, longueur, prochain numéro, par variante (nature, type) et au besoin par établissement.
create table compteur (
    id bigint generated by default as identity primary key,
    entite text not null,
    variante text not null default '',
    prefixe text not null default '',
    longueur integer not null default 6 check (longueur >= 1 and longueur <= 12),
    prochain bigint not null default 1 check (prochain >= 1),
    actif boolean not null default true,
    etablissement_id bigint references etablissement
);
create unique index compteur_portee on compteur (entite, variante, coalesce(etablissement_id, 0));

-- Journal d'audit, immuable.
create table journal (
    id bigint generated by default as identity primary key,
    le timestamptz not null default now(),
    utilisateur text not null default coalesce(nullif(current_setting('stocks.utilisateur', true), ''), 'système'),
    table_nom text not null,
    ligne_id bigint,
    operation text not null,
    avant jsonb,
    apres jsonb
);
create index journal_ligne on journal (table_nom, ligne_id);

-- ============================================================================
-- 2. Tables : fournisseurs et sources externes
-- ============================================================================

-- Fournisseurs, laboratoires, grossistes et centrales.
create table fournisseur (
    id bigint generated by default as identity primary key,
    code text not null unique,
    raison_sociale text not null,
    type text not null default 'fournisseur' check (type in ('fournisseur', 'laboratoire', 'grossiste', 'centrale')),
    siret text check (siret ~ '^[0-9]{14}$'),
    adresse text,
    code_postal text,
    commune text,
    telephone text,
    email text,
    delai_livraison integer check (delai_livraison >= 0),
    minimum_commande numeric(12,2) check (minimum_commande >= 0),
    franco_port numeric(12,2) check (franco_port >= 0),
    actif boolean not null default true,
    -- Jours de consommation que couvre une commande chez ce fournisseur (selon la fréquence de ses commandes) ;
    -- vide : le réglage général.
    couverture_jours integer check (couverture_jours > 0)
);

-- Sources externes (centrales…) : un article y est lié par le code article de la source.
create table source_externe (
    id bigint generated by default as identity primary key,
    code text not null unique,
    libelle text not null,
    type text not null default 'centrale' check (type in ('centrale', 'referentiel_officiel', 'fournisseur', 'autre')),
    fournisseur_id bigint references fournisseur,
    actif boolean not null default true
);

-- Fiche produit telle que publiée par la source. `donnees` : valeurs rangées sous les noms des
-- champs de l'article (choisis à l'import) ; `brut` : la ligne du fichier telle quelle.
create table catalogue_produit (
    id bigint generated by default as identity primary key,
    source_id bigint not null references source_externe,
    code_externe text not null,
    designation text,
    donnees jsonb not null default '{}'::jsonb,
    brut jsonb,
    importe_le timestamptz not null default now(),
    unique (source_id, code_externe)
);
create index catalogue_produit_designation on catalogue_produit (source_id, lower(designation));

-- Trace des imports (le catalogue lui-même n'est pas journalisé ligne à ligne).
create table import_catalogue (
    id bigint generated by default as identity primary key,
    source_id bigint not null references source_externe,
    fichier text,
    lignes integer not null,
    le timestamptz not null default now(),
    utilisateur text not null default coalesce(nullif(current_setting('stocks.utilisateur', true), ''), 'système')
);

-- ============================================================================
-- 2. Tables : articles
-- ============================================================================

-- Un référentiel est partagé par plusieurs établissements ou propre à un seul. Abrégé : libellé court
-- affiché à côté des articles (l'appartenance se lit dans le libellé, pas dans le code). PUI
-- gestionnaire : celle qui valide les mises à jour (listes officielles, centrales).
create table referentiel (
    id bigint generated by default as identity primary key,
    code text not null unique,
    libelle text not null,
    abrege text,
    pui_gestionnaire_id bigint references pui,
    actif boolean not null default true
);

-- Référentiels utilisés par un établissement, par nature d'article (ex. : médicaments du groupe,
-- DM communs aux MCO plus un référentiel de DM local, DMI propres, économat commun).
create table etablissement_referentiel (
    id bigint generated by default as identity primary key,
    etablissement_id bigint not null references etablissement,
    nature text not null constraint etablissement_referentiel_nature_fk references nature (code),
    referentiel_id bigint not null references referentiel,
    constraint etablissement_referentiel_unique unique (etablissement_id, nature, referentiel_id)
);

-- Famille sans référentiel : commune à tous les référentiels du groupe (nomenclature consolidable).
create table famille (
    id bigint generated by default as identity primary key,
    referentiel_id bigint references referentiel,
    code text not null,
    libelle text not null,
    nature text not null constraint famille_nature_fk references nature (code),
    compte_comptable text,
    actif boolean not null default true,
    unique (referentiel_id, code)
);
create unique index famille_code_commune on famille (code) where referentiel_id is null;

-- Compte du groupe (celui de l'article, sinon de sa famille) remplacé par celui d'une entité juridique dont le
-- plan comptable diffère. Sans ligne, le compte du groupe vaut tel quel.
create table compte_entite (
    id bigint generated by default as identity primary key,
    entite_juridique_id bigint not null references entite_juridique,
    compte_groupe text not null check (btrim(compte_groupe) <> ''),
    compte_local text not null check (btrim(compte_local) <> ''),
    unique (entite_juridique_id, compte_groupe)
);

-- Fiche article : chaque table n'a qu'un parent.
--
--   article                    ce que l'on gère (stock, PUMP, seuils, livret)
--   └─ reference (1 ou plus)   le produit précis ; toujours au moins un, créé avec l'article
--      ├─ conditionnement      ses niveaux : boîte, carton, palette
--      ├─ code_barre           ce qui se scanne (un niveau, ou l'unité)
--      └─ article_fournisseur  le prix d'un fournisseur pour ce produit (et le niveau qu'il vend)
--   article_site               l'établissement qui l'utilise : livret, code et libellé locaux
--
-- Les colonnes article_id des tables filles sont remplies par la base à partir du produit. Traçabilité,
-- conditionnements, famille et compte valent pour tout le groupe : un site qui gère autrement un produit a son
-- propre article, dans son référentiel.

-- Article d'un référentiel. Une seule unité de stock, figée après le premier mouvement ou la première commande.
create table article (
    id bigint generated by default as identity primary key,
    referentiel_id bigint not null references referentiel,
    code text not null,
    designation text not null,
    nature text not null constraint article_nature_fk references nature (code),
    famille_id bigint references famille,
    dci text,
    dosage text,
    forme text,
    voie_administration text,
    code_atc text check (code_atc ~ '^[A-Z]([0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?)?$'),
    liste text not null default 'aucune' check (liste in ('aucune', 'liste_I', 'liste_II', 'stupefiant', 'assimile_stupefiant')),
    prescription_restreinte text not null default 'aucune' check (prescription_restreinte in (
        'aucune', 'reserve_hospitaliere', 'prescription_hospitaliere', 'prescription_initiale_hospitaliere',
        'prescription_reservee_specialistes', 'surveillance_particuliere')),
    a_risque boolean not null default false,
    derive_sang boolean not null default false,
    cytotoxique boolean not null default false,
    classe_dm text check (classe_dm in ('I', 'Is', 'Im', 'IIa', 'IIb', 'III')),
    sterile boolean not null default false,
    usage_unique boolean not null default false,
    conservation text not null default 'ambiante' check (conservation in ('ambiante', 'refrigere', 'congele')),
    photosensible boolean not null default false,
    unite_stock text not null,
    lot_entree tracabilite not null default 'sans_objet',
    lot_sortie tracabilite not null default 'sans_objet',
    serie_entree tracabilite not null default 'sans_objet',
    serie_sortie tracabilite not null default 'sans_objet',
    peremption_entree tracabilite not null default 'sans_objet',
    peremption_sortie tracabilite not null default 'sans_objet',
    compte_comptable text,
    observations text,
    actif boolean not null default true,
    references_multiples boolean,  -- vide : réglage du type
    niveau_delivrance smallint check (niveau_delivrance between 1 and 3),  -- niveau délivré aux services (vide : l'unité de stock)
    -- Produit dangereux de l'économat (détergent, solvant, désinfectant de surface…) : notion à part du médicament
    -- « à risque ». Pictogrammes de danger du règlement CLP (SGH01 à SGH09) et fiche de données de sécurité (FDS).
    produit_dangereux boolean not null default false,
    pictogrammes text check (pictogrammes ~ '^SGH0[1-9](, SGH0[1-9])*$'),
    fds text,
    statut text not null default 'actif' constraint article_statut_fk references statut_article (code),  -- `actif` en est déduit
    remplace_par_id bigint references article,
    unique (referentiel_id, code)
);

-- Produit précis d'un fabricant (référence), rattaché à un seul article. Plusieurs références interchangeables
-- partagent un article (paracétamol 500 mg gélule de deux laboratoires). Rang 1 : la référence retenue (marché en
-- cours), proposée par défaut pour un prix, une commande ou une réception.
create table reference (
    id bigint generated by default as identity primary key,
    code text not null unique,
    article_id bigint not null references article,
    designation text,  -- vide : celle de l'article
    laboratoire text,  -- titulaire ou fabricant
    reference_fabricant text,
    cip13 text check (cip13 ~ '^[0-9]{13}$'),
    cip7 text check (cip7 ~ '^[0-9]{7}$'),
    ucd13 text check (ucd13 ~ '^[0-9]{13}$'),
    ucd7 text check (ucd7 ~ '^[0-9]{7}$'),
    lpp text check (lpp ~ '^[0-9]{7}$'),
    cis text,  -- spécialité BDPM, déduite du CIP
    rang integer not null check (rang >= 1),  -- non saisi : 1 pour la première, 2 pour les suivantes
    actif boolean not null default true,
    observations text
);
create index reference_article on reference (article_id);
create unique index reference_retenue on reference (article_id) where rang = 1 and actif;

-- Niveau de conditionnement d'un produit : au plus un actif par niveau (boîte = 14 gélules, carton = 10 boîtes,
-- palette = 40 cartons). Un niveau peut manquer (carton de 6 bouteilles, sans boîte). Le nombre compte le niveau
-- actif du dessous, sinon des unités de stock ; contenu, libellé et unités de stock calculés par la base. Le contenu
-- peut changer : commandes et mouvements gardent celui qu'ils ont utilisé (contenance). Un fournisseur qui change sa
-- boîte (de 10 à 20) : l'ancienne, inactive, est gardée pour l'historique, figée dans l'emboîtement qu'elle avait,
-- plus proposée ; réactivée, elle reprend sa place si elle est libre.
create table conditionnement (
    id bigint generated by default as identity primary key,
    article_id bigint not null references article,
    reference_id bigint not null references reference,
    forme_id bigint not null references forme_conditionnement,
    niveau smallint not null check (niveau between 1 and 3),  -- 1 à 3 ; vide à la saisie : le niveau habituel de la forme
    nombre numeric(12,3) not null check (nombre > 0),         -- du niveau du dessous, sinon d'unités de stock
    contenu_id bigint references conditionnement on delete set null,  -- niveau du dessous (vide : l'unité de stock)
    libelle text not null check (btrim(libelle) <> ''),
    quantite numeric(12,3) not null check (quantite > 0),     -- en unités de stock
    actif boolean not null default true
);
create index conditionnement_article on conditionnement (article_id);
create unique index conditionnement_niveau on conditionnement (reference_id, niveau) where actif;

-- Codes-barres d'un produit : un GTIN par niveau (GS1), ou celui de l'unité, et l'IUD-ID (DI). Origine « bdpm » :
-- le CIP lu dans la présentation officielle, posé sur la boîte, à vérifier.
create table code_barre (
    id bigint generated by default as identity primary key,
    article_id bigint not null references article,
    conditionnement_id bigint references conditionnement,  -- niveau qui le porte (vide : l'unité)
    type text not null default 'gtin' check (type in ('gtin', 'iud_id', 'autre')),
    valeur text not null,
    actif boolean not null default true,
    reference_id bigint not null references reference,
    origine text not null default 'saisie' check (origine in ('saisie', 'bdpm')),
    unique (article_id, valeur)
);

-- Article référencé dans un établissement : livret, code et libellé locaux.
create table article_site (
    id bigint generated by default as identity primary key,
    article_id bigint not null references article,
    etablissement_id bigint not null references etablissement,
    code_local text,
    designation_locale text,
    au_livret boolean not null default true,
    observations text,
    actif boolean not null default true,
    unique (article_id, etablissement_id)
);

-- Article suivi dans un magasin : emplacement habituel, et calcul du besoin. Méthode : seuils (mini, point de
-- commande, maxi) ou consommation (jours à couvrir et de sécurité, sinon ceux du fournisseur ou des réglages) ;
-- vide : les seuils s'il y en a, sinon la consommation.
create table article_magasin (
    id bigint generated by default as identity primary key,
    magasin_id bigint not null references magasin,
    article_id bigint not null references article,
    emplacement_principal_id bigint references emplacement,
    stock_mini numeric(12,3) check (stock_mini >= 0),
    stock_maxi numeric(12,3) check (stock_maxi >= 0),
    point_commande numeric(12,3) check (point_commande >= 0),
    actif boolean not null default true,
    methode text check (methode in ('seuils', 'consommation')),
    couverture_jours integer check (couverture_jours > 0),
    securite_jours integer check (securite_jours >= 0),
    unique (magasin_id, article_id),
    check (stock_maxi is null or stock_mini is null or stock_maxi >= stock_mini)
);

-- Prix d'un fournisseur pour un produit, et le niveau qu'il vend (vide : à l'unité de stock) ; sans établissement,
-- vaut pour tout le groupe. Un seul principal (rang 1) par article et par portée ; en désigner un autre fait passer
-- l'ancien au rang 2.
create table article_fournisseur (
    id bigint generated by default as identity primary key,
    article_id bigint not null references article,
    fournisseur_id bigint not null references fournisseur,
    etablissement_id bigint references etablissement,  -- vide : tout le groupe
    rang integer not null default 1 check (rang >= 1),
    reference_fournisseur text,
    conditionnement_id bigint references conditionnement,
    prix_unitaire_ht numeric(12,4) check (prix_unitaire_ht >= 0),
    taux_tva numeric(5,2) check (taux_tva >= 0),
    date_debut date,
    date_fin date,
    verifie_le timestamptz default now(),
    actif boolean not null default true,
    reference_id bigint not null references reference,
    check (date_fin is null or date_debut is null or date_fin >= date_debut)
);
create index article_fournisseur_article on article_fournisseur (article_id);
create unique index article_fournisseur_principal on article_fournisseur (article_id, coalesce(etablissement_id, 0)) where rang = 1 and actif;

-- Médicaments à risque propres à un service (en plus de la liste globale de la PUI : article.a_risque).
create table risque_service (
    id bigint generated by default as identity primary key,
    article_id bigint not null references article,
    service_id bigint not null references service,
    motif text,
    unique (article_id, service_id)
);

-- Code d'un article dans une source externe.
create table article_code_externe (
    id bigint generated by default as identity primary key,
    article_id bigint not null references article,
    source_id bigint not null references source_externe,
    code_externe text not null,
    unique (article_id, source_id),
    unique (source_id, code_externe)
);

-- Dernière reprise de chaque champ d'un article.
create table article_provenance (
    article_id bigint not null references article,
    champ text not null,
    source_id bigint not null references source_externe,
    code_externe text not null,
    valeur jsonb,
    le timestamptz not null default now(),
    utilisateur text not null default coalesce(nullif(current_setting('stocks.utilisateur', true), ''), 'système'),
    primary key (article_id, champ)
);

-- Tous les codes d'un article (officiels de ses produits, et codes-barres), avec leur clé de rapprochement.
create view article_code with (security_invoker = true) as  -- toute vue : elle montre les lignes de qui la lit (voir 5)
select r.article_id, a.referentiel_id, r.id as reference_id, c.type, c.code, cle_code(c.type, c.code) as cle
  from reference r
  join article a on a.id = r.article_id
 cross join lateral (values ('cip13', r.cip13), ('cip7', r.cip7), ('ucd13', r.ucd13), ('ucd7', r.ucd7)) c(type, code)
 where c.code is not null and r.actif
union all
select b.article_id, a.referentiel_id, b.reference_id, b.type, b.valeur as code, cle_code(b.type, b.valeur) as cle
  from code_barre b
  join article a on a.id = b.article_id
 where b.actif;

-- Dotation d'un service dont le stock n'est pas suivi : ce que son armoire contient, article par article (besoins urgents).
-- Elle se renouvelle par des sorties vers l'UF : plein-vide (autant que de vides rendus) ou relevé. Une armoire suivie en
-- stock n'en a pas besoin : son stock maxi en tient lieu.
create table dotation (
    id bigint generated by default as identity primary key,
    uf_id bigint not null references uf,
    article_id bigint not null references article,
    quantite numeric not null,
    actif boolean not null default true,
    observations text,
    constraint dotation_quantite check (quantite > 0),
    constraint dotation_unique unique (uf_id, article_id)
);
create index dotation_article on dotation (article_id);

-- ============================================================================
-- 2. Tables : commandes
-- ============================================================================

-- Commande à un fournisseur. Elle ne touche pas au stock : seules les réceptions le font, chacune liée à sa ligne.
-- Validée, elle n'est pas encore partie chez le fournisseur : on note quand elle l'est.
create table commande (
    id bigint generated by default as identity primary key,
    code text not null unique,
    fournisseur_id bigint not null references fournisseur,
    etablissement_id bigint not null references etablissement,
    magasin_id bigint not null references magasin,
    statut text not null default 'brouillon' check (statut in ('brouillon', 'validee', 'partielle', 'terminee', 'annulee')),
    cree_le timestamptz not null default now(),
    validee_le timestamptz,
    livraison_prevue date,
    reference_externe text,
    observations text,
    envoyee_le timestamptz
);
create index commande_fournisseur on commande (fournisseur_id, statut);
create index commande_magasin on commande (magasin_id, statut);

-- Lignes de commande. Le reçu et le reste à livrer se déduisent des mouvements.
create table commande_ligne (
    id bigint generated by default as identity primary key,
    commande_id bigint not null references commande on delete cascade,
    article_id bigint not null references article,
    reference_fournisseur text,
    conditionnement_id bigint references conditionnement,
    nombre numeric(14,3) not null check (nombre > 0),  -- nombre de conditionnements
    contenance numeric(12,3) not null default 1,  -- unités de stock par conditionnement
    quantite numeric(14,3) not null,  -- en unités de stock
    prix_unitaire numeric(14,4) check (prix_unitaire >= 0),
    soldee boolean not null default false,  -- reliquat qu'on n'attend plus
    reference_id bigint references reference,  -- produit commandé
    unique (commande_id, article_id)
);
create index commande_ligne_article on commande_ligne (article_id);
create index commande_ligne_conditionnement on commande_ligne (conditionnement_id);

-- ============================================================================
-- 2. Tables : mouvements et stock
-- ============================================================================

-- Colis reçu d'un fournisseur ; ses lignes sont les mouvements de réception.
create table reception (
    id bigint generated by default as identity primary key,
    code text not null unique,
    le timestamptz not null default now(),
    utilisateur text not null default coalesce(nullif(current_setting('stocks.utilisateur', true), ''), 'système'),
    fournisseur_id bigint not null references fournisseur,
    etablissement_id bigint not null references etablissement,
    magasin_id bigint not null references magasin,
    document text,
    regime text not null default 'propre' check (regime in ('propre', 'depot', 'pret')),  -- un colis est reçu d'un seul régime (voir stock)
    intervention_le date,  -- prêt : date prévue de l'intervention (ou de la pose, si elle est saisie directement)
    commentaire text,      -- prêt : chirurgien, intervention ; jamais le nom du patient
    constraint reception_intervention check ((regime = 'pret') = (intervention_le is not null))
);
create index reception_fournisseur on reception (fournisseur_id, le);
create index reception_magasin on reception (magasin_id, le);

-- Bon de sortie, de transfert, de retour… : regroupe les mouvements d'un même jour pour un même destinataire.
create table bon (
    id bigint generated by default as identity primary key,
    code text not null unique,
    type text not null check (type in ('sortie', 'retour_service', 'transfert', 'deplacement', 'retour_fournisseur', 'destruction', 'inventaire')),
    le timestamptz not null default now(),
    utilisateur text not null default coalesce(nullif(current_setting('stocks.utilisateur', true), ''), 'système'),
    etablissement_id bigint not null references etablissement,
    magasin_id bigint not null references magasin,
    magasin_destination_id bigint references magasin,
    uf_id bigint references uf,
    sejour text,
    fournisseur_id bigint references fournisseur
);
create index bon_magasin on bon (magasin_id, le);
create index bon_uf on bon (uf_id, le) where uf_id is not null;

-- Mouvements : seuls à faire varier le stock ; ne se modifient pas (correction par mouvement inverse).
create table mouvement (
    id bigint generated by default as identity primary key,
    code text not null unique,
    le timestamptz not null default now(),
    utilisateur text not null default coalesce(nullif(current_setting('stocks.utilisateur', true), ''), 'système'),
    type text not null check (type in ('reception', 'transfert', 'deplacement', 'sortie', 'retour_service', 'retour_fournisseur', 'destruction', 'inventaire_plus', 'inventaire_moins')),
    reception_id bigint references reception,
    bon_id bigint references bon,
    commande_ligne_id bigint references commande_ligne,
    retour_de_id bigint references mouvement,  -- réception renvoyée
    article_id bigint not null references article,
    lot text,
    numero_serie text,
    peremption date,
    gtin text check (gtin ~ '^[0-9]{8,14}$'),
    iud text,
    conditionnement_id bigint references conditionnement,
    nombre numeric(14,3) check (nombre > 0),  -- nombre de conditionnements
    contenance numeric(12,3) check (contenance > 0),  -- contenu du conditionnement, figé
    quantite numeric(14,3) not null check (quantite > 0),  -- en unités de stock
    magasin_source_id bigint references magasin,
    emplacement_source_id bigint references emplacement,
    proprietaire_id bigint references etablissement,  -- au départ
    magasin_destination_id bigint references magasin,
    emplacement_destination_id bigint references emplacement,
    proprietaire_destination_id bigint references etablissement,  -- à l'arrivée
    cession boolean not null default false,
    fournisseur_id bigint references fournisseur,
    prix_achat numeric(14,4) check (prix_achat >= 0),
    prix_unitaire numeric(14,4) check (prix_unitaire >= 0),
    valeur_unitaire numeric(14,4),
    uf_id bigint references uf,
    sejour text,
    prescripteur text,
    motif text,
    document text,
    hors_regle boolean not null default false,  -- règle des stupéfiants assouplie, avec motif
    reference_id bigint references reference,  -- produit passé
    -- Historique du PUMP : chaque mouvement qui le recalcule (réception, cession entre établissements, retour au
    -- fournisseur) note le PUMP de son propriétaire juste après lui : celui qui acquiert, ou celui qui renvoie.
    -- Le PUMP à une date est celui du dernier de ces mouvements (courbes, valeur passée du stock).
    pump_apres numeric(14,4),
    proprietaire_pump bigint generated always as (coalesce(proprietaire_destination_id, proprietaire_id)) stored,
    -- Médicament en sus : code de l'indication (I, S, N, C, ou R et D pour les accès dérogatoires). Seule colonne qui se
    -- complète après coup.
    indication text constraint mouvement_indication_forme check (indication ~ '^[ISNCRD][A-Z0-9]{6}$'),
    -- Renouvellement d'une dotation de stupéfiants : sur présentation de l'état récapitulatif d'administration du service
    -- (arrêté du 12 mars 2013, art. 3), et non pour un patient. La sortie en porte la référence (n° ou date).
    etat_administration text,
    -- Régime du stock touché : sans valeur par défaut, déduit du lot ou de la réception quand il n'est pas précisé.
    regime text not null check (regime in ('propre', 'depot', 'pret')),
    deposant_id bigint references fournisseur,
    pret_id bigint references reception,
    constraint mouvement_bon_numerote check ((type = 'reception') = (bon_id is null)),
    constraint mouvement_reception_numerotee check ((type = 'reception') = (reception_id is not null))
);
create index mouvement_article on mouvement (article_id, le);
create index mouvement_bon on mouvement (bon_id) where bon_id is not null;
create index mouvement_cession on mouvement (le) where cession;
create index mouvement_commande_ligne on mouvement (commande_ligne_id) where commande_ligne_id is not null;
create index mouvement_destination on mouvement (magasin_destination_id, le);
create index mouvement_hors_regle on mouvement (le) where hors_regle;
create index mouvement_lot on mouvement (article_id, lot) where lot is not null;
create index mouvement_pump on mouvement (article_id, proprietaire_pump, le) where pump_apres is not null;
create index mouvement_reception on mouvement (reception_id) where reception_id is not null;
create index mouvement_reference on mouvement (reference_id) where reference_id is not null;
create index mouvement_retour_de on mouvement (retour_de_id) where retour_de_id is not null;
create index mouvement_source on mouvement (magasin_source_id, le);
create index mouvement_regime on mouvement (deposant_id, le) where regime <> 'propre';
create index mouvement_pret on mouvement (pret_id) where pret_id is not null;
create index mouvement_sejour on mouvement (btrim(sejour)) where sejour is not null;  -- API FHIR : n° noté, sans ses espaces

-- Lots connus : une seule péremption par lot.
create table lot (
    id bigint generated by default as identity primary key,
    article_id bigint not null references article,
    gtin text check (gtin ~ '^[0-9]{8,14}$'),
    lot text not null,
    peremption date,
    cree_le timestamptz not null default now(),
    reference_id bigint references reference  -- produit qui l'a fait entrer
);
create unique index lot_cle on lot (article_id, coalesce(gtin, ''), lot);

-- Stock présent : une ligne par magasin, emplacement, article, propriétaire, lot, n° de série et péremption. Écrit uniquement par les mouvements.
-- Stock en dépôt et en prêt (DMI, matériel coûteux) : la détention physique se sépare de la propriété.
-- Chaque ligne de stock a un régime :
--   propre : acheté, appartient à l'établissement, valorisé au PUMP ;
--   depot  : dépôt-vente (consignation) d'un fournisseur, le déposant ; hors bilan, non valorisé. L'établissement
--            l'achète à la pose (sortie vers une UF), au tarif du déposant : c'est elle qui est à régulariser ;
--   pret   : prêt d'un fournisseur pour une intervention ; non valorisé, ce qui n'est pas posé lui est rendu.
-- Le même moteur fait tout (réception, transfert, déplacement, inventaire, retour) ; le régime suit le lot. Le PUMP ne se
-- calcule que sur le stock propre. Le type de produit dit s'il peut être en dépôt ou en prêt (DMI par défaut).
create table stock (
    id bigint generated by default as identity primary key,
    magasin_id bigint not null references magasin,
    emplacement_id bigint references emplacement,
    article_id bigint not null references article,
    proprietaire_id bigint not null references etablissement,
    lot text,
    numero_serie text,
    peremption date,
    quantite numeric(14,3) not null check (quantite >= 0),
    maj_le timestamptz not null default now(),
    regime text not null default 'propre' check (regime in ('propre', 'depot', 'pret')),
    deposant_id bigint references fournisseur,  -- fournisseur propriétaire (dépôt, prêt)
    pret_id bigint references reception,        -- le prêt d'où vient la ligne : deux kits au même lot ne se mélangent pas
    constraint stock_deposant check ((regime = 'propre') = (deposant_id is null)),
    constraint stock_pret check ((regime = 'pret') = (pret_id is not null))
);
create index stock_article on stock (article_id, magasin_id);
create unique index stock_ligne on stock (magasin_id, coalesce(emplacement_id, 0), article_id, proprietaire_id, regime, coalesce(deposant_id, 0),
    coalesce(pret_id, 0), coalesce(lot, ''), coalesce(numero_serie, ''), coalesce(peremption, 'infinity'::date));
create index stock_lot on stock (article_id, lot) where lot is not null;
create index stock_proprietaire on stock (proprietaire_id, article_id);
create index stock_regime on stock (deposant_id, article_id) where regime <> 'propre';
create index stock_serie on stock (article_id, numero_serie) where numero_serie is not null;

-- PUMP d'un article, par établissement propriétaire du stock.
create table valorisation (
    id bigint generated by default as identity primary key,
    etablissement_id bigint not null references etablissement,
    article_id bigint not null references article,
    pump numeric(14,4) not null default 0,
    maj_le timestamptz not null default now(),
    unique (etablissement_id, article_id)
);

-- Stock hybride (le même produit acheté et en dépôt au même endroit) : permis, mais encadré.
-- 1. Convention de dépôt : ce qu'un fournisseur laisse dans un magasin, produit par produit, avec la quantité convenue. Elle
--    donne le régime proposé à la réception, l'ordre de sortie, et l'écart entre le convenu et le présent.
-- 2. Ordre de sortie : quand rien ne dit lequel sort (ni lot, ni série, ni régime), l'achat sort d'abord, sauf si la
--    convention dit que le dépôt passe avant. La base tranche toujours ; l'écran peut choisir autre chose.
-- 3. Prêt reçu à l'avance pour une intervention (date prévue, commentaire libre, jamais d'identité de patient) : il attend sa
--    pose en stock, sans valeur ; ce qui n'est pas posé est rendu au fournisseur. La pose directe reste possible.
-- 4. Le besoin de commande ne compte que le stock acheté : le dépôt se complète par le fournisseur, pas par une commande.
create table convention_depot (
    id bigint generated by default as identity primary key,
    code text not null unique,
    fournisseur_id bigint not null references fournisseur,
    magasin_id bigint not null references magasin,
    date_debut date not null default current_date,
    date_fin date,
    ordre_sortie text not null default 'achat' check (ordre_sortie in ('achat', 'depot')),  -- ce qui sort d'abord
    document text,      -- n° du contrat du fournisseur
    observations text,
    actif boolean not null default true,
    constraint convention_depot_dates check (date_fin is null or date_fin >= date_debut)
);
create index convention_depot_magasin on convention_depot (magasin_id);

create table convention_depot_ligne (
    id bigint generated by default as identity primary key,
    convention_id bigint not null references convention_depot on delete cascade,
    reference_id bigint not null references reference,
    article_id bigint not null references article,  -- déduit du produit
    quantite numeric(14,3) not null check (quantite > 0),  -- convenue, en unités de stock
    unique (convention_id, reference_id)
);
create index convention_depot_ligne_reference on convention_depot_ligne (reference_id);
create index convention_depot_ligne_article on convention_depot_ligne (article_id);

-- ============================================================================
-- 2. Tables : référentiels officiels
-- ============================================================================

-- Version importée de chaque référentiel officiel.
create table ref_import (
    source text primary key,
    libelle text not null,
    version text,
    fichier text,
    lignes integer not null,
    importe_le timestamptz not null default now(),
    -- Import par différence : lignes nouvelles, changées, disparues du fichier (supprimées).
    ajoutees integer,
    modifiees integer,
    retirees integer
);

-- Classification ATC : 5 niveaux (A, A01, A01A, A01AA, A01AA01).
create table ref_atc (
    code text primary key,
    niveau smallint not null,
    libelle text not null,
    parent text
);

-- Présentations de médicaments (CIP).
create table ref_cip (
    cip13 text primary key,
    cip7 text,
    ucd7 text,
    cis text,
    specialite text,
    presentation text,
    libelle_atih text,
    forme text,
    voies text,
    titulaire text,
    etat text,
    commercialise text,
    taux text,
    prix numeric(12,2),
    recherche text generated always as (sans_accent(coalesce(specialite, '') || ' ' || coalesce(presentation, '') || ' ' || coalesce(titulaire, ''))) stored,
    agrement_collectivites boolean,  -- présentation agréée aux collectivités (achat possible par les établissements)
    surveillance_renforcee boolean   -- spécialité sous surveillance renforcée (triangle noir)
);
create index ref_cip_cip7 on ref_cip (cip7);
create index ref_cip_cis on ref_cip (cis);
create index ref_cip_specialite on ref_cip (lower(specialite));
create index ref_cip_ucd7 on ref_cip (ucd7);

-- Unités communes de dispensation (UCD).
create table ref_ucd (
    ucd7 text primary key,
    ucd13 text not null,
    libelle text not null,
    laboratoire text,
    listes text,
    prix_ht numeric(12,3),
    inscrit_le date,
    radie_le date,
    motif_fin text,
    dci text,
    code_atc text,
    en_sus boolean not null default false,  -- liste en sus du séjour
    en_sus_depuis date,
    recherche text generated always as (sans_accent(libelle || ' ' || coalesce(dci, '') || ' ' || coalesce(laboratoire, ''))) stored
);
create index ref_ucd_libelle on ref_ucd (lower(libelle));

-- Liste des produits et prestations (LPP).
create table ref_lpp (
    code text primary key,
    libelle text not null,
    chemin text,
    tarif numeric(12,2),
    tarif_depuis date,
    date_fin date,
    type_prestation text,
    indication text,
    en_sus boolean not null default false,  -- liste en sus du séjour
    en_sus_depuis date,
    chapitres text,  -- libellés de toute la branche de l'arborescence (recherche)
    recherche text
);
create index ref_lpp_libelle on ref_lpp (lower(libelle));

-- Arborescence de la LPP : chemin « 3.1.2.1.4.3 » (titre, sous-chapitres…).
create table ref_lpp_arbo (
    chemin text primary key,
    niveau smallint not null,
    libelle text not null
);

-- Répertoire des génériques de l'ANSM (CIS_GENER_bdpm.txt) : spécialités substituables d'un même groupe.
create table ref_generique (
    groupe integer not null,
    libelle text not null,
    cis text not null,
    type smallint not null,  -- 0 princeps, 1 générique, 2 complémentarité posologique, 4 substituable
    ordre integer,
    primary key (groupe, cis)
);
create index ref_generique_cis on ref_generique (cis);

-- Composition des spécialités (CIS_COMPO_bdpm.txt) : substances actives (SA) et fractions thérapeutiques (FT).
create table ref_composition (
    cis text not null,
    element text,
    code_substance text not null,
    substance text not null,
    dosage text,
    reference_dosage text,
    nature text not null,
    liaison integer
);
create index ref_composition_cis on ref_composition (cis);

-- Conditions de prescription et de délivrance (CIS_CPD_bdpm.txt) : plusieurs par spécialité.
create table ref_cpd (
    cis text not null,
    condition text not null,
    primary key (cis, condition)
);

-- Disponibilité des spécialités (CIS_CIP_Dispo_Spec.txt) : ruptures, tensions et arrêts publiés par l'ANSM. Sans
-- CIP 13, toutes les présentations commercialisées de la spécialité sont concernées.
create table ref_disponibilite (
    cis text not null,
    cip13 text,
    statut smallint not null,  -- 1 rupture de stock, 2 tension d'approvisionnement, 3 arrêt de commercialisation, 4 remise à disposition
    libelle text not null,
    debut date,
    mise_a_jour date,
    remise_dispo date,
    lien text
);
create index ref_disponibilite_cip13 on ref_disponibilite (cip13);
create index ref_disponibilite_cis on ref_disponibilite (cis);

-- Avis de la commission de la transparence de la HAS (CIS_HAS_SMR_bdpm.txt, CIS_HAS_ASMR_bdpm.txt), avec le lien
-- vers la page de l'avis (HAS_LiensPageCT_bdpm.txt, par code de dossier).
create table ref_avis_has (
    cis text not null,
    avis text not null check (avis in ('SMR', 'ASMR')),
    dossier text,
    motif text,
    date_avis date,
    valeur text,
    libelle text,
    lien text
);
create index ref_avis_has_cis on ref_avis_has (cis);

-- Médicaments d'intérêt thérapeutique majeur (CIS_MITM.txt) : obligations renforcées de stock et d'information en
-- cas de rupture.
create table ref_mitm (
    cis text primary key,
    code_atc text,
    denomination text,
    titulaire text,
    exploitant text,
    publie_le date,
    lien text
);

-- Dispositifs médicaux de la base européenne EUDAMED (fichier complet publié chaque jour par la Commission, mis à
-- jour par différence). Libellés des classes, législations et statuts : ceux d'EUDAMED, en français.
create table ref_eudamed (
    primary_di text primary key,
    basic_udi text,
    nom_commercial text,
    designation text,
    modele text,
    reference_fabricant text,
    fabricant text,
    srn text,  -- numéro d'enregistrement unique du fabricant (FR-MF-000004452)
    mandataire text,
    classe text,
    classe_dm text check (classe_dm in ('I', 'Is', 'Im', 'IIa', 'IIb', 'III')),
    legislation text,
    emdn text,  -- nomenclature européenne des dispositifs médicaux
    sterile boolean,
    implantable boolean,
    reutilisable boolean,
    latex boolean,
    actif boolean,  -- dispositif actif (alimenté)
    statut text,
    sur_le_marche boolean not null default true,
    unite_utilisation text,  -- IUD-ID de l'unité d'utilisation
    conditionnements text[],  -- IUD-ID des conditionnements (boîte, carton…)
    cles text[] generated always as (cles_di(primary_di, unite_utilisation, conditionnements)) stored,
    recherche text generated always as (sans_accent(coalesce(nom_commercial, '') || ' ' || coalesce(designation, '') || ' '
        || coalesce(modele, '') || ' ' || coalesce(reference_fabricant, '') || ' ' || coalesce(fabricant, ''))) stored,
    ajoute_le date,  -- apparu lors de la mise à jour de ce jour (vide : présent dès le premier chargement)
    modifie_le date  -- dernière mise à jour qui a changé ce dispositif
);
create index ref_eudamed_cles on ref_eudamed using gin (cles);
create index ref_eudamed_recherche on ref_eudamed using gin (recherche gin_trgm_ops);
create index ref_eudamed_reference on ref_eudamed (lower(reference_fabricant));

-- Réponse d'une source en ligne (GUDID, Open Facts, répertoire des entreprises) pour une clé (code-barres, recherche
-- d'entreprise) : gardée pour ne pas interroger deux fois, et pour montrer d'où vient une information. `trouve` faux :
-- la source ne connaît pas la clé.
create table ref_en_ligne (
    source text not null,
    cle text not null,
    trouve boolean not null,
    donnees jsonb,
    consulte_le timestamptz not null default now(),
    primary key (source, cle)
);

-- Indications des médicaments en sus (référentiel national : ATIH pour le MCO, ministère de la santé pour le SMR) et code
-- de l'indication sur les sorties : c'est lui, avec l'UCD et le séjour, qui ouvre la prise en charge en sus.
create table ref_indication (
    champ text not null check (champ in ('MCO', 'SMR')),
    code text not null,           -- I + 6 chiffres (MCO, valable aussi en SMR et en HAD), S + 6 chiffres (SMR)
    ucd7 text not null,           -- « * » : code valable pour tous (hors référentiel, recherche)
    libelle text not null,
    classe text,                  -- domaine (cancer, maladie rare…), quand la source le donne
    inscription text not null,    -- tel que publié : oui, non, ou * (renvoi de la source)
    debut date,
    fin date,
    primary key (champ, code, ucd7)
);
create index ref_indication_ucd7 on ref_indication (ucd7);

-- Indications des accès précoces (AAP), compassionnels (AAC) et du cadre de prescription compassionnelle (CPC), par UCD.
create table ref_acces_derogatoire (
    ucd7 text not null,
    code text not null,           -- N, C, R, D ou I, puis 6 caractères, tel que publié
    ucd13 text,
    produit text not null,
    libelle text not null,
    debut date,
    fin date,
    primary key (ucd7, code)
);

-- Médicaments coûteux de la HAD, hors liste en sus et hors accès dérogatoires (liste du ministère, publiée par l'ATIH).
create table ref_couteux_had (
    ucd7 text primary key,
    ucd13 text,
    libelle text not null,
    dci text,
    debut date
);

-- ============================================================================
-- 2. Tables : mises à jour des référentiels
-- ============================================================================

-- Mises à jour des référentiels officiels : le collecteur (outils/collecteur.py, un conteneur à part) télécharge les
-- fichiers publics, les lit et les envoie au serveur. Chaque nouvelle version est comparée à celle en place ; elle
-- attend la validation du pharmacien, ou s'applique d'office si le référentiel est réglé ainsi (les ruptures, par
-- défaut). Les articles, les tarifs des fournisseurs et le stock ne sont jamais touchés.

-- Sources vérifiées ensemble. Sans rythme : ses fichiers se déposent à la main.
create table collecte_source (
    source text primary key,
    libelle text not null,
    ordre smallint not null,
    actif boolean not null default true,
    rythme_jours smallint check (rythme_jours > 0),
    demandee_le timestamptz,      -- « Vérifier maintenant », ou fichier déposé
    en_cours_depuis timestamptz,
    verifiee_le timestamptz,
    erreur text,                  -- de la dernière vérification
    bilan text,
    -- Avancement de la vérification en cours, montré par une barre dans la page « Mises à jour ». Le collecteur signale le
    -- téléchargement, la lecture et l'envoi ; le serveur, la mise en place d'un très gros référentiel (EUDAMED).
    etape text check (etape in ('telechargement', 'lecture', 'envoi', 'comparaison', 'mise_en_place')),
    etape_detail text,         -- fichier, référentiel ou travail en cours
    etape_depuis timestamptz,  -- début de cette étape (temps restant)
    avance_le timestamptz,     -- dernier progrès constaté (import bloqué)
    fait bigint,               -- octets ou lignes traités, sur `total` ; vides : durée inconnue
    total bigint,
    lignes_envoyees bigint
);

-- Référentiels de chaque source, et façon de les appliquer.
create table collecte_referentiel (
    referentiel text primary key,
    source text not null references collecte_source,
    libelle text not null,
    ordre smallint not null,
    application text not null default 'validation' check (application in ('validation', 'auto'))
);

-- Fichiers attendus : ceux que le collecteur télécharge, et ceux à déposer (reconnus à leur nom).
create table collecte_fichier (
    motif text primary key,       -- expression régulière du nom entier, sans tenir compte des majuscules
    exemple text not null,
    sources text[] not null,      -- sources à relire quand il arrive
    automatique boolean not null,
    adresse text                  -- page où le prendre
);

-- Fichier déposé à la main, gardé le temps que le collecteur le prenne.
create table collecte_depot (
    id bigint generated always as identity primary key,
    nom text not null unique,
    contenu bytea not null,
    depose_le timestamptz not null default now()
);

-- Passage du collecteur (une seule ligne) : la page prévient s'il ne répond plus.
create table collecte_etat (
    seul boolean primary key default true check (seul),
    vu_le timestamptz
);

-- Versions reçues de chaque référentiel, et ce qui en a été décidé. Les lignes d'une version en attente sont dans la
-- table _attente_<référentiel>.
create table collecte_version (
    id bigint generated always as identity primary key,
    referentiel text not null references collecte_referentiel,
    libelle text not null,
    version text,
    fichier text,
    empreinte text,               -- du contenu : une version déjà vue (même écartée) ne revient pas
    lignes integer not null,
    ajoutees integer,
    modifiees integer,
    retirees integer,
    alerte text,                  -- à confirmer avant d'appliquer
    statut text not null check (statut in ('en_attente', 'appliquee', 'ecartee', 'remplacee')),
    recue_le timestamptz not null default now(),
    decidee_le timestamptz,
    decidee_par text              -- « automatique », « import », sinon l'utilisateur
);
create unique index collecte_version_attente on collecte_version (referentiel) where statut = 'en_attente';
create index collecte_version_referentiel on collecte_version (referentiel, id);

-- Ce qu'une version change pour nos propres produits.
create table collecte_changement (
    version_id bigint not null references collecte_version on delete cascade,
    reference_id bigint not null references reference on delete cascade,
    ordre smallint not null,
    champ text not null,
    avant text,
    apres text,
    primary key (version_id, reference_id, ordre)
);
create index collecte_changement_reference on collecte_changement (reference_id);

-- ============================================================================
-- 2. Tables : dossier patient
-- ============================================================================

-- Patients et séjours reçus du dossier patient (DPI) ou de la gestion administrative, par HL7 v2.5 (profil IHE PAM, extension
-- française 2.10). Ces fiches ne se saisissent pas : elles suivent les messages. On ne garde que ce qui sert à délivrer :
-- identité simple, n° de dossier, unité et lit ; ni adresse, ni téléphone, ni INS.

-- Connexion à un logiciel : un émetteur (MSH-3, MSH-4), un domaine d'identification (ses IPP, ses n° de dossier).
create table connexion (
    id bigint generated by default as identity primary key,
    code text not null unique,
    libelle text not null,
    etablissement_id bigint not null references etablissement,
    actif boolean not null default false,
    application text not null check (btrim(application) <> ''),  -- MSH-3 des messages reçus
    site text,                                                  -- MSH-4 ; vide : n'importe lequel
    autorite_ipp text,                                          -- CX-4 de l'IPP, si le message en porte plusieurs
    numero_sejour text not null default 'nda' check (numero_sejour in ('nda', 'venue')),
    uf_retenue text not null default 'hebergement' check (uf_retenue in ('hebergement', 'medicale', 'soins')),
    acquittement text not null default 'traitement' check (acquittement in ('traitement', 'reception')),
    systeme_ipp text,     -- FHIR : espace de noms des IPP et des n° de séjour (URI)
    systeme_sejour text,
    envoi_adresse text,   -- logiciel de facturation : où envoyer les DFT^P03 (MLLP)
    envoi_port integer check (envoi_port between 1 and 65535),
    envoi_application text,  -- MSH-5, MSH-6 des messages envoyés
    envoi_site text,
    constraint connexion_envoi_complet check ((envoi_adresse is null) = (envoi_port is null))
);
create unique index connexion_emetteur on connexion (upper(application), upper(coalesce(site, '')));

-- Jeton d'accès à l'API FHIR : montré une fois à sa création, seule son empreinte est gardée.
create table connexion_jeton (
    connexion_id bigint primary key references connexion on delete cascade,
    empreinte text not null unique,
    cree_le timestamptz not null default now()
);

-- Codes d'UF de l'émetteur et UF d'ici. Un code inconnu s'ajoute seul, sans UF : il reste à faire correspondre.
create table uf_externe (
    id bigint generated by default as identity primary key,
    connexion_id bigint not null references connexion on delete cascade,
    code_externe text not null check (btrim(code_externe) <> ''),
    libelle_externe text,
    uf_id bigint references uf,
    unique (connexion_id, code_externe)
);

create table patient (
    id bigint generated by default as identity primary key,
    connexion_id bigint not null references connexion,
    ipp text not null,
    nom_naissance text,
    nom_utilise text,
    prenom text,
    naissance date,
    sexe text check (sexe in ('F', 'M', 'O', 'U')),
    statut_identite text,            -- PID-32 : PROV, VALI…
    traits_le timestamptz,           -- date du dernier message qui les a donnés
    fusionne_dans_id bigint references patient check (fusionne_dans_id <> id),
    maj_le timestamptz not null default now(),
    unique (connexion_id, ipp)
);
create index patient_nom on patient (upper(nom_naissance), upper(prenom));

create table sejour (
    id bigint generated by default as identity primary key,
    connexion_id bigint not null references connexion,
    numero text not null,            -- celui qu'on note sur les sorties : dossier ou venue, selon la connexion
    nda text,
    venue text,
    patient_id bigint not null references patient,
    -- Le reste est déduit de ses mouvements (recalculer_sejour).
    etablissement_id bigint not null references etablissement,
    uf_id bigint references uf,
    classe text,                     -- I hospitalisé, O externe, E urgences, R séances
    statut text not null default 'prevu' check (statut in ('prevu', 'en_cours', 'sorti', 'annule')),
    entree_le timestamptz,
    sortie_le timestamptz,
    chambre text,
    lit text,
    entree_declaree timestamptz,     -- PV1-44, quand l'admission elle-même n'a pas été reçue
    maj_le timestamptz not null default now(),
    unique (connexion_id, numero)
);
create index sejour_patient on sejour (patient_id);
create index sejour_numero on sejour (numero);

-- Mouvements d'un séjour (segment ZBE) : insérés, corrigés ou annulés, dans n'importe quel ordre.
create table sejour_mouvement (
    id bigint generated by default as identity primary key,
    sejour_id bigint not null references sejour on delete cascade,
    identifiant text not null,       -- ZBE-1
    evenement text not null,         -- A01, A02, A03… celui d'origine
    le timestamptz not null,
    nature text,                     -- ZBE-9
    classe text,
    uf_hebergement text,             -- codes de l'émetteur
    uf_medicale text,
    uf_soins text,
    chambre text,
    lit text,
    annule boolean not null default false,
    message_le timestamptz not null, -- date du dernier message qui l'a décrit
    unique (sejour_id, identifiant)
);

-- Messages échangés. Le contenu porte une identité : il s'efface avec la ligne après quelques jours (réglage).
create table message_hl7 (
    id bigint generated by default as identity primary key,
    le timestamptz not null default now(),
    sens text not null check (sens in ('entrant', 'sortant')),
    connexion_id bigint references connexion on delete cascade,
    type text,
    identifiant text,                -- MSH-10
    statut text not null check (statut in ('traite', 'ignore', 'erreur', 'refuse', 'a_envoyer', 'envoye')),
    detail text,
    essais integer not null default 1,
    contenu text not null
);
create index message_hl7_identifiant on message_hl7 (connexion_id, identifiant);
create index message_hl7_statut on message_hl7 (statut, id) where statut in ('erreur', 'a_envoyer');

-- ============================================================================
-- 2. Tables : facturation des produits en sus
-- ============================================================================

-- N° de facture d'un séjour, donné par le logiciel de facturation : demandé par les FICHCOMP de la HAD privée. Un séjour
-- facturé en plusieurs fois a un n° par période.
create table facture_sejour (
    etablissement_id bigint not null references etablissement,
    sejour text not null,
    du date not null,
    au date not null check (au >= du),
    facture text not null constraint facture_sejour_forme check (facture ~ '^[0-9]{1,9}$' and facture !~ '^0+$'),
    primary key (etablissement_id, sejour, du)
);

-- Enregistrements des FICHCOMP (classeurs « formats_mco_2026 », « formats_smr_2026 » et « formats_had_2026_0 » de l'ATIH) : champs dans l'ordre, [nom, taille]. Un nouveau format s'ajoute avec sa date d'effet.
-- Sans format pour son activité et son secteur, une délivrance passe par la facture du séjour (RSF H, bordereau S3404).
create table fichcomp_format (
    activite text not null check (activite in ('MCO', 'SMR', 'HAD')),
    secteur text not null check (secteur in ('ex_dg', 'ex_oqn')),
    rubrique text not null check (rubrique in ('liste', 'liste_smr', 'derogatoire', 'couteux', 'dmi')),
    depuis date not null,
    type text not null check (type ~ '^[0-9]{2}$'),
    libelle text not null,
    indication text not null check (indication in ('obligatoire', 'facultative', 'absente')),
    champs jsonb not null,
    primary key (activite, secteur, rubrique, depuis)
);

-- Ce qui est parti à la facturation pour chaque sortie : une quantité positive est facturée, une négative créditée. La somme dit
-- ce que le logiciel de facturation sait ; l'envoi suivant ne porte que la différence (retour, indication corrigée).
create table facturation_envoi (
    id bigint generated by default as identity primary key,
    mouvement_id bigint not null references mouvement,
    le timestamptz not null default now(),
    connexion_id bigint not null references connexion,
    message_id bigint references message_hl7 on delete set null,
    indication text not null,
    quantite_m bigint not null check (quantite_m <> 0),  -- millièmes
    prix_u bigint not null                               -- TTC, millionièmes d'euro
);
create index facturation_envoi_mouvement on facturation_envoi (mouvement_id);

-- ============================================================================
-- 2. Tables : comptes et profils
-- ============================================================================

-- Comptes, profils, sessions et programmes : qui agit, et ce qu'il peut faire.
-- Les droits sont ceux du serveur (`src/socle/droit.rs`), désignés par leur nom ; un profil les réunit, un compte reçoit des profils.
-- Les empreintes (mots de passe, jetons) sont dans des tables à part, que le journal ne suit pas.
create table compte (
    id bigint generated by default as identity primary key,
    identifiant text not null unique
        constraint compte_identifiant_forme check (identifiant ~ '^[a-z0-9][a-z0-9._-]{1,39}$'),
    nom text not null check (btrim(nom) <> ''),
    prenom text,
    actif boolean not null default true,
    fin_le date,                    -- dernier jour où l'on peut se connecter (remplaçant, stagiaire)
    -- Qui vérifie le mot de passe : nous, ou un annuaire du client (OIDC, LDAP), où la personne est désignée par `reference_externe`.
    origine text not null default 'local',
    reference_externe text,
    cree_le timestamptz not null default now(),
    unique (origine, reference_externe),
    constraint compte_origine check (origine in ('local', 'oidc', 'ldap') and (origine <> 'local' or reference_externe is null))
);

create table compte_secret (
    compte_id bigint primary key references compte,
    empreinte text not null,        -- Argon2id
    provisoire boolean not null,    -- à changer à la première connexion
    change_le timestamptz not null default now()
);

create table profil (
    id bigint generated by default as identity primary key,
    libelle text not null unique check (btrim(libelle) <> ''),
    description text,
    tous_droits boolean not null default false  -- y compris ceux que le logiciel ajoutera ; livré, ne se modifie pas
);

create table profil_droit (
    id bigint generated by default as identity primary key,
    profil_id bigint not null references profil on delete cascade,
    droit text not null,
    unique (profil_id, droit)
);

-- Un profil donné à un compte, sur un périmètre : partout, ou un lieu (`perimetre_id`). Ce qu'il ouvre : `portee`.
create table compte_profil (
    id bigint generated by default as identity primary key,
    compte_id bigint not null references compte,
    profil_id bigint not null references profil,
    perimetre text not null default 'partout',
    perimetre_id bigint,
    unique nulls not distinct (compte_id, profil_id, perimetre, perimetre_id),
    constraint compte_profil_perimetre check (
        perimetre in ('partout', 'entite_juridique', 'etablissement', 'pui', 'magasin') and (perimetre = 'partout') = (perimetre_id is null))
);

create table session (
    id bigint generated by default as identity primary key,
    compte_id bigint not null references compte,
    empreinte text not null unique,
    ouverte_le timestamptz not null default now(),
    vue_le timestamptz not null default now()
);
create index session_compte on session (compte_id);

-- Essais de mot de passe ratés, par identifiant tapé, qu'il existe ou non (son empreinte : on y tape parfois son mot de passe).
create table essai_connexion (
    identifiant text primary key,
    echecs integer not null default 1,
    dernier timestamptz not null default now(),
    attendre_jusqu_a timestamptz
);

-- Programmes reliés : chacun n'a que le droit de son travail, tenu par le serveur d'après `genre`.
create table programme (
    id bigint generated by default as identity primary key,
    genre text not null check (genre in ('collecteur', 'dossier_patient')),
    libelle text not null unique check (btrim(libelle) <> ''),
    actif boolean not null default true
);

create table programme_jeton (
    programme_id bigint primary key references programme on delete cascade,
    empreinte text not null unique,
    cree_le timestamptz not null default now(),
    vu_le timestamptz
);

-- ============================================================================
-- 3. Données de référence
-- ============================================================================

insert into parametre (cle, libelle, valeur, genre, choix, aide, groupe, ordre) values
    ('nom_installation', 'Nom affiché', 'Pharmacie et économat', 'texte', null, 'Nom du groupe ou de l''installation, affiché en haut de chaque page.', 'Général', 1),
    ('fenetres_par_dessus_max', 'Fenêtres par-dessus, au plus', '3', 'entier', null,
     'Pendant une saisie, une fiche s''ouvre dans une fenêtre par-dessus la page ; depuis celle-ci, une autre, et ainsi de suite. Au-delà de ce nombre, la page demandée remplace la fenêtre du dessus. Une fiche déjà ouverte en dessous n''est jamais rouverte : on y revient.', 'Général', 2),
    ('alerte_peremption_mois', 'Alerte de péremption (mois)', '3', 'entier', null, 'Un lot qui périme dans ce délai est signalé (vue du stock).', 'Stock', 1),
    ('alerte_conservation', 'Alerte de conservation', 'oui', 'booleen', null, 'Prévenir quand un article ambiant entre dans un frigo, ou un article réfrigéré ailleurs.', 'Stock', 2),
    ('controle_stupefiants_defaut', 'Contrôle des stupéfiants d''une nouvelle PUI', 'strict', 'choix', '{strict,souple}', 'Réglage proposé à la création d''une PUI ; chaque PUI le change ensuite.', 'Stupéfiants', 1),
    ('commande_stupefiants_a_part', 'Commander les stupéfiants à part', 'non', 'booleen', null,
     'Oui : une commande contient soit des stupéfiants, soit d''autres produits, jamais les deux. Non : ils se commandent avec le reste et figurent à part sur le bon de commande.', 'Achats', 1),
    ('ecart_prix_alerte', 'Écart de prix à confirmer (%)', '20', 'entier', null, 'Un tarif, un prix commandé ou un prix reçu qui s''écarte davantage du prix connu doit être confirmé. 0 : jamais.', 'Achats', 2),
    ('commande_suivre_envoi', 'Suivre l''envoi des bons de commande', 'oui', 'booleen', null,
     'Une commande validée attend d''être envoyée au fournisseur avant d''être attendue en livraison. Non : validée vaut envoyée (commandes transmises d''office).', 'Achats', 3),
    ('reappro_periode_jours', 'Consommation moyenne sur (jours)', '90', 'entier', null,
     'Période sur laquelle se calcule la consommation moyenne par jour d''un article (sorties et transferts vers d''autres magasins, moins les retours de service). Un article plus récent se compte depuis sa première entrée.', 'Achats', 4),
    ('reappro_couverture_jours', 'Jours à couvrir par commande', '30', 'entier', null,
     'Une commande couvre ce nombre de jours de consommation, en plus du délai de livraison et de la sécurité. Se règle aussi par fournisseur (fréquence de ses commandes) et par article dans un magasin.', 'Achats', 5),
    ('reappro_securite_jours', 'Stock de sécurité (jours)', '7', 'entier', null,
     'Jours de consommation gardés en réserve. Un article est à commander quand son stock (avec ce qui est déjà commandé) ne couvre plus le délai de livraison et la sécurité.', 'Achats', 6),
    ('consultation_en_ligne', 'Consulter les sources en ligne', 'oui', 'booleen', null,
     'Pour un code-barres inconnu des référentiels importés : GUDID (dispositifs, États-Unis), Open Beauty Facts, Open Products Facts, '
     'Open Food Facts ; pour un fournisseur : répertoire des entreprises (INSEE). Seuls le code ou le nom cherché sont envoyés.', 'Sources en ligne', 1),
    ('contact_en_ligne', 'Contact donné aux sources en ligne', 'non renseigné', 'texte', null,
     'Adresse électronique de l''exploitant, transmise dans l''en-tête des requêtes (Open Facts la demande pour joindre un utilisateur abusif).',
     'Sources en ligne', 2),
    ('cache_en_ligne_jours', 'Durée de conservation des réponses (jours)', '30', 'entier', null,
     'Une réponse plus ancienne est redemandée à la source.', 'Sources en ligne', 3),
    ('collecte_active', 'Vérifier automatiquement les sources', 'non', 'booleen', null,
     'Le collecteur vérifie chaque source officielle à son rythme. « Non » : seulement à la demande (« Vérifier maintenant »).', 'Mises à jour des référentiels', 1),
    ('collecte_heure', 'Heure de vérification', '5', 'entier', null,
     'De 0 à 23 : les vérifications du jour commencent à partir de cette heure.', 'Mises à jour des référentiels', 2),
    ('collecte_baisse_max', 'Baisse anormale (%)', '20', 'entier', null,
     'Une nouvelle version qui perd plus de lignes que ce pourcentage ne s''applique jamais d''office : elle attend une confirmation.', 'Mises à jour des référentiels', 3),
    ('indication_en_sus', 'Indication des médicaments en sus', 'signaler', 'choix', '{signaler,obligatoire,non}',
     'À la sortie d''un médicament en sus vers une UF de MCO, SMR ou HAD. Signaler : le séjour ou l''indication qui manque est rappelé à la relecture, et l''indication se complète après coup (page « Produits en sus délivrés »). Obligatoire : la sortie est refusée sans eux. Non : rien n''est demandé.',
     'Produits en sus', 1),
    ('prix_en_sus', 'Prix facturé des produits en sus', 'achat', 'choix', '{achat,pump}',
     'Achat : prix de la réception du lot délivré (sans elle, dernier prix payé). Pump : prix moyen pondéré au moment de la sortie. Hors taxes dans le stock, TTC dans les fichiers.',
     'Produits en sus', 2),
    ('tva_en_sus', 'TVA par défaut des médicaments en sus (%)', '2,1', 'texte', null,
     'Pour un produit dont aucun prix fournisseur ne donne le taux.', 'Produits en sus', 3),
    ('fichcomp_regroupement', 'Lignes des fichiers de facturation', 'administration', 'choix', '{administration,sejour}',
     'Administration : une ligne par jour, séjour, UCD et indication. Sejour : une seule ligne par séjour, UCD et indication, à la date de la dernière délivrance. Se change aussi au moment de l''export.',
     'Produits en sus', 4),
    ('sejour_connu', 'Séjour inconnu du dossier patient', 'signaler', 'choix', '{signaler,obligatoire,non}',
     'Pour un établissement relié à son dossier patient. Signaler : un n° que le dossier patient n''a pas envoyé est signalé à la saisie. Obligatoire : la sortie est refusée. Non : rien n''est vérifié.',
     'Dossier patient', 1),
    ('hl7_conservation_jours', 'Conservation des messages (jours)', '30', 'entier', null,
     'Les messages contiennent l''identité des patients : passé ce délai, ils sont effacés. Les patients et les séjours restent.',
     'Dossier patient', 3),
    ('tva_dmi_en_sus', 'TVA par défaut des DMI en sus (%)', '5,5', 'texte', null,
     'Pour un dispositif dont aucun prix fournisseur ne donne le taux ; la page des fichiers le signale alors.', 'Produits en sus', 5),
    ('sejour_dates', 'Sortie hors des dates du séjour', 'signaler', 'choix', '{signaler,bloquer,non}',
     'Délivrance avant l''entrée du patient, après sa sortie, ou pour un séjour seulement prévu (au jour près). Signaler : un avertissement à la saisie et à la relecture du bon. Bloquer : la sortie est refusée. Non : rien n''est vérifié.',
     'Dossier patient', 2),
    ('session_inactivite_min', 'Déconnexion sans activité (minutes)', '30', 'entier', null,
     'De 5 à 720. Le poste demande alors de nouveau le mot de passe, sans perdre la saisie en cours.', 'Connexion', 1),
    ('session_duree_h', 'Durée maximale d''une connexion (heures)', '12', 'entier', null,
     'De 1 à 24. Passé ce délai, le mot de passe est demandé de nouveau, même sur un poste qui sert.', 'Connexion', 2);

insert into nature (code, libelle, sigle, circuit, champs_medicament, champs_dm, tracabilite_minimale, sortie_nominative, lot_entree, lot_sortie, serie_entree, serie_sortie, peremption_entree, peremption_sortie, ordre, couleur, references_multiples, depot_pret) values
    ('medicament', 'Médicament', 'Méd.', 'pharmacie', true, false, 'aucune', 'facultative', 'facultatif', 'facultatif', 'sans_objet', 'sans_objet', 'obligatoire', 'facultatif', 1, 'bleu', true, false),
    ('dm', 'Dispositif médical', 'DM', 'pharmacie', false, true, 'aucune', 'facultative', 'facultatif', 'facultatif', 'sans_objet', 'sans_objet', 'facultatif', 'sans_objet', 2, 'cyan', true, false),
    ('dmi', 'DMI', 'DMI', 'pharmacie', false, true, 'lot_ou_serie', 'obligatoire', 'obligatoire', 'obligatoire', 'facultatif', 'facultatif', 'obligatoire', 'facultatif', 3, 'violet', false, true),
    ('economat', 'Économat', 'Éco.', 'economat', false, false, 'aucune', 'facultative', 'sans_objet', 'sans_objet', 'sans_objet', 'sans_objet', 'sans_objet', 'sans_objet', 4, 'ocre', true, false);

insert into role_magasin (code, libelle, type, ordre) values
    ('reserve',       'Réserve de pharmacie',   'pui',      1),
    ('depot',         'Dépôt de pharmacie',     'pui',      2),
    ('economat',      'Magasin d''économat',    'economat', 3),
    ('armoire',       'Armoire de service',     'service',  4),
    ('arsenal',       'Arsenal',                'service',  5),
    ('depot_antenne', 'Dépôt d''antenne (HAD)', 'service',  6);

insert into type_emplacement (code, libelle, conservation, securise_stupefiants, nature, ordre) values
    ('frigo',       'Frigo',                  'refrigere', false, null,  1),
    ('congelateur', 'Congélateur',            'congele',   false, null,  2),
    ('coffre',      'Coffre des stupéfiants', null,        true,  null,  3),
    ('dmi',         'Réserve des DMI',        null,        false, 'dmi', 4);

insert into forme_conditionnement (libelle, ordre, niveau) values
    ('Boîte',     10,  1),
    ('Carton',    20,  2),
    ('Sachet',    30,  1),
    ('Paquet',    40,  1),
    ('Étui',      50,  1),
    ('Plaquette', 60,  1),
    ('Flacon',    70,  1),
    ('Rouleau',   80,  1),
    ('Bidon',     90,  1),
    ('Colis',     100, 2),
    ('Lot',       110, 2),
    ('Palette',   120, 3);

insert into compteur (entite, variante, prefixe, longueur) values
    ('referentiel',      '',                   'REF', 3),
    ('pui',              '',                   'PUI', 3),
    ('entite_juridique', '',                   'EJ',  3),
    ('etablissement',    '',                   'ETB', 3),
    ('pole',             '',                   'POL', 3),
    ('service',          '',                   'SRV', 4),
    ('uf',               '',                   'UF',  4),
    ('magasin',          '',                   'MAG', 3),
    ('emplacement',      '',                   'EMP', 5),
    ('famille',          '',                   'FAM', 4),
    ('article',          'medicament',         'MED', 6),
    ('article',          'dm',                 'DM',  6),
    ('article',          'dmi',                'DMI', 6),
    ('article',          'economat',           'ECO', 6),
    ('fournisseur',      '',                   'FRN', 5),
    ('source_externe',   '',                   'SRC', 3),
    ('nature',           '',                   'NAT', 3),
    ('role_magasin',     '',                   'ROL', 3),
    ('commande',         '',                   'CDE', 6),
    ('reception',        '',                   'REC', 6),
    ('bon',              'sortie',             'SOR', 6),
    ('bon',              'retour_service',     'RSV', 6),
    ('bon',              'transfert',          'TRF', 6),
    ('bon',              'deplacement',        'DEP', 6),
    ('bon',              'retour_fournisseur', 'RTF', 6),
    ('bon',              'destruction',        'DES', 6),
    ('bon',              'inventaire',         'INV', 6),
    ('mouvement',        '',                   'MVT', 8),
    ('reference',        '',                   'PRD', 6),
    ('type_emplacement', '',                   'TEM', 3),
    ('statut_article',   '',                   'STA', 3),
    ('connexion',        '',                   'CNX', 3),
    ('metier',           '',                   'MET', 3),
    ('convention_depot', '',                   'CDP', 4);

insert into statut_article (code, libelle, commandable, receptionnable, delivrable, remplacement, archive, ordre) values
    ('actif',        'Actif',                      true,  true,  true,  false, false, 1),
    ('referencement','En cours de référencement',  false, false, false, false, false, 2),
    ('remplacement', 'En remplacement',            false, true,  true,  true,  false, 3),
    ('dereference',  'Déréférencé (stock à épuiser)', false, true, true, false, false, 4),
    ('suspendu',     'Suspendu',                   false, true,  false, false, false, 5),
    ('archive',      'Archivé',                    false, false, false, false, true,  6);

insert into metier (code, libelle, description, menu, ordre) values
    ('tous', 'Tous les métiers', 'Tout le logiciel, sans tri : pharmacie et économat, tous les types de produits.', 'complet', 1),
    ('pui', 'Pharmacie (PUI)', 'Médicaments, DM et DMI : achats, réception, stock, délivrance, stupéfiants, produits en sus.', 'pharmacie', 2),
    ('economat', 'Économat', 'Entretien, droguerie et consommables : achats, réception, stock, distribution aux services.', 'economat', 3),
    ('bloc', 'Bloc opératoire', 'DM et DMI de l''arsenal : stock, inventaire, poses, traçabilité. Les commandes passent par la pharmacie.', 'bloc', 4),
    ('compta', 'Comptabilité', 'Valeur du stock au PUMP, cessions entre établissements, achats, comptes comptables.', 'comptabilite', 5),
    ('cac', 'Commissaire aux comptes', 'Valeur du stock, mouvements, cessions et inventaires, pour l''audit des comptes.', 'comptabilite', 6);
insert into metier_nature (metier_id, nature)
select m.id, n.nature from metier m
  join (values ('pui', 'medicament'), ('pui', 'dm'), ('pui', 'dmi'), ('economat', 'economat'), ('bloc', 'dm'), ('bloc', 'dmi')) n(metier, nature)
    on n.metier = m.code;
insert into metier_role (metier_id, role)
select m.id, r.role from metier m
  join (values ('pui', 'reserve'), ('pui', 'depot'), ('economat', 'economat'), ('bloc', 'arsenal')) r(metier, role)
    on r.metier = m.code;

insert into collecte_source (source, libelle, ordre, rythme_jours) values
    ('bdpm', 'BDPM (ANSM, HAS)', 1, 1),
    ('ucd', 'UCD et liste en sus', 2, 1),
    ('indications', 'Indications de la liste en sus', 3, 7),
    ('lpp', 'LPP et liste en sus', 4, 1),
    ('eudamed', 'EUDAMED', 5, 7),
    ('atc', 'Classification ATC', 6, null),
    ('hors_liste', 'Accès dérogatoires et coûteux de la HAD', 7, 7);

insert into collecte_referentiel (referentiel, source, libelle, ordre, application) values
    ('ref_disponibilite', 'bdpm', 'Ruptures et tensions', 1, 'auto'),
    ('ref_cip', 'bdpm', 'Présentations (CIP) et prix publics', 2, 'validation'),
    ('ref_cpd', 'bdpm', 'Conditions de délivrance', 3, 'validation'),
    ('ref_generique', 'bdpm', 'Répertoire des génériques', 4, 'validation'),
    ('ref_composition', 'bdpm', 'Composition', 5, 'validation'),
    ('ref_avis_has', 'bdpm', 'Avis de la HAS (SMR, ASMR)', 6, 'validation'),
    ('ref_mitm', 'bdpm', 'Intérêt thérapeutique majeur', 7, 'validation'),
    ('ref_ucd', 'ucd', 'UCD, prix et liste en sus', 8, 'validation'),
    ('ref_indication', 'indications', 'Indications des médicaments en sus', 9, 'validation'),
    ('ref_lpp', 'lpp', 'LPP, tarifs et liste en sus', 10, 'validation'),
    ('ref_lpp_arbo', 'lpp', 'Arborescence de la LPP', 11, 'validation'),
    ('ref_eudamed', 'eudamed', 'Dispositifs médicaux (IUD)', 12, 'auto'),
    ('ref_atc', 'atc', 'Classes ATC', 13, 'validation'),
    ('ref_acces_derogatoire', 'hors_liste', 'Accès précoces et compassionnels (AAP, AAC, CPC)', 14, 'validation'),
    ('ref_couteux_had', 'hors_liste', 'Médicaments coûteux de la HAD', 15, 'validation');

insert into collecte_fichier (motif, exemple, sources, automatique, adresse) values
    ('(CIS_[A-Za-z_]*bdpm|CIS_CIP_Dispo_Spec|CIS_MITM|HAS_LiensPageCT_bdpm)\.txt', 'CIS_bdpm.txt, CIS_CIP_bdpm.txt…', '{bdpm}', true, 'https://base-donnees-publique.medicaments.gouv.fr/telechargement'),
    ('ref_cip_\d{4}\.xlsx', 'ref_cip_2026.xlsx', '{bdpm}', false, 'https://www.atih.sante.fr/'),
    ('ref_ucd_\d{4}\.xlsx', 'ref_ucd_2026.xlsx', '{ucd,bdpm}', false, 'https://www.atih.sante.fr/'),
    ('ucd-dbf-\d+\.zip', 'ucd-dbf-00815.zip', '{ucd}', true, 'https://www.data.gouv.fr/datasets/codage-nomenclature-medicament-ucd'),
    ('Historique liste UCD en sus \d+\.xlsx?', 'Historique liste UCD en sus 112026.xls', '{ucd}', true, 'https://www.atih.sante.fr/unites-communes-de-dispensation-prises-en-charge-en-sus'),
    ('lpp-dbf-\d+\.zip', 'lpp-dbf-00914.zip', '{lpp}', true, 'https://www.data.gouv.fr/datasets/codage-nomenclature-lpp'),
    ('arborescencecodelpp\.xlsx', 'arborescencecodelpp.xlsx', '{lpp}', true, 'https://www.data.gouv.fr/datasets/arborescence-de-la-lpp'),
    ('Historique liste LPP en sus \d+\.xlsx?', 'Historique liste LPP en sus 112026.xls', '{lpp}', true, 'https://www.atih.sante.fr/dispositifs-medicaux-pris-en-charge-en-sus'),
    ('eudamed-udi-full\.json\.gz', 'eudamed-udi-full.json.gz', '{eudamed}', true, null),
    ('NB_\d{4}_atc[1-5]\.CSV\.gz', 'NB_2025_atc1.CSV.gz à NB_2025_atc5.CSV.gz', '{atc}', false, 'https://www.data.gouv.fr/datasets/open-medic-base-complete-sur-les-depenses-de-medicaments-interregimes'),
    ('REFERENTIEL_UCD_INDICATION_LES_COMPLET_RTU_\d{6}\.csv', 'REFERENTIEL_UCD_INDICATION_LES_COMPLET_RTU_112026.csv', '{indications}', true,
     'https://www.atih.sante.fr/unites-communes-de-dispensation-prises-en-charge-en-sus'),
    ('Referentiel LES SMR \d+\.xlsx', 'Referentiel LES SMR 112026.xlsx', '{indications}', true,
     'https://sante.gouv.fr/referentiel-des-indications-des-specialites-pharmaceutiques-inscrites-sur-la-liste-en-sus'),
    ('lst_ref_fichcomp_aap_aac_medatu_\d{6}\.csv', 'lst_ref_fichcomp_aap_aac_medatu_112026.csv', '{hors_liste}', true,
     'https://www.atih.sante.fr/medicament-en-aap-aac-et-cpc-ex-atu-et-post-atu'),
    ('fichcomp_had_\d{4}_vdef_\d{4}\.xlsx', 'fichcomp_had_2026_vdef_0204.xlsx', '{hors_liste}', true,
     'https://www.atih.sante.fr/recueillir-les-donnees/guides-et-documentations/specialites-pharmaceutiques-en-had-2026');

insert into collecte_etat default values;

insert into fichcomp_format (activite, secteur, rubrique, depuis, type, libelle, indication, champs)
select v.a, v.s, v.r, '2024-03-01', v.t, v.l, v.i, case v.f
    when 'dg' then '[["finess",9],["type",2],["sejour",20],["date",8],["ucd",15],["nombre",10],["montant",10],["centre",1],["indication",7],["vide",23]]'
    when 'dg_couteux' then '[["finess",9],["type",2],["sejour",20],["date",8],["ucd",15],["nombre",10],["montant",10],["centre",1],["vide",30]]'
    when 'oqn' then '[["finess",9],["type",2],["entree",9],["facture",9],["date",8],["ucd",15],["nombre",10],["montant",10],["centre",1],["indication",7],["vide",23]]'
    when 'oqn_couteux' then '[["finess",9],["type",2],["entree",9],["facture",9],["date",8],["ucd",15],["nombre",10],["montant",10],["centre",1],["vide",30]]'
    when 'smr' then '[["finess",9],["type",2],["sejour",20],["date",8],["ucd",15],["nombre",10],["montant",10],["indication",7],["vide",23]]'
  end::jsonb
  from (values
    ('MCO', 'ex_dg',  'liste',       '06', 'LES',       'obligatoire', 'dg'),
    ('MCO', 'ex_dg',  'derogatoire', '09', 'MED AP-AC', 'obligatoire', 'dg'),
    ('HAD', 'ex_dg',  'liste',       '06', 'LES',       'obligatoire', 'dg'),
    ('HAD', 'ex_dg',  'derogatoire', '09', 'MED AP-AC', 'obligatoire', 'dg'),
    ('HAD', 'ex_dg',  'couteux',     '11', 'MCHL',      'absente',     'dg_couteux'),
    ('HAD', 'ex_oqn', 'derogatoire', '09', 'MED AP-AC', 'obligatoire', 'oqn'),
    ('HAD', 'ex_oqn', 'couteux',     '11', 'MCHL',      'absente',     'oqn_couteux'),
    ('SMR', 'ex_dg',  'liste',       '17', 'LES',       'facultative', 'smr'),
    ('SMR', 'ex_dg',  'derogatoire', '18', 'MED AP-AC', 'facultative', 'smr'),
    ('SMR', 'ex_dg',  'liste_smr',   '19', 'LES SMR',   'facultative', 'smr')) v(a, s, r, t, l, i, f);
insert into fichcomp_format (activite, secteur, rubrique, depuis, type, libelle, indication, champs) values
    ('MCO', 'ex_dg', 'dmi', '2024-03-01', '02', 'DMI', 'absente',
     '[["finess",9],["type",2],["sejour",20],["vide",10],["date",8],["vide",8],["lpp",15],["nombre_entier",10],["montant",10]]');

-- Profils livrés : des modèles, que chaque client modifie (voir docs/profils_et_droits.md).
insert into profil (libelle, description, tous_droits) values
    ('Tous les droits', 'Tout le logiciel, y compris ce qui y sera ajouté.', true);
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
-- 4. Règles : codes et journal
-- ============================================================================

-- Code attribué par le compteur à la création, jamais modifié ensuite. Sans compteur, la base en crée un.
create function attribuer_code() returns trigger language plpgsql as $_$
declare
    ligne   jsonb := to_jsonb(new);
    v       text := coalesce(ligne ->> 'nature', ligne ->> 'type', '');
    etab    bigint := (ligne ->> 'etablissement_id')::bigint;
    cpt     compteur%rowtype;
    numero  bigint;
    essai   text;
    pris    boolean;
begin
    if tg_op = 'UPDATE' then
        if new.code is distinct from old.code then
            raise exception 'Le code d''une fiche ne se modifie pas';
        end if;
        return new;
    end if;
    for i in 1 .. 2 loop
        select * into cpt from compteur
         where entite = tg_table_name and actif and variante in (v, '')
           and (etablissement_id is null or etablissement_id = etab)
         order by (etablissement_id is not null) desc, (variante <> '') desc
         limit 1
         for update;
        exit when found;
        -- Aucun compteur : on crée le compteur général du fichier (préfixe modifiable ensuite).
        insert into compteur (entite, variante, prefixe, longueur)
        values (tg_table_name, '', upper(left(regexp_replace(tg_table_name, '[^a-z]', '', 'g'), 3)), 5)
        on conflict do nothing;
        -- Le compteur général existait mais inactif : on le réactive plutôt que de bloquer la création.
        update compteur set actif = true
         where entite = tg_table_name and variante = '' and etablissement_id is null;
    end loop;
    loop
        update compteur set prochain = prochain + 1 where id = cpt.id returning prochain - 1 into numero;
        essai := cpt.prefixe || lpad(numero::text, cpt.longueur, '0');
        execute format('select exists (select 1 from %I where code = $1)', tg_table_name) into pris using essai;
        exit when not pris;
    end loop;
    new.code := essai;
    return new;
end $_$;
do $$
declare
    t text;
begin
    foreach t in array array[
        'nature', 'role_magasin', 'entite_juridique', 'pui', 'etablissement', 'pole', 'service', 'uf', 'magasin',
        'emplacement', 'fournisseur', 'source_externe', 'referentiel', 'famille', 'article', 'reference', 'commande',
        'type_emplacement', 'statut_article', 'metier', 'convention_depot', 'connexion'
    ] loop
        execute format('create trigger a_code before insert on %I for each row execute function attribuer_code()', t);
        execute format('create trigger a_code_fige before update of code on %I for each row execute function attribuer_code()', t);
    end loop;
end $$;
-- Réceptions et bons : eux-mêmes immuables.
create trigger a_code before insert on reception for each row execute function attribuer_code();
create trigger a_code before insert on bon for each row execute function attribuer_code();
create trigger a_reference before insert on mouvement for each row execute function attribuer_code();

-- Toute écriture est notée au journal, avec la fiche avant et après.
create function journaliser() returns trigger language plpgsql as $$
begin
    if tg_op = 'DELETE' then
        insert into journal (table_nom, ligne_id, operation, avant)
        values (tg_table_name, old.id, 'suppression', to_jsonb(old));
        return old;
    elsif tg_op = 'UPDATE' then
        if to_jsonb(old) is distinct from to_jsonb(new) then
            insert into journal (table_nom, ligne_id, operation, avant, apres)
            values (tg_table_name, new.id, 'modification', to_jsonb(old), to_jsonb(new));
        end if;
        return new;
    else
        insert into journal (table_nom, ligne_id, operation, apres)
        values (tg_table_name, new.id, 'création', to_jsonb(new));
        return new;
    end if;
end $$;
do $$
declare
    t text;
begin
    foreach t in array array[
        'parametre', 'nature', 'forme_conditionnement', 'role_magasin', 'entite_juridique', 'pui', 'etablissement',
        'pole', 'service', 'uf', 'magasin', 'magasin_partage', 'emplacement', 'compteur', 'fournisseur',
        'source_externe', 'referentiel', 'etablissement_referentiel', 'famille', 'compte_entite', 'article',
        'reference', 'conditionnement', 'code_barre', 'article_site', 'article_magasin', 'article_fournisseur',
        'risque_service', 'article_code_externe', 'commande', 'commande_ligne', 'type_emplacement',
        'statut_article', 'dotation', 'metier', 'metier_nature', 'metier_role', 'convention_depot', 'convention_depot_ligne',
        'connexion', 'uf_externe', 'compte', 'profil', 'profil_droit', 'compte_profil', 'programme'
    ] loop
        execute format('create trigger journal after insert or update or delete on %I for each row execute function journaliser()', t);
    end loop;
end $$;
create trigger journal after insert on reception for each row execute function journaliser();
create trigger journal after insert on bon for each row execute function journaliser();
create trigger journal after update on mouvement for each row execute function journaliser();  -- indication complétée ou corrigée

-- Le journal d'audit ne se modifie pas et ne s'efface pas.
create function journal_immuable() returns trigger language plpgsql as $$
begin
    raise exception 'Le journal d''audit ne peut être ni modifié ni effacé';
end $$;
create trigger journal_immuable before update or delete on journal for each row execute function journal_immuable();
create trigger journal_immuable_truncate before truncate on journal for each statement execute function journal_immuable();

-- ============================================================================
-- 4. Règles : organisation
-- ============================================================================

-- Cohérence des rattachements : établissement, pôle, service, UF, PUI, magasin, référentiel et famille.
create function verifier_coherence() returns trigger language plpgsql as $$
declare
    src magasin%rowtype;
begin
    if tg_table_name = 'service' then
        if new.pole_id is not null
           and not exists (select 1 from pole where id = new.pole_id and etablissement_id = new.etablissement_id) then
            raise exception 'Le pôle choisi appartient à un autre établissement que le service';
        end if;
    elsif tg_table_name = 'uf' then
        if not exists (select 1 from service where id = new.service_id and etablissement_id = new.etablissement_id) then
            raise exception 'Le service choisi appartient à un autre établissement que l''UF';
        end if;
    elsif tg_table_name = 'risque_service' then
        if not article_utilisable(new.article_id, (select etablissement_id from service where id = new.service_id)) then
            raise exception 'L''établissement de ce service n''utilise pas le référentiel de cet article';
        end if;
    elsif tg_table_name = 'pui' then
        if new.etablissement_siege_id is not null
           and not exists (select 1 from etablissement where id = new.etablissement_siege_id and pui_id = new.id) then
            raise exception 'Le siège doit être un établissement desservi par cette PUI';
        end if;
    elsif tg_table_name = 'magasin' then
        if new.uf_id is not null
           and not exists (select 1 from uf where id = new.uf_id and etablissement_id = new.etablissement_id) then
            raise exception 'L''UF choisie appartient à un autre établissement que le magasin';
        end if;
        if new.type = 'economat' then
            new.pui_id := null;
        elsif new.pui_id is null then
            new.pui_id := (select pui_id from etablissement where id = new.etablissement_id);
        elsif new.pui_id is distinct from (select pui_id from etablissement where id = new.etablissement_id) then
            raise exception 'Cette PUI ne dessert pas l''établissement du magasin';
        end if;
        if new.type = 'pui' and new.pui_id is null then
            raise exception 'L''établissement du magasin n''a pas de PUI : rattachez-le d''abord à une PUI';
        end if;
        -- Magasin d'approvisionnement : un magasin de la même PUI (circuit pharmaceutique, y compris
        -- d'un site à l'autre avec une PUI centrale), ou de l'économat du même établissement.
        if new.magasin_source_id is not null then
            select * into src from magasin where id = new.magasin_source_id;
            if src.magasin_source_id = new.id then
                raise exception 'Deux magasins ne peuvent pas s''approvisionner l''un l''autre';
            end if;
            if src.type = 'service' then
                raise exception 'Une armoire de service n''approvisionne pas d''autre magasin';
            end if;
            if src.type = 'pui' and src.pui_id is distinct from new.pui_id then
                raise exception 'Le magasin d''approvisionnement dépend d''une autre PUI';
            end if;
            if src.type = 'economat' and (src.etablissement_id <> new.etablissement_id or new.type = 'pui') then
                raise exception 'Un magasin d''économat n''approvisionne que les magasins de son établissement (hors PUI)';
            end if;
        end if;
    elsif tg_table_name = 'article' then
        if new.famille_id is not null then
            if not exists (select 1 from famille where id = new.famille_id
                           and (referentiel_id is null or referentiel_id = new.referentiel_id)) then
                raise exception 'La famille choisie appartient à un autre référentiel que l''article';
            end if;
            if not exists (select 1 from famille where id = new.famille_id and nature = new.nature) then
                raise exception 'La famille choisie n''est pas de la même nature que l''article';
            end if;
        end if;
    elsif tg_table_name = 'article_site' then
        if not article_utilisable(new.article_id, new.etablissement_id) then
            raise exception 'Cet établissement n''utilise pas le référentiel de cet article pour sa nature';
        end if;
    end if;
    return new;
end $$;
create trigger coherence before insert or update on article for each row execute function verifier_coherence();
create trigger coherence before insert or update on article_site for each row execute function verifier_coherence();
create trigger coherence before insert or update on magasin for each row execute function verifier_coherence();
create trigger coherence before insert or update on pui for each row execute function verifier_coherence();
create trigger coherence before insert or update on risque_service for each row execute function verifier_coherence();
create trigger coherence before insert or update on service for each row execute function verifier_coherence();
create trigger coherence before insert or update on uf for each row execute function verifier_coherence();

-- Le rôle donne le type du magasin ; l'approvisionnement dit d'où vient la marchandise, le magasin amont s'il y en a un.
create function role_et_approvisionnement() returns trigger language plpgsql as $$
declare
    r role_magasin%rowtype;
begin
    select * into r from role_magasin where code = new.role;
    if not found then
        raise exception 'Choisissez le rôle du magasin (réserve de pharmacie, armoire de service, magasin d''économat…)';
    end if;
    if not r.actif and (tg_op = 'INSERT' or new.role is distinct from old.role) then
        raise exception 'Le rôle « % » n''est plus actif', r.libelle;
    end if;
    new.type := r.type;
    -- Écrit sans dire l'approvisionnement : déduit du magasin amont choisi (ou retiré).
    if new.approvisionnement is null or (tg_op = 'UPDATE' and new.approvisionnement = old.approvisionnement
                                          and new.magasin_source_id is distinct from old.magasin_source_id) then
        new.approvisionnement := case when new.magasin_source_id is null then 'fournisseurs'
                                      when new.approvisionnement = 'les_deux' then 'les_deux' else 'magasin' end;
    end if;
    -- Une armoire de service ne reçoit pas des fournisseurs : toujours approvisionnée par un magasin.
    if new.type = 'service' then
        new.approvisionnement := 'magasin';
    end if;
    if new.approvisionnement = 'fournisseurs' then
        new.magasin_source_id := null;
    elsif new.magasin_source_id is null then
        raise exception 'Indiquez le magasin qui approvisionne celui-ci';
    end if;
    return new;
end $$;
create trigger a_role_approvisionnement before insert or update on magasin for each row execute function role_et_approvisionnement();

-- Un rôle ne change pas de type tant que des magasins le portent.
create function verrou_role_magasin() returns trigger language plpgsql as $$
begin
    if new.type <> old.type and exists (select 1 from magasin where role = old.code) then
        raise exception 'Des magasins ont ce rôle (ex. : %) : son type ne change plus', (select min(code) from magasin where role = old.code);
    end if;
    return new;
end $$;
create trigger verrou before update on role_magasin for each row execute function verrou_role_magasin();

-- Un type d'emplacement inactif reste sur les emplacements qui le portent, mais ne se choisit plus.
create function verifier_type_emplacement() returns trigger language plpgsql as $$
begin
    if new.type is not null and new.type is distinct from (case when tg_op = 'UPDATE' then old.type end)
       and not (select actif from type_emplacement where code = new.type) then
        raise exception 'Le type d''emplacement « % » n''est plus actif', (select libelle from type_emplacement where code = new.type);
    end if;
    return new;
end $$;
create trigger type_actif before insert or update on emplacement for each row execute function verifier_type_emplacement();

-- Un magasin qui contient du stock ne change ni d'établissement, ni de PUI, ni de type.
create function verrou_magasin() returns trigger language plpgsql as $$
begin
    if (new.etablissement_id, new.pui_id, new.type) is distinct from (old.etablissement_id, old.pui_id, old.type)
       and exists (select 1 from stock where magasin_id = old.id) then
        raise exception 'Ce magasin contient du stock : son établissement, sa PUI et son type ne changent plus (videz-le d''abord)';
    end if;
    return new;
end $$;
create trigger verrou before update on magasin for each row execute function verrou_magasin();

-- Changer la PUI d'un établissement : jamais pour le siège de sa PUI, ni avec du stock.
create function verrou_etablissement_pui() returns trigger language plpgsql as $$
begin
    if new.pui_id is not distinct from old.pui_id then
        return new;
    end if;
    if exists (select 1 from pui where id = old.pui_id and etablissement_siege_id = old.id) then
        raise exception 'Cet établissement est le siège de sa PUI : changez d''abord le siège de la PUI';
    end if;
    if exists (select 1 from stock s join magasin m on m.id = s.magasin_id
                where m.type <> 'economat' and (m.etablissement_id = old.id or s.proprietaire_id = old.id)) then
        raise exception 'Cet établissement a du stock pharmaceutique : videz-le ou cédez-le avant de changer de PUI';
    end if;
    if new.pui_id is null and exists (select 1 from magasin where etablissement_id = old.id and type = 'pui') then
        raise exception 'Cet établissement a des magasins de PUI : il ne peut pas rester sans PUI';
    end if;
    return new;
end $$;
create trigger verrou_pui before update of pui_id on etablissement for each row execute function verrou_etablissement_pui();

-- L'établissement change de PUI : ses magasins suivent.
create function suivre_pui_etablissement() returns trigger language plpgsql as $$
begin
    if new.pui_id is not distinct from old.pui_id then
        return null;
    end if;
    -- Approvisionnements croisés devenus d'une autre PUI : détachés.
    update magasin set magasin_source_id = null
     where magasin_source_id in (select id from magasin where etablissement_id = new.id and type = 'pui')
       and etablissement_id <> new.id;
    update magasin m
       set pui_id = new.pui_id,
           magasin_source_id = case when m.magasin_source_id in (select id from magasin where type = 'pui' and etablissement_id <> new.id)
                                    then null else m.magasin_source_id end
     where m.etablissement_id = new.id and m.type <> 'economat';
    return null;
end $$;
create trigger suivre_pui after update of pui_id on etablissement for each row execute function suivre_pui_etablissement();

-- Un établissement ne cesse d'utiliser un référentiel que lorsqu'il n'en a plus de stock.
create function verrou_referentiel_utilise() returns trigger language plpgsql as $$
begin
    if tg_op = 'UPDATE' and (new.etablissement_id, new.nature, new.referentiel_id)
                            is not distinct from (old.etablissement_id, old.nature, old.referentiel_id) then
        return new;
    end if;
    if exists (select 1 from stock s join article a on a.id = s.article_id
                where s.proprietaire_id = old.etablissement_id and a.referentiel_id = old.referentiel_id
                  and a.nature = old.nature and s.quantite > 0) then
        raise exception 'Il reste du stock de ce référentiel à cet établissement : sortez-le ou cédez-le avant de le retirer';
    end if;
    return coalesce(new, old);
end $$;
create trigger verrou before update or delete on etablissement_referentiel for each row execute function verrou_referentiel_utilise();

-- Vrai si ce magasin peut garder du stock appartenant à cet établissement : le sien, celui des
-- établissements desservis par sa PUI (magasin de PUI), ou d'un établissement avec qui il est partagé.
create function proprietaire_admis(p_magasin bigint, p_etab bigint) returns boolean language sql stable as $$
    select exists (
        select 1 from magasin m
         where m.id = p_magasin
           and (m.etablissement_id = p_etab
                or (m.type = 'pui' and m.pui_id is not null
                    and m.pui_id = (select pui_id from etablissement where id = p_etab))
                or exists (select 1 from magasin_partage mp where mp.magasin_id = m.id and mp.etablissement_id = p_etab)))
$$;

-- Vrai si ce magasin a un emplacement sécurisé pour les stupéfiants (coffre) en service.
create function magasin_a_coffre(p_magasin bigint) returns boolean language sql stable as $$
    select exists (select 1 from emplacement e join type_emplacement t on t.code = e.type
                    where e.magasin_id = p_magasin and e.actif and t.securise_stupefiants)
$$;

-- Réception : magasin de PUI pour le circuit pharmacie, d'économat pour le circuit économat ; un stupéfiant, dans
-- un magasin qui a un coffre.
create function magasin_peut_recevoir(p_magasin bigint, p_article bigint) returns boolean language sql stable as $$
    select (m.magasin_source_id is null or m.reception_directe)
       and m.actif
       and m.type = case when n.circuit = 'economat' then 'economat' else 'pui' end
       and (a.liste not in ('stupefiant', 'assimile_stupefiant') or magasin_a_coffre(m.id))
       and article_utilisable_magasin(a.id, m.id)
      from magasin m, article a join nature n on n.code = a.nature
     where m.id = p_magasin and a.id = p_article
$$;

-- Un seul par établissement et par type : en désigner un retire l'ancien. Une armoire de service n'est jamais celui d'un site.
-- (Après a_role_approvisionnement, qui déduit le type du rôle.)
create function magasin_par_defaut() returns trigger language plpgsql as $$
begin
    new.par_defaut := coalesce(new.par_defaut, false) and new.actif and new.type <> 'service';
    if new.par_defaut then
        update magasin set par_defaut = false
         where etablissement_id = new.etablissement_id and type = new.type and par_defaut and id is distinct from new.id;
    end if;
    return new;
end $$;
create trigger par_defaut before insert or update on magasin for each row execute function magasin_par_defaut();

-- Magasin proposé pour un transfert vers un site : celui désigné, sinon la tête de chaîne, puis l'ordre des rôles.
create function magasin_defaut(p_etab bigint, p_type text) returns bigint language sql stable as $$
    select m.id from magasin m join role_magasin r on r.code = m.role
     where m.etablissement_id = p_etab and m.type = p_type and m.actif
     order by m.par_defaut desc, m.magasin_source_id is not null, r.ordre, m.id
     limit 1
$$;

-- ============================================================================
-- 4. Règles : articles
-- ============================================================================

-- Vrai si l'établissement utilise, pour la nature de l'article, le référentiel de l'article.
create function article_utilisable(p_article bigint, p_etablissement bigint) returns boolean language sql stable as $$
    select exists (select 1 from article a
                   join etablissement_referentiel er
                     on er.referentiel_id = a.referentiel_id and er.nature = a.nature
                   where a.id = p_article and er.etablissement_id = p_etablissement)
$$;

-- Vrai si au moins un établissement admis dans ce magasin utilise cet article.
create function article_utilisable_magasin(p_article bigint, p_magasin bigint) returns boolean language sql stable as $$
    select exists (select 1 from etablissement e
                    where proprietaire_admis(p_magasin, e.id) and article_utilisable(p_article, e.id))
$$;

-- Traçabilité d'un article : la même dans tous les établissements (l'établissement reste en paramètre).
create function tracabilite_effective(p_article bigint, p_etab bigint, p_champ text) returns text language sql stable as $$
    select to_jsonb(a) ->> p_champ from article a where a.id = p_article
$$;

-- Article au livret d'un établissement : son réglage local, au livret par défaut.
create function au_livret(p_article bigint, p_etab bigint) returns boolean language sql stable as $$
    select coalesce((select au_livret from article_site where article_id = p_article and etablissement_id = p_etab), true)
$$;

-- Compte comptable d'un article dans un établissement : article, sinon famille, transcodé pour son entité juridique.
create function compte_comptable(p_article bigint, p_etab bigint) returns text language sql stable as $$
    select coalesce(t.compte_local, b.compte)
      from (select coalesce(nullif(btrim(a.compte_comptable), ''), nullif(btrim(f.compte_comptable), '')) as compte
              from article a left join famille f on f.id = a.famille_id where a.id = p_article) b
      left join compte_entite t on t.compte_groupe = b.compte
                               and t.entite_juridique_id = (select entite_juridique_id from etablissement where id = p_etab)
$$;

-- Règles qu'un article doit respecter selon son type de produit : message d'erreur, ou vide. Traçabilité « lot ou série »
-- (ex. : DMI) : il suffit que l'un des deux puisse être saisi, de chaque côté ; chaque ligne en porte au moins un
-- (`verifier_lot_ou_serie`). Un produit livré tantôt en lot, tantôt en série se règle donc « facultatif » pour les deux.
create function regles_nature(a article, n nature) returns text language sql immutable as $$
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

-- Un article respecte les règles de son type de produit.
create function verifier_article_nature() returns trigger language plpgsql as $$
declare
    n nature%rowtype;
    m text;
begin
    select * into n from nature where code = new.nature;
    m := regles_nature(new, n);
    if m is not null then
        raise exception '%', m;
    end if;
    return new;
end $$;
create trigger nature_regles before insert or update on article for each row execute function verifier_article_nature();

-- Pictogrammes tapés librement (« sgh5 sgh07 ») : rangés en « SGH05, SGH07 ». Un pictogramme ou une FDS fait le
-- produit dangereux.
create function ranger_pictogrammes() returns trigger language plpgsql as $_$
declare
    x text;
    codes text[] := '{}';
begin
    new.fds := nullif(btrim(new.fds), '');
    if nullif(btrim(new.pictogrammes), '') is null then
        new.pictogrammes := null;
    else
        foreach x in array regexp_split_to_array(upper(btrim(new.pictogrammes)), '[^A-Z0-9]+') loop
            continue when x = '';
            if x !~ '^(SGH)?0?[1-9]$' then
                raise exception 'Pictogramme de danger inconnu : « % » (SGH01 à SGH09)', x;
            end if;
            x := 'SGH0' || right(x, 1);
            if not x = any(codes) then codes := codes || x; end if;
        end loop;
        new.pictogrammes := (select string_agg(c, ', ' order by c) from unnest(codes) c);
    end if;
    if new.pictogrammes is not null or new.fds is not null then
        new.produit_dangereux := true;
    end if;
    return new;
end $_$;
create trigger a_pictogrammes before insert or update on article for each row execute function ranger_pictogrammes();

-- « À risque » est une notion de médicament (liste de la PUI, et par service) : un médicament à risque d'un service
-- est un article d'un type avec les champs médicament.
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

-- Un article « à risque » dans des services reste un médicament : changer son type pour un type sans les champs
-- médicament est refusé tant qu'il l'est.
create function verifier_risque_article() returns trigger language plpgsql as $$
begin
    if new.nature is distinct from old.nature
       and not exists (select 1 from nature n where n.code = new.nature and n.champs_medicament)
       and exists (select 1 from risque_service r where r.article_id = new.id) then
        raise exception '« À risque » ne concerne que les médicaments : cet article l''est dans des services, retirez-le d''abord';
    end if;
    return new;
end $$;
create trigger risque_service after update of nature on article for each row execute function verifier_risque_article();

-- Durcir un type : refusé tant que des articles de ce type ne suivent pas le nouveau réglage.
create function verifier_nature_articles() returns trigger language plpgsql as $$
declare
    n integer;
    exemple text;
    m text;
begin
    select count(*), min(a.code), min(regles_nature(a, new)) into n, exemple, m
      from article a where a.nature = new.code and regles_nature(a, new) is not null;
    if n > 0 then
        raise exception '% article(s) de ce type ne respectent pas ce réglage (ex. %) : %', n, exemple, m;
    end if;
    if tg_op = 'UPDATE' and new.circuit <> old.circuit
       and exists (select 1 from stock s join article a on a.id = s.article_id where a.nature = new.code) then
        raise exception 'Ce type a du stock : son circuit (pharmacie ou économat) ne change plus';
    end if;
    return new;
end $$;
create trigger verrou after update on nature for each row execute function verifier_nature_articles();

-- Un article n'est suivi dans un magasin que si un établissement de ce magasin l'utilise.
create function verifier_article_magasin() returns trigger language plpgsql as $$
begin
    if not article_utilisable_magasin(new.article_id, new.magasin_id) then
        raise exception 'Aucun établissement de ce magasin n''utilise cet article';
    end if;
    if new.emplacement_principal_id is not null
       and not exists (select 1 from emplacement where id = new.emplacement_principal_id and magasin_id = new.magasin_id) then
        raise exception 'L''emplacement principal n''appartient pas à ce magasin';
    end if;
    return new;
end $$;
create trigger coherence before insert or update on article_magasin for each row execute function verifier_article_magasin();

-- Unité de stock non saisie : celle du type de produit (une référence avec un CIP la corrige ensuite).
create function unite_stock_proposee() returns trigger language plpgsql as $$
begin
    if coalesce(btrim(new.unite_stock), '') = '' then
        new.unite_stock := coalesce((select n.unite_stock from nature n where n.code = new.nature), 'unité');
    end if;
    return new;
end $$;
create trigger a_unite_stock before insert on article for each row execute function unite_stock_proposee();

-- Un article mouvementé garde sa nature, son référentiel et son unité de stock (l'unité, dès la première commande).
create function verrou_article() returns trigger language plpgsql as $$
begin
    if (new.nature, new.referentiel_id, new.unite_stock) is distinct from (old.nature, old.referentiel_id, old.unite_stock)
       and (exists (select 1 from mouvement where article_id = old.id)
            or exists (select 1 from commande_ligne where article_id = old.id)) then
        raise exception 'Cet article a des mouvements ou des commandes : sa nature, son référentiel et son unité de stock ne changent plus (créez un nouvel article)';
    end if;
    return new;
end $$;
create trigger verrou before update on article for each row execute function verrou_article();

-- Statut de l'article à l'écriture : utilisable, remplaçant désigné, stock épuisé avant d'archiver ; `actif` en est déduit.
create function appliquer_statut() returns trigger language plpgsql as $$
declare
    s     statut_article%rowtype;
    r     article%rowtype;
    reste numeric;
begin
    new.statut := coalesce(new.statut, 'actif');
    select * into s from statut_article where code = new.statut;
    if not found then
        raise exception 'Choisissez le statut de l''article';
    end if;
    if not s.actif and (tg_op = 'INSERT' or new.statut <> old.statut) then
        raise exception 'Le statut « % » n''est plus actif', s.libelle;
    end if;
    if s.remplacement and new.remplace_par_id is null then
        raise exception 'Statut « % » : indiquez l''article qui le remplace', s.libelle;
    end if;
    if new.remplace_par_id is not null and (tg_op = 'INSERT' or new.remplace_par_id is distinct from old.remplace_par_id) then
        select * into r from article where id = new.remplace_par_id;
        if r.id = new.id or r.remplace_par_id = new.id then
            raise exception 'Deux articles ne se remplacent pas l''un l''autre';
        elsif r.nature <> new.nature then
            raise exception 'L''article qui le remplace est d''un autre type de produit';
        elsif not r.actif then
            raise exception 'L''article qui le remplace est archivé';
        end if;
    end if;
    if s.archive and tg_op = 'UPDATE' and old.actif then
        select sum(quantite) into reste from stock where article_id = new.id;
        if reste > 0 then
            raise exception 'Il en reste % % en stock : choisissez un statut qui laisse épuiser le stock, ou sortez-le d''abord', trim_scale(reste), new.unite_stock;
        end if;
    end if;
    new.actif := not s.archive;
    return new;
end $$;
create trigger a_statut before insert or update on article for each row execute function appliquer_statut();

-- Un statut qui se met (ou cesse) d'archiver : ses articles suivent.
create function suivre_statut() returns trigger language plpgsql as $$
begin
    update article set statut = new.code where statut = new.code;
    return new;
end $$;
create trigger suivre after update of archive on statut_article for each row when (old.archive <> new.archive) execute function suivre_statut();

-- Pourquoi le statut d'un article empêche ceci : « commandable », « receptionnable » ou « delivrable » (null : permis).
create function refus_statut(p_article bigint, p_usage text) returns text language sql stable as $$
    select format('%s – %s : statut « %s », il ne se %s plus%s', a.code, a.designation, s.libelle,
                  case p_usage when 'commandable' then 'commande' when 'receptionnable' then 'réceptionne' else 'délivre' end,
                  (select format(' (remplacé par %s – %s)', r.code, r.designation) from article r where r.id = a.remplace_par_id))
      from article a join statut_article s on s.code = a.statut
     where a.id = p_article and not (to_jsonb(s) ->> p_usage)::boolean
$$;

create function verifier_statut_usage() returns trigger language plpgsql as $$
declare
    refus text;
begin
    if tg_table_name = 'commande_ligne' then
        refus := refus_statut(new.article_id, 'commandable');
    elsif tg_table_name = 'commande' then
        -- Statut changé depuis la préparation de la commande.
        select min(refus_statut(l.article_id, 'commandable')) into refus from commande_ligne l where l.commande_id = new.id;
    elsif new.type = 'reception' then
        refus := refus_statut(new.article_id, 'receptionnable');
    elsif new.type = 'sortie' or (new.type = 'transfert' and exists (select 1 from magasin where id = new.magasin_destination_id and type = 'service')) then
        refus := refus_statut(new.article_id, 'delivrable');
    end if;
    if refus is not null then
        raise exception '%', refus;
    end if;
    return new;
end $$;
create trigger statut_article before insert or update of article_id on commande_ligne for each row execute function verifier_statut_usage();
create trigger statut_article before update of statut on commande for each row when (old.statut = 'brouillon' and new.statut = 'validee') execute function verifier_statut_usage();
create trigger statut_article before insert on mouvement for each row execute function verifier_statut_usage();

-- ============================================================================
-- 4. Règles : produits (références)
-- ============================================================================

-- Quantité d'une composition, comparable : « 500,00 mg » = « 500 mg », « 1 g » = « 1000 mg » ; rapportée à sa
-- référence quand c'en est une quantité (« 1000 mg / 100 ml » = « 10 mg / 1 ml » = « 10mg/ml »). Une référence en
-- mots (« une gélule ») n'entre pas : la forme compare déjà. Ce qui ne se lit pas reste tel quel, sans espaces.
create function dosage_comparable(p_dosage text, p_reference text) returns text language plpgsql immutable as $_$
declare
    d text[];
    r text[];
    v numeric;
    u text;
    rv numeric;
    ru text;
begin
    d := regexp_match(lower(btrim(coalesce(p_dosage, ''))), '^([0-9]+(?:[.,][0-9]+)?)\s*([a-zµ]+)?\s*$');
    if d is null then
        return lower(regexp_replace(replace(coalesce(p_dosage, ''), ',', '.'), '\s+', '', 'g'))
               || case when p_reference ~ '[0-9]' then '/' || lower(regexp_replace(replace(p_reference, ',', '.'), '\s+', '', 'g')) else '' end;
    end if;
    v := replace(d[1], ',', '.')::numeric;
    u := coalesce(d[2], '');
    -- Masses en mg, volumes en ml.
    case u
        when 'g' then v := v * 1000; u := 'mg';
        when 'µg', 'microgrammes', 'microgramme', 'mcg' then v := v / 1000; u := 'mg';
        when 'l' then v := v * 1000; u := 'ml';
        else null;
    end case;
    r := regexp_match(lower(btrim(coalesce(p_reference, ''))), '^([0-9]+(?:[.,][0-9]+)?)\s*([a-zµ]+)');
    if r is not null then
        rv := replace(r[1], ',', '.')::numeric;
        ru := r[2];
        case ru
            when 'l' then rv := rv * 1000; ru := 'ml';
            when 'g' then rv := rv * 1000; ru := 'mg';
            else null;
        end case;
        if rv > 0 then
            return trim_scale(round(v / rv, 6))::text || u || '/' || ru;
        end if;
    end if;
    return trim_scale(round(v, 6))::text || u;
end $_$;

-- Composition comparable d'une spécialité : chaque substance (la fraction thérapeutique quand elle existe, pour
-- ne pas distinguer deux sels) et son dosage comparable (`dosage_comparable`).
create function composition_cis(p_cis text) returns text language sql stable as $_$
    select string_agg(distinct x.cle, ' + ' order by x.cle)
      from (select c.code_substance || ' ' || dosage_comparable(c.dosage, c.reference_dosage) as cle
              from ref_composition c
             where c.cis = p_cis
               and (c.nature = 'FT' or not exists (select 1 from ref_composition f where f.cis = c.cis and f.nature = 'FT'
                                                                                     and f.liaison is not distinct from c.liaison))) x
$_$;

-- Deux spécialités sont-elles interchangeables d'après la BDPM ? « specialite » (la même, autre boîte), « groupe »
-- (même groupe du répertoire des génériques), « composition » (mêmes substances et dosages, même forme) ; vide sinon.
create function equivalence_cis(a text, b text) returns text language sql stable as $$
    select case
        when a is null or b is null then null
        when a = b then 'specialite'
        when exists (select 1 from ref_generique x join ref_generique y on y.groupe = x.groupe where x.cis = a and y.cis = b) then 'groupe'
        when composition_cis(a) = composition_cis(b)
             and (select forme from ref_cip where cis = a and forme is not null limit 1)
                 = (select forme from ref_cip where cis = b and forme is not null limit 1) then 'composition'
    end
$$;

-- Classement d'une spécialité d'après ses conditions de délivrance : stupéfiant, liste I, liste II, ou « aucune » pour
-- une spécialité connue sans liste. Null si les conditions ne sont pas importées ou la spécialité inconnue.
-- L'assimilation aux stupéfiants n'est pas dans la BDPM : un article « assimilé stupéfiant » reste à régler à la main.
create function liste_bdpm(p_cis text) returns text language sql stable as $$
    select case
             when p_cis is null or not exists (select from ref_import where source = 'ref_cpd') then null
             when exists (select from ref_cpd where cis = p_cis and condition ilike 'stup_fiants') then 'stupefiant'
             when exists (select from ref_cpd where cis = p_cis and condition ilike 'liste I') then 'liste_I'
             when exists (select from ref_cpd where cis = p_cis and condition ilike 'liste II') then 'liste_II'
             when exists (select from ref_cip where cis = p_cis) then 'aucune'
           end
$$;

-- Prescription restreinte d'une spécialité d'après ses conditions de délivrance, la plus contraignante : réserve
-- hospitalière, prescription hospitalière (prescrite à l'hôpital, délivrable en officine), prescription initiale
-- hospitalière, prescription réservée à des spécialistes, surveillance particulière ; « aucune » si rien de tout cela.
create function prescription_bdpm(p_cis text) returns text language sql stable as $$
    with c as (select sans_accent(condition) as t from ref_cpd where cis = p_cis)
    select case
             when p_cis is null or not exists (select from ref_import where source = 'ref_cpd') then null
             when exists (select from c where t like 'reserve a l''usage hospitalier%') then 'reserve_hospitaliere'
             when exists (select from c where t = 'prescription hospitaliere') then 'prescription_hospitaliere'
             when exists (select from c where t like 'prescription initiale hospitaliere%') then 'prescription_initiale_hospitaliere'
             when exists (select from c where t ~ '^prescription (initiale )?(annuelle |semestrielle )?reservee (aux|a certains) (specialistes|medecins)')
               then 'prescription_reservee_specialistes'
             when exists (select from c where t like 'medicament necessitant une surveillance particuliere%') then 'surveillance_particuliere'
             when exists (select from ref_cip where cis = p_cis) then 'aucune'
           end
$$;

-- Fiche de disponibilité en cours d'une présentation (rupture, tension ou arrêt ; la remise à disposition ne l'est
-- plus) : celle du CIP 13, sinon celle de toute la spécialité ; la plus récente.
create function disponibilite_bdpm(p_cis text, p_cip13 text) returns ref_disponibilite language sql stable as $$
    select d.* from ref_disponibilite d
     where d.cis = p_cis and (d.cip13 is null or d.cip13 = p_cip13) and d.statut in (1, 2, 3)
     order by d.cip13 is null, d.mise_a_jour desc nulls last
     limit 1
$$;

-- Une référence peut-elle partager son article avec d'autres ?
create function references_multiples(p_article bigint) returns boolean language sql stable as $$
    select coalesce(a.references_multiples, n.references_multiples, true)
      from article a join nature n on n.code = a.nature where a.id = p_article
$$;

-- Référence retenue (rang 1) d'un article, sinon sa première référence active.
create function reference_retenue(p_article bigint) returns bigint language sql stable as $$
    select id from reference where article_id = p_article and actif order by rang, id limit 1
$$;

-- Produit « vierge » : rien ne le distingue encore (ni nom, ni laboratoire, ni code officiel).
create function reference_vierge(r reference) returns boolean language sql immutable as $$
    select r.designation is null and r.laboratoire is null and r.reference_fabricant is null
       and r.cip13 is null and r.cip7 is null and r.ucd13 is null and r.ucd7 is null and r.lpp is null
$$;

-- Produit vierge que rien n'a encore utilisé (mouvement, lot, commande, convention de dépôt) : le premier produit précis
-- ajouté le remplace.
create function reference_absorbable(p_id bigint) returns boolean language sql stable as $$
    select exists (select 1 from reference r where r.id = p_id and r.actif and reference_vierge(r))
       and not exists (select 1 from mouvement where reference_id = p_id)
       and not exists (select 1 from lot where reference_id = p_id)
       and not exists (select 1 from commande_ligne where reference_id = p_id)
       and not exists (select 1 from convention_depot_ligne where reference_id = p_id)
$$;

-- Une fiche qui désigne une référence désigne une référence de son article.
create function exiger_reference(p_reference bigint, p_article bigint) returns void language plpgsql as $$
begin
    if p_reference is not null and not exists (select 1 from reference where id = p_reference and article_id = p_article) then
        raise exception 'Ce produit est celui d''un autre article';
    end if;
end $$;

-- Ce que disent les référentiels officiels complète la référence : CIP 7 et 13, spécialité (CIS), UCD, nom et laboratoire.
create function completer_reference() returns trigger language plpgsql as $$
declare
    p ref_cip%rowtype;
    u ref_ucd%rowtype;
begin
    new.designation := nullif(btrim(new.designation), '');
    new.laboratoire := nullif(btrim(new.laboratoire), '');
    new.reference_fabricant := nullif(btrim(new.reference_fabricant), '');
    if new.cip13 is not null or new.cip7 is not null then
        select * into p from ref_cip where cip13 = new.cip13 or (new.cip13 is null and cip7 = new.cip7)
         order by cis is null, cip13 limit 1;
        if found then
            new.cip13 := coalesce(new.cip13, p.cip13);
            new.cip7 := coalesce(new.cip7, p.cip7);
            new.ucd7 := coalesce(new.ucd7, substr(new.ucd13, 6, 7), p.ucd7);
            new.designation := coalesce(new.designation, nullif(btrim(p.specialite), ''));
            new.laboratoire := coalesce(new.laboratoire, nullif(btrim(p.titulaire), ''));
        end if;
    end if;
    new.cis := (select cis from ref_cip where cip13 = new.cip13 and cis is not null limit 1);
    new.ucd7 := coalesce(new.ucd7, substr(new.ucd13, 6, 7));
    if new.ucd7 is not null then
        new.ucd13 := coalesce(new.ucd13, '34008' || new.ucd7 || cle_gs1('34008' || new.ucd7));
        select * into u from ref_ucd where ucd7 = new.ucd7;
        if found then
            new.designation := coalesce(new.designation, u.libelle);
            new.laboratoire := coalesce(new.laboratoire, u.laboratoire);
        end if;
    end if;
    return new;
end $$;
create trigger a_completer before insert or update on reference for each row execute function completer_reference();

-- Même unité, autre contenance : un flacon de 4 ml n'est pas un flacon de 16 ml (AVASTIN 100 mg et 400 mg, même
-- spécialité, même unité « flacon »). Deux produits d'un article dont les présentations BDPM disent une contenance
-- différente pour l'unité de stock se confirment, comme un produit non équivalent ou une autre unité : sinon le stock,
-- le PUMP et la consommation de l'article mêlent les deux. Rien à confirmer si l'article se compte dans l'unité de la
-- contenance (en ml, en mg) ou si les présentations ne disent pas de contenance (comprimés, gélules).

-- Contenance de l'unité d'une présentation officielle, ramenée au ml ou au mg. Ex. :
--   « 1 flacon(s) en verre de 4 ml »                 → 4 ml
--   « 2 seringue(s) préremplie(s) en verre de 0,4 ml » → 0,4 ml
--   « 1 flacon(s) de 1 l »                           → 1000 ml
--   « plaquette(s) PVC de 28 comprimé(s) »           → rien
create function presentation_contenance(p text, out volume numeric, out unite text) returns record language plpgsql immutable as $_$
declare
    n text[];
begin
    n := regexp_match(coalesce(p, ''), '(?:^|\s)de\s+([0-9]+(?:[,.][0-9]+)?)\s*(ml|cl|dl|l|mg|g|kg|µg|mcg)(?![a-zàâçéèêëîïôûù])', 'i');
    if n is null then
        return;
    end if;
    volume := replace(n[1], ',', '.')::numeric;
    case lower(n[2])
        when 'ml' then unite := 'ml';
        when 'cl' then unite := 'ml'; volume := volume * 10;
        when 'dl' then unite := 'ml'; volume := volume * 100;
        when 'l'  then unite := 'ml'; volume := volume * 1000;
        when 'mg' then unite := 'mg';
        when 'g'  then unite := 'mg'; volume := volume * 1000;
        when 'kg' then unite := 'mg'; volume := volume * 1000000;
        else           unite := 'mg'; volume := volume / 1000;
    end case;
    volume := trim_scale(volume);
end $_$;

-- Règles d'une référence : article fixe, une seule si l'article l'exige, une seule UCD pour un médicament en sus,
-- même unité et produit équivalent d'après la BDPM (sinon à confirmer).
create function verifier_reference() returns trigger language plpgsql as $$
declare
    a         article%rowtype;
    confirme  boolean := coalesce(current_setting('stocks.confirme', true), '') = 'oui';
    neuve     boolean := tg_op = 'INSERT' or (new.actif and not old.actif);
    u         record;
    c         record;
    autres    text;
    nom       text := coalesce(new.designation, new.cip13, new.ucd7, 'ce produit');
begin
    if tg_op = 'UPDATE' and new.article_id <> old.article_id then
        raise exception 'Un produit ne change pas d''article (le regroupement d''articles se fera par un bon de reclassement)';
    end if;
    select * into a from article where id = new.article_id;
    if not new.actif then
        return new;
    end if;
    if neuve and not references_multiples(a.id)
       and exists (select 1 from reference r where r.article_id = a.id and r.actif and r.id <> coalesce(new.id, 0)
                      and not (reference_absorbable(r.id) and not reference_vierge(new))) then
        raise exception 'L''article % n''admet qu''un produit (réglage « Plusieurs produits » de l''article ou de son type) : créez un article à part, ou désactivez l''autre produit', a.code;
    end if;
    if new.ucd7 is not null and (neuve or new.ucd7 is distinct from old.ucd7) then
        select string_agg(distinct r.ucd7, ', ') into autres
          from reference r where r.article_id = a.id and r.actif and r.id <> coalesce(new.id, 0)
           and r.ucd7 is not null and r.ucd7 <> new.ucd7
           and exists (select 1 from ref_ucd x where x.ucd7 in (r.ucd7, new.ucd7) and x.en_sus);
        if autres is not null then
            raise exception 'Médicament en sus : une seule UCD par article, car la facturation (FICHCOMP) se fait à l''UCD délivrée (l''article a déjà l''UCD %). Créez un article à part', autres;
        end if;
    end if;
    if new.cip13 is not null and (neuve or new.cip13 is distinct from old.cip13) then
        -- Unité de la présentation officielle : l'article la prend tant qu'il n'a ni mouvement, ni commande, ni autre CIP.
        select (presentation_unites(p.presentation)).* into u from ref_cip p where p.cip13 = new.cip13 limit 1;
        if u.unite is not null and unite_normalisee(u.unite) <> unite_normalisee(a.unite_stock) then
            if not exists (select 1 from mouvement where article_id = a.id)
               and not exists (select 1 from commande_ligne where article_id = a.id)
               and not exists (select 1 from reference where article_id = a.id and actif and cip13 is not null and id <> coalesce(new.id, 0)) then
                update article set unite_stock = u.unite where id = a.id;
            elsif not confirme then
                raise exception 'À confirmer : % se compte en « % », l''article % en « % ». Le stock de l''article reste compté en « % » : est-ce bien la même chose ?',
                    nom, u.unite, a.code, a.unite_stock, a.unite_stock;
            end if;
        end if;
        -- Produits équivalents ? Seulement si la composition des spécialités est importée.
        if new.cis is not null and not confirme and exists (select 1 from ref_composition) then
            select string_agg(coalesce(r.designation, r.code), ', ') into autres
              from reference r where r.article_id = a.id and r.actif and r.id <> coalesce(new.id, 0)
               and r.cis is not null and equivalence_cis(r.cis, new.cis) is null;
            if autres is not null then
                raise exception 'À confirmer : d''après la BDPM, % n''est pas équivalent à % (ni même groupe générique, ni mêmes substances, dosages et forme). Sont-ils vraiment interchangeables dans le stock de l''article % ?',
                    nom, autres, a.code;
            end if;
        end if;
        -- Même unité, autre contenance ? (sauf si l'article se compte dans l'unité de la contenance : ml, mg)
        select (presentation_contenance(p.presentation)).* into c from ref_cip p where p.cip13 = new.cip13 limit 1;
        if c.volume is not null and not confirme and unite_normalisee(a.unite_stock) <> c.unite then
            select string_agg(format('%s (%s %s)', coalesce(r.designation, r.code), replace(x.volume::text, '.', ','), x.unite), ', ')
              into autres
              from reference r
              join lateral (select (presentation_contenance(p.presentation)).* from ref_cip p where p.cip13 = r.cip13 limit 1) x on true
             where r.article_id = a.id and r.actif and r.id <> coalesce(new.id, 0) and r.cip13 is not null
               and x.volume is not null and (x.volume, x.unite) is distinct from (c.volume, c.unite);
            if autres is not null then
                raise exception 'À confirmer : d''après la BDPM, % contient % % par « % », l''article % a déjà %. Son stock compterait les deux comme un même « % » : créez plutôt un article à part, sauf s''ils sont vraiment interchangeables',
                    nom, replace(c.volume::text, '.', ','), c.unite, a.unite_stock, a.code, autres, a.unite_stock;
            end if;
        end if;
    end if;
    return new;
end $$;
create trigger regles before insert or update on reference for each row execute function verifier_reference();

-- Contrôle des codes portés par un article ou une de ses références : clés GS1 ; aucun autre article du même
-- référentiel ne les porte ; dans l'article, deux références n'ont pas le même code de présentation (CIP, GTIN),
-- mais peuvent avoir la même UCD (deux boîtes d'une même spécialité).
create function verifier_codes(p_article bigint, p_reference bigint, p_referentiel bigint, p_codes text[]) returns void language plpgsql as $_$
declare
    i int;
    t text;
    v text;
    autre text;
begin
    for i in 1 .. coalesce(array_length(p_codes, 1), 0) loop
        t := p_codes[i][1];
        v := p_codes[i][2];
        continue when v is null or btrim(v) = '';
        if t in ('gtin', 'cip13', 'ucd13') and not cle_gs1_valide(v) then
            raise exception 'Code % invalide : % (chiffres ou clé de contrôle)', upper(t), v;
        end if;
        if t = 'iud_id' and v ~ '^[0-9]{8,14}$' and not cle_gs1_valide(v) then
            raise exception 'IUD-ID invalide : % (clé de contrôle GS1)', v;
        end if;
        select a.code || ' – ' || a.designation into autre
          from article_code ac join article a on a.id = ac.article_id
         where ac.referentiel_id = p_referentiel and ac.article_id <> p_article and ac.cle = cle_code(t, v)
         limit 1;
        if autre is not null then
            raise exception 'Le code % est déjà porté par l''article % dans ce référentiel (un produit n''appartient qu''à un article)', v, autre;
        end if;
        select r.code || coalesce(' – ' || r.designation, '') into autre
          from article_code ac join reference r on r.id = ac.reference_id
         where ac.article_id = p_article and ac.reference_id <> coalesce(p_reference, 0)
           and ac.cle = cle_code(t, v) and ac.cle not like 'UCD:%'
         limit 1;
        if autre is not null then
            raise exception 'Le code % est déjà celui du produit % de cet article', v, autre;
        end if;
    end loop;
end $_$;

-- Codes officiels d'une référence.
create function verifier_codes_reference() returns trigger language plpgsql as $$
begin
    perform verifier_codes(new.article_id, new.id, (select referentiel_id from article where id = new.article_id),
        array[['cip13', new.cip13], ['cip7', new.cip7], ['ucd13', new.ucd13], ['ucd7', new.ucd7]]);
    return new;
end $$;
create trigger codes before insert or update of cip13, cip7, ucd13, ucd7 on reference for each row execute function verifier_codes_reference();

-- Codes-barres : clés GS1, et codes déjà portés. Un CIP de la BDPM posé sur un autre niveau devient une saisie.
create function verifier_code_barre() returns trigger language plpgsql as $$
begin
    new.valeur := btrim(new.valeur);
    if tg_op = 'UPDATE' and new.origine = 'bdpm' and new.conditionnement_id is distinct from old.conditionnement_id then
        new.origine := 'saisie';
    end if;
    if coalesce(current_setting('stocks.absorption', true), '') = 'oui' then
        return new;
    end if;
    perform verifier_codes(new.article_id, new.reference_id, (select referentiel_id from article where id = new.article_id),
                           array[[new.type, new.valeur]]);
    return new;
end $$;
create trigger codes before insert or update on code_barre for each row execute function verifier_code_barre();

-- Un seul GTIN actif par niveau d'un produit (l'unité comptant pour un niveau). La boîte de la BDPM n'est qu'une
-- proposition : un niveau qui a déjà son GTIN ne reçoit pas le CIP. Quand le premier produit précis reprend le produit
-- vierge, un GTIN du vierge tombé sur un niveau qui a déjà le sien est gardé, inactif.
create function un_gtin_par_niveau() returns trigger language plpgsql as $$
declare
    autre text;
begin
    if new.type <> 'gtin' or not new.actif then
        return new;
    end if;
    select valeur into autre from code_barre
     where reference_id = new.reference_id and coalesce(conditionnement_id, 0) = coalesce(new.conditionnement_id, 0)
       and type = 'gtin' and actif and id <> coalesce(new.id, 0)
     limit 1;
    if autre is null then
        return new;
    elsif tg_op = 'INSERT' and new.origine = 'bdpm' then
        return null;
    elsif coalesce(current_setting('stocks.absorption', true), '') = 'oui' then
        new.actif := false;
        return new;
    end if;
    raise exception 'Ce niveau a déjà un GTIN : % (un GTIN par niveau ; désactivez l''ancien s''il a changé)', autre;
end $$;
create trigger codes_niveau before insert or update on code_barre for each row execute function un_gtin_par_niveau();

-- Une nouvelle référence vient après la retenue (rang 2), sauf si l'article n'en a pas encore. Désigner une
-- nouvelle référence retenue fait passer l'ancienne au rang 2.
create function retrograder_reference() returns trigger language plpgsql as $$
begin
    new.rang := coalesce(new.rang, case when exists (select 1 from reference where article_id = new.article_id and actif
                                                      and rang = 1 and id <> coalesce(new.id, 0)) then 2 else 1 end);
    if new.rang = 1 and new.actif then
        update reference set rang = 2 where article_id = new.article_id and rang = 1 and actif and id <> new.id;
    end if;
    return new;
end $$;
create trigger a_retenue before insert or update of rang, actif on reference for each row execute function retrograder_reference();

-- Chaque article naît avec un produit (vierge) : ses boîtes, codes-barres et prix ont toujours un parent.
create function creer_produit_unique() returns trigger language plpgsql as $$
begin
    insert into reference (article_id) values (new.id);
    return null;
end $$;
create trigger produit_unique after insert on article for each row execute function creer_produit_unique();

-- Le premier produit précis remplace le produit vierge : il en reprend les niveaux (ceux qu'il a déjà priment),
-- codes-barres et prix.
create function absorber_produit_vierge() returns trigger language plpgsql as $$
declare
    v      bigint;
    rang_v integer;
    x      record;
    k      bigint;
begin
    if reference_vierge(new) or not new.actif then
        return null;
    end if;
    select id, rang into v, rang_v from reference
     where article_id = new.article_id and id <> new.id and reference_absorbable(id)
     order by rang, id limit 1;
    if v is null then
        return null;
    end if;
    perform set_config('stocks.absorption', 'oui', true);
    for x in select * from conditionnement where reference_id = v order by niveau loop
        select id into k from conditionnement where reference_id = new.id and niveau = x.niveau;
        if k is null then
            update conditionnement set reference_id = new.id where id = x.id;
        else
            update code_barre set conditionnement_id = k where conditionnement_id = x.id;
            update article_fournisseur set conditionnement_id = k where conditionnement_id = x.id;
            delete from conditionnement where id = x.id;
        end if;
    end loop;
    update code_barre set reference_id = new.id where reference_id = v;
    update article_fournisseur set reference_id = new.id where reference_id = v;
    perform set_config('stocks.absorption', '', true);
    delete from reference where id = v;
    if rang_v = 1 then
        update reference set rang = 1 where id = new.id;
    end if;
    return null;
end $$;
create trigger absorber after insert on reference for each row execute function absorber_produit_vierge();

-- L'article refuse de n'admettre qu'une référence tant qu'il en a plusieurs ; le type de même pour ses articles.
create function verifier_references_article() returns trigger language plpgsql as $$
begin
    if not references_multiples(new.id) and (select count(*) from reference where article_id = new.id and actif) > 1 then
        raise exception 'Cet article a plusieurs produits actifs : désactivez-en d''abord pour n''en garder qu''une';
    end if;
    return null;
end $$;
create trigger references_multiples after update of references_multiples, nature on article for each row execute function verifier_references_article();

-- Le type refuse de n'admettre qu'une référence tant que des articles en ont plusieurs.
create function verifier_references_nature() returns trigger language plpgsql as $$
declare
    exemple text;
begin
    if not new.references_multiples then
        select min(a.code) into exemple from article a
         where a.nature = new.code and a.references_multiples is null
           and (select count(*) from reference r where r.article_id = a.id and r.actif) > 1;
        if exemple is not null then
            raise exception 'Des articles de ce type ont plusieurs produits actifs (ex. %) : réglez-les d''abord un par un', exemple;
        end if;
    end if;
    return null;
end $$;
create trigger verrou_references after update of references_multiples on nature for each row execute function verifier_references_nature();

-- Produit : celui donné, sinon celui du conditionnement, sinon le produit retenu de l'article ; un conditionnement
-- désigné est celui de ce produit. L'article se déduit toujours du produit.
create function deduire_article() returns trigger language plpgsql as $$
declare
    a bigint;
begin
    if tg_table_name <> 'conditionnement' then
        if new.reference_id is null then
            new.reference_id := (select reference_id from conditionnement where id = new.conditionnement_id);
        end if;
    end if;
    new.reference_id := coalesce(new.reference_id, reference_retenue(new.article_id));
    if new.reference_id is null then
        raise exception 'Indiquez l''article ou le produit';
    end if;
    select article_id into a from reference where id = new.reference_id;
    if new.article_id is not null and new.article_id <> a then
        raise exception 'Ce produit est celui d''un autre article';
    end if;
    new.article_id := a;
    if tg_table_name <> 'conditionnement' and coalesce(current_setting('stocks.absorption', true), '') <> 'oui' then
        if exists (select 1 from conditionnement where id = new.conditionnement_id and reference_id <> new.reference_id) then
            raise exception 'Ce conditionnement est celui d''un autre produit de l''article';
        end if;
    end if;
    return new;
end $$;
create trigger a_article before insert or update on article_fournisseur for each row execute function deduire_article();
create trigger a_article before insert or update on code_barre for each row execute function deduire_article();
create trigger a_article before insert or update on conditionnement for each row execute function deduire_article();

-- ============================================================================
-- 4. Règles : conditionnements
-- ============================================================================

-- Description d'un conditionnement, au singulier ou au pluriel (quand il est contenu par plusieurs). Avec un
-- article, l'unité de stock termine la phrase (boîte de 14 comprimés) ; sans, elle est sous-entendue (boîte de 14).
create function decrire_conditionnement(p_forme bigint, p_nombre numeric, p_contenu bigint, p_article bigint, p_pluriel boolean default false) returns text language plpgsql stable as $$
declare
    f   forme_conditionnement%rowtype;
    c   conditionnement%rowtype;
    nom text;
    u   text;
begin
    select * into f from forme_conditionnement where id = p_forme;
    nom := case when p_pluriel then coalesce(nullif(btrim(f.pluriel), ''), pluriel_fr(f.libelle)) else f.libelle end;
    if p_contenu is null then
        select nullif(btrim(unite_stock), '') into u from article where id = p_article;
        return nom || ' de ' || nombre_fr(p_nombre) || coalesce(' ' || case when p_nombre > 1 then pluriel_fr(u) else u end, '');
    end if;
    select * into c from conditionnement where id = p_contenu;
    u := decrire_conditionnement(c.forme_id, c.nombre, c.contenu_id, p_article, p_nombre > 1);
    return nom || ' de ' || nombre_fr(p_nombre) || ' ' || lower(left(u, 1)) || substr(u, 2);
end $$;

-- Niveau : celui donné, sinon le niveau habituel de la forme ; contenu : le niveau actif du dessous du même produit ;
-- libellé et unités de stock calculés. Un niveau plus petit posé à une place prise glisse dessous, et ceux du dessus
-- montent d'un cran ; un niveau déplacé ou réactivé garde ce qu'il contient en unités de stock. Un inactif reste figé
-- dans l'emboîtement qu'il avait.
create function composer_conditionnement() returns trigger language plpgsql as $$
declare
    d conditionnement%rowtype;
    o conditionnement%rowtype;
    x record;
    q numeric;
begin
    if new.forme_id is null then
        raise exception 'Choisissez la forme du conditionnement (boîte, carton, sachet…)';
    end if;
    if new.nombre is null or new.nombre <= 0 then
        raise exception 'Indiquez combien il en contient';
    end if;
    if tg_op = 'UPDATE' and new.reference_id <> old.reference_id and coalesce(current_setting('stocks.absorption', true), '') <> 'oui' then
        raise exception 'Un conditionnement ne change pas de produit';
    end if;
    if new.niveau is null then
        new.niveau := (select niveau from forme_conditionnement where id = new.forme_id);
    end if;
    if new.niveau not between 1 and 3 then
        raise exception 'Un conditionnement est de niveau 1, 2 ou 3';
    end if;
    -- Inactif : figé dans l'emboîtement qu'il avait ; son libellé suit seulement sa forme et son nombre.
    if not new.actif then
        if tg_op = 'UPDATE' and not old.actif and new.niveau <> old.niveau then
            raise exception 'Un conditionnement inactif ne change pas de niveau : réactivez-le d''abord';
        end if;
        new.quantite := new.nombre * coalesce((select quantite from conditionnement where id = new.contenu_id), 1);
        new.libelle := decrire_conditionnement(new.forme_id, new.nombre, new.contenu_id, new.article_id);
        return new;
    end if;
    select * into d from conditionnement where reference_id = new.reference_id and actif and niveau < new.niveau and id <> coalesce(new.id, 0)
     order by niveau desc limit 1;
    -- Déplacé d'un niveau à l'autre, ou réactivé, sans changer son nombre : il garde ce qu'il contient en unités de stock.
    if tg_op = 'UPDATE' and (new.niveau <> old.niveau or not old.actif) and new.nombre = old.nombre then
        q := coalesce(d.quantite, 1);
        if old.quantite % q <> 0 then
            raise exception '« % » contient % unités de stock : pas un nombre entier de « % »', old.libelle, nombre_fr(old.quantite), d.libelle;
        end if;
        new.nombre := old.quantite / q;
    end if;
    select * into o from conditionnement where reference_id = new.reference_id and actif and niveau = new.niveau and id <> coalesce(new.id, 0);
    if found then
        -- Un conditionnement plus petit, d'une autre forme, posé à une place prise : il glisse dessous (sachet sous la
        -- boîte), ceux du dessus montent d'un cran.
        q := new.nombre * coalesce(d.quantite, 1);
        if tg_op = 'INSERT' and o.forme_id <> new.forme_id and q < o.quantite and o.quantite % q = 0 then
            if exists (select 1 from conditionnement where reference_id = new.reference_id and actif and niveau = 3) then
                raise exception 'Ce produit a déjà trois niveaux de conditionnement : « % » ne peut pas glisser sous « % »',
                    decrire_conditionnement(new.forme_id, new.nombre, d.id, new.article_id), o.libelle;
            end if;
            for x in select id from conditionnement where reference_id = new.reference_id and actif and niveau >= new.niveau order by niveau desc loop
                update conditionnement set niveau = niveau + 1 where id = x.id;
            end loop;
        elsif tg_op = 'UPDATE' and not old.actif then
            raise exception 'Le niveau % de ce produit est pris par « % » : désactivez-le d''abord, ou placez celui-ci à un autre niveau', new.niveau, o.libelle;
        else
            raise exception 'Ce produit a déjà ce niveau de conditionnement (niveau %) : % (modifiez-le, désactivez-le, ou choisissez un autre niveau)', new.niveau, o.libelle;
        end if;
    end if;
    new.contenu_id := d.id;
    new.quantite := new.nombre * coalesce(d.quantite, 1);
    new.libelle := decrire_conditionnement(new.forme_id, new.nombre, new.contenu_id, new.article_id);
    return new;
end $$;
create trigger b_composer before insert or update on conditionnement for each row execute function composer_conditionnement();

-- Les niveaux actifs du dessus suivent. Emboîtement changé (un niveau ajouté, retiré, déplacé, désactivé ou réactivé) :
-- chacun garde ce qu'il contient en unités de stock (un carton de 50 se compte désormais en 5 boîtes de 10), s'il en
-- contient un nombre entier. Un nombre changé : les niveaux du dessus gardent leur nombre (le carton de 10 boîtes suit
-- sa boîte).
create function enchainer_niveaux() returns trigger language plpgsql as $$
declare
    ref bigint := coalesce(new.reference_id, old.reference_id);
    d   conditionnement%rowtype;
    x   record;
    q   numeric;
begin
    if pg_trigger_depth() > 1 then
        return null;
    end if;
    if tg_op <> 'UPDATE' or new.niveau <> old.niveau or new.actif <> old.actif then
        for x in select * from conditionnement where reference_id = ref and actif order by niveau loop
            d := null;
            select * into d from conditionnement where reference_id = ref and actif and niveau < x.niveau order by niveau desc limit 1;
            q := coalesce(d.quantite, 1);
            if x.quantite % q <> 0 then
                raise exception '« % » contient % unités de stock : pas un nombre entier de « % »', x.libelle, nombre_fr(x.quantite), d.libelle;
            end if;
            update conditionnement set nombre = x.quantite / q where id = x.id;
        end loop;
    else
        for x in select id from conditionnement where reference_id = ref and actif order by niveau loop
            update conditionnement set nombre = nombre where id = x.id;
        end loop;
    end if;
    return null;
end $$;
create trigger enchainer after insert or update of nombre, forme_id, niveau, actif or delete on conditionnement for each row execute function enchainer_niveaux();

-- Supprimer un conditionnement : refusé s'il a été commandé ou mouvementé (l'historique le désigne) ; sinon ses prix
-- passent au niveau du dessous (à l'unité s'il n'y en a pas), ses codes-barres disparaissent avec lui, et un ancien
-- conditionnement qui le contenait contient désormais ce qu'il contenait. La reprise d'un produit vierge (qui déplace
-- d'abord codes et prix) passe outre.
create function supprimer_conditionnement() returns trigger language plpgsql as $$
declare
    n_cmd integer;
    n_mvt integer;
    dessous bigint;
begin
    if pg_trigger_depth() > 1 then
        return old;
    end if;
    select count(*) into n_cmd from commande_ligne where conditionnement_id = old.id;
    select count(*) into n_mvt from mouvement where conditionnement_id = old.id;
    if n_cmd + n_mvt > 0 then
        raise exception '« % » a déjà servi (%) : il ne se supprime pas, l''historique le désigne. Désactivez-le (il ne sera plus proposé), ou corrigez sa forme, son contenu ou son niveau',
            old.libelle, concat_ws(', ', case when n_cmd > 0 then n_cmd || case when n_cmd > 1 then ' lignes de commande' else ' ligne de commande' end end,
                                         case when n_mvt > 0 then n_mvt || case when n_mvt > 1 then ' mouvements' else ' mouvement' end end);
    end if;
    dessous := case when old.actif then (select id from conditionnement where reference_id = old.reference_id and actif and niveau < old.niveau
                                          order by niveau desc limit 1)
                    else old.contenu_id end;
    update article_fournisseur set conditionnement_id = dessous where conditionnement_id = old.id;
    delete from code_barre where conditionnement_id = old.id;
    update conditionnement set contenu_id = old.contenu_id, nombre = nombre * old.nombre where contenu_id = old.id and not actif;
    return old;
end $$;
create trigger a_supprimer before delete on conditionnement for each row execute function supprimer_conditionnement();

-- Libellés à refaire quand l'unité de stock change (« boîte de 14 gélules »).
create function libelles_conditionnements() returns trigger language plpgsql as $$
begin
    update conditionnement set nombre = nombre where article_id = new.id;
    return null;
end $$;
create trigger libelles_conditionnements after update of unite_stock on article for each row execute function libelles_conditionnements();

-- Conditionnement d'un produit décrit en toutes lettres : « 14 » (son premier niveau, sinon une boîte de 14),
-- « boîte de 14 », « flacon 1 », « carton de 10 » (10 du niveau du dessous), « carton de 10 boîtes de 14 »,
-- « boîte de 10 sachets de 5 », « 10 x 14 ». Le niveau : celui au-dessus du conditionnement décrit dedans, sinon
-- le niveau habituel de la forme. Retrouvé parmi les actifs, sinon créé (un plus petit glisse sous celui qui tient sa
-- place) ; un niveau déjà là, de même forme et d'un autre contenu, est refusé (il se modifie sur sa fiche).
create function conditionnement_texte(p_texte text, p_reference bigint) returns bigint language plpgsql as $$
declare
    m       text[];
    f       text;
    forme   bigint;
    niv     smallint;
    n       numeric;
    reste   text;
    dessous conditionnement%rowtype;
    k       conditionnement%rowtype;
    id_k    bigint;
begin
    if p_reference is null then
        raise exception 'Indiquez l''article ou le produit du conditionnement';
    end if;
    m := regexp_match(coalesce(p_texte, ''), '^\s*(\D*?)\s*(\d+(?:[.,]\d+)?)\s*(.*)$');
    if m is null then
        raise exception 'Décrivez le conditionnement avec son contenu : « boîte de 14 », « carton de 10 boîtes de 14 »…';
    end if;
    n := replace(m[2], ',', '.')::numeric;
    f := btrim(regexp_replace(m[1], '(^|\s)(de|d'')\s*$', '', 'i'));
    -- Ce qui suit le nombre : le niveau contenu s'il a lui-même un nombre, sinon l'unité (ignorée).
    reste := btrim(regexp_replace(m[3], '^(de|d''|x|×|\*)\s*', '', 'i'));
    if reste ~ '\d' then
        -- En deux temps : une requête qui le créerait ne verrait pas le conditionnement créé.
        id_k := conditionnement_texte(reste, p_reference);
        select * into dessous from conditionnement where id = id_k;
        niv := dessous.niveau + 1;
        if niv > 3 then
            raise exception 'Ce produit a déjà trois niveaux de conditionnement : rien ne peut contenir « % »', dessous.libelle;
        end if;
    end if;
    if f <> '' then
        select id, coalesce(niv, niveau) into forme, niv from forme_conditionnement
         where unite_normalisee(f) in (unite_normalisee(libelle), unite_normalisee(coalesce(nullif(btrim(pluriel), ''), libelle)))
         order by actif desc, ordre, id limit 1;
        if forme is null then
            raise exception 'Forme de conditionnement inconnue : « % » (connues : %)', f,
                (select string_agg(lower(libelle), ', ' order by niveau, ordre, id) from forme_conditionnement where actif);
        end if;
    elsif dessous.id is not null then
        -- « 10 x 14 » : une forme habituelle du niveau au-dessus de celui décrit.
        select id into forme from forme_conditionnement
         order by niveau = niv desc, niveau > dessous.niveau desc, niveau, actif desc, ordre, id limit 1;
    else
        -- Un nombre seul : le premier niveau du produit s'il a ce contenu, sinon une boîte.
        select * into k from conditionnement where reference_id = p_reference and niveau = 1 and actif;
        if found and k.nombre = n then
            return k.id;
        end if;
        select id, niveau into forme, niv from forme_conditionnement where niveau = 1
         order by unite_normalisee(libelle) = 'boite' desc, actif desc, ordre, id limit 1;
    end if;
    if dessous.id is null then
        -- Sans dire ce qu'elle contient : la même forme déjà là, à n'importe quel niveau.
        select * into k from conditionnement where reference_id = p_reference and forme_id = forme and actif order by niveau limit 1;
        if found then
            if k.nombre = n then
                return k.id;
            end if;
            raise exception 'Ce produit a déjà « % » (niveau %) : modifiez-le sur sa fiche si son contenu a changé', k.libelle, k.niveau;
        end if;
        -- Sinon au-dessus des formes habituellement plus petites (un carton au-dessus d'une boîte de niveau 2) ; à
        -- niveau habituel égal (un sachet et une boîte), le plus petit glisse dessous.
        loop
            select * into k from conditionnement where reference_id = p_reference and niveau = niv and actif;
            exit when not found or (select niveau from forme_conditionnement where id = k.forme_id)
                                   >= (select niveau from forme_conditionnement where id = forme);
            niv := niv + 1;
        end loop;
        if niv > 3 then
            raise exception 'Ce produit a déjà trois niveaux de conditionnement : décrivez ce qu''il contient, ou modifiez un niveau sur sa fiche';
        end if;
    else
        -- À sa place au-dessus du conditionnement décrit dedans.
        select * into k from conditionnement where reference_id = p_reference and niveau = niv and actif;
        if found and k.forme_id = forme and k.nombre = n then
            return k.id;
        end if;
        if found and k.forme_id = forme then
            raise exception 'Ce produit a déjà « % » à ce niveau : modifiez-le sur sa fiche si son contenu a changé', k.libelle;
        end if;
    end if;
    insert into conditionnement (reference_id, forme_id, nombre, niveau) values (p_reference, forme, n, niv) returning id into id_k;
    return id_k;
end $$;

-- Conditionnement proposé pour un mouvement. Achat : la boîte du prix de ce fournisseur (de l'établissement, sinon du
-- groupe), sinon celle du prix principal. Délivrance : le niveau délivré de l'article, chez son produit retenu.
create function conditionnement_defaut(p_article bigint, p_etab bigint, p_fournisseur bigint, p_delivrance boolean) returns bigint language sql stable as $$
    select case when p_delivrance then
        (select k.id from conditionnement k join reference r on r.id = k.reference_id join article a on a.id = r.article_id
          where r.article_id = p_article and r.actif and k.actif and k.niveau = a.niveau_delivrance
          order by r.rang, r.id limit 1)
    else
        (select f.conditionnement_id from article_fournisseur f
          where f.article_id = p_article and f.actif and f.conditionnement_id is not null
            and (f.etablissement_id is null or f.etablissement_id = p_etab)
          order by (f.fournisseur_id = p_fournisseur) desc nulls last, f.etablissement_id is null, f.rang, f.id limit 1)
    end
$$;

-- Boîte de la BDPM pour un produit avec un CIP : son premier niveau (créé s'il manque) porte le CIP comme code-barres,
-- marqué à vérifier. Un premier niveau déjà saisi avec un autre contenu ne change pas.
create function proposer_conditionnements(p_reference bigint) returns bigint language plpgsql as $$
declare
    r reference%rowtype;
    a article%rowtype;
    u record;
    k conditionnement%rowtype;
begin
    select * into r from reference where id = p_reference;
    select * into a from article where id = r.article_id;
    if r.cip13 is null then
        return null;
    end if;
    select (presentation_unites(p.presentation)).* into u from ref_cip p where p.cip13 = r.cip13 limit 1;
    if u.unite is null or u.quantite <= 1 or unite_normalisee(u.unite) <> unite_normalisee(a.unite_stock) then
        return null;
    end if;
    if exists (select 1 from code_barre where article_id = a.id and cle_code(type, valeur) = cle_code('gtin', r.cip13)) then
        return null;
    end if;
    select * into k from conditionnement where reference_id = r.id and niveau = 1 and actif;
    if not found then
        insert into conditionnement (reference_id, forme_id, nombre)
        values (r.id, (select id from forme_conditionnement where niveau = 1
                        order by unite_normalisee(libelle) = 'boite' desc, actif desc, ordre, id limit 1), u.quantite)
        returning * into k;
    elsif k.quantite <> u.quantite then
        return null;
    end if;
    insert into code_barre (reference_id, valeur, type, conditionnement_id, origine) values (r.id, r.cip13, 'gtin', k.id, 'bdpm');
    return k.id;
end $$;

-- CIP saisi ou changé : la boîte de la BDPM est proposée.
create function conditionnements_officiels() returns trigger language plpgsql as $$
begin
    perform proposer_conditionnements(new.id);
    return null;
end $$;
create trigger conditionnements_officiels after insert or update of cip13 on reference for each row execute function conditionnements_officiels();

-- ============================================================================
-- 4. Règles : tarifs
-- ============================================================================

-- Désigner un nouveau fournisseur principal fait passer l'ancien au rang 2.
create function retrograder_principal() returns trigger language plpgsql as $$
begin
    if new.rang = 1 and new.actif then
        update article_fournisseur set rang = 2
         where article_id = new.article_id
           and coalesce(etablissement_id, 0) = coalesce(new.etablissement_id, 0)
           and rang = 1 and actif and id <> new.id;
    end if;
    return new;
end $$;
create trigger a_principal before insert or update of rang, actif, article_id, etablissement_id on article_fournisseur for each row execute function retrograder_principal();

-- Prix en vigueur d'un article chez un fournisseur : celui de l'établissement, sinon celui du groupe ; s'il en a
-- plusieurs, d'abord celui du niveau demandé (prix au carton), sinon le premier (tous sont par unité de stock). Un article se
-- commande dans n'importe quel niveau de son produit, pas seulement celui du tarif.
create function prix_en_vigueur(p_article bigint, p_fournisseur bigint, p_etab bigint, p_conditionnement bigint default null) returns setof article_fournisseur language sql stable as $$
    select f.* from article_fournisseur f
     where f.article_id = p_article and f.fournisseur_id = p_fournisseur and f.actif
       and (f.etablissement_id is null or f.etablissement_id = p_etab)
       and current_date between coalesce(f.date_debut, '-infinity') and coalesce(f.date_fin, 'infinity')
     order by f.etablissement_id is null, coalesce(f.conditionnement_id = p_conditionnement, false) desc, f.rang, f.id
     limit 1
$$;

-- Un tarif qui s'écarte trop de l'ancien (réglage « ecart_prix_alerte ») doit être confirmé.
create function controler_tarif() returns trigger language plpgsql as $$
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

-- Tarifs dont le dernier prix payé diffère et n'a pas encore été vérifié ; le prix payé se compare au tarif du niveau reçu.
-- `p_magasin` : reçus dans ce lieu (vide : partout).
create function tarifs_a_verifier(p_magasin bigint) returns table(tarif_id bigint, prix numeric, le timestamptz, reception_id bigint) language sql stable as $$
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

-- ============================================================================
-- 4. Règles : commandes
-- ============================================================================

-- Magasins qu'une commande livrée dans celui-ci sert à remplir : même pharmacie (ou économat) du même site
-- (réserve, frigo, coffre…). Seuils, stock et commandes en cours y sont comptés ensemble. Une armoire ou un arsenal est un
-- lieu de travail à lui seul (le bloc) : il ne se regroupe pas avec les autres magasins de service du site.
create function magasins_commandes_ensemble(p_magasin bigint) returns setof bigint language sql stable as $$
    select x.id from magasin m
      join magasin x on x.type = m.type and x.etablissement_id = m.etablissement_id
                    and x.pui_id is not distinct from m.pui_id and x.actif
                    and (m.type <> 'service' or x.id = m.id)
     where m.id = p_magasin
$$;

-- Déjà reçu sur une ligne, en unités de stock (un retour au fournisseur lié à la ligne la remet en attente).
create function commande_recu(p_ligne bigint) returns numeric language sql stable as $$
    select coalesce(sum(case when type = 'reception' then quantite else -quantite end), 0)
      from mouvement where commande_ligne_id = p_ligne
$$;

-- Reste à livrer d'une ligne, en unités de stock.
create function commande_reste(l commande_ligne) returns numeric language sql stable as $$
    select case when l.soldee then 0 else greatest(l.quantite - commande_recu(l.id), 0) end
$$;

-- Consommation d'un ensemble de magasins (une réserve, son frigo, son coffre…), par article, en unités de stock : sorties
-- vers les UF et transferts vers un autre magasin, moins les retours de service. Ce qui circule à l'intérieur de
-- l'ensemble ne compte pas ; un transfert reçu est un approvisionnement, pas une consommation négative. `jours` : la
-- période, ramenée à l'ancienneté de l'article dans ces magasins (au moins 7 jours) pour un article récent.
-- Le stock en dépôt ou en prêt n'y compte pas : il se complète par le fournisseur, pas par une commande.
create function consommations(p_magasins bigint[], p_jours integer)
returns table (article_id bigint, quantite numeric, jours integer) language sql stable as $$
    with v as (
        select v.article_id,
               case when v.type = 'retour_service' then -v.quantite else v.quantite end as q
          from mouvement v
         where v.le > now() - make_interval(days => p_jours)
           and v.regime = 'propre'  -- poser un dépôt ou un prêt ne consomme rien de ce qu'on commande
           and ((v.type in ('sortie', 'transfert') and v.magasin_source_id = any(p_magasins)
                 and not coalesce(v.magasin_destination_id = any(p_magasins), false))
                or (v.type = 'retour_service' and v.magasin_destination_id = any(p_magasins)))
    )
    select v.article_id, greatest(sum(v.q), 0),
           least(p_jours, greatest(7, (select ceil(extract(epoch from now() - min(e.le)) / 86400)::integer from mouvement e
                                        where e.article_id = v.article_id
                                          and (e.magasin_destination_id = any(p_magasins) or e.magasin_source_id = any(p_magasins)))))
      from v group by v.article_id
$$;

-- Disponibilité d'un article d'après l'ANSM : la fiche la plus grave en cours parmi ses produits actifs (rupture, puis
-- arrêt de commercialisation, puis tension), avec le nombre de produits touchés sur ceux que la BDPM connaît. Tous
-- touchés : l'article manque ; certains seulement : un autre de ses produits peut le remplacer.
create function disponibilite_article(p_article bigint)
returns table (statut smallint, libelle text, debut date, remise_dispo date, mise_a_jour date, lien text, touches integer, produits integer)
language sql stable as $$
    with p as (
        select r.id, d.statut, d.libelle, d.debut, d.remise_dispo, d.mise_a_jour, d.lien
          from reference r left join lateral disponibilite_bdpm(r.cis, r.cip13) d on true
         where r.article_id = p_article and r.actif and r.cis is not null
    )
    select x.statut, x.libelle, x.debut, x.remise_dispo, x.mise_a_jour, x.lien,
           (select count(*) from p where p.statut is not null)::integer, (select count(*) from p)::integer
      from p x
     where x.statut is not null
     order by case x.statut when 1 then 1 when 3 then 2 else 3 end, x.debut
     limit 1
$$;

-- Commande : modifiable en préparation, figée une fois validée ; envoi noté après la validation (d'office si l'envoi
-- n'est pas suivi).
create function verifier_commande() returns trigger language plpgsql as $$
declare
    m    magasin%rowtype;
    recu boolean;
begin
    if tg_op = 'DELETE' then
        if old.statut <> 'brouillon' then
            raise exception 'Seule une commande en préparation se supprime : annulez-la';
        end if;
        return old;
    end if;
    if tg_op = 'INSERT' then
        new.statut := 'brouillon';
        new.validee_le := null;
        new.envoyee_le := null;
    elsif old.statut <> 'brouillon' and (new.fournisseur_id, new.etablissement_id, new.magasin_id)
                                        is distinct from (old.fournisseur_id, old.etablissement_id, old.magasin_id) then
        raise exception 'Commande déjà validée : le fournisseur, l''établissement et le magasin ne changent plus';
    elsif ((new.fournisseur_id, new.etablissement_id) is distinct from (old.fournisseur_id, old.etablissement_id)
           or (select type from magasin where id = new.magasin_id) <> (select type from magasin where id = old.magasin_id))
          and exists (select 1 from commande_ligne where commande_id = new.id) then
        raise exception 'La commande contient déjà des lignes pour ce fournisseur et cet établissement : faites une nouvelle commande';
    end if;
    if tg_op = 'INSERT' or (new.etablissement_id, new.magasin_id) is distinct from (old.etablissement_id, old.magasin_id) then
        select * into m from magasin where id = new.magasin_id;
        if m.type = 'service' or (m.magasin_source_id is not null and not m.reception_directe) then
            raise exception 'Ce magasin ne reçoit pas des fournisseurs : choisissez un magasin en tête de chaîne';
        end if;
        if not proprietaire_admis(new.magasin_id, new.etablissement_id) then
            raise exception 'Ce magasin ne garde pas de stock pour cet établissement';
        end if;
    end if;
    if tg_op = 'UPDATE' and new.statut <> old.statut then
        recu := exists (select 1 from mouvement v join commande_ligne l on l.id = v.commande_ligne_id where l.commande_id = new.id);
        if old.statut = 'annulee' then
            raise exception 'Une commande annulée ne se rouvre pas';
        elsif new.statut in ('brouillon', 'annulee') and recu then
            raise exception 'Cette commande a déjà des réceptions : soldez plutôt ce qui reste à livrer';
        elsif old.statut = 'brouillon' and new.statut not in ('validee', 'annulee') then
            raise exception 'Validez d''abord la commande';
        elsif old.statut = 'brouillon' and new.statut = 'validee' then
            if not exists (select 1 from commande_ligne where commande_id = new.id) then
                raise exception 'La commande est vide';
            end if;
            new.validee_le := now();
            new.livraison_prevue := coalesce(new.livraison_prevue,
                current_date + (select delai_livraison from fournisseur where id = new.fournisseur_id));
            -- Envoi non suivi : la commande part dès qu'elle est validée.
            if coalesce(parametre_texte('commande_suivre_envoi'), 'oui') <> 'oui' then
                new.envoyee_le := now();
            end if;
        elsif new.statut = 'brouillon' then
            -- Remise en préparation : elle repartira, validée puis envoyée de nouveau.
            new.validee_le := null;
            new.envoyee_le := null;
        end if;
    end if;
    if tg_op = 'UPDATE' and new.envoyee_le is distinct from old.envoyee_le and new.statut = old.statut then
        if new.statut = 'brouillon' then
            raise exception 'Validez d''abord la commande : seule une commande validée s''envoie';
        elsif new.statut = 'annulee' then
            raise exception 'Commande annulée : son envoi ne se modifie plus';
        elsif new.envoyee_le > now() then
            raise exception 'La date d''envoi ne peut pas être dans le futur';
        elsif new.envoyee_le < new.validee_le then
            raise exception 'La commande ne peut pas être envoyée avant d''avoir été validée';
        elsif new.envoyee_le is null and exists (select 1 from mouvement v join commande_ligne l on l.id = v.commande_ligne_id where l.commande_id = new.id) then
            raise exception 'Cette commande a déjà des réceptions : elle a forcément été envoyée';
        end if;
    end if;
    return new;
end $$;
create trigger coherence before insert or update or delete on commande for each row execute function verifier_commande();

-- Lignes de commande : mêmes règles, article et conditionnement utilisables, quantité en unités de stock calculée ; le tarif
-- est celui du niveau commandé.
create function verifier_commande_ligne() returns trigger language plpgsql as $$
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
create trigger coherence before insert or update or delete on commande_ligne for each row execute function verifier_commande_ligne();

-- Ligne de commande : le produit du conditionnement, sinon du prix du fournisseur, sinon le retenu ; figé une fois
-- la commande validée.
create function reference_commande_ligne() returns trigger language plpgsql as $$
declare
    c commande%rowtype;
begin
    select * into c from commande where id = new.commande_id;
    if tg_op = 'UPDATE' and new.reference_id is distinct from old.reference_id and c.statut <> 'brouillon' then
        raise exception 'Commande déjà validée : ses lignes ne changent plus';
    end if;
    if new.reference_id is null then
        new.reference_id := coalesce(
            (select reference_id from conditionnement where id = new.conditionnement_id),
            (select reference_id from prix_en_vigueur(new.article_id, c.fournisseur_id, c.etablissement_id)),
            reference_retenue(new.article_id));
    end if;
    perform exiger_reference(new.reference_id, new.article_id);
    if exists (select 1 from conditionnement where id = new.conditionnement_id and reference_id <> new.reference_id) then
        raise exception 'Ce conditionnement est celui d''un autre produit de l''article';
    end if;
    return new;
end $$;
create trigger reference before insert or update on commande_ligne for each row execute function reference_commande_ligne();

-- Avancement d'une commande validée, d'après ce qui reste à livrer.
create function avancer_commande(p_commande bigint) returns void language plpgsql as $$
declare
    nouveau text;
begin
    perform 1 from commande where id = p_commande and statut in ('validee', 'partielle', 'terminee') for update;
    if not found then return; end if;
    select case when bool_and(commande_reste(l) = 0) then 'terminee'
                when bool_or(commande_recu(l.id) > 0) then 'partielle'
                else 'validee' end
      into nouveau from commande_ligne l where l.commande_id = p_commande;
    update commande set statut = nouveau where id = p_commande and statut <> nouveau;
end $$;

-- Ligne soldée (reliquat qu'on n'attend plus) ou remise en attente : la commande avance.
create function solder_commande_ligne() returns trigger language plpgsql as $$
begin
    perform avancer_commande(new.commande_id);
    return null;
end $$;
create trigger avancer after update of soldee on commande_ligne for each row
    when (old.soldee is distinct from new.soldee)
    execute function solder_commande_ligne();

-- Réception (ou retour au fournisseur) liée à une ligne de commande. Le nom du trigger le place après
-- « appliquer », qui complète le mouvement.
create function verifier_mouvement_commande() returns trigger language plpgsql as $$
declare
    l commande_ligne%rowtype;
    c commande%rowtype;
begin
    if new.type not in ('reception', 'retour_fournisseur') then
        raise exception 'Seule une réception ou un retour au fournisseur se lie à une commande';
    end if;
    select * into l from commande_ligne where id = new.commande_ligne_id;
    select * into c from commande where id = l.commande_id;
    if l.article_id <> new.article_id then
        raise exception 'Cette ligne de commande concerne un autre article';
    end if;
    if c.fournisseur_id <> new.fournisseur_id then
        raise exception 'La commande % est chez un autre fournisseur', c.code;
    end if;
    if c.statut in ('brouillon', 'annulee') then
        raise exception 'La commande % n''est pas validée', c.code;
    end if;
    if c.etablissement_id <> coalesce(new.proprietaire_destination_id, new.proprietaire_id) then
        raise exception 'La commande % est celle d''un autre établissement', c.code;
    end if;
    if new.type = 'retour_fournisseur' and new.quantite > commande_recu(l.id) then
        raise exception 'Retour supérieur à ce qui a été reçu sur la commande %', c.code;
    end if;
    return new;
end $$;
create trigger commande before insert on mouvement for each row
    when (new.commande_ligne_id is not null)
    execute function verifier_mouvement_commande();

-- Réception ou retour lié à une ligne : la commande avance.
create function suivre_mouvement_commande() returns trigger language plpgsql as $$
begin
    perform avancer_commande((select commande_id from commande_ligne where id = new.commande_ligne_id));
    return null;
end $$;
create trigger commande_suivi after insert on mouvement for each row
    when (new.commande_ligne_id is not null)
    execute function suivre_mouvement_commande();

-- ============================================================================
-- 4. Règles : mouvements et stock
-- ============================================================================

-- Réception saisie comme un simple mouvement : elle reçoit aussi son numéro, son régime et la date du mouvement. Avant les
-- autres triggers, pour que le compteur soit toujours verrouillé avant le stock (sinon deux réceptions simultanées
-- pourraient se bloquer).
create function numeroter_reception() returns trigger language plpgsql as $$
begin
    if new.type <> 'reception' then
        new.reception_id := null;
    elsif new.reception_id is null and new.fournisseur_id is not null then
        insert into reception (fournisseur_id, etablissement_id, magasin_id, document, regime, le, intervention_le)
        select new.fournisseur_id, m.etablissement_id, m.id, new.document, coalesce(new.regime, 'propre'), new.le,
               case when new.regime = 'pret' then new.le::date end
          from magasin m where m.id = new.magasin_destination_id
        returning id into new.reception_id;
    end if;
    return new;
end $$;
create trigger a_reception before insert on mouvement for each row execute function numeroter_reception();

-- Numéro du bon, ou ajout d'une ligne à un bon du jour ; un nouveau bon prend la date de son mouvement (pose saisie après
-- coup). Avant les autres triggers : compteur verrouillé avant le stock.
create function numeroter_bon() returns trigger language plpgsql as $$
declare
    b     bon%rowtype;
    genre text := case when new.type like 'inventaire%' then 'inventaire' else new.type end;
    -- Seul ce qui a un sens pour ce type de mouvement compte.
    dest  bigint := case when new.type = 'transfert' then new.magasin_destination_id end;
    uf    bigint := case when new.type in ('sortie', 'retour_service') then new.uf_id end;
    sej   text := case when new.type in ('sortie', 'retour_service') then nullif(btrim(new.sejour), '') end;
    frn   bigint := case when new.type = 'retour_fournisseur' then new.fournisseur_id end;
    mag   magasin%rowtype;
begin
    if new.type = 'reception' then
        new.bon_id := null;
        return new;
    end if;
    select * into mag from magasin
     where id = case when new.type in ('retour_service', 'inventaire_plus') then new.magasin_destination_id else new.magasin_source_id end;
    if not found then return new; end if;  -- magasin manquant : refusé ensuite, avec le bon message
    if new.bon_id is null then
        insert into bon (type, etablissement_id, magasin_id, magasin_destination_id, uf_id, sejour, fournisseur_id, le)
        values (genre, mag.etablissement_id, mag.id, dest, uf, sej, frn, new.le)
        returning id into new.bon_id;
        return new;
    end if;
    select * into b from bon where id = new.bon_id;
    if not found then
        raise exception 'Bon inconnu';
    elsif b.type <> genre then
        raise exception 'Le bon % est d''un autre type', b.code;
    elsif b.le::date <> new.le::date then
        raise exception 'Le bon % date d''un autre jour : laissez le bon vide pour en ouvrir un nouveau', b.code;
    elsif b.etablissement_id <> mag.etablissement_id then
        raise exception 'Le bon % est celui d''un autre établissement', b.code;
    elsif (b.magasin_destination_id, b.uf_id, b.sejour, b.fournisseur_id) is distinct from (dest, uf, sej, frn) then
        raise exception 'Le bon % a un autre destinataire (UF, séjour, magasin ou fournisseur) : laissez le bon vide pour en ouvrir un nouveau', b.code;
    end if;
    return new;
end $$;
create trigger a_bon before insert on mouvement for each row execute function numeroter_bon();

-- Réceptions simultanées d'un même nouveau lot : la première crée le lot, les autres attendent et le
-- retrouvent (sinon : doublon refusé par l'index unique du lot). Verrou de transaction sur (article, lot),
-- pris avant « appliquer » (les déclencheurs d'un même moment s'exécutent par ordre alphabétique).
create function verrou_lot() returns trigger language plpgsql as $$
begin
    if new.lot is not null and btrim(new.lot) <> '' then
        perform pg_advisory_xact_lock(hashtextextended('lot:' || new.article_id || ':' || upper(btrim(new.lot)), 0));
    end if;
    return new;
end $$;
create trigger a_verrou_lot before insert on mouvement for each row execute function verrou_lot();

-- Écart à une règle des stupéfiants : refusé si la PUI est en contrôle strict (ou s'il n'y a pas de
-- PUI), accepté en contrôle souple à condition d'indiquer un motif.
create function regle_stupefiant(p_pui bigint, p_motif text, p_message text) returns void language plpgsql as $$
begin
    if (select controle_stupefiants from pui where id = p_pui) is distinct from 'souple' then
        raise exception '% (contrôle strict de la PUI)', p_message;
    end if;
    if coalesce(btrim(p_motif), '') = '' then
        raise exception '% : la PUI est en contrôle souple, indiquez un motif pour passer outre', p_message;
    end if;
end $$;

-- Un lot reçoit sa péremption après coup : les lignes de stock « sans péremption » de ce lot la
-- prennent, et fusionnent avec une ligne identique qui l'avait déjà.
create function completer_peremption_stock(p_article bigint, p_lot text, p_per date) returns void language plpgsql as $$
declare
    l stock%rowtype;
begin
    for l in select * from stock where article_id = p_article and lot = p_lot and peremption is null for update loop
        update stock set quantite = quantite + l.quantite, maj_le = now()
         where magasin_id = l.magasin_id and coalesce(emplacement_id, 0) = coalesce(l.emplacement_id, 0)
           and article_id = l.article_id and proprietaire_id = l.proprietaire_id and lot = l.lot
           and regime = l.regime and deposant_id is not distinct from l.deposant_id and pret_id is not distinct from l.pret_id
           and coalesce(numero_serie, '') = coalesce(l.numero_serie, '') and peremption = p_per;
        if found then
            delete from stock where id = l.id;
        else
            update stock set peremption = p_per, maj_le = now() where id = l.id;
        end if;
    end loop;
end $$;

-- À chaque ligne d'un article dont le type impose « lot ou série » : l'un des deux au moins.
-- Les réglages obligatoires de l'article (lot, série) sont vérifiés à part (`verifier_tracabilite`).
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

-- Le cœur du stock, en étapes nommées : une fonction par règle. Chaque étape reçoit le mouvement et le rend complété, ne fait
-- que le refuser (« verifier_ »), ou écrit ce qui en découle (« ecrire_ ») ; `appliquer_mouvement`, à la fin, en donne la suite.
-- Le propriétaire au départ est vide si rien ne sort, celui à l'arrivée si rien n'entre : les étapes s'y fient.
create function mouvement_sort(type text) returns boolean language sql immutable as $$
    select type in ('transfert', 'deplacement', 'sortie', 'retour_fournisseur', 'destruction', 'inventaire_moins')
$$;

create function mouvement_entre(type text) returns boolean language sql immutable as $$
    select type in ('reception', 'transfert', 'deplacement', 'retour_service', 'inventaire_plus')
$$;

create function est_stupefiant(p_article bigint) returns boolean language sql stable as $$
    select liste in ('stupefiant', 'assimile_stupefiant') from article where id = p_article
$$;

-- ---------------------------------------------------------------- Ce qui est saisi

-- Saisie en conditionnements (boîtes, cartons…) : convertie en unité de stock. Conditionnement
-- choisi (commun à tout le groupe), sinon celui du prix du fournisseur, ou la délivrance de l'article ;
-- son contenu est recopié sur le mouvement.
create function etape_quantite(mvt mouvement) returns mouvement language plpgsql as $$
begin
    mvt.contenance := null;
    if mvt.nombre is not null or mvt.prix_achat is not null then
        mvt.conditionnement_id := coalesce(mvt.conditionnement_id,
            conditionnement_defaut(mvt.article_id,
                (select etablissement_id from magasin where id = coalesce(mvt.magasin_destination_id, mvt.magasin_source_id)),
                mvt.fournisseur_id, mvt.type in ('sortie', 'retour_service')));
        if mvt.conditionnement_id is null then
            raise exception 'Aucun conditionnement par défaut pour cet article : choisissez-en un, ou saisissez la quantité en unité de stock';
        end if;
        select quantite into mvt.contenance from conditionnement where id = mvt.conditionnement_id;
    else
        mvt.conditionnement_id := null;
    end if;
    if mvt.nombre is not null then
        mvt.quantite := mvt.nombre * mvt.contenance;
    end if;
    if mvt.prix_achat is not null then
        mvt.prix_unitaire := round(mvt.prix_achat / mvt.contenance, 4);
    end if;
    if mvt.quantite is null or mvt.quantite <= 0 then
        raise exception 'Quantité obligatoire (en unité de stock, ou en nombre de conditionnements)';
    end if;
    return mvt;
end $$;

-- Champs attendus selon le type, magasins et emplacements ; ce qui n'a pas de sens pour ce type est vidé.
create function etape_lieux(mvt mouvement) returns mouvement language plpgsql as $$
declare
    sortie    boolean := mouvement_sort(mvt.type);
    entree    boolean := mouvement_entre(mvt.type);
begin
    if sortie and mvt.magasin_source_id is null then raise exception 'Magasin de départ obligatoire pour ce mouvement'; end if;
    if entree and mvt.magasin_destination_id is null then raise exception 'Magasin d''arrivée obligatoire pour ce mouvement'; end if;
    if not sortie then mvt.magasin_source_id := null; mvt.emplacement_source_id := null; mvt.proprietaire_id := null; end if;
    if not entree then mvt.magasin_destination_id := null; mvt.emplacement_destination_id := null; mvt.proprietaire_destination_id := null; end if;
    if mvt.type = 'reception' and mvt.fournisseur_id is null then
        raise exception 'Une réception indique le fournisseur';
    end if;
    if mvt.type = 'retour_fournisseur' and mvt.fournisseur_id is null then raise exception 'Fournisseur obligatoire pour un retour'; end if;
    if mvt.type in ('sortie', 'retour_service') and mvt.uf_id is null then raise exception 'UF obligatoire pour une sortie ou un retour de service'; end if;
    if mvt.type in ('destruction', 'inventaire_plus', 'inventaire_moins') and coalesce(btrim(mvt.motif), '') = '' then
        raise exception 'Motif obligatoire pour une destruction ou un écart d''inventaire';
    end if;
    if mvt.type = 'transfert' and mvt.magasin_source_id = mvt.magasin_destination_id then
        raise exception 'Un transfert change de magasin : pour changer d''emplacement, faites un déplacement';
    end if;
    if mvt.type = 'deplacement' and (mvt.magasin_source_id <> mvt.magasin_destination_id
        or mvt.emplacement_source_id is not distinct from mvt.emplacement_destination_id) then
        raise exception 'Un déplacement reste dans le même magasin et change d''emplacement';
    end if;
    if mvt.emplacement_source_id is not null
       and not exists (select 1 from emplacement where id = mvt.emplacement_source_id and magasin_id = mvt.magasin_source_id) then
        raise exception 'L''emplacement de départ n''appartient pas au magasin de départ';
    end if;
    if mvt.emplacement_destination_id is not null
       and not exists (select 1 from emplacement where id = mvt.emplacement_destination_id and magasin_id = mvt.magasin_destination_id) then
        raise exception 'L''emplacement d''arrivée n''appartient pas au magasin d''arrivée';
    end if;
    -- Stupéfiant qui entre sans emplacement précisé : le coffre du magasin, s'il n'en a qu'un.
    if est_stupefiant(mvt.article_id) and entree and mvt.type <> 'deplacement' and mvt.emplacement_destination_id is null then
        select min(e.id) into mvt.emplacement_destination_id
          from emplacement e join type_emplacement t on t.code = e.type
         where e.magasin_id = mvt.magasin_destination_id and e.actif and t.securise_stupefiants
        having count(*) = 1;
    end if;
    return mvt;
end $$;

-- N° de série : une seule unité, et jamais deux fois en stock.
create function verifier_serie(mvt mouvement) returns void language plpgsql as $$
begin
    if mvt.numero_serie is not null then
        if mvt.quantite <> 1 then
            raise exception 'Un n° de série désigne une seule unité : quantité 1';
        end if;
        if mvt.type in ('reception', 'inventaire_plus', 'retour_service')
           and exists (select 1 from stock where article_id = mvt.article_id and numero_serie = mvt.numero_serie) then
            raise exception 'Le n° de série % de cet article est déjà en stock (%)', mvt.numero_serie,
                (select string_agg(distinct m.code || ' – ' || m.libelle, ', ') from stock s join magasin m on m.id = s.magasin_id
                  where s.article_id = mvt.article_id and s.numero_serie = mvt.numero_serie);
        end if;
    end if;
end $$;

-- Lots : un lot (article, GTIN, n°) a une seule péremption. Reprise si elle manque, refus si elle
-- diffère, complétée (registre et stock) si elle était inconnue ; lot nouveau enregistré à l'entrée.
create function etape_lot(mvt mouvement) returns mouvement language plpgsql as $$
declare
    n         integer;
    lot_ligne lot%rowtype;
begin
    if mvt.lot is not null then
        if mvt.gtin is null then
            -- Plusieurs fabricants ont ce n° de lot : la péremption ou le GTIN départage.
            select count(distinct coalesce(peremption, 'infinity')) into n from lot
             where article_id = mvt.article_id and lot = mvt.lot
               and (mvt.peremption is null or peremption is null or peremption = mvt.peremption);
            if n > 1 then
                raise exception 'Le lot % existe chez plusieurs fabricants de cet article : indiquez le GTIN ou la péremption', mvt.lot;
            end if;
        end if;
        select * into lot_ligne from lot
         where article_id = mvt.article_id and lot = mvt.lot
           and (mvt.gtin is null or coalesce(gtin, '') = mvt.gtin)
         order by (mvt.peremption is not null and peremption = mvt.peremption) desc, (peremption is not null) desc, id
         limit 1;
        if found then
            mvt.gtin := coalesce(mvt.gtin, lot_ligne.gtin);
            if mvt.peremption is null then
                mvt.peremption := lot_ligne.peremption;
            elsif lot_ligne.peremption is null then
                update lot set peremption = mvt.peremption where id = lot_ligne.id;
                perform set_config('stocks.mouvement', 'oui', true);
                perform completer_peremption_stock(mvt.article_id, mvt.lot, mvt.peremption);
                perform set_config('stocks.mouvement', '', true);
            elsif mvt.peremption <> lot_ligne.peremption then
                raise exception 'Le lot % de cet article périme le % : sa péremption ne peut pas être différente (autre fabricant ? indiquez son GTIN)',
                    mvt.lot, to_char(lot_ligne.peremption, 'DD/MM/YYYY');
            end if;
        elsif mouvement_entre(mvt.type) then
            insert into lot (article_id, gtin, lot, peremption) values (mvt.article_id, mvt.gtin, mvt.lot, mvt.peremption);
        end if;
    end if;
    return mvt;
end $$;

-- ---------------------------------------------------------------- À qui est la marchandise

-- Propriétaire au départ : celui indiqué, sinon le seul qui a ce lot ici, sinon l'établissement du magasin.
create function etape_proprietaire_depart(mvt mouvement) returns mouvement language plpgsql as $$
declare
    n         integer;
    seul      bigint;
begin
    if not mouvement_sort(mvt.type) or mvt.proprietaire_id is not null then
        return mvt;
    end if;
    select count(distinct proprietaire_id), min(proprietaire_id) into n, seul from stock
     where magasin_id = mvt.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(mvt.emplacement_source_id, 0)
       and article_id = mvt.article_id and coalesce(lot, '') = coalesce(mvt.lot, '')
       and coalesce(numero_serie, '') = coalesce(mvt.numero_serie, '')
       and coalesce(peremption, 'infinity') = coalesce(mvt.peremption, 'infinity') and quantite > 0;
    if n > 1 then
        raise exception 'Ce lot appartient ici à plusieurs établissements (%) : précisez le propriétaire',
            (select string_agg(distinct e.code, ', ') from stock s join etablissement e on e.id = s.proprietaire_id
              where s.magasin_id = mvt.magasin_source_id and s.article_id = mvt.article_id
                and coalesce(s.lot, '') = coalesce(mvt.lot, ''));
    end if;
    mvt.proprietaire_id := coalesce(seul, (select etablissement_id from magasin where id = mvt.magasin_source_id));
    return mvt;
end $$;

-- Régime (achat, dépôt, prêt) de ce qui sort : celui précisé ; sinon celui de la réception renvoyée ; sinon l'ordre de sortie : une
-- ligne qui suffit, puis ce que dit la convention (l'achat d'abord, par défaut). Ce qui se détruit ou se cède est
-- acheté ; ce qui se rend à un fournisseur est d'abord ce qu'il a déposé ou prêté. Prêt : l'intervention la plus proche.
create function etape_regime_depart(mvt mouvement) returns mouvement language plpgsql as $$
declare
    ligne     stock%rowtype;
begin
    if mvt.regime is null and mvt.retour_de_id is not null then
        select regime, pret_id into mvt.regime, mvt.pret_id from mouvement where id = mvt.retour_de_id;
    end if;
    select s.* into ligne from stock s left join reception p on p.id = s.pret_id
     where s.magasin_id = mvt.magasin_source_id and coalesce(s.emplacement_id, 0) = coalesce(mvt.emplacement_source_id, 0)
       and s.article_id = mvt.article_id and s.proprietaire_id = mvt.proprietaire_id and coalesce(s.lot, '') = coalesce(mvt.lot, '')
       and coalesce(s.numero_serie, '') = coalesce(mvt.numero_serie, '')
       and coalesce(s.peremption, 'infinity') = coalesce(mvt.peremption, 'infinity') and s.quantite > 0
       and (mvt.regime is null or s.regime = mvt.regime) and (mvt.deposant_id is null or s.deposant_id = mvt.deposant_id)
       and (mvt.pret_id is null or s.pret_id = mvt.pret_id)
     order by case when mvt.type = 'destruction'
                     or (mvt.type = 'transfert' and (coalesce(mvt.proprietaire_destination_id, mvt.proprietaire_id) <> mvt.proprietaire_id
                                                     or not proprietaire_admis(mvt.magasin_destination_id, mvt.proprietaire_id)))
                   then s.regime = 'propre'
                   when mvt.type = 'retour_fournisseur' then s.deposant_id is not distinct from mvt.fournisseur_id
                   else true end desc,
              s.regime = 'pret',  -- un prêt attend son intervention : jamais pris s'il y a autre chose
              s.quantite >= mvt.quantite desc,
              rang_sortie(s.magasin_id, s.article_id, s.lot, s.regime, s.deposant_id), p.intervention_le, s.id
     limit 1;
    mvt.regime := coalesce(ligne.regime, mvt.regime, 'propre');
    mvt.deposant_id := case when mvt.regime <> 'propre' then coalesce(ligne.deposant_id, mvt.deposant_id) end;
    mvt.pret_id := case when mvt.regime = 'pret' then coalesce(ligne.pret_id, mvt.pret_id) end;
    if mvt.regime <> 'propre' and mvt.deposant_id is null then
        raise exception 'Fournisseur déposant obligatoire pour du stock en dépôt ou en prêt';
    end if;
    return mvt;
end $$;

-- Réception : le régime du colis ; le fournisseur en est le déposant.
create function etape_regime_reception(mvt mouvement) returns mouvement language plpgsql as $$
declare
    rec       reception%rowtype;
begin
    select * into rec from reception where id = mvt.reception_id;
    if mvt.regime is not null and mvt.regime <> rec.regime then
        raise exception 'Une ligne du colis n''a pas le régime du colis (achat, dépôt ou prêt)';
    end if;
    mvt.regime := coalesce(rec.regime, mvt.regime, 'propre');
    mvt.deposant_id := case when mvt.regime <> 'propre' then mvt.fournisseur_id end;
    mvt.pret_id := case when mvt.regime = 'pret' then mvt.reception_id end;
    if mvt.regime <> 'propre' and mvt.commande_ligne_id is not null then
        raise exception 'Une commande est un achat : ce qui arrive en dépôt ou en prêt ne la sert pas';
    end if;
    return mvt;
end $$;

-- Régime du mouvement, selon qu'il prend du stock, reçoit un colis, ou remet en stock.
create function etape_regime(mvt mouvement) returns mouvement language plpgsql as $$
begin
    if mouvement_sort(mvt.type) then
        return etape_regime_depart(mvt);
    elsif mvt.type = 'reception' then
        return etape_regime_reception(mvt);
    end if;
    -- Retour d'un service, écart d'inventaire en plus : du stock propre.
    if coalesce(mvt.regime, 'propre') <> 'propre' then
        raise exception 'Seuls une réception, un transfert ou un déplacement font entrer du stock en dépôt ou en prêt';
    end if;
    mvt.regime := 'propre';
    mvt.deposant_id := null;
    mvt.pret_id := null;
    return mvt;
end $$;

-- Prix à la réception ; ce qui est en dépôt ou en prêt ne suit pas les règles du stock acheté.
create function verifier_depot(mvt mouvement) returns void language plpgsql as $$
declare
    propre    boolean := mvt.regime = 'propre';
    nat       nature%rowtype;
begin
    select n.* into nat from article a join nature n on n.code = a.nature where a.id = mvt.article_id;
    if mvt.type = 'reception' and propre and mvt.prix_unitaire is null then
        raise exception 'Une réception indique le prix unitaire (sauf en dépôt ou en prêt)';
    end if;
    if not propre then
        if mvt.type = 'reception' and not nat.depot_pret then
            raise exception 'Un article de type « % » ne se reçoit pas en dépôt ni en prêt (réglage du type de produit)', nat.libelle;
        end if;
        if mvt.type = 'destruction' then
            raise exception 'Un produit en dépôt ou en prêt ne se détruit pas : rendez-le à son fournisseur, ou déclarez sa pose';
        end if;
        if mvt.type = 'retour_fournisseur' and mvt.fournisseur_id is distinct from mvt.deposant_id then
            raise exception 'Un produit en dépôt ou en prêt se rend au fournisseur qui l''a déposé (%)',
                (select code || ' – ' || raison_sociale from fournisseur where id = mvt.deposant_id);
        end if;
    end if;
end $$;

-- UF d'un établissement admis dans le magasin (le sien, ou desservi par la même PUI).
create function verifier_uf(mvt mouvement) returns void language plpgsql as $$
declare
    uf_etab   bigint := (select etablissement_id from uf where id = mvt.uf_id);
begin
    if mvt.uf_id is null then
        return;
    end if;
    if not proprietaire_admis(coalesce(mvt.magasin_source_id, mvt.magasin_destination_id), uf_etab) then
        raise exception 'L''UF appartient à un établissement que ce magasin ne dessert pas';
    end if;
    if not article_utilisable(mvt.article_id, uf_etab) then
        raise exception 'L''établissement de cette UF n''utilise pas cet article';
    end if;
end $$;

-- Propriétaire à l'arrivée : celui indiqué, sinon le même si ce magasin l'admet, sinon l'établissement qui y utilise l'article.
create function etape_proprietaire_arrivee(mvt mouvement) returns mouvement language plpgsql as $$
declare
    n         integer;
    seul      bigint;
    dst       magasin%rowtype;
    uf_etab   bigint := (select etablissement_id from uf where id = mvt.uf_id);
begin
    if not mouvement_entre(mvt.type) then
        return mvt;
    end if;
    select * into dst from magasin where id = mvt.magasin_destination_id;
    if mvt.proprietaire_destination_id is null then
        if mvt.type = 'deplacement' then
            mvt.proprietaire_destination_id := mvt.proprietaire_id;
        elsif mvt.type = 'transfert' and proprietaire_admis(dst.id, mvt.proprietaire_id) then
            mvt.proprietaire_destination_id := mvt.proprietaire_id;
        elsif mvt.type = 'retour_service' and article_utilisable(mvt.article_id, uf_etab) then
            mvt.proprietaire_destination_id := uf_etab;
        elsif article_utilisable(mvt.article_id, dst.etablissement_id) then
            mvt.proprietaire_destination_id := dst.etablissement_id;
        else
            select count(*), min(e.id) into n, seul from etablissement e
             where proprietaire_admis(dst.id, e.id) and article_utilisable(mvt.article_id, e.id);
            if n = 0 then
                raise exception 'Aucun établissement de ce magasin n''utilise cet article';
            elsif n > 1 then
                raise exception 'Plusieurs établissements desservis par ce magasin utilisent cet article : précisez le propriétaire';
            end if;
            mvt.proprietaire_destination_id := seul;
        end if;
    end if;
    if mvt.type = 'deplacement' and mvt.proprietaire_destination_id <> mvt.proprietaire_id then
        raise exception 'Un déplacement ne change pas de propriétaire : faites un transfert';
    end if;
    if not proprietaire_admis(dst.id, mvt.proprietaire_destination_id) then
        raise exception 'Ce magasin ne garde pas de stock pour %', (select code || ' – ' || coalesce(nom_usuel, raison_sociale)
                                                                   from etablissement where id = mvt.proprietaire_destination_id);
    end if;
    if not article_utilisable(mvt.article_id, mvt.proprietaire_destination_id) then
        raise exception 'L''établissement propriétaire à l''arrivée (%) n''utilise pas cet article',
            (select code from etablissement where id = mvt.proprietaire_destination_id);
    end if;
    if mvt.regime <> 'propre' and mouvement_sort(mvt.type) and mvt.proprietaire_destination_id <> mvt.proprietaire_id then
        raise exception 'Un produit en dépôt ou en prêt reste à l''établissement qui l''a reçu : il ne se cède pas';
    end if;
    return mvt;
end $$;

-- Cession : la marchandise change de propriétaire (transfert entre établissements, ou délivrance à
-- l'UF d'un autre établissement desservi par la même PUI).
create function etape_cession(mvt mouvement) returns mouvement language plpgsql as $$
declare
    uf_etab   bigint := (select etablissement_id from uf where id = mvt.uf_id);
begin
    mvt.cession := coalesce(mouvement_entre(mvt.type) and mouvement_sort(mvt.type) and mvt.proprietaire_id <> mvt.proprietaire_destination_id, false)
                or coalesce(mvt.type = 'sortie' and uf_etab <> mvt.proprietaire_id, false)
                or coalesce(mvt.type = 'retour_service' and uf_etab <> mvt.proprietaire_destination_id, false);
    return mvt;
end $$;

-- ---------------------------------------------------------------- Règles du circuit, des stupéfiants, de la traçabilité

-- Réception fournisseur : en tête de chaîne, dans un magasin du bon type.
create function verifier_reception(mvt mouvement) returns void language plpgsql as $$
declare
    dst       magasin%rowtype;
    nat       nature%rowtype;
begin
    if mvt.type <> 'reception' then
        return;
    end if;
    select * into dst from magasin where id = mvt.magasin_destination_id;
    select n.* into nat from article a join nature n on n.code = a.nature where a.id = mvt.article_id;
    if dst.magasin_source_id is not null and not dst.reception_directe then
        raise exception 'Ce magasin est approvisionné par % : recevez en amont puis transférez, ou cochez « Reçoit aussi des fournisseurs » sur sa fiche',
            (select code || ' – ' || libelle from magasin where id = dst.magasin_source_id);
    end if;
    if nat.circuit = 'economat' and dst.type <> 'economat' then
        raise exception 'Un article de type « % » se reçoit dans un magasin d''économat', nat.libelle;
    end if;
    if nat.circuit = 'pharmacie' and dst.type <> 'pui' then
        raise exception 'Un article de type « % » se reçoit dans un magasin de PUI, pas dans une armoire de service ni à l''économat', nat.libelle;
    end if;
end $$;

-- Stupéfiants : rangés dans un coffre (emplacement sécurisé), sortie nominative (voir regle_stupefiant).
create function etape_stupefiant(mvt mouvement) returns mouvement language plpgsql as $$
declare
    ecart     text;  -- règle non suivie
begin
    if est_stupefiant(mvt.article_id) is not true then
        return mvt;
    end if;
    if mouvement_entre(mvt.type) and not coalesce((select t.securise_stupefiants from emplacement e join type_emplacement t on t.code = e.type
                                 where e.id = mvt.emplacement_destination_id), false) then
        perform regle_stupefiant((select pui_id from magasin where id = mvt.magasin_destination_id), mvt.motif,
            'Un stupéfiant se range dans un coffre : choisissez un emplacement sécurisé pour les stupéfiants');
        mvt.hors_regle := true;
    end if;
    if mvt.type = 'sortie' and (coalesce(btrim(mvt.sejour), '') = '' or coalesce(btrim(mvt.prescripteur), '') = '') then
        mvt.etat_administration := nullif(btrim(mvt.etat_administration), '');
        ecart := case when mvt.etat_administration is null then 'Sortie de stupéfiant : séjour (ou IPP) et prescripteur obligatoires'
                      else refus_renouvellement(mvt.article_id, mvt.uf_id, mvt.etat_administration, mvt.quantite) end;
        if ecart is not null then
            perform regle_stupefiant((select pui_id from magasin where id = mvt.magasin_source_id), mvt.motif, ecart);
            mvt.hors_regle := true;
        end if;
    end if;
    return mvt;
end $$;

-- Sortie nominative imposée par le type de produit (ex. : DMI, traçabilité jusqu'au patient), puis lot, n° de série et
-- péremption, selon le propriétaire.
create function verifier_tracabilite(mvt mouvement) returns void language plpgsql as $$
declare
    nat       nature%rowtype;
begin
    select n.* into nat from article a join nature n on n.code = a.nature where a.id = mvt.article_id;
    if mvt.type = 'sortie' and nat.sortie_nominative = 'obligatoire' and coalesce(btrim(mvt.sejour), '') = '' then
        raise exception 'Sortie nominative obligatoire pour le type « % » : indiquez le séjour ou l''IPP', nat.libelle;
    end if;
    if mvt.type in ('reception', 'inventaire_plus', 'retour_service') then
        if tracabilite_effective(mvt.article_id, mvt.proprietaire_destination_id, 'lot_entree') = 'obligatoire' and mvt.lot is null then
            raise exception 'N° de lot obligatoire à l''entrée pour cet article'; end if;
        if tracabilite_effective(mvt.article_id, mvt.proprietaire_destination_id, 'serie_entree') = 'obligatoire' and mvt.numero_serie is null then
            raise exception 'N° de série obligatoire à l''entrée pour cet article'; end if;
        if tracabilite_effective(mvt.article_id, mvt.proprietaire_destination_id, 'peremption_entree') = 'obligatoire' and mvt.peremption is null then
            raise exception 'Date de péremption obligatoire à l''entrée pour cet article'; end if;
    end if;
    if mvt.type in ('sortie', 'destruction', 'retour_fournisseur') then
        if tracabilite_effective(mvt.article_id, mvt.proprietaire_id, 'lot_sortie') = 'obligatoire' and mvt.lot is null then
            raise exception 'N° de lot obligatoire à la sortie pour cet article'; end if;
        if tracabilite_effective(mvt.article_id, mvt.proprietaire_id, 'serie_sortie') = 'obligatoire' and mvt.numero_serie is null then
            raise exception 'N° de série obligatoire à la sortie pour cet article'; end if;
    end if;
end $$;

-- ---------------------------------------------------------------- Valeur et stock

-- Valorisation : prix de la réception, sinon PUMP du propriétaire au départ (ou à l'arrivée).
-- Dépôt, prêt : rien ne vaut tant que ce n'est pas posé. La pose (sortie vers une UF) est l'achat, au tarif du
-- déposant (ou au prix indiqué) ; elle ne touche pas au PUMP, qui ne concerne que le stock propre.
create function etape_valeur(mvt mouvement) returns mouvement language plpgsql as $$
declare
    pump_src  numeric;
begin
    select pump into pump_src from valorisation where etablissement_id = mvt.proprietaire_id and article_id = mvt.article_id;
    if mvt.regime <> 'propre' then
        if mvt.type = 'sortie' then
            mvt.prix_unitaire := coalesce(mvt.prix_unitaire,
                (select t.prix_unitaire_ht from prix_en_vigueur(mvt.article_id, mvt.deposant_id, mvt.proprietaire_id, mvt.conditionnement_id) t));
            if mvt.prix_unitaire is null then
                raise exception 'Pose d''un produit en dépôt : aucun tarif de % pour cet article ; renseignez-le (Tarifs des fournisseurs)',
                    (select code || ' – ' || raison_sociale from fournisseur where id = mvt.deposant_id);
            end if;
            mvt.valeur_unitaire := mvt.prix_unitaire;
        else
            mvt.valeur_unitaire := 0;
            mvt.prix_unitaire := null;  -- reçu, déplacé ou rendu : rien n'est payé
            mvt.prix_achat := null;
        end if;
    else
        if mvt.type <> 'reception' then mvt.prix_unitaire := null; end if;  -- une sortie de stock propre vaut le PUMP
        mvt.valeur_unitaire := case when mvt.type = 'reception' then mvt.prix_unitaire
                                    else coalesce(pump_src, (select pump from valorisation
                                                             where etablissement_id = mvt.proprietaire_destination_id and article_id = mvt.article_id), 0) end;
    end if;
    return mvt;
end $$;

-- PUMP du propriétaire qui acquiert : réception, ou cession entre établissements ; stock propre seulement.
create function ecrire_pump(mvt mouvement) returns void language plpgsql as $$
declare
    pump_dst  numeric;
    qte_dst   numeric;
begin
    if mvt.regime = 'propre' and (mvt.type = 'reception' or coalesce(mouvement_entre(mvt.type) and mouvement_sort(mvt.type) and mvt.proprietaire_id <> mvt.proprietaire_destination_id, false)) then
        select coalesce(sum(quantite), 0) into qte_dst from stock
         where proprietaire_id = mvt.proprietaire_destination_id and article_id = mvt.article_id and regime = 'propre';
        select pump into pump_dst from valorisation where etablissement_id = mvt.proprietaire_destination_id and article_id = mvt.article_id;
        insert into valorisation (etablissement_id, article_id, pump)
        values (mvt.proprietaire_destination_id, mvt.article_id,
                round((qte_dst * coalesce(pump_dst, 0) + mvt.quantite * mvt.valeur_unitaire) / (qte_dst + mvt.quantite), 4))
        on conflict (etablissement_id, article_id) do update set pump = excluded.pump, maj_le = now();
    end if;
end $$;

-- Stock : la ligne de départ doit exister et suffire ; ce qui entre rejoint la ligne de même lot, même propriétaire, même régime.
create function ecrire_stock(mvt mouvement) returns void language plpgsql as $$
declare
    dispo     numeric;
begin
    perform set_config('stocks.mouvement', 'oui', true);
    if mouvement_sort(mvt.type) then
        select quantite into dispo from stock
         where magasin_id = mvt.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(mvt.emplacement_source_id, 0)
           and article_id = mvt.article_id and proprietaire_id = mvt.proprietaire_id and coalesce(lot, '') = coalesce(mvt.lot, '')
           and coalesce(numero_serie, '') = coalesce(mvt.numero_serie, '')
           and coalesce(peremption, 'infinity') = coalesce(mvt.peremption, 'infinity')
           and regime = mvt.regime and deposant_id is not distinct from mvt.deposant_id
           and pret_id is not distinct from mvt.pret_id
         for update;
        if coalesce(dispo, 0) < mvt.quantite then
            raise exception 'Stock insuffisant pour ce lot à cet emplacement (disponible : %)', coalesce(dispo, 0);
        end if;
        update stock set quantite = quantite - mvt.quantite, maj_le = now()
         where magasin_id = mvt.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(mvt.emplacement_source_id, 0)
           and article_id = mvt.article_id and proprietaire_id = mvt.proprietaire_id and coalesce(lot, '') = coalesce(mvt.lot, '')
           and coalesce(numero_serie, '') = coalesce(mvt.numero_serie, '')
           and coalesce(peremption, 'infinity') = coalesce(mvt.peremption, 'infinity')
           and regime = mvt.regime and deposant_id is not distinct from mvt.deposant_id
           and pret_id is not distinct from mvt.pret_id;
        delete from stock where quantite = 0 and magasin_id = mvt.magasin_source_id and article_id = mvt.article_id;
    end if;
    if mouvement_entre(mvt.type) then
        insert into stock (magasin_id, emplacement_id, article_id, proprietaire_id, lot, numero_serie, peremption, quantite,
                           regime, deposant_id, pret_id)
        values (mvt.magasin_destination_id, mvt.emplacement_destination_id, mvt.article_id, mvt.proprietaire_destination_id,
                mvt.lot, mvt.numero_serie, mvt.peremption, mvt.quantite, mvt.regime, mvt.deposant_id, mvt.pret_id)
        on conflict (magasin_id, coalesce(emplacement_id, 0), article_id, proprietaire_id, regime, coalesce(deposant_id, 0), coalesce(pret_id, 0),
                     coalesce(lot, ''), coalesce(numero_serie, ''), coalesce(peremption, 'infinity'))
        do update set quantite = stock.quantite + excluded.quantite, maj_le = now();
    end if;
    perform set_config('stocks.mouvement', '', true);
end $$;

-- ---------------------------------------------------------------- La suite des étapes

-- Chaque mouvement est contrôlé, converti en unités de stock, puis met à jour le stock et le PUMP, à sa création seulement. Les
-- étapes s'enchaînent dans cet ordre (il décide du premier message quand plusieurs règles refusent).
create function appliquer_mouvement() returns trigger language plpgsql as $$
begin
    new.hors_regle := false;
    new.lot := nullif(btrim(new.lot), '');
    new.numero_serie := nullif(btrim(new.numero_serie), '');
    new.gtin := nullif(btrim(new.gtin), '');

    new := etape_quantite(new);
    new := etape_lieux(new);
    perform verifier_serie(new);
    new := etape_lot(new);

    new := etape_proprietaire_depart(new);
    new := etape_regime(new);
    perform verifier_depot(new);
    perform verifier_uf(new);
    new := etape_proprietaire_arrivee(new);
    new := etape_cession(new);

    perform verifier_reception(new);
    new := etape_stupefiant(new);
    perform verifier_tracabilite(new);

    -- Un mouvement à la fois par article : le PUMP lu puis réécrit ne se croise pas avec un autre.
    perform pg_advisory_xact_lock(7104, new.article_id::integer);
    new := etape_valeur(new);
    perform ecrire_pump(new);
    perform ecrire_stock(new);
    return new;
end $$;
create trigger appliquer before insert on mouvement for each row execute function appliquer_mouvement();

-- Retour au fournisseur selon les règles comptables (PCG, coût moyen unitaire pondéré) : c'est une réduction d'achat.
-- Il sort au coût d'achat de la réception qu'il renvoie (ce que le fournisseur rembourse : l'avoir), pas au PUMP, et
-- le PUMP du propriétaire est recalculé sans elle :
--     (valeur du stock avant le retour − quantité renvoyée × prix reçu) / quantité restante.
-- Sans réception désignée, le coût d'entrée est inconnu : le retour sort au PUMP, qui ne change pas (comme une sortie).
-- Stock vidé, ou valeur restante nulle ou négative (le moins cher déjà consommé) : le PUMP est gardé.
-- Après « appliquer » (ordre alphabétique des triggers), qui vient de sortir le stock, sous le même verrou de l'article.
-- Stock propre seulement : un dépôt ou un prêt rendu n'a rien coûté.
create function valoriser_retour() returns trigger language plpgsql as $$
declare
    prix   numeric;
    reste  numeric;
    ancien numeric;
    valeur numeric;
begin
    if new.regime <> 'propre' then
        return new;
    end if;
    select valeur_unitaire into prix from mouvement where id = new.retour_de_id and type = 'reception';
    if prix is null then
        return new;  -- refusé ensuite par « retour » (verifier_retour)
    end if;
    new.valeur_unitaire := prix;
    select coalesce(sum(quantite), 0) into reste from stock
     where proprietaire_id = new.proprietaire_id and article_id = new.article_id and regime = 'propre';
    select pump into ancien from valorisation where etablissement_id = new.proprietaire_id and article_id = new.article_id;
    valeur := (reste + new.quantite) * coalesce(ancien, 0) - new.quantite * prix;
    if reste > 0 and valeur > 0 then
        update valorisation set pump = round(valeur / reste, 4), maj_le = now()
         where etablissement_id = new.proprietaire_id and article_id = new.article_id;
    end if;
    return new;
end $$;
create trigger appliquer_retour before insert on mouvement for each row
    when (new.type = 'retour_fournisseur' and new.retour_de_id is not null)
    execute function valoriser_retour();

-- Historique du PUMP : un mouvement qui le recalcule (réception, cession entre établissements, retour au prix reçu)
-- note le PUMP de son propriétaire juste après lui. Après « appliquer », qui vient de réécrire la valorisation.
-- Seul le stock propre le fait changer.
create function noter_pump() returns trigger language plpgsql as $$
begin
    if new.regime <> 'propre' then
        new.pump_apres := null;
    elsif new.type = 'reception'
       or (new.magasin_source_id is not null and new.magasin_destination_id is not null
           and new.proprietaire_id <> new.proprietaire_destination_id) then
        select pump into new.pump_apres from valorisation
         where etablissement_id = new.proprietaire_destination_id and article_id = new.article_id;
    elsif new.type = 'retour_fournisseur' and new.retour_de_id is not null then
        select pump into new.pump_apres from valorisation
         where etablissement_id = new.proprietaire_id and article_id = new.article_id;
    else
        new.pump_apres := null;
    end if;
    return new;
end $$;
create trigger noter_pump before insert on mouvement for each row execute function noter_pump();

-- Mouvement : produit déduit du code lu, du conditionnement, du retour, du lot, de la commande ou du prix ; une sortie
-- saisie en conditionnements sans en choisir prend le niveau délivré, chez ce produit. Hors réception, c'est le lot qui dit
-- le produit (celui qui l'a fait entrer), avant le code lu et le conditionnement : sortir un lot d'un fabricant avec la boîte
-- d'un autre est refusé. Lot inconnu, ou le même numéro chez deux produits : déduit du reste.
create function designer_reference() returns trigger language plpgsql as $$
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
create trigger a_designer_reference before insert on mouvement for each row execute function designer_reference();

-- Un lot nouveau garde la référence qui l'a fait entrer.
create function noter_reference_lot() returns trigger language plpgsql as $$
begin
    update lot set reference_id = new.reference_id
     where article_id = new.article_id and lot = new.lot and coalesce(gtin, '') = coalesce(new.gtin, '') and reference_id is null;
    return null;
end $$;
create trigger reference_lot after insert on mouvement for each row
    when (new.reference_id is not null and new.lot is not null)
    execute function noter_reference_lot();

-- Déjà renvoyé sur une ligne reçue, en unités de stock.
create function reception_renvoye(p_mouvement bigint) returns numeric language sql stable as $$
    select coalesce(sum(quantite), 0) from mouvement where retour_de_id = p_mouvement
$$;

-- Retour d'une réception : même article, même lot, et pas plus que ce qui a été reçu.
create function verifier_retour() returns trigger language plpgsql as $$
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
create trigger retour before insert on mouvement for each row
    when (new.retour_de_id is not null)
    execute function verifier_retour();

-- Un mouvement ne se modifie pas, sauf le code de son indication : il sert à la facturation, sans toucher au stock ni au
-- registre. Il se complète ou se corrige après coup ; le journal garde l'ancien et le nouveau.
create function mouvement_immuable() returns trigger language plpgsql as $$
begin
    if tg_op = 'UPDATE' and new.indication is not null
       and to_jsonb(new) - '{indication,proprietaire_pump}'::text[] = to_jsonb(old) - '{indication,proprietaire_pump}'::text[] then
        return new;
    end if;
    raise exception 'Un mouvement ne se modifie pas et ne s''efface pas : saisissez un mouvement inverse';
end $$;
create trigger mouvement_immuable before update or delete on mouvement for each row execute function mouvement_immuable();
create trigger mouvement_immuable_truncate before truncate on mouvement for each statement execute function mouvement_immuable();

-- Une réception non plus.
create function reception_immuable() returns trigger language plpgsql as $$
begin
    raise exception 'Une réception enregistrée ne se modifie pas et ne s''efface pas : faites un retour au fournisseur';
end $$;
create trigger reception_immuable before update or delete on reception for each row execute function reception_immuable();

-- Un bon non plus.
create function bon_immuable() returns trigger language plpgsql as $$
begin
    raise exception 'Un bon enregistré ne se modifie pas et ne s''efface pas : saisissez un mouvement inverse';
end $$;
create trigger bon_immuable before update or delete on bon for each row execute function bon_immuable();

-- Le stock ne s'écrit que par les mouvements.
create function stock_par_mouvement() returns trigger language plpgsql as $$
begin
    if coalesce(current_setting('stocks.mouvement', true), '') <> 'oui' then
        raise exception 'Le stock ne se modifie que par des mouvements';
    end if;
    return coalesce(new, old);
end $$;
create trigger stock_par_mouvement before insert or update or delete on stock for each row execute function stock_par_mouvement();

-- Lots et PUMP ne s'écrivent que depuis les triggers des mouvements (réception, sortie, retour…) : une écriture
-- directe, qui n'est appelée par aucun autre trigger, est refusée. Vider la table l'est toujours.
create function ecrit_par_mouvement() returns trigger language plpgsql as $$
begin
    if tg_level = 'STATEMENT' or pg_trigger_depth() < 2 then
        raise exception '% : saisissez un mouvement', tg_argv[0];
    end if;
    return coalesce(new, old);
end $$;
create trigger lot_par_mouvement before insert or update or delete on lot
    for each row execute function ecrit_par_mouvement('Un lot ne se modifie que par des mouvements');
create trigger lot_par_mouvement_truncate before truncate on lot
    for each statement execute function ecrit_par_mouvement('Un lot ne se modifie que par des mouvements');
create trigger valorisation_par_mouvement before insert or update or delete on valorisation
    for each row execute function ecrit_par_mouvement('Le PUMP ne change que par des mouvements');
create trigger valorisation_par_mouvement_truncate before truncate on valorisation
    for each statement execute function ecrit_par_mouvement('Le PUMP ne change que par des mouvements');

-- ============================================================================
-- 4. Règles : dotations
-- ============================================================================

-- Le même article n'est pas à la fois en dotation et suivi dans l'armoire de la même UF.
create function verifier_dotation() returns trigger language plpgsql as $$
declare
    u   uf%rowtype;
    arm text;
begin
    if tg_table_name = 'dotation' then
        select * into u from uf where id = new.uf_id;
        if not article_utilisable(new.article_id, u.etablissement_id) then
            raise exception 'L''établissement de cette UF n''utilise pas cet article';
        end if;
        select m.code || ' – ' || m.libelle into arm from article_magasin am join magasin m on m.id = am.magasin_id
         where new.actif and am.actif and m.actif and m.type = 'service' and m.uf_id = new.uf_id and am.article_id = new.article_id limit 1;
        if arm is not null then
            raise exception 'Cet article est déjà suivi en stock dans l''armoire de cette UF (%) : son stock maxi tient lieu de dotation', arm;
        end if;
    elsif new.actif and exists (select 1 from magasin m join dotation d on d.uf_id = m.uf_id and d.actif
                                 where m.id = new.magasin_id and m.type = 'service' and d.article_id = new.article_id) then
        raise exception 'Cet article est en dotation dans l''UF de cette armoire : désactivez la dotation pour suivre son stock';
    end if;
    return new;
end $$;
create trigger coherence before insert or update on dotation for each row execute function verifier_dotation();
create trigger dotation before insert or update on article_magasin for each row execute function verifier_dotation();

-- Pourquoi cette sortie ne renouvelle pas une dotation (null : elle la renouvelle). Un même état ne redonne jamais plus que la dotation.
create function refus_renouvellement(p_article bigint, p_uf bigint, p_etat text, p_quantite numeric) returns text language plpgsql stable as $$
declare
    dot  numeric := (select quantite from dotation where article_id = p_article and uf_id = p_uf and actif);
    deja numeric;
begin
    if dot is null then
        return 'Ce stupéfiant n''est pas dans la dotation de cette UF : séjour (ou IPP) et prescripteur obligatoires';
    end if;
    select coalesce(sum(quantite), 0) into deja from mouvement
     where type = 'sortie' and article_id = p_article and uf_id = p_uf and upper(btrim(etat_administration)) = upper(btrim(p_etat));
    if deja + p_quantite > dot then
        return format('Renouvellement au-delà de la dotation (%s) : %s déjà délivré sur cet état d''administration', trim_scale(dot), trim_scale(deja));
    end if;
    return null;
end $$;

-- ============================================================================
-- 4. Règles : dépôt et prêt
-- ============================================================================

-- Deux conventions en même temps pour le même produit et le même magasin : on ne saurait pas laquelle suivre.
create function refuser_convention_double(p_convention bigint, p_reference bigint) returns void language plpgsql as $$
declare
    x record;
begin
    select a.code as autre, r.code as produit into x
      from convention_depot c
      join convention_depot_ligne l on l.convention_id = c.id
      join convention_depot_ligne la on la.reference_id = l.reference_id and la.convention_id <> c.id
      join convention_depot a on a.id = la.convention_id and a.actif and a.magasin_id = c.magasin_id
      join reference r on r.id = l.reference_id
     where c.id = p_convention and c.actif and (p_reference is null or l.reference_id = p_reference)
       and daterange(a.date_debut, a.date_fin, '[]') && daterange(c.date_debut, c.date_fin, '[]')
     limit 1;
    if found then
        raise exception 'Le produit % est déjà sous la convention % dans ce magasin, aux mêmes dates', x.produit, x.autre;
    end if;
end $$;

create function verifier_convention() returns trigger language plpgsql as $$
begin
    if tg_op = 'UPDATE' and (new.fournisseur_id, new.magasin_id) is distinct from (old.fournisseur_id, old.magasin_id)
       and exists (select 1 from stock where regime = 'depot' and deposant_id = old.fournisseur_id and quantite > 0
                      and article_id in (select article_id from convention_depot_ligne where convention_id = old.id)) then
        raise exception 'Du stock de ce fournisseur est encore en dépôt : terminez cette convention (date de fin) et créez-en une autre';
    end if;
    perform refuser_convention_double(new.id, null);
    return null;
end $$;
create trigger verifier after insert or update on convention_depot for each row execute function verifier_convention();

create function verifier_convention_ligne() returns trigger language plpgsql as $$
declare
    n nature%rowtype;
begin
    if tg_when = 'AFTER' then
        perform refuser_convention_double(new.convention_id, new.reference_id);
        return null;
    end if;
    new.reference_id := coalesce(new.reference_id, reference_retenue(new.article_id));
    if new.reference_id is null then
        raise exception 'Choisissez le produit laissé en dépôt';
    end if;
    select article_id into new.article_id from reference where id = new.reference_id;
    select x.* into n from nature x join article a on a.nature = x.code where a.id = new.article_id;
    if not n.depot_pret then
        raise exception 'Un article de type « % » ne se reçoit pas en dépôt ni en prêt (réglage du type de produit)', n.libelle;
    end if;
    return new;
end $$;
create trigger a_article before insert or update on convention_depot_ligne for each row execute function verifier_convention_ligne();
create trigger verifier after insert or update on convention_depot_ligne for each row execute function verifier_convention_ligne();

-- Convention qui régit un produit dans un magasin : la sienne, sinon celle du magasin qui l'approvisionne (un arsenal garde le
-- dépôt de la pharmacie qui le remplit). Rend la ligne de la convention.
create function convention_du_produit(p_magasin bigint, p_reference bigint) returns bigint language sql stable as $$
    with recursive m(id, rang) as (
        select p_magasin, 0
        union all
        select x.magasin_source_id, m.rang + 1 from m join public.magasin x on x.id = m.id
         where x.magasin_source_id is not null and m.rang < 5)
    select l.id from m
      join public.convention_depot c on c.magasin_id = m.id and c.actif and c.date_debut <= current_date
                                    and (c.date_fin is null or c.date_fin >= current_date)
      join public.convention_depot_ligne l on l.convention_id = c.id and l.reference_id = p_reference
     order by m.rang, c.id limit 1
$$;

-- Produit d'une ligne de stock : celui du lot qui l'a fait entrer, sinon celui que l'article retient.
create function produit_du_stock(p_article bigint, p_lot text) returns bigint language sql stable as $$
    select coalesce((select min(reference_id) from public.lot where article_id = p_article and lot = p_lot
                     having count(distinct reference_id) = 1),
                    public.reference_retenue(p_article))
$$;

-- Rang de sortie d'une ligne de stock, la plus petite d'abord : dépôt que sa convention fait passer avant (1), achat (2), autre
-- dépôt (3), prêt (4 : il attend son intervention).
create function rang_sortie(p_magasin bigint, p_article bigint, p_lot text, p_regime text, p_deposant bigint) returns integer
language sql stable as $$
    select case p_regime when 'propre' then 2 when 'pret' then 4
        else case when exists (select 1 from public.convention_depot_ligne l join public.convention_depot c on c.id = l.convention_id
                                where l.id = public.convention_du_produit(p_magasin, public.produit_du_stock(p_article, p_lot))
                                  and c.fournisseur_id = p_deposant and c.ordre_sortie = 'depot') then 1 else 3 end end
$$;

-- Par magasin et par produit (types qui se reçoivent en dépôt) : ce qui est acheté, ce qui est en dépôt ici et dans les
-- armoires que ce magasin remplit, ce que la convention prévoit, et l'écart. « hybride » : acheté et en dépôt au même endroit.
create view suivi_depot with (security_invoker = true) as
with s as (
    select st.magasin_id, st.article_id, produit_du_stock(st.article_id, st.lot) as reference_id, st.regime, st.deposant_id, st.quantite
      from stock st join article a on a.id = st.article_id join nature n on n.code = a.nature and n.depot_pret
     where st.quantite > 0 and st.regime <> 'pret' and exists (select 1 from reference r where r.article_id = a.id)),
ici as (
    select magasin_id, article_id, reference_id,
           sum(quantite) filter (where regime = 'propre') as achat, sum(quantite) filter (where regime = 'depot') as depot,
           min(deposant_id) as deposant_id
      from s group by 1, 2, 3),
-- Le dépôt rangé dans une armoire compte pour la convention du magasin qui la remplit.
regi as (
    select l.id as ligne_id, sum(d.quantite) as total, sum(d.quantite) filter (where d.magasin_id <> c.magasin_id) as ailleurs
      from (select magasin_id, reference_id, deposant_id, sum(quantite) as quantite from s where regime = 'depot' group by 1, 2, 3) d
      join convention_depot_ligne l on l.id = convention_du_produit(d.magasin_id, d.reference_id)
      join convention_depot c on c.id = l.convention_id and c.fournisseur_id = d.deposant_id
     group by 1),
convenu as (
    select c.magasin_id, l.article_id, l.reference_id, l.id as ligne_id, c.id as convention_id, c.fournisseur_id, c.ordre_sortie, l.quantite
      from convention_depot_ligne l join convention_depot c on c.id = l.convention_id
     where c.actif and c.date_debut <= current_date and (c.date_fin is null or c.date_fin >= current_date))
select reference_id * 100000 + magasin_id as id, magasin_id, article_id, reference_id,
       coalesce(v.fournisseur_id, i.deposant_id) as fournisseur_id, v.convention_id,
       coalesce(i.achat, 0) as achat, coalesce(i.depot, 0) as depot, coalesce(r.ailleurs, 0) as depot_armoires,
       v.quantite as convenu, coalesce(r.total, 0) - v.quantite as ecart,
       case when v.quantite is null then case when not coalesce(i.depot > 0, false) then 'achat'
                                               when convention_du_produit(magasin_id, reference_id) is not null then 'en_armoire' else 'hors_convention' end
            when coalesce(r.total, 0) < v.quantite then 'a_completer'
            when r.total > v.quantite then 'en_exces' else 'conforme' end as etat,
       coalesce(i.achat > 0 and i.depot > 0, false) as hybride,
       v.ordre_sortie,
       (select max(m.le) from mouvement m where m.type = 'reception' and m.regime = 'propre' and m.article_id = x.article_id
           and m.magasin_destination_id = x.magasin_id and coalesce(m.reference_id, x.reference_id) = x.reference_id) as dernier_achat
  from (select magasin_id, article_id, reference_id from ici union select magasin_id, article_id, reference_id from convenu) x
  left join ici i using (magasin_id, article_id, reference_id)
  left join convenu v using (magasin_id, article_id, reference_id)
  left join regi r on r.ligne_id = v.ligne_id;

-- ============================================================================
-- 4. Règles : produits en sus et facturation
-- ============================================================================

-- UCD d'un produit (sans produit désigné : du premier produit de l'article qui en a une).
create function ucd_produit(p_article bigint, p_reference bigint) returns text language sql stable as $$
    select coalesce(r.ucd7, substr(r.ucd13, 6, 7)) from reference r
     where r.article_id = p_article and (p_reference is null or r.id = p_reference) and coalesce(r.ucd7, r.ucd13) is not null
     order by r.actif desc, r.id limit 1
$$;

-- UCD inscrite ce jour-là sur la liste en sus propre au SMR (au moins une de ses indications S prise en charge). Un médicament
-- sorti de la liste du MCO (ref_ucd.en_sus) peut y rester inscrit : être « en sus » dépend donc de l'activité de l'UF servie,
-- et de la date de la sortie.
create function en_sus_smr(p_ucd7 text, p_jour date default current_date) returns boolean language sql stable as $$
    select exists (select 1 from ref_indication i
                    where i.ucd7 = p_ucd7 and i.champ = 'SMR' and i.inscription <> 'non'
                      and coalesce(i.debut, p_jour) <= p_jour and coalesce(i.fin, p_jour) >= p_jour)
$$;

-- UCD en sus d'un produit (sans produit désigné : de l'article) pour une activité ; nul : pas en sus. MCO et HAD : liste commune ;
-- SMR : liste commune, ou la sienne ; psychiatrie et autres : aucune liste.
create function ucd_en_sus(p_article bigint, p_reference bigint, p_activite text, p_jour date default current_date)
returns text language sql stable as $$
    select u.ucd7 from reference r join ref_ucd u on u.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7))
     where r.article_id = p_article and (p_reference is null or r.id = p_reference)
       and (p_activite in ('MCO', 'HAD', 'SMR') and u.en_sus or p_activite = 'SMR' and en_sus_smr(u.ucd7, p_jour))
     order by r.actif desc, r.id limit 1
$$;

-- Listes d'indications utilisables selon l'activité de l'UF : une inscription en MCO vaut aussi en HAD et en SMR.
create function champs_indication(p_activite text) returns text[] language sql immutable as $$
    select case when p_activite in ('MCO', 'HAD') then '{MCO}'::text[] when p_activite = 'SMR' then '{SMR,MCO}'::text[] else '{}'::text[] end
$$;

-- Ce à quoi se rattache une délivrance : « liste » (en sus, commune), « liste_smr », « derogatoire », « couteux » (HAD) ;
-- nul : rien à déclarer. Le code noté sur la sortie l'emporte : une même UCD peut être en sus pour une indication et en accès
-- dérogatoire pour une autre (ZIRABEV).
create function rubrique_en_sus(p_ucd7 text, p_indication text, p_activite text, p_jour date) returns text language sql stable as $$
    select case
        when p_ucd7 is null or p_activite not in ('MCO', 'SMR', 'HAD') then null
        when left(p_indication, 1) in ('N', 'C', 'R', 'D') then 'derogatoire'
        when left(p_indication, 1) = 'I' and exists (select 1 from ref_acces_derogatoire d where d.ucd7 = p_ucd7 and d.code = p_indication)
             and not exists (select 1 from ref_indication i where i.ucd7 = p_ucd7 and i.code = p_indication) then 'derogatoire'
        when p_activite = 'SMR' and left(p_indication, 1) = 'S' then 'liste_smr'
        when exists (select 1 from ref_ucd u where u.ucd7 = p_ucd7 and u.en_sus) then 'liste'
        when p_activite = 'SMR' and en_sus_smr(p_ucd7, p_jour) then 'liste_smr'
        when left(p_indication, 1) = 'I' then 'liste'
        when p_activite = 'HAD' and exists (select 1 from ref_couteux_had h where h.ucd7 = p_ucd7 and coalesce(h.debut, p_jour) <= p_jour) then 'couteux'
    end
$$;

-- Code LPP d'un produit délivré en sus à ce jour (nul : il ne l'est pas). La liste ne vaut que pour le MCO.
create function lpp_en_sus(p_article bigint, p_reference bigint, p_activite text, p_jour date) returns text language sql stable as $$
    select r.lpp from reference r join ref_lpp l on l.code = r.lpp
     where p_activite = 'MCO' and r.article_id = p_article and (p_reference is null or r.id = p_reference)
       and l.en_sus and coalesce(l.en_sus_depuis, p_jour) <= p_jour
     order by r.actif desc, r.id limit 1
$$;

-- Indication d'une sortie : celle du produit, dans la liste de l'activité servie ou parmi ses accès dérogatoires.
create function verifier_indication() returns trigger language plpgsql as $$
declare
    activite_uf text := (select activite from uf where id = new.uf_id);
    champs      text[] := champs_indication(activite_uf);
    en_sus      text := ucd_en_sus(new.article_id, new.reference_id, activite_uf, new.le::date);
    u           text := ucd_produit(new.article_id, new.reference_id);
begin
    new.indication := upper(nullif(btrim(new.indication), ''));
    if new.indication is not null and new.type <> 'sortie' then
        raise exception 'L''indication se note sur une sortie vers une UF';
    end if;
    if new.type <> 'sortie' then
        return new;
    end if;
    -- Une forme fausse est refusée par la contrainte, avec son propre message.
    if new.indication ~ '^[ISNCRD][A-Z0-9]{6}$' and u is not null
       and not exists (select 1 from ref_acces_derogatoire where ucd7 = u and code = new.indication) then
        if left(new.indication, 1) in ('I', 'S') then
            if en_sus is not null and exists (select 1 from ref_indication where champ = any (champs))
               and not exists (select 1 from ref_indication where champ = any (champs) and code = new.indication and ucd7 in (u, '*')) then
                raise exception 'L''indication % n''est pas celle de ce médicament (UCD %) dans le référentiel des indications en sus', new.indication, u;
            end if;
        elsif exists (select 1 from ref_acces_derogatoire) then
            raise exception 'L''indication % n''est pas celle de ce médicament (UCD %) dans le référentiel des accès dérogatoires (AAP, AAC, CPC)', new.indication, u;
        end if;
    end if;
    if tg_op = 'INSERT' and en_sus is not null and (select valeur from parametre where cle = 'indication_en_sus') = 'obligatoire'
       and (new.indication is null or coalesce(btrim(new.sejour), '') = '') then
        raise exception 'Médicament en sus : séjour (ou IPP) et indication obligatoires';
    end if;
    return new;
end $$;
create trigger indication before insert or update of indication on mouvement for each row execute function verifier_indication();

-- Sorties vers les UF de MCO, SMR et HAD, et leurs retours, des produits qui peuvent relever d'un de ces cas ; DMI en sus compris
-- (rubrique « dmi », code LPP au lieu de l'UCD).
create view delivrance_en_sus with (security_invoker = true) as
    with concerne as materialized (
        select ucd7 from ref_ucd where en_sus union select ucd7 from ref_indication where champ = 'SMR'
        union select ucd7 from ref_couteux_had union select ucd7 from ref_acces_derogatoire
    ), produit as materialized (
        select r.id, coalesce(r.ucd7, substr(r.ucd13, 6, 7)) as ucd7,
               exists (select 1 from concerne c where c.ucd7 = coalesce(r.ucd7, substr(r.ucd13, 6, 7))) as concerne
          from reference r where coalesce(r.ucd7, r.ucd13) is not null
    ), dispositif as materialized (
        select distinct r.article_id from reference r join ref_lpp l on l.code = r.lpp and l.en_sus where coalesce(r.ucd7, r.ucd13) is null
    )
    select m.*, p.ucd7, null::text as lpp, f.activite, f.etablissement_id, rubrique_en_sus(p.ucd7, m.indication, f.activite, m.le::date) as rubrique
      from mouvement m join uf f on f.id = m.uf_id and f.activite in ('MCO', 'SMR', 'HAD')
      join produit p on p.id = coalesce(m.reference_id, (select min(r.id) from reference r
             where r.article_id = m.article_id and coalesce(r.ucd7, r.ucd13) is not null)) and (p.concerne or m.indication is not null)
     where m.type in ('sortie', 'retour_service')
    union all
    select m.*, null, e.lpp, f.activite, f.etablissement_id, 'dmi'
      from mouvement m join dispositif d on d.article_id = m.article_id join uf f on f.id = m.uf_id
      cross join lateral (select lpp_en_sus(m.article_id, m.reference_id, f.activite, m.le::date) as lpp) e
     where m.type in ('sortie', 'retour_service') and e.lpp is not null;

-- ============================================================================
-- 4. Règles : dossier patient
-- ============================================================================

create function nom_patient(p patient) returns text language sql stable as $$
    select concat_ws(' ', coalesce(p.nom_utilise, p.nom_naissance, 'IPP ' || p.ipp), p.prenom,
                     case when p.nom_utilise <> p.nom_naissance then '(né(e) ' || p.nom_naissance || ')' end)
$$;

-- État d'un séjour d'après ses mouvements non annulés. Une sortie (A03) n'est définitive que si rien ne l'a suivie : un même
-- dossier peut compter plusieurs venues (séances).
create function recalculer_sejour(p_sejour bigint) returns void language plpgsql as $$
declare
    s        sejour%rowtype;
    c        connexion%rowtype;
    dernier  record;
    code_uf  text;
    lieu     record;
    v_uf     bigint;
    v_statut text;
begin
    select * into s from sejour where id = p_sejour;
    select * into c from connexion where id = s.connexion_id;
    select evenement, le into dernier from sejour_mouvement
     where sejour_id = p_sejour and not annule and evenement in ('A01', 'A04', 'A06', 'A07', 'A03')
     order by le desc, id desc limit 1;
    v_statut := case
        when dernier.evenement = 'A03' then 'sorti'
        when dernier.evenement is not null then 'en_cours'
        when exists (select 1 from sejour_mouvement where sejour_id = p_sejour and not annule and evenement not in ('A05', 'A14')) then 'en_cours'
        when exists (select 1 from sejour_mouvement where sejour_id = p_sejour and not annule) then 'prevu'
        else 'annule' end;
    -- L'unité retenue (hébergement, médicale ou de soins) ; si l'émetteur ne la donne jamais, une autre. Un transfert vers un
    -- plateau technique (A21) ou un mouvement en attente (A15, A16) ne change pas l'unité.
    select x.code into code_uf from (
        select case c.uf_retenue when 'medicale' then m.uf_medicale when 'soins' then m.uf_soins else m.uf_hebergement end as retenue,
               coalesce(m.uf_hebergement, m.uf_medicale, m.uf_soins) as autre, m.le, m.id
          from sejour_mouvement m
         where m.sejour_id = p_sejour and not m.annule and m.evenement not in ('A03', 'A15', 'A16', 'A21')
           and (v_statut = 'prevu' or m.evenement not in ('A05', 'A14'))) m
      cross join lateral (values (m.retenue, 1), (m.autre, 2)) x(code, rang)
     where x.code is not null order by x.rang, m.le desc, m.id desc limit 1;
    select m.chambre, m.lit into lieu from sejour_mouvement m
     where m.sejour_id = p_sejour and not m.annule and m.evenement not in ('A03', 'A15', 'A16', 'A21')
       and (m.uf_hebergement is not null or m.chambre is not null or m.lit is not null)
     order by m.le desc, m.id desc limit 1;
    select uf_id into v_uf from uf_externe where connexion_id = c.id and code_externe = code_uf;
    update sejour set
        statut = v_statut, uf_id = v_uf,
        etablissement_id = coalesce((select etablissement_id from uf where id = v_uf), c.etablissement_id),
        classe = (select m.classe from sejour_mouvement m where m.sejour_id = p_sejour and not m.annule and m.classe is not null order by m.le desc, m.id desc limit 1),
        chambre = lieu.chambre, lit = lieu.lit,
        entree_le = case when v_statut <> 'annule' then coalesce((select min(m.le) from sejour_mouvement m where m.sejour_id = p_sejour and not m.annule and m.evenement in ('A01', 'A04')),
                             entree_declaree,
                             (select min(m.le) from sejour_mouvement m where m.sejour_id = p_sejour and not m.annule)) end,
        sortie_le = case when v_statut = 'sorti' then dernier.le end,
        maj_le = now()
     where id = p_sejour;
end $$;

-- Patient d'un IPP, créé ou mis à jour. Un IPP fusionné rend le patient gardé, sans toucher à ses traits. `p_traits` : seuls les
-- champs présents sont écrits (nul : effacé). Un message rejoué n'efface pas des traits plus récents.
create function enregistrer_patient(p_connexion bigint, p_ipp text, p_traits jsonb, p_message_le timestamptz) returns bigint language plpgsql as $$
declare
    p patient%rowtype;
begin
    if coalesce(btrim(p_ipp), '') = '' then
        raise exception 'Message sans IPP (PID-3)';
    end if;
    select * into p from patient where connexion_id = p_connexion and ipp = p_ipp;
    if p.fusionne_dans_id is not null then
        while p.fusionne_dans_id is not null loop
            select * into p from patient where id = p.fusionne_dans_id;
        end loop;
        return p.id;
    end if;
    if p.id is null then
        insert into patient (connexion_id, ipp) values (p_connexion, p_ipp) returning * into p;
    end if;
    if p_traits = '{}' or p.traits_le > p_message_le then
        return p.id;
    end if;
    update patient set
        nom_naissance = case when p_traits ? 'nom_naissance' then p_traits ->> 'nom_naissance' else nom_naissance end,
        nom_utilise = case when p_traits ? 'nom_utilise' then p_traits ->> 'nom_utilise' else nom_utilise end,
        prenom = case when p_traits ? 'prenom' then p_traits ->> 'prenom' else prenom end,
        naissance = case when p_traits ? 'naissance' then (p_traits ->> 'naissance')::date else naissance end,
        sexe = case when p_traits ? 'sexe' then p_traits ->> 'sexe' else sexe end,
        statut_identite = case when p_traits ? 'statut_identite' then p_traits ->> 'statut_identite' else statut_identite end,
        traits_le = p_message_le, maj_le = now()
     where id = p.id;
    return p.id;
end $$;

-- Identité créée ou modifiée (A28, A31). Un patient sans séjour ici n'est pas gardé : il arrivera avec son premier séjour.
create function suivre_identite(p_connexion bigint, p_ipp text, p_traits jsonb, p_message_le timestamptz) returns text language plpgsql as $$
begin
    if not exists (select 1 from patient where connexion_id = p_connexion and ipp = p_ipp) then
        return 'Patient sans séjour reçu : il sera créé avec son premier séjour';
    end if;
    perform enregistrer_patient(p_connexion, p_ipp, p_traits, p_message_le);
    return null;
end $$;

-- Fusion (A40) : les séjours passent au patient gardé ; l'ancien IPP y mène désormais.
create function fusionner_patients(p_connexion bigint, p_garde text, p_traits jsonb, p_ancien text, p_message_le timestamptz) returns text language plpgsql as $$
declare
    garde  bigint;
    ancien bigint;
begin
    if coalesce(btrim(p_ancien), '') = '' then
        raise exception 'Fusion sans ancien IPP (MRG-1)';
    end if;
    if not exists (select 1 from patient where connexion_id = p_connexion and ipp in (p_garde, p_ancien)) then
        return 'Fusion de patients jamais reçus';
    end if;
    garde := enregistrer_patient(p_connexion, p_garde, p_traits, p_message_le);
    ancien := enregistrer_patient(p_connexion, p_ancien, '{}', p_message_le);
    if ancien = garde then
        return 'Patients déjà fusionnés';
    end if;
    update sejour set patient_id = garde, maj_le = now() where patient_id = ancien;
    update patient set fusionne_dans_id = garde, maj_le = now() where id = ancien;
    return null;
end $$;

-- Mouvement d'un séjour (ITI-31). Rend nul quand c'est fait, sinon pourquoi il n'y avait rien à faire.
create function integrer_mouvement(p_connexion bigint, p_ipp text, p_traits jsonb, d jsonb) returns text language plpgsql as $$
declare
    v_patient bigint := enregistrer_patient(p_connexion, p_ipp, p_traits, (d ->> 'message_le')::timestamptz);
    c        connexion%rowtype;
    s        sejour%rowtype;
    m        sejour_mouvement%rowtype;
    v_numero text;
    v_ident  text := nullif(d ->> 'identifiant', '');
    v_le     timestamptz := (d ->> 'le')::timestamptz;
    v_action text := d ->> 'action';
begin
    select * into c from connexion where id = p_connexion;
    v_numero := case c.numero_sejour when 'nda' then d ->> 'nda' else d ->> 'venue' end;
    if coalesce(btrim(v_numero), '') = '' then
        raise exception '%', case c.numero_sejour when 'nda' then 'Message sans n° de dossier administratif (PID-18)' else 'Message sans n° de venue (PV1-19)' end;
    end if;
    select * into s from sejour where connexion_id = p_connexion and numero = v_numero;
    if s.id is not null and s.patient_id <> v_patient then
        raise exception 'Le séjour % appartient à un autre patient (IPP %) : il change de patient par un A44, ou après fusion (A40)',
            v_numero, (select ipp from patient where id = s.patient_id);
    end if;
    if v_action = 'CANCEL' and v_ident is null then
        -- Ancien émetteur, sans segment ZBE : le dernier mouvement de ce genre.
        select * into m from sejour_mouvement
         where sejour_id = s.id and evenement = any (string_to_array(d ->> 'evenement', ',')) and not annule
         order by le desc, id desc limit 1;
        if m.id is null then
            return 'Annulation d''un mouvement jamais reçu';
        end if;
        v_ident := m.identifiant;
    end if;
    if v_le is null then
        raise exception 'Mouvement sans date (ZBE-2)';
    end if;
    if s.id is null then
        insert into sejour (connexion_id, numero, patient_id, etablissement_id) values (p_connexion, v_numero, v_patient, c.etablissement_id) returning * into s;
    end if;
    update sejour set nda = coalesce(d ->> 'nda', nda), venue = coalesce(d ->> 'venue', venue),
                      entree_declaree = coalesce((d ->> 'entree')::timestamptz, entree_declaree) where id = s.id;
    insert into uf_externe (connexion_id, code_externe, libelle_externe)
        select distinct on (x.code) p_connexion, x.code, x.libelle
          from (values (d ->> 'uf_hebergement', null), (d ->> 'uf_medicale', d ->> 'uf_medicale_libelle'), (d ->> 'uf_soins', d ->> 'uf_soins_libelle')) x(code, libelle)
         where x.code is not null order by x.code, x.libelle nulls last
        on conflict (connexion_id, code_externe) do update set libelle_externe = excluded.libelle_externe
         where uf_externe.libelle_externe is null and excluded.libelle_externe is not null;
    -- Plusieurs messages peuvent décrire un même mouvement, chacun avec une des responsabilités : ils se complètent. Arrivé dans
    -- le désordre (message rejoué), le plus récent l'emporte ; une annulation est retenue même si elle précède son mouvement.
    insert into sejour_mouvement as x (sejour_id, identifiant, evenement, le, nature, classe, uf_hebergement, uf_medicale, uf_soins, chambre, lit, annule, message_le)
    values (s.id, coalesce(v_ident, concat_ws(' ', d ->> 'evenement', v_le)), split_part(d ->> 'evenement', ',', 1), v_le, d ->> 'nature', d ->> 'classe',
            d ->> 'uf_hebergement', d ->> 'uf_medicale', d ->> 'uf_soins', d ->> 'chambre', d ->> 'lit', v_action = 'CANCEL', (d ->> 'message_le')::timestamptz)
    on conflict (sejour_id, identifiant) do update set
        evenement = case when excluded.annule then x.evenement else excluded.evenement end,
        le = case when excluded.annule then x.le else excluded.le end,
        nature = coalesce(excluded.nature, x.nature), classe = coalesce(excluded.classe, x.classe),
        uf_hebergement = coalesce(excluded.uf_hebergement, x.uf_hebergement), uf_medicale = coalesce(excluded.uf_medicale, x.uf_medicale),
        uf_soins = coalesce(excluded.uf_soins, x.uf_soins),
        -- Un nouveau lieu efface l'ancien lit.
        chambre = case when excluded.uf_hebergement is null then coalesce(excluded.chambre, x.chambre) else excluded.chambre end,
        lit = case when excluded.uf_hebergement is null then coalesce(excluded.lit, x.lit) else excluded.lit end,
        annule = excluded.annule, message_le = excluded.message_le
     where x.message_le <= excluded.message_le;
    perform recalculer_sejour(s.id);
    return null;
end $$;

-- Dossier rattaché à un autre patient (A44).
create function reattribuer_dossier(p_connexion bigint, p_ipp text, p_traits jsonb, p_dossier text, p_message_le timestamptz) returns text language plpgsql as $$
begin
    if coalesce(btrim(p_dossier), '') = '' then
        raise exception 'Réattribution sans n° de dossier (PID-18)';
    end if;
    if not exists (select 1 from sejour where connexion_id = p_connexion and p_dossier in (nda, numero)) then
        return 'Réattribution d''un dossier jamais reçu';
    end if;
    update sejour set patient_id = enregistrer_patient(p_connexion, p_ipp, p_traits, p_message_le), maj_le = now()
     where connexion_id = p_connexion and p_dossier in (nda, numero);
    return null;
end $$;

-- IPP corrigé (A47) : l'ancien n° devient le nouveau.
create function changer_ipp(p_connexion bigint, p_ancien text, p_nouveau text) returns text language plpgsql as $$
begin
    if p_ancien = p_nouveau then
        return 'IPP inchangé';
    end if;
    if exists (select 1 from patient where connexion_id = p_connexion and ipp = p_ancien)
       and exists (select 1 from patient where connexion_id = p_connexion and ipp = p_nouveau) then
        raise exception 'L''IPP % existe déjà : deux patients se réunissent par une fusion (A40)', p_nouveau;
    end if;
    update patient set ipp = p_nouveau, maj_le = now() where connexion_id = p_connexion and ipp = p_ancien;
    return case when not found then 'Changement d''un IPP jamais reçu' end;
end $$;

-- Un code d'UF rattaché (ou changé) remet à jour les séjours qui l'utilisent : pas besoin de rejouer les messages.
create function suivre_uf_externe() returns trigger language plpgsql as $$
begin
    perform recalculer_sejour(s.id) from sejour s
      where s.connexion_id = new.connexion_id and exists (select 1 from sejour_mouvement m
            where m.sejour_id = s.id and new.code_externe in (m.uf_hebergement, m.uf_medicale, m.uf_soins));
    return null;
end $$;
create trigger suivre after update of uf_id on uf_externe for each row when (old.uf_id is distinct from new.uf_id) execute function suivre_uf_externe();

create function suivre_connexion() returns trigger language plpgsql as $$
begin
    perform recalculer_sejour(id) from sejour where connexion_id = new.id;
    return null;
end $$;
create trigger suivre after update of uf_retenue, etablissement_id on connexion for each row
    when (old.uf_retenue <> new.uf_retenue or old.etablissement_id <> new.etablissement_id) execute function suivre_connexion();

-- Le choix du n° de séjour vaut pour toute la vie de la connexion : les sorties portent ce n°.
create function figer_numero_sejour() returns trigger language plpgsql as $$
begin
    if exists (select 1 from sejour where connexion_id = new.id) then
        raise exception 'Le n° de séjour retenu ne change plus : des séjours ont déjà été reçus';
    end if;
    return new;
end $$;
create trigger figer_numero before update of numero_sejour on connexion for each row
    when (old.numero_sejour <> new.numero_sejour) execute function figer_numero_sejour();

-- Un établissement est relié si une connexion active est la sienne, ou sert une de ses UF.
create function etablissement_relie(p_etablissement bigint) returns boolean language sql stable as $$
    select exists (select 1 from connexion c where c.actif and (c.etablissement_id = p_etablissement
        or exists (select 1 from uf_externe x join uf f on f.id = x.uf_id where x.connexion_id = c.id and f.etablissement_id = p_etablissement)))
$$;

-- Séjour noté sur une sortie ou un retour (n° de séjour ; à défaut IPP : son seul séjour en cours dans l'établissement).
create function sejour_note(p_etablissement bigint, p_texte text) returns bigint language sql stable as $$
    select coalesce(
        (select s.id from sejour s where s.numero = btrim(p_texte) and s.etablissement_id = p_etablissement order by s.statut = 'annule', s.id desc limit 1),
        (select min(s.id) from sejour s join patient p on p.id = s.patient_id
          where p.ipp = btrim(p_texte) and s.etablissement_id = p_etablissement and s.statut = 'en_cours' having count(*) = 1))
$$;

-- Ce qui ne va pas entre un séjour et la date d'une délivrance ; nul si tout va bien. On ne délivre qu'à un patient présent :
-- une sortie d'avant l'entrée, d'après la sortie du patient, ou pour un patient pas encore entré, est signalée à la saisie,
-- ou refusée (réglage `sejour_dates`). Au jour près : l'heure d'un mouvement reçu du dossier patient est souvent approximative.
-- Les retours de service ne sont pas concernés (ils suivent le départ du patient).
create function ecart_dates_sejour(s sejour, p_le timestamptz) returns text language sql stable as $$
    select case
        when s.statut = 'annule' then 'séjour annulé'
        when s.statut = 'prevu' and s.entree_le::date is distinct from p_le::date then 'patient pas encore entré (entrée prévue le ' || to_char(s.entree_le, 'DD/MM/YYYY') || ')'
        when p_le::date < s.entree_le::date then 'avant l''entrée du patient, le ' || to_char(s.entree_le, 'DD/MM/YYYY')
        when p_le::date > s.sortie_le::date then 'après la sortie du patient, le ' || to_char(s.sortie_le, 'DD/MM/YYYY')
    end
$$;

-- Même question pour ce qui est noté sur une sortie : un n° de séjour, sinon un IPP (un de ses séjours suffit). Nul aussi si le
-- dossier patient n'a envoyé ni l'un ni l'autre : c'est l'affaire du réglage « sejour_connu ».
create function ecart_sejour(p_etablissement bigint, p_texte text, p_le timestamptz) returns text language sql stable as $$
    with n as (select s from sejour s where s.numero = btrim(p_texte) and s.etablissement_id = p_etablissement),
         v as (select s from n
               union all
               select s from sejour s join patient p on p.id = s.patient_id
                where p.ipp = btrim(p_texte) and s.etablissement_id = p_etablissement and not exists (select 1 from n))
    select ecart_dates_sejour(v.s, p_le) from v
     order by ecart_dates_sejour(v.s, p_le) is not null, (v.s).statut = 'annule', (v.s).entree_le desc nulls last limit 1
$$;

-- Séjour d'une sortie, pour un établissement relié à son dossier patient : inconnu, ou hors des dates (réglages `sejour_connu`, `sejour_dates`).
create function verifier_sejour() returns trigger language plpgsql as $$
declare
    etab  bigint := (select etablissement_id from uf where id = new.uf_id);
    ecart text;
begin
    if not etablissement_relie(etab) then
        return new;
    end if;
    if (select valeur from parametre where cle = 'sejour_connu') = 'obligatoire'
       and not exists (select 1 from sejour where numero = btrim(new.sejour) and etablissement_id = etab and statut <> 'annule')
       and not exists (select 1 from sejour s join patient p on p.id = s.patient_id where p.ipp = btrim(new.sejour) and s.etablissement_id = etab) then
        raise exception 'Séjour % inconnu du dossier patient de cet établissement, ou annulé', new.sejour;
    end if;
    if (select valeur from parametre where cle = 'sejour_dates') = 'bloquer' then
        ecart := ecart_sejour(etab, new.sejour, coalesce(new.le, now()));
        if ecart is not null then
            raise exception 'Séjour % : délivrance hors des dates du séjour, %', new.sejour, ecart;
        end if;
    end if;
    return new;
end $$;
create trigger a_sejour before insert on mouvement for each row
    when (new.type = 'sortie' and btrim(new.sejour) <> '') execute function verifier_sejour();

-- ============================================================================
-- 4. Règles : mises à jour des référentiels
-- ============================================================================

-- Une version décidée ne change plus.
create function collecte_version_figee() returns trigger language plpgsql as $$
begin
    if old.statut <> 'en_attente' then
        raise exception 'Cette version a déjà été traitée';
    end if;
    return new;
end $$;
create trigger collecte_version_figee before update on collecte_version for each row execute function collecte_version_figee();

-- ============================================================================
-- 4. Règles : comptes et profils
-- ============================================================================

-- Bornes des réglages de la connexion.
create function verifier_parametre_session() returns trigger language plpgsql as $$
begin
    if new.cle = 'session_inactivite_min' and new.valeur::bigint not between 5 and 720 then
        raise exception 'Déconnexion sans activité : de 5 à 720 minutes';
    elsif new.cle = 'session_duree_h' and new.valeur::bigint not between 1 and 24 then
        raise exception 'Durée maximale d''une connexion : de 1 à 24 heures';
    end if;
    return new;
end $$;
create trigger verifier_session before update of valeur on parametre for each row
    when (new.cle in ('session_inactivite_min', 'session_duree_h')) execute function verifier_parametre_session();

-- Nom noté au journal, sur les mouvements et les documents. L'identifiant n'est jamais réattribué : il suffit à retrouver la personne.
create function nom_du_compte(c compte) returns text language sql immutable as $$
    select concat_ws(' ', c.prenom, c.nom) || ' (' || c.identifiant || ')'
$$;

create function compte_utilisable(c compte) returns boolean language sql stable as $$
    select c.actif and (c.fin_le is null or c.fin_le >= current_date)
$$;

create function proteger_compte() returns trigger language plpgsql as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'Un compte ne s''efface pas : désactivez-le';
    end if;
    if new.identifiant <> old.identifiant then
        raise exception 'L''identifiant d''un compte ne change pas : le journal s''y réfère';
    end if;
    return new;
end $$;
create trigger proteger before update or delete on compte for each row execute function proteger_compte();

-- Un compte désactivé, puis réactivé, ne retrouve pas ses anciennes sessions ; un mot de passe changé les ferme aussi,
-- sauf celle d'où il l'a été (`stocks.session`).
create function fermer_sessions() returns trigger language plpgsql as $$
begin
    if tg_table_name = 'compte' then
        delete from session where compte_id = new.id;
    else
        delete from session where compte_id = new.compte_id and id::text is distinct from nullif(current_setting('stocks.session', true), '');
    end if;
    return null;
end $$;
create trigger fermer_sessions after update on compte for each row when (not compte_utilisable(new)) execute function fermer_sessions();
create trigger fermer_sessions after update on compte_secret for each row execute function fermer_sessions();

-- Compte dont le mot de passe est tenu par un annuaire du client (OIDC ou LDAP). `reference_externe`, ce qui y désigne la personne
-- sans changer, est notée à sa première connexion, puis exigée : un identifiant réattribué à quelqu'un d'autre n'ouvre pas ce compte.
create function changer_origine() returns trigger language plpgsql security definer as $$
begin
    new.reference_externe := null;
    return new;
end $$;
create trigger changer_origine before update on compte for each row when (old.origine <> new.origine) execute function changer_origine();

-- L'ancien mot de passe ne vaut plus rien, ni les sessions qu'il a ouvertes.
create function oublier_secret() returns trigger language plpgsql security definer as $$
begin
    delete from compte_secret where compte_id = new.id;
    delete from session where compte_id = new.id;
    return null;
end $$;
create trigger oublier_secret after update on compte for each row when (old.origine <> new.origine) execute function oublier_secret();

create function proteger_profil() returns trigger language plpgsql as $$
begin
    if tg_op <> 'INSERT' and old.tous_droits then
        raise exception 'Le profil « % » est livré avec le logiciel : il ne se modifie pas', old.libelle;
    end if;
    if tg_op <> 'DELETE' and new.tous_droits then
        raise exception 'Un seul profil a tous les droits, celui livré avec le logiciel';
    end if;
    if tg_op = 'DELETE' then
        if exists (select 1 from compte_profil where profil_id = old.id) then
            raise exception 'Le profil « % » est attribué à des comptes : retirez-le d''abord', old.libelle;
        end if;
        return old;
    end if;
    return new;
end $$;
create trigger proteger before insert or update or delete on profil for each row execute function proteger_profil();

-- Il reste toujours quelqu'un pour gérer les comptes : un compte actif, sans date de fin, avec un mot de passe d'ici, dont un profil
-- donné partout le permet. Vérifié à la fin de la transaction (des profils remplacés sont d'abord retirés), une à la fois.
create function verifier_dernier_administrateur() returns trigger language plpgsql security definer as $$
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
create constraint trigger dernier_administrateur after update on compte deferrable initially deferred
    for each row execute function verifier_dernier_administrateur();
create constraint trigger dernier_administrateur after update or delete on compte_profil deferrable initially deferred
    for each row execute function verifier_dernier_administrateur();
create constraint trigger dernier_administrateur after update or delete on profil_droit deferrable initially deferred
    for each row execute function verifier_dernier_administrateur();

-- Un mot de passe ou un jeton changé se lit au journal, sans rien de sa valeur ni de son empreinte.
create function journaliser_secret() returns trigger language plpgsql as $$
begin
    if tg_table_name = 'compte_secret' then
        insert into journal (table_nom, ligne_id, operation, apres)
            values ('compte', new.compte_id, 'mot de passe changé', jsonb_build_object('provisoire', new.provisoire));
    elsif tg_op = 'DELETE' then
        insert into journal (table_nom, ligne_id, operation) values ('programme', old.programme_id, 'jeton retiré');
    else
        insert into journal (table_nom, ligne_id, operation) values ('programme', new.programme_id, 'jeton créé');
    end if;
    return null;
end $$;
create trigger journal after insert or update on compte_secret for each row execute function journaliser_secret();
create trigger journal after insert or delete or update of empreinte on programme_jeton for each row execute function journaliser_secret();

-- ============================================================================
-- 5. Périmètre et droits sensibles
-- ============================================================================

-- Un profil donné sur un périmètre (une entité juridique, un établissement, une PUI, un magasin) n'ouvre que ses lignes : le serveur travaille
-- alors sous le rôle `stocks_limite`, à qui les politiques ci-dessous ne montrent que ce qui est dans ses listes (`stocks.mes_…`). Une requête
-- nouvelle est donc filtrée sans rien écrire. Donné « partout », rien n'est filtré.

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

-- Une vue montre les lignes de qui la lit, pas celles de son propriétaire : `security_invoker` (cas PER04). Deux exceptions, sans
-- patient ni stock : ce qu'un lot a coûté et d'où il vient, et l'historique d'un PUMP, où que la réception ait eu lieu.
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

-- Droits sensibles, vérifiés sur le mouvement lui-même : quel que soit l'écran ou la route. `stocks.interdits` : ceux qui manquent à
-- la personne (vide pour le serveur lui-même).
create function exiger_droit(p_droit text, p_libelle text) returns void language plpgsql as $$
begin
    if p_droit = any(string_to_array(coalesce(current_setting('stocks.interdits', true), ''), ',')) then
        raise exception 'Vous n''avez pas le droit de : %', p_libelle using errcode = 'insufficient_privilege';
    end if;
end $$;

-- Après `appliquer_mouvement` (ordre alphabétique), qui dit si le mouvement est hors règle.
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
create trigger droits_stupefiant before insert on mouvement for each row execute function droits_stupefiant();

-- Les règles voient toute la base, quel que soit le périmètre de la personne (un transfert entre chez le voisin, un PUMP se calcule sur
-- tout le stock) : toute fonction de trigger est `security definer` (cas PER04).
do $$ declare f record; begin
    for f in select oid::regprocedure as nom from pg_proc where pronamespace = 'public'::regnamespace and prorettype = 'trigger'::regtype loop
        execute format('alter function %s security definer', f.nom);
    end loop;
end $$;
