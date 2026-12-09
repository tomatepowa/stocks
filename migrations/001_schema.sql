-- Schéma complet de la base « stocks », rangé par thème :
--   1. outils (textes, codes, unités)
--   2. tables
--   3. données de référence (types de produits, réglages, compteurs, rôles, types d'emplacement, formes)
--   4. règles métier : chaque fonction est suivie des triggers qui l'utilisent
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

-- Texte de recherche normalisé : minuscules, sans accents.
create function sans_accent(p text) returns text language sql immutable as $$
    select translate(lower(coalesce(p, '')), 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿœæ', 'aaaaaaceeeeiiiinooooouuuuyyoa')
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
create function cles_di(p_di text, p_unite text, p_conditionnements text[]) returns text[] language sql immutable as $$
    select coalesce(array_agg(distinct cle_code('iud_id', x)) filter (where x is not null and btrim(x) <> ''), '{}')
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
    references_multiples boolean not null default true  -- plusieurs produits par article (les DMI n'en ont qu'un)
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
    unique (etablissement_id, code),
    constraint magasin_pui_economat check (type <> 'economat' or pui_id is null),
    constraint magasin_pui_obligatoire check (type <> 'pui' or pui_id is not null),
    constraint magasin_source_soi check (magasin_source_id is distinct from id)
);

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
create view article_code as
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
    document text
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
    maj_le timestamptz not null default now()
);
create index stock_article on stock (article_id, magasin_id);
create unique index stock_ligne on stock (magasin_id, coalesce(emplacement_id, 0), article_id, proprietaire_id, coalesce(lot, ''), coalesce(numero_serie, ''), coalesce(peremption, 'infinity'::date));
create index stock_lot on stock (article_id, lot) where lot is not null;
create index stock_proprietaire on stock (proprietaire_id, article_id);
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
     'Une réponse plus ancienne est redemandée à la source.', 'Sources en ligne', 3);

insert into nature (code, libelle, sigle, circuit, champs_medicament, champs_dm, tracabilite_minimale, sortie_nominative, lot_entree, lot_sortie, serie_entree, serie_sortie, peremption_entree, peremption_sortie, ordre, couleur, references_multiples) values
    ('medicament', 'Médicament', 'Méd.', 'pharmacie', true, false, 'aucune', 'facultative', 'facultatif', 'facultatif', 'sans_objet', 'sans_objet', 'obligatoire', 'facultatif', 1, 'bleu', true),
    ('dm', 'Dispositif médical', 'DM', 'pharmacie', false, true, 'aucune', 'facultative', 'facultatif', 'facultatif', 'sans_objet', 'sans_objet', 'facultatif', 'sans_objet', 2, 'cyan', true),
    ('dmi', 'DMI', 'DMI', 'pharmacie', false, true, 'lot_ou_serie', 'obligatoire', 'obligatoire', 'obligatoire', 'facultatif', 'facultatif', 'obligatoire', 'facultatif', 3, 'violet', false),
    ('economat', 'Économat', 'Éco.', 'economat', false, false, 'aucune', 'facultative', 'sans_objet', 'sans_objet', 'sans_objet', 'sans_objet', 'sans_objet', 'sans_objet', 4, 'ocre', true);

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
    ('type_emplacement', '',                   'TEM', 3);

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
        'type_emplacement'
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
        'risque_service', 'article_code_externe', 'commande', 'commande_ligne', 'type_emplacement'
    ] loop
        execute format('create trigger journal after insert or update or delete on %I for each row execute function journaliser()', t);
    end loop;
end $$;
create trigger journal after insert on reception for each row execute function journaliser();
create trigger journal after insert on bon for each row execute function journaliser();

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

-- Règles qu'un article doit respecter selon son type de produit : message d'erreur, ou vide.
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
             and not ((a.lot_entree = 'obligatoire' or a.serie_entree = 'obligatoire')
                      and (a.lot_sortie = 'obligatoire' or a.serie_sortie = 'obligatoire')) then
            format('Le type « %s » impose une traçabilité de bout en bout : n° de lot ou de série obligatoire à l''entrée et à la sortie', n.libelle)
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

