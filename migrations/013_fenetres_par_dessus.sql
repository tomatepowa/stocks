-- Fenêtres ouvertes par-dessus une saisie (tunnels) : combien peuvent s'empiler au plus.
insert into parametre (cle, libelle, valeur, genre, choix, aide, groupe, ordre) values
    ('fenetres_par_dessus_max', 'Fenêtres par-dessus, au plus', '3', 'entier', null,
     'Pendant une saisie, une fiche s''ouvre dans une fenêtre par-dessus la page ; depuis celle-ci, une autre, et ainsi de suite. Au-delà de ce nombre, la page demandée remplace la fenêtre du dessus. Une fiche déjà ouverte en dessous n''est jamais rouverte : on y revient.', 'Général', 2);
