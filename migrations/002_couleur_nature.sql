-- Couleur d'un type de produit : un filet sur les codes de ses articles et de ses référentiels, pour les
-- reconnaître d'un coup d'œil. Palette fermée de tons sourds (pas de saisie libre) : la couleur dit le type,
-- l'abrégé du référentiel dit lequel.
alter table nature add column couleur text
    check (couleur in ('bleu', 'cyan', 'vert', 'violet', 'rose', 'ocre', 'brun', 'ardoise'));

update nature set couleur = case code
    when 'medicament' then 'bleu'
    when 'dm' then 'cyan'
    when 'dmi' then 'violet'
    when 'economat' then 'ocre'
end;