-- Produit vierge que rien n'a encore utilisé (mouvement, lot, commande) : le premier produit précis ajouté le remplace.
create function reference_absorbable(p_id bigint) returns boolean language sql stable as $$
    select exists (select 1 from reference r where r.id = p_id and r.actif and reference_vierge(r))
       and not exists (select 1 from mouvement where reference_id = p_id)
       and not exists (select 1 from lot where reference_id = p_id)
       and not exists (select 1 from commande_ligne where reference_id = p_id)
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

-- Règles d'une référence : article fixe, une seule si l'article l'exige, une seule UCD pour un médicament en sus,
-- même unité et produit équivalent d'après la BDPM (sinon à confirmer).
create function verifier_reference() returns trigger language plpgsql as $$
declare
    a         article%rowtype;
    confirme  boolean := coalesce(current_setting('stocks.confirme', true), '') = 'oui';
    neuve     boolean := tg_op = 'INSERT' or (new.actif and not old.actif);
    u         record;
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

-- Prix en vigueur d'un article chez un fournisseur : celui de l'établissement, sinon celui du groupe.
create function prix_en_vigueur(p_article bigint, p_fournisseur bigint, p_etab bigint) returns setof article_fournisseur language sql stable as $$
    select f.* from article_fournisseur f
     where f.article_id = p_article and f.fournisseur_id = p_fournisseur and f.actif
       and (f.etablissement_id is null or f.etablissement_id = p_etab)
       and current_date between coalesce(f.date_debut, '-infinity') and coalesce(f.date_fin, 'infinity')
     order by f.etablissement_id is null, f.rang, f.id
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

-- Tarifs dont le dernier prix payé diffère et n'a pas encore été vérifié. `p_magasin` : reçus dans ce lieu (vide : partout).
create function tarifs_a_verifier(p_magasin bigint) returns table(tarif_id bigint, prix numeric, le timestamptz, reception_id bigint) language sql stable as $$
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

-- ============================================================================
-- 4. Règles : commandes
-- ============================================================================

