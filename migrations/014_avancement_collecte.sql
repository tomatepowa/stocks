-- Avancement de la vérification en cours d'une source, montré par une barre dans la page « Mises à jour ». Le collecteur
-- signale le téléchargement, la lecture et l'envoi ; le serveur, la mise en place d'un très gros référentiel (EUDAMED).
alter table collecte_source
    add column etape text check (etape in ('telechargement', 'lecture', 'envoi', 'comparaison', 'mise_en_place')),
    add column etape_detail text,         -- fichier, référentiel ou travail en cours
    add column etape_depuis timestamptz,  -- début de cette étape (temps restant)
    add column avance_le timestamptz,     -- dernier progrès constaté (import bloqué)
    add column fait bigint,               -- octets ou lignes traités, sur `total` ; vides : durée inconnue
    add column total bigint,
    add column lignes_envoyees bigint;
