-- Mise à jour d'EUDAMED par différence : seuls les dispositifs ajoutés, modifiés ou disparus du fichier sont écrits, sans
-- bloquer la lecture. Chaque dispositif garde la date où il est apparu et celle de sa dernière modification (vides pour ceux
-- du premier chargement) ; chaque import note son bilan.

alter table ref_eudamed add column ajoute_le date, add column modifie_le date;
comment on column ref_eudamed.ajoute_le is 'Apparu dans EUDAMED lors de la mise à jour de ce jour (vide : présent dès le premier chargement)';
comment on column ref_eudamed.modifie_le is 'Dernière mise à jour qui a changé ce dispositif';

alter table ref_import add column ajoutees integer, add column modifiees integer, add column retirees integer;
comment on column ref_import.ajoutees is 'Import par différence : lignes nouvelles';
comment on column ref_import.modifiees is 'Import par différence : lignes changées';
comment on column ref_import.retirees is 'Import par différence : lignes disparues du fichier, supprimées';
