-- Chaque mouvement a son numéro (MVT…), en plus de celui de son bon ou de sa réception.

insert into compteur (entite, variante, prefixe, longueur) values ('mouvement', '', 'MVT', 8) on conflict do nothing;

alter table mouvement add column code text;

-- Mouvements déjà enregistrés : numérotés dans l'ordre de saisie.
alter table mouvement disable trigger mouvement_immuable;
update mouvement m set code = 'MVT' || lpad(x.n::text, 8, '0')
  from (select id, row_number() over (order by id) as n from mouvement) x where x.id = m.id;
alter table mouvement enable trigger mouvement_immuable;
update compteur set prochain = (select count(*) + 1 from mouvement) where entite = 'mouvement' and variante = '';

alter table mouvement alter column code set not null;
alter table mouvement add constraint mouvement_code_key unique (code);

-- Après a_bon et a_reception : les compteurs se verrouillent toujours dans le même ordre (document, puis mouvement).
create trigger a_reference before insert on mouvement for each row execute function attribuer_code();
