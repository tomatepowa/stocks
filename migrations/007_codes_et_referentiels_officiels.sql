-- Codes produits et référentiels officiels.
--
-- Un même produit peut exister dans plusieurs référentiels (un DMI dans le référentiel d'une clinique,
-- le même dans celui d'une autre) : un code (GTIN, CIP, UCD, code-barres) est donc unique à
-- l'intérieur d'un référentiel, pas dans toute la base. La vue `article_code` rapproche les articles
-- de tous les référentiels qui portent le même code (clé normalisée).
--
-- Référentiels officiels importés tels quels, jamais saisis : classification ATC (Open Medic,
-- Assurance Maladie), nomenclature LPP et son arborescence (Assurance Maladie), listes en sus UCD et
-- LPP (ATIH), référentiels UCD et CIP (ATIH, enrichis par la nomenclature UCD de l'Assurance Maladie
-- et la BDPM de l'ANSM).

-- ================================================================ Codes de l'article

alter table article add column cip7 text check (cip7 ~ '^[0-9]{7}$');

-- Clé de contrôle GS1 (EAN, GTIN, CIP 13) : modulo 10, poids 3 et 1 depuis la droite.
create function cle_gs1_valide(p text) returns boolean language sql immutable as $$
    select p ~ '^[0-9]{8,14}$'
       and (10 - (select sum(substr(p, length(p) - k, 1)::int * case when k % 2 = 1 then 3 else 1 end)
                    from generate_series(1, length(p) - 1) k) % 10) % 10 = right(p, 1)::int
$$;

-- Clé de rapprochement : GTIN, EAN et CIP 13 sur 14 chiffres ; UCD par son code à 7 chiffres
-- (l'UCD 13 s'écrit 34008 + UCD 7 + clé de contrôle).
create function cle_code(p_type text, p_code text) returns text language sql immutable as $$
    select case
        when p_code is null or btrim(p_code) = '' then null
        when p_type in ('gtin', 'cip13', 'iud_id') and p_code ~ '^[0-9]{8,14}$' then 'GTIN:' || lpad(p_code, 14, '0')
        when p_type = 'ucd7' then 'UCD:' || p_code
        when p_type = 'ucd13' and p_code ~ '^34008[0-9]{8}$' then 'UCD:' || substr(p_code, 6, 7)
        when p_type = 'cip7' then 'CIP7:' || p_code
        else upper(p_type) || ':' || btrim(p_code)
    end
$$;

-- Plusieurs codes-barres par article : un par conditionnement ou par fabricant, et l'IUD-ID (DI).
create table code_barre (
    id              bigserial primary key,
    article_id      bigint not null references article,
    valeur          text not null,
    type            text not null default 'gtin' check (type in ('gtin', 'iud_id', 'autre')),
    conditionnement text,
    quantite        numeric(12, 3) not null default 1 check (quantite > 0),
    actif           boolean not null default true,
    unique (article_id, valeur)
);
create trigger journal after insert or update or delete on code_barre for each row execute function journaliser();

create view article_code as
    select a.id as article_id, a.referentiel_id, c.type, c.code, cle_code(c.type, c.code) as cle
      from article a
     cross join lateral (values ('gtin', a.gtin), ('cip13', a.cip13), ('cip7', a.cip7), ('ucd13', a.ucd13), ('ucd7', a.ucd7)) c(type, code)
     where c.code is not null
    union all
    select b.article_id, a.referentiel_id, b.type, b.valeur, cle_code(b.type, b.valeur)
      from code_barre b join article a on a.id = b.article_id
     where b.actif;

-- Contrôle d'un ensemble de codes pour un article : clés GS1, et aucun autre article du même
-- référentiel ne porte déjà l'un de ces codes.
create function verifier_codes(p_article bigint, p_referentiel bigint, p_codes text[][]) returns void
language plpgsql as $$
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
            raise exception 'Le code % est déjà porté par l''article % dans ce référentiel', v, autre;
        end if;
    end loop;
end $$;

create function verifier_codes_article() returns trigger language plpgsql as $$
begin
    perform verifier_codes(new.id, new.referentiel_id,
        array[['gtin', new.gtin], ['cip13', new.cip13], ['cip7', new.cip7], ['ucd13', new.ucd13], ['ucd7', new.ucd7]]);
    return new;
end $$;
create trigger codes before insert or update of gtin, cip13, cip7, ucd13, ucd7, referentiel_id on article
    for each row execute function verifier_codes_article();

create function verifier_code_barre() returns trigger language plpgsql as $$
begin
    new.valeur := btrim(new.valeur);
    perform verifier_codes(new.article_id, (select referentiel_id from article where id = new.article_id),
                           array[[new.type, new.valeur]]);
    return new;
end $$;
create trigger codes before insert or update on code_barre for each row execute function verifier_code_barre();

-- IUD complet lu sur l'emballage (DataMatrix GS1) : gardé sur le mouvement, pour la traçabilité
-- jusqu'au patient des implants.
alter table mouvement add column iud text;

-- ================================================================ Référentiels officiels

-- Recherche : minuscules, sans accents ; tous les mots cherchés doivent figurer, dans n'importe quel ordre.
create function sans_accent(p text) returns text language sql immutable as $$
    select translate(lower(coalesce(p, '')), 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿœæ', 'aaaaaaceeeeiiiinooooouuuuyyoa')
$$;
create function contient_mots(p_texte text, p_recherche text) returns boolean language sql immutable as $$
    select not exists (select 1 from regexp_split_to_table(sans_accent(p_recherche), '[\s,;]+') m
                        where m <> '' and position(m in sans_accent(p_texte)) = 0)
$$;

create table ref_import (
    source      text primary key,
    libelle     text not null,
    version     text,
    fichier     text,
    lignes      integer not null,
    importe_le  timestamptz not null default now()
);

-- Classification ATC : 5 niveaux (A, A01, A01A, A01AA, A01AA01).
create table ref_atc (
    code     text primary key,
    niveau   smallint not null,
    libelle  text not null,
    parent   text
);

-- Arborescence de la LPP : chemin « 3.1.2.1.4.3 » (titre, sous-chapitres…).
create table ref_lpp_arbo (
    chemin   text primary key,
    niveau   smallint not null,
    libelle  text not null
);

create table ref_lpp (
    code            text primary key,
    libelle         text not null,
    chemin          text,
    tarif           numeric(12, 2),
    tarif_depuis    date,
    date_fin        date,
    type_prestation text,
    indication      text,
    en_sus          boolean not null default false,  -- liste en sus (ATIH) : facturable en plus du séjour
    en_sus_depuis   date,
    chapitres       text  -- libellés de toute la branche de l'arborescence (recherche), calculés à l'import
);
create index ref_lpp_libelle on ref_lpp (lower(libelle));

create table ref_ucd (
    ucd7          text primary key,
    ucd13         text not null,
    libelle       text not null,
    laboratoire   text,
    listes        text,
    prix_ht       numeric(12, 3),
    inscrit_le    date,
    radie_le      date,
    motif_fin     text,
    dci           text,
    code_atc      text,
    en_sus        boolean not null default false,
    en_sus_depuis date
);
create index ref_ucd_libelle on ref_ucd (lower(libelle));

create table ref_cip (
    cip13          text primary key,
    cip7           text,
    cis            text,
    specialite     text,
    presentation   text,
    forme          text,
    voies          text,
    titulaire      text,
    etat           text,
    commercialise  text,
    taux           text,
    prix           numeric(12, 2)
);
create index ref_cip_cip7 on ref_cip (cip7);
create index ref_cip_specialite on ref_cip (lower(specialite));

-- Texte de recherche normalisé, calculé une fois (colonnes « recherche ») ; tous les mots doivent figurer.
create function mots_trouves(p_norm text, p_recherche text) returns boolean language sql immutable as $$
    select coalesce(bool_and(position(m in p_norm) > 0), true)
      from regexp_split_to_table(sans_accent(p_recherche), '[\s,;]+') m where m <> ''
$$;
alter table ref_cip add column recherche text generated always as
    (sans_accent(coalesce(specialite, '') || ' ' || coalesce(presentation, '') || ' ' || coalesce(titulaire, ''))) stored;
alter table ref_ucd add column recherche text generated always as
    (sans_accent(libelle || ' ' || coalesce(dci, '') || ' ' || coalesce(laboratoire, ''))) stored;
alter table ref_lpp add column recherche text;
