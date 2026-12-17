-- Dates du séjour : on ne délivre qu'à un patient présent. Une sortie datée d'avant l'entrée, d'après la sortie du patient, ou
-- pour un patient pas encore entré, est signalée à la saisie, ou refusée (réglage). Au jour près : l'heure d'un mouvement reçu
-- du dossier patient est souvent approximative. Les retours de service ne sont pas concernés (ils suivent le départ du patient).

update parametre set ordre = 3 where cle = 'hl7_conservation_jours';
insert into parametre (cle, libelle, valeur, genre, choix, aide, groupe, ordre) values
    ('sejour_dates', 'Sortie hors des dates du séjour', 'signaler', 'choix', '{signaler,bloquer,non}',
     'Délivrance avant l''entrée du patient, après sa sortie, ou pour un séjour seulement prévu (au jour près). Signaler : un avertissement à la saisie et à la relecture du bon. Bloquer : la sortie est refusée. Non : rien n''est vérifié.',
     'Dossier patient', 2);

-- Ce qui ne va pas entre un séjour et la date d'une délivrance ; nul si tout va bien.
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

create or replace function verifier_sejour() returns trigger language plpgsql as $$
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
