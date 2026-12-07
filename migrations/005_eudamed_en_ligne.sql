-- Dispositifs médicaux de la base européenne EUDAMED (fichier complet publié chaque jour par la Commission), et
-- réponses des sources consultées en ligne (GUDID américain, Open Facts, répertoire des entreprises), gardées en cache.

create extension if not exists pg_trgm;

-- Clés de rapprochement des identifiants d'un dispositif (IUD-ID principal, de l'unité d'utilisation, des
-- conditionnements) : mêmes clés que les codes des articles (`cle_code`), un GTIN-13 lu retrouve un DI à 14 chiffres.
create function cles_di(p_di text, p_unite text, p_conditionnements text[]) returns text[] language sql immutable as $$
    select coalesce(array_agg(distinct cle_code('iud_id', x)) filter (where x is not null and btrim(x) <> ''), '{}')
      from unnest(array[p_di, p_unite] || coalesce(p_conditionnements, '{}')) x
$$;

-- Un dispositif (IUD-ID) d'EUDAMED. Libellés des classes, législations et statuts : ceux d'EUDAMED, en français.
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
        || coalesce(modele, '') || ' ' || coalesce(reference_fabricant, '') || ' ' || coalesce(fabricant, ''))) stored
);
create index ref_eudamed_cles on ref_eudamed using gin (cles);
create index ref_eudamed_reference on ref_eudamed (lower(reference_fabricant));
create index ref_eudamed_recherche on ref_eudamed using gin (recherche gin_trgm_ops);

-- Réponse d'une source en ligne pour une clé (code-barres, recherche d'entreprise) : gardée pour ne pas
-- interroger deux fois, et pour montrer d'où vient une information. `trouve` faux : la source ne connaît pas la clé.
create table ref_en_ligne (
    source text not null,
    cle text not null,
    trouve boolean not null,
    donnees jsonb,
    consulte_le timestamptz not null default now(),
    primary key (source, cle)
);

insert into parametre (cle, libelle, valeur, genre, choix, aide, groupe, ordre) values
    ('consultation_en_ligne', 'Consulter les sources en ligne', 'oui', 'booleen', null,
     'Pour un code-barres inconnu des référentiels importés : GUDID (dispositifs, États-Unis), Open Beauty Facts, Open Products Facts, '
     'Open Food Facts ; pour un fournisseur : répertoire des entreprises (INSEE). Seuls le code ou le nom cherché sont envoyés.', 'Sources en ligne', 1),
    ('contact_en_ligne', 'Contact donné aux sources en ligne', 'non renseigné', 'texte', null,
     'Adresse électronique de l''exploitant, transmise dans l''en-tête des requêtes (Open Facts la demande pour joindre un utilisateur abusif).',
     'Sources en ligne', 2),
    ('cache_en_ligne_jours', 'Durée de conservation des réponses (jours)', '30', 'entier', null,
     'Une réponse plus ancienne est redemandée à la source.', 'Sources en ligne', 3);
