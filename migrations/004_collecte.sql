-- Mises à jour des référentiels officiels : le collecteur (outils/collecteur.py, un conteneur à part) télécharge les
-- fichiers publics, les lit et les envoie au serveur. Chaque nouvelle version est comparée à celle en place ; elle
-- attend la validation du pharmacien, ou s'applique d'office si le référentiel est réglé ainsi (les ruptures, par
-- défaut). Les articles, les tarifs des fournisseurs et le stock ne sont jamais touchés.

insert into parametre (cle, libelle, valeur, genre, choix, aide, groupe, ordre) values
    ('collecte_active', 'Vérifier automatiquement les sources', 'non', 'booleen', null,
     'Le collecteur vérifie chaque source officielle à son rythme. « Non » : seulement à la demande (« Vérifier maintenant »).', 'Mises à jour des référentiels', 1),
    ('collecte_heure', 'Heure de vérification', '5', 'entier', null,
     'De 0 à 23 : les vérifications du jour commencent à partir de cette heure.', 'Mises à jour des référentiels', 2),
    ('collecte_baisse_max', 'Baisse anormale (%)', '20', 'entier', null,
     'Une nouvelle version qui perd plus de lignes que ce pourcentage ne s''applique jamais d''office : elle attend une confirmation.', 'Mises à jour des référentiels', 3);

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
    bilan text
);
insert into collecte_source (source, libelle, ordre, rythme_jours) values
    ('bdpm', 'BDPM (ANSM, HAS)', 1, 1),
    ('ucd', 'UCD et liste en sus', 2, 1),
    ('lpp', 'LPP et liste en sus', 3, 1),
    ('eudamed', 'EUDAMED', 4, 7),
    ('atc', 'Classification ATC', 5, null);

-- Référentiels de chaque source, et façon de les appliquer.
create table collecte_referentiel (
    referentiel text primary key,
    source text not null references collecte_source,
    libelle text not null,
    ordre smallint not null,
    application text not null default 'validation' check (application in ('validation', 'auto'))
);
insert into collecte_referentiel (referentiel, source, libelle, ordre, application) values
    ('ref_disponibilite', 'bdpm', 'Ruptures et tensions', 1, 'auto'),
    ('ref_cip', 'bdpm', 'Présentations (CIP) et prix publics', 2, 'validation'),
    ('ref_cpd', 'bdpm', 'Conditions de délivrance', 3, 'validation'),
    ('ref_generique', 'bdpm', 'Répertoire des génériques', 4, 'validation'),
    ('ref_composition', 'bdpm', 'Composition', 5, 'validation'),
    ('ref_avis_has', 'bdpm', 'Avis de la HAS (SMR, ASMR)', 6, 'validation'),
    ('ref_mitm', 'bdpm', 'Intérêt thérapeutique majeur', 7, 'validation'),
    ('ref_ucd', 'ucd', 'UCD, prix et liste en sus', 8, 'validation'),
    ('ref_lpp', 'lpp', 'LPP, tarifs et liste en sus', 9, 'validation'),
    ('ref_lpp_arbo', 'lpp', 'Arborescence de la LPP', 10, 'validation'),
    ('ref_eudamed', 'eudamed', 'Dispositifs médicaux (IUD)', 11, 'auto'),
    ('ref_atc', 'atc', 'Classes ATC', 12, 'validation');

-- Fichiers attendus : ceux que le collecteur télécharge, et ceux à déposer (reconnus à leur nom).
create table collecte_fichier (
    motif text primary key,       -- expression régulière du nom entier, sans tenir compte des majuscules
    exemple text not null,
    sources text[] not null,      -- sources à relire quand il arrive
    automatique boolean not null,
    adresse text                  -- page où le prendre
);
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
    ('NB_\d{4}_atc[1-5]\.CSV\.gz', 'NB_2025_atc1.CSV.gz à NB_2025_atc5.CSV.gz', '{atc}', false, 'https://www.data.gouv.fr/datasets/open-medic-base-complete-sur-les-depenses-de-medicaments-interregimes');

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
insert into collecte_etat default values;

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

-- Une version décidée ne change plus.
create function collecte_version_figee() returns trigger language plpgsql as $$
begin
    if old.statut <> 'en_attente' then
        raise exception 'Cette version a déjà été traitée';
    end if;
    return new;
end $$;
create trigger collecte_version_figee before update on collecte_version for each row execute function collecte_version_figee();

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