-- Magasins qu'une commande livrée dans celui-ci sert à remplir : même pharmacie (ou économat) du même site
-- (réserve, frigo, coffre…). Seuils, stock et commandes en cours y sont comptés ensemble.
create function magasins_commandes_ensemble(p_magasin bigint) returns setof bigint language sql stable as $$
    select x.id from magasin m
      join magasin x on x.type = m.type and x.etablissement_id = m.etablissement_id
                    and x.pui_id is not distinct from m.pui_id and x.actif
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
create function consommations(p_magasins bigint[], p_jours integer)
returns table (article_id bigint, quantite numeric, jours integer) language sql stable as $$
    with v as (
        select v.article_id,
               case when v.type = 'retour_service' then -v.quantite else v.quantite end as q
          from mouvement v
         where v.le > now() - make_interval(days => p_jours)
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

-- Lignes de commande : mêmes règles, article et conditionnement utilisables, quantité en unités de stock calculée.
create function verifier_commande_ligne() returns trigger language plpgsql as $$
declare
    c    commande%rowtype;
    a    article%rowtype;
    circ text;
    prix article_fournisseur%rowtype;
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
        select * into prix from prix_en_vigueur(new.article_id, c.fournisseur_id, c.etablissement_id);
        new.prix_unitaire := coalesce(new.prix_unitaire, prix.prix_unitaire_ht);
        new.reference_fournisseur := coalesce(new.reference_fournisseur, prix.reference_fournisseur);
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

-- Réception saisie comme un simple mouvement : elle reçoit aussi son numéro. Avant les autres triggers, pour que le
-- compteur soit toujours verrouillé avant le stock (sinon deux réceptions simultanées pourraient se bloquer).
create function numeroter_reception() returns trigger language plpgsql as $$
begin
    if new.type <> 'reception' then
        new.reception_id := null;
    elsif new.reception_id is null and new.fournisseur_id is not null then
        insert into reception (fournisseur_id, etablissement_id, magasin_id, document)
        select new.fournisseur_id, m.etablissement_id, m.id, new.document from magasin m where m.id = new.magasin_destination_id
        returning id into new.reception_id;
    end if;
    return new;
end $$;
create trigger a_reception before insert on mouvement for each row execute function numeroter_reception();

-- Numéro du bon, ou ajout d'une ligne à un bon du jour. Avant les autres triggers : compteur verrouillé avant le stock.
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
        insert into bon (type, etablissement_id, magasin_id, magasin_destination_id, uf_id, sejour, fournisseur_id)
        values (genre, mag.etablissement_id, mag.id, dest, uf, sej, frn)
        returning id into new.bon_id;
        return new;
    end if;
    select * into b from bon where id = new.bon_id;
    if not found then
        raise exception 'Bon inconnu';
    elsif b.type <> genre then
        raise exception 'Le bon % est d''un autre type', b.code;
    elsif b.le::date <> current_date then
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
           and coalesce(numero_serie, '') = coalesce(l.numero_serie, '') and peremption = p_per;
        if found then
            delete from stock where id = l.id;
        else
            update stock set peremption = p_per, maj_le = now() where id = l.id;
        end if;
    end loop;
end $$;

-- Cœur du stock : contrôle chaque mouvement (magasins, propriétaire, lot, traçabilité, stupéfiants), convertit les
-- conditionnements en unités de stock, puis met à jour le stock et le PUMP. Un mouvement ne s'applique qu'à la création.
-- Un stupéfiant entre dans un emplacement sécurisé ; sans emplacement précisé, le coffre du magasin s'il n'en a qu'un.
create function appliquer_mouvement() returns trigger language plpgsql as $$
declare
    art        article%rowtype;
    src        magasin%rowtype;
    dst        magasin%rowtype;
    entree     boolean;
    sortie     boolean;
    stup       boolean;
    prop_src   bigint;
    prop_dst   bigint;
    uf_etab    bigint;
    n          integer;
    dispo      numeric;
    pump_src   numeric;
    pump_dst   numeric;
    qte_dst    numeric;
    lot_ligne  lot%rowtype;
    nat        nature%rowtype;
begin
    sortie := new.type in ('transfert', 'deplacement', 'sortie', 'retour_fournisseur', 'destruction', 'inventaire_moins');
    entree := new.type in ('reception', 'transfert', 'deplacement', 'retour_service', 'inventaire_plus');
    select * into art from article where id = new.article_id;
    select * into nat from nature where code = art.nature;
    stup := art.liste in ('stupefiant', 'assimile_stupefiant');
    new.hors_regle := false;
    new.cession := false;
    new.lot := nullif(btrim(new.lot), '');
    new.numero_serie := nullif(btrim(new.numero_serie), '');
    new.gtin := nullif(btrim(new.gtin), '');

    -- Saisie en conditionnements (boîtes, cartons…) : convertie en unité de stock. Conditionnement
    -- choisi (commun à tout le groupe), sinon celui du prix du fournisseur, ou la délivrance de l'article ;
    -- son contenu est recopié sur le mouvement.
    new.contenance := null;
    if new.nombre is not null or new.prix_achat is not null then
        new.conditionnement_id := coalesce(new.conditionnement_id,
            conditionnement_defaut(new.article_id,
                (select etablissement_id from magasin where id = coalesce(new.magasin_destination_id, new.magasin_source_id)),
                new.fournisseur_id, new.type in ('sortie', 'retour_service')));
        if new.conditionnement_id is null then
            raise exception 'Aucun conditionnement par défaut pour cet article : choisissez-en un, ou saisissez la quantité en unité de stock';
        end if;
        select quantite into new.contenance from conditionnement where id = new.conditionnement_id;
    else
        new.conditionnement_id := null;
    end if;
    if new.nombre is not null then
        new.quantite := new.nombre * new.contenance;
    end if;
    if new.prix_achat is not null then
        new.prix_unitaire := round(new.prix_achat / new.contenance, 4);
    end if;
    if new.quantite is null or new.quantite <= 0 then
        raise exception 'Quantité obligatoire (en unité de stock, ou en nombre de conditionnements)';
    end if;

    -- Champs attendus selon le type.
    if sortie and new.magasin_source_id is null then raise exception 'Magasin de départ obligatoire pour ce mouvement'; end if;
    if entree and new.magasin_destination_id is null then raise exception 'Magasin d''arrivée obligatoire pour ce mouvement'; end if;
    if not sortie then new.magasin_source_id := null; new.emplacement_source_id := null; new.proprietaire_id := null; end if;
    if not entree then new.magasin_destination_id := null; new.emplacement_destination_id := null; new.proprietaire_destination_id := null; end if;
    if new.type = 'reception' and (new.fournisseur_id is null or new.prix_unitaire is null) then
        raise exception 'Une réception indique le fournisseur et le prix unitaire';
    end if;
    if new.type = 'retour_fournisseur' and new.fournisseur_id is null then raise exception 'Fournisseur obligatoire pour un retour'; end if;
    if new.type in ('sortie', 'retour_service') and new.uf_id is null then raise exception 'UF obligatoire pour une sortie ou un retour de service'; end if;
    if new.type in ('destruction', 'inventaire_plus', 'inventaire_moins') and coalesce(btrim(new.motif), '') = '' then
        raise exception 'Motif obligatoire pour une destruction ou un écart d''inventaire';
    end if;
    if new.type = 'transfert' and new.magasin_source_id = new.magasin_destination_id then
        raise exception 'Un transfert change de magasin : pour changer d''emplacement, faites un déplacement';
    end if;
    if new.type = 'deplacement' and (new.magasin_source_id <> new.magasin_destination_id
        or new.emplacement_source_id is not distinct from new.emplacement_destination_id) then
        raise exception 'Un déplacement reste dans le même magasin et change d''emplacement';
    end if;
    select * into src from magasin where id = new.magasin_source_id;
    select * into dst from magasin where id = new.magasin_destination_id;
    if new.emplacement_source_id is not null
       and not exists (select 1 from emplacement where id = new.emplacement_source_id and magasin_id = new.magasin_source_id) then
        raise exception 'L''emplacement de départ n''appartient pas au magasin de départ';
    end if;
    if new.emplacement_destination_id is not null
       and not exists (select 1 from emplacement where id = new.emplacement_destination_id and magasin_id = new.magasin_destination_id) then
        raise exception 'L''emplacement d''arrivée n''appartient pas au magasin d''arrivée';
    end if;
    -- Stupéfiant qui entre sans emplacement précisé : le coffre du magasin, s'il n'en a qu'un.
    if stup and entree and new.type <> 'deplacement' and new.emplacement_destination_id is null then
        select min(e.id) into new.emplacement_destination_id
          from emplacement e join type_emplacement t on t.code = e.type
         where e.magasin_id = new.magasin_destination_id and e.actif and t.securise_stupefiants
        having count(*) = 1;
    end if;

    -- N° de série : une seule unité, et jamais deux fois en stock.
    if new.numero_serie is not null then
        if new.quantite <> 1 then
            raise exception 'Un n° de série désigne une seule unité : quantité 1';
        end if;
        if new.type in ('reception', 'inventaire_plus', 'retour_service')
           and exists (select 1 from stock where article_id = new.article_id and numero_serie = new.numero_serie) then
            raise exception 'Le n° de série % de cet article est déjà en stock (%)', new.numero_serie,
                (select string_agg(distinct m.code || ' – ' || m.libelle, ', ') from stock s join magasin m on m.id = s.magasin_id
                  where s.article_id = new.article_id and s.numero_serie = new.numero_serie);
        end if;
    end if;

    -- Lots : un lot (article, GTIN, n°) a une seule péremption. Reprise si elle manque, refus si elle
    -- diffère, complétée (registre et stock) si elle était inconnue ; lot nouveau enregistré à l'entrée.
    if new.lot is not null then
        if new.gtin is null then
            -- Plusieurs fabricants ont ce n° de lot : la péremption ou le GTIN départage.
            select count(distinct coalesce(peremption, 'infinity')) into n from lot
             where article_id = new.article_id and lot = new.lot
               and (new.peremption is null or peremption is null or peremption = new.peremption);
            if n > 1 then
                raise exception 'Le lot % existe chez plusieurs fabricants de cet article : indiquez le GTIN ou la péremption', new.lot;
            end if;
        end if;
        select * into lot_ligne from lot
         where article_id = new.article_id and lot = new.lot
           and (new.gtin is null or coalesce(gtin, '') = new.gtin)
         order by (new.peremption is not null and peremption = new.peremption) desc, (peremption is not null) desc, id
         limit 1;
        if found then
            new.gtin := coalesce(new.gtin, lot_ligne.gtin);
            if new.peremption is null then
                new.peremption := lot_ligne.peremption;
            elsif lot_ligne.peremption is null then
                update lot set peremption = new.peremption where id = lot_ligne.id;
                perform set_config('stocks.mouvement', 'oui', true);
                perform completer_peremption_stock(new.article_id, new.lot, new.peremption);
                perform set_config('stocks.mouvement', '', true);
            elsif new.peremption <> lot_ligne.peremption then
                raise exception 'Le lot % de cet article périme le % : sa péremption ne peut pas être différente (autre fabricant ? indiquez son GTIN)',
                    new.lot, to_char(lot_ligne.peremption, 'DD/MM/YYYY');
            end if;
        elsif entree then
            insert into lot (article_id, gtin, lot, peremption) values (new.article_id, new.gtin, new.lot, new.peremption);
        end if;
    end if;

    -- Propriétaire au départ : celui indiqué, sinon le seul qui a ce lot ici, sinon l'établissement du magasin.
    if sortie then
        if new.proprietaire_id is null then
            select count(distinct proprietaire_id), min(proprietaire_id) into n, prop_src from stock
             where magasin_id = new.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(new.emplacement_source_id, 0)
               and article_id = new.article_id and coalesce(lot, '') = coalesce(new.lot, '')
               and coalesce(numero_serie, '') = coalesce(new.numero_serie, '')
               and coalesce(peremption, 'infinity') = coalesce(new.peremption, 'infinity') and quantite > 0;
            if n > 1 then
                raise exception 'Ce lot appartient ici à plusieurs établissements (%) : précisez le propriétaire',
                    (select string_agg(distinct e.code, ', ') from stock s join etablissement e on e.id = s.proprietaire_id
                      where s.magasin_id = new.magasin_source_id and s.article_id = new.article_id
                        and coalesce(s.lot, '') = coalesce(new.lot, ''));
            end if;
            new.proprietaire_id := coalesce(prop_src, src.etablissement_id);
        end if;
        prop_src := new.proprietaire_id;
    end if;

    -- UF : d'un établissement admis dans le magasin (le sien, ou desservi par la même PUI).
    if new.uf_id is not null then
        select etablissement_id into uf_etab from uf where id = new.uf_id;
        if not proprietaire_admis(coalesce(new.magasin_source_id, new.magasin_destination_id), uf_etab) then
            raise exception 'L''UF appartient à un établissement que ce magasin ne dessert pas';
        end if;
        if not article_utilisable(new.article_id, uf_etab) then
            raise exception 'L''établissement de cette UF n''utilise pas cet article';
        end if;
    end if;

    -- Propriétaire à l'arrivée.
    if entree then
        if new.proprietaire_destination_id is null then
            if new.type = 'deplacement' then
                new.proprietaire_destination_id := prop_src;
            elsif new.type = 'transfert' and proprietaire_admis(dst.id, prop_src) then
                new.proprietaire_destination_id := prop_src;
            elsif new.type = 'retour_service' and article_utilisable(new.article_id, uf_etab) then
                new.proprietaire_destination_id := uf_etab;
            elsif article_utilisable(new.article_id, dst.etablissement_id) then
                new.proprietaire_destination_id := dst.etablissement_id;
            else
                select count(*), min(e.id) into n, prop_dst from etablissement e
                 where proprietaire_admis(dst.id, e.id) and article_utilisable(new.article_id, e.id);
                if n = 0 then
                    raise exception 'Aucun établissement de ce magasin n''utilise cet article';
                elsif n > 1 then
                    raise exception 'Plusieurs établissements desservis par ce magasin utilisent cet article : précisez le propriétaire';
                end if;
                new.proprietaire_destination_id := prop_dst;
            end if;
        end if;
        prop_dst := new.proprietaire_destination_id;
        if new.type = 'deplacement' and prop_dst <> prop_src then
            raise exception 'Un déplacement ne change pas de propriétaire : faites un transfert';
        end if;
        if not proprietaire_admis(dst.id, prop_dst) then
            raise exception 'Ce magasin ne garde pas de stock pour %', (select code || ' – ' || coalesce(nom_usuel, raison_sociale)
                                                                       from etablissement where id = prop_dst);
        end if;
        if not article_utilisable(new.article_id, prop_dst) then
            raise exception 'L''établissement propriétaire à l''arrivée (%) n''utilise pas cet article',
                (select code from etablissement where id = prop_dst);
        end if;
    end if;
    -- Cession : la marchandise change de propriétaire (transfert entre établissements, ou délivrance à
    -- l'UF d'un autre établissement desservi par la même PUI).
    new.cession := coalesce(entree and sortie and prop_src <> prop_dst, false)
                or coalesce(new.type = 'sortie' and uf_etab <> prop_src, false)
                or coalesce(new.type = 'retour_service' and uf_etab <> prop_dst, false);

    -- Réception fournisseur : en tête de chaîne, dans un magasin du bon type.
    if new.type = 'reception' then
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
    end if;
    -- Stupéfiants : rangés dans un coffre (emplacement sécurisé), sortie nominative (voir regle_stupefiant).
    if stup then
        if entree and not coalesce((select t.securise_stupefiants from emplacement e join type_emplacement t on t.code = e.type
                                     where e.id = new.emplacement_destination_id), false) then
            perform regle_stupefiant(dst.pui_id, new.motif,
                'Un stupéfiant se range dans un coffre : choisissez un emplacement sécurisé pour les stupéfiants');
            new.hors_regle := true;
        end if;
        if new.type = 'sortie' and (coalesce(btrim(new.sejour), '') = '' or coalesce(btrim(new.prescripteur), '') = '') then
            perform regle_stupefiant(src.pui_id, new.motif,
                'Sortie de stupéfiant : séjour (ou IPP) et prescripteur obligatoires');
            new.hors_regle := true;
        end if;
    end if;

    -- Sortie nominative imposée par le type de produit (ex. : DMI, traçabilité jusqu'au patient).
    if new.type = 'sortie' and nat.sortie_nominative = 'obligatoire' and coalesce(btrim(new.sejour), '') = '' then
        raise exception 'Sortie nominative obligatoire pour le type « % » : indiquez le séjour ou l''IPP', nat.libelle;
    end if;

    -- Traçabilité, selon le propriétaire.
    if new.type in ('reception', 'inventaire_plus', 'retour_service') then
        if tracabilite_effective(new.article_id, prop_dst, 'lot_entree') = 'obligatoire' and new.lot is null then
            raise exception 'N° de lot obligatoire à l''entrée pour cet article'; end if;
        if tracabilite_effective(new.article_id, prop_dst, 'serie_entree') = 'obligatoire' and new.numero_serie is null then
            raise exception 'N° de série obligatoire à l''entrée pour cet article'; end if;
        if tracabilite_effective(new.article_id, prop_dst, 'peremption_entree') = 'obligatoire' and new.peremption is null then
            raise exception 'Date de péremption obligatoire à l''entrée pour cet article'; end if;
    end if;
    if new.type in ('sortie', 'destruction', 'retour_fournisseur') then
        if tracabilite_effective(new.article_id, prop_src, 'lot_sortie') = 'obligatoire' and new.lot is null then
            raise exception 'N° de lot obligatoire à la sortie pour cet article'; end if;
        if tracabilite_effective(new.article_id, prop_src, 'serie_sortie') = 'obligatoire' and new.numero_serie is null then
            raise exception 'N° de série obligatoire à la sortie pour cet article'; end if;
    end if;

    -- Un mouvement à la fois par article : le PUMP lu puis réécrit ne se croise pas avec un autre.
    perform pg_advisory_xact_lock(7104, new.article_id::integer);

    -- Valorisation : prix de la réception, sinon PUMP du propriétaire au départ (ou à l'arrivée).
    select pump into pump_src from valorisation where etablissement_id = prop_src and article_id = new.article_id;
    new.valeur_unitaire := case when new.type = 'reception' then new.prix_unitaire
                                else coalesce(pump_src, (select pump from valorisation
                                                         where etablissement_id = prop_dst and article_id = new.article_id), 0) end;
    -- PUMP du propriétaire qui acquiert : réception, ou cession entre établissements.
    if new.type = 'reception' or coalesce(entree and sortie and prop_src <> prop_dst, false) then
        select coalesce(sum(quantite), 0) into qte_dst from stock
         where proprietaire_id = prop_dst and article_id = new.article_id;
        select pump into pump_dst from valorisation where etablissement_id = prop_dst and article_id = new.article_id;
        insert into valorisation (etablissement_id, article_id, pump)
        values (prop_dst, new.article_id,
                round((qte_dst * coalesce(pump_dst, 0) + new.quantite * new.valeur_unitaire) / (qte_dst + new.quantite), 4))
        on conflict (etablissement_id, article_id) do update set pump = excluded.pump, maj_le = now();
    end if;

    -- Stock : la ligne de départ doit exister et suffire.
    perform set_config('stocks.mouvement', 'oui', true);
    if sortie then
        select quantite into dispo from stock
         where magasin_id = new.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(new.emplacement_source_id, 0)
           and article_id = new.article_id and proprietaire_id = prop_src and coalesce(lot, '') = coalesce(new.lot, '')
           and coalesce(numero_serie, '') = coalesce(new.numero_serie, '')
           and coalesce(peremption, 'infinity') = coalesce(new.peremption, 'infinity')
         for update;
        if coalesce(dispo, 0) < new.quantite then
            raise exception 'Stock insuffisant pour ce lot à cet emplacement (disponible : %)', coalesce(dispo, 0);
        end if;
        update stock set quantite = quantite - new.quantite, maj_le = now()
         where magasin_id = new.magasin_source_id and coalesce(emplacement_id, 0) = coalesce(new.emplacement_source_id, 0)
           and article_id = new.article_id and proprietaire_id = prop_src and coalesce(lot, '') = coalesce(new.lot, '')
           and coalesce(numero_serie, '') = coalesce(new.numero_serie, '')
           and coalesce(peremption, 'infinity') = coalesce(new.peremption, 'infinity');
        delete from stock where quantite = 0 and magasin_id = new.magasin_source_id and article_id = new.article_id;
    end if;
    if entree then
        insert into stock (magasin_id, emplacement_id, article_id, proprietaire_id, lot, numero_serie, peremption, quantite)
        values (new.magasin_destination_id, new.emplacement_destination_id, new.article_id, prop_dst,
                new.lot, new.numero_serie, new.peremption, new.quantite)
        on conflict (magasin_id, coalesce(emplacement_id, 0), article_id, proprietaire_id, coalesce(lot, ''),
                     coalesce(numero_serie, ''), coalesce(peremption, 'infinity'))
        do update set quantite = stock.quantite + excluded.quantite, maj_le = now();
    end if;
    perform set_config('stocks.mouvement', '', true);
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
create function valoriser_retour() returns trigger language plpgsql as $$
declare
    prix   numeric;
    reste  numeric;
    ancien numeric;
    valeur numeric;
begin
    select valeur_unitaire into prix from mouvement where id = new.retour_de_id and type = 'reception';
    if prix is null then
        return new;  -- refusé ensuite par « retour » (verifier_retour)
    end if;
    new.valeur_unitaire := prix;
    select coalesce(sum(quantite), 0) into reste from stock
     where proprietaire_id = new.proprietaire_id and article_id = new.article_id;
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
create function noter_pump() returns trigger language plpgsql as $$
begin
    if new.type = 'reception'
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
-- saisie en conditionnements sans en choisir prend le niveau délivré, chez ce produit.
create function designer_reference() returns trigger language plpgsql as $$
declare
    n integer;
    r bigint;
begin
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

-- Un mouvement ne se modifie pas : on saisit un mouvement inverse.
create function mouvement_immuable() returns trigger language plpgsql as $$
begin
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
