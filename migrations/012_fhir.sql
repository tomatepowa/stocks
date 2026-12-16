-- API FHIR : les sorties d'un séjour se retrouvent par le n° noté, sans ses espaces.
drop index mouvement_sejour;
create index mouvement_sejour on mouvement (btrim(sejour)) where sejour is not null;
