-- Historique du PUMP : chaque mouvement qui le recalcule (réception, cession entre établissements) note le PUMP de
-- l'établissement qui acquiert, juste après lui. Le PUMP à une date est celui du dernier de ces mouvements. Sert aux
-- courbes du PUMP et à la valeur passée du stock (puis à l'arrêté des stocks).

alter table mouvement add column pump_apres numeric(14,4);
comment on column mouvement.pump_apres is 'PUMP du propriétaire à l''arrivée après ce mouvement, quand il l''a recalculé';
create index mouvement_pump on mouvement (article_id, proprietaire_destination_id, le) where pump_apres is not null;

-- Après « appliquer » (ordre alphabétique des triggers), qui vient de réécrire la valorisation.
create function noter_pump() returns trigger language plpgsql as $$
begin
    if new.type = 'reception'
       or (new.magasin_source_id is not null and new.magasin_destination_id is not null
           and new.proprietaire_id <> new.proprietaire_destination_id) then
        select pump into new.pump_apres from valorisation
         where etablissement_id = new.proprietaire_destination_id and article_id = new.article_id;
    else
        new.pump_apres := null;
    end if;
    return new;
end $$;
create trigger noter_pump before insert on mouvement for each row execute function noter_pump();
