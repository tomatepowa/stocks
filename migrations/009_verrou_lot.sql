-- Réceptions simultanées d'un même nouveau lot : la première crée le lot, les autres attendent et le
-- retrouvent (sinon : doublon refusé par l'index unique du lot). Verrou de transaction sur (article, lot),
-- pris avant « appliquer » (les déclencheurs d'un même moment s'exécutent par ordre alphabétique).
create or replace function verrou_lot() returns trigger language plpgsql as $$
begin
    if new.lot is not null and btrim(new.lot) <> '' then
        perform pg_advisory_xact_lock(hashtextextended('lot:' || new.article_id || ':' || upper(btrim(new.lot)), 0));
    end if;
    return new;
end $$;

drop trigger if exists a_verrou_lot on mouvement;
create trigger a_verrou_lot before insert on mouvement for each row execute function verrou_lot();
