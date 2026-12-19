# Inventaire des cas d'usage

Légende :
- ✅ fait ;
- ⚠️ anomalie connue (le test échoue exprès tant qu'elle n'est pas corrigée) ;
- ☐ à faire.

Chaque cas porte son code dans tout ce qu'il crée.

## Socle commun à tous les cas

- **PUI des Pins** (PUI propre, contrôle strict des stupéfiants) : Clinique des Pins, un MCO avec pôles.
- **PUI centrale du Littoral** (multi-sites, contrôle souple) :
  - Clinique du Nord, MCO et siège de la PUI ;
  - Clinique du Sud, MCO dont les dépôts sont approvisionnés par le Nord.
- **PUI des Oliviers** : SMR des Oliviers.
- **PUI de la Garrigue** : HAD de la Garrigue, avec des dépôts d'antenne.
- **Quatre entités juridiques** : le Nord et le Sud partagent la même.
- **Référentiels** :
  - médicaments communs aux cinq établissements ;
  - DM communs aux trois MCO ;
  - DM propres au SMR et à la HAD ;
  - DMI propres aux Pins ;
  - DMI communs au Nord et au Sud ;
  - économat commun, sauf au SMR, qui a le sien.
- **Produits réels** : 13 médicaments, choisis pour couvrir :
  - les génériques ;
  - une autre unité ;
  - des stupéfiants et des assimilés ;
  - le frigo ;
  - une UCD en sus et une non en sus.
- **Autres produits** : 5 DMI (codes LPP réels en sus), 4 DM et 5 articles d'économat.

## Organisation : ORG

- ✅ ORG01 PUI propre ou PUI centrale : magasins du siège, dépôts du Sud approvisionnés par le Nord ; filiations affichées partout.
- ✅ ORG02 Codes :
  - attribués par les compteurs, propres à chaque établissement (PIN-MAG01) ;
  - refus de saisir un code ou d'en modifier un.
- ✅ ORG03 Changer de PUI : refusé si l'établissement a du stock pharmaceutique, accepté une fois le stock vidé.
- ✅ ORG04 Siège d'une PUI : il doit être desservi par elle, et ne quitte pas sa PUI sans changement de siège.
- ✅ ORG05 Magasin partagé : un magasin du Nord garde du stock du Sud ; le propriétaire est à préciser à la réception.
- ✅ ORG06 Chaînes d'approvisionnement, chacune refusée :
  - une armoire qui approvisionne un autre magasin ;
  - une boucle entre deux magasins ;
  - une source dépendant d'une autre PUI ;
  - un économat qui sert un autre établissement.
- ✅ ORG07 Rôles de magasin paramétrables :
  - nouveau rôle « Chariot d'urgence » : le type du magasin vient du rôle ;
  - un rôle inactif est refusé, une armoire sans magasin amont aussi ;
  - le type d'un rôle porté par des magasins ne change plus.
- ✅ ORG08 Retirer un référentiel à un établissement : refusé s'il reste du stock.
- ✅ ORG09 Service, UF ou pôle d'un autre établissement : refusé.
- ✅ ORG10 Types de produits paramétrables :
  - nouveau type (diététique) ;
  - une traçabilité imposée est refusée tant que des articles ne la respectent pas.
- ✅ ORG11 Carte des référentiels : produits reconnus par chaque source officielle, par référentiel articles ; établissements qui les utilisent.
- ✅ ORG12 Emplacements spéciaux (frigo, coffre, réserve des DMI) d'un magasin :
  - un stupéfiant reçu à la pharmacie est rangé d'office au coffre ; un magasin sans coffre ne le reçoit pas ;
  - ranger au frigo est un déplacement (bon DEP) dans le même magasin ;
  - liste des magasins sur le lieu de travail, synthèse de la fiche magasin.

## Articles : ART

- ✅ ART01 Article créé vierge, puis remplacé par le premier produit précis (prix et boîtes suivent).
- ✅ ART02 DMI : un seul produit précis par article.
- ✅ ART03 Article commun hors livret dans un seul établissement.
- ✅ ART04 Même désignation dans deux référentiels (DM des MCO, DM du SMR) : deux articles distincts, chacun chez ses établissements.
- ✅ ART05 Deux produits interchangeables (BIOGARAN, DOLIPRANE) : un seul stock à l'article, et chaque lot dit son produit.
- ✅ ART06 Ce qui se confirme :
  - un produit que la BDPM ne dit pas équivalent ;
  - une autre unité (sachet / gélule).
- ✅ ART07 En sus :
  - deux UCD sur un même article sont refusées (MVASI + ZIRABEV) ;
  - un princeps non en sus (AVASTIN) est refusé sur l'article ZIRABEV.
- ✅ ART08 Une référence ne change pas d'article ; un code déjà porté dans le référentiel est refusé.
- ✅ ART09 Unité de stock, nature et référentiel figés après le premier mouvement ou la première commande.
- ✅ ART10 Listes I, II et stupéfiants réservées aux médicaments ; famille d'une autre nature ou d'un autre référentiel refusée.
- ✅ ART11 Médicament à risque : liste de la PUI, et par service (chlorure de potassium en médecine et au SMR).
- ✅ ART12 Compte comptable : celui de l'article, sinon celui de la famille, transcodé par entité juridique.
- ✅ ART13 Centrale d'achat :
  - import d'un catalogue CSV ;
  - lien par le code externe ;
  - reprise champ par champ, avec la provenance gardée.
- ✅ ART14 « À risque » réservé aux médicaments : refusé à l'économat et aux DM, sur la fiche comme par service ; un article à risque dans des services ne passe pas à un autre type.
- ✅ ART15 Produit dangereux de l'économat : pictogrammes de danger (SGH01 à SGH09) et FDS ; refusé aux médicaments et aux DM.
- ✅ ART16 Même unité, autre contenance : flacons AVASTIN de 4 ml et de 16 ml sous un même article se confirment ; deux boîtes d'une même seringue (0,4 ml) passent ; l'assistant ne coche qu'une contenance, reprise dans la désignation proposée.
- ✅ ART17 Statut d'un article :
  - en remplacement : ne se commande plus (le refus donne le remplaçant), se reçoit et s'épuise encore ;
  - suspendu : ni vers une UF, ni vers l'armoire d'un service ; archivé : seulement sans stock.
- ✅ ART90 Équivalence BDPM : « 500,00 mg » = « 500 mg », « 1000 mg/100 ml » = « 10 mg/1 ml ».

## Conditionnements : CND

- ✅ CND01 Boîte, carton, palette : un niveau chacun, emboîtés et recalculés.
- ✅ CND02 Boîte des médicaments déduite de la BDPM, avec le CIP comme code-barres ; deux boîtes du même produit (furosémide 30 et 90).
- ✅ CND03 Codes-barres :
  - clé GS1 vérifiée ;
  - IUD-ID ;
  - scan GS1 → article, lot, péremption.
- ✅ CND04 Contenu d'une boîte modifié : les commandes et les mouvements gardent le leur.
- ✅ CND05 Délivrance au niveau réglé, chez le produit sorti.
- ✅ CND06 Niveau choisi produit par produit : sachet au niveau 1 et boîte au niveau 2 ; un étui plus petit glisse sous la boîte ; une boîte déplacée garde ses unités.
- ✅ CND07 Corriger ses conditionnements : un niveau erroné se supprime (son prix passe au niveau du dessous, son code-barres disparaît) ; un niveau qui a servi se désactive, la nouvelle boîte prend sa place.
- ✅ CND91 Un GTIN actif par niveau : un second GTIN sur la même boîte est refusé ; la boîte de la BDPM ne s'impose pas à un niveau qui a déjà le sien.
- ✅ CND90 Pluriel des unités en -eau, -au, -eu (« rouleaux »).

## Codes et référentiels : COD

- ✅ COD01 Code scanné identifié par la BDPM et EUDAMED : DataMatrix (lot, péremption), code d'un conditionnement, GTIN-13,
  CIP, clé fausse, dispositif retiré du marché ; recherche EUDAMED (un mot court seul ne cherche pas) ; dispositif du code-barres d'un produit, compté par la carte des référentiels ; import par
  paquets, la déclaration au règlement l'emportant sur celle à la directive.
- ✅ COD02 EUDAMED mis à jour par différence : seuls les dispositifs ajoutés, modifiés ou disparus sont écrits, datés
  (nouveau le…, modifié le…) et comptés dans le bilan de l'import ; rien d'écrit quand rien n'a changé.
- ✅ COD03 Assistants de création : proposition d'article d'après la BDPM (DCI, dosage, forme, voie, présentations), EUDAMED
  (fabricant, référence, classe, IUD-ID) ou la LPP (fabricant d'une ligne de marque) ; article, produits et codes-barres créés
  en une fois et référencés dans l'établissement ; tout ou rien ; un code déjà porté dans le référentiel refusé.
- ✅ COD04 BDPM complète : classement (listes, stupéfiants) et prescription restreinte (dont la prescription hospitalière) proposés d'après les conditions de
  délivrance, écart avec l'article signalé ; tension d'approvisionnement de l'ANSM sur l'article, son produit et la
  présentation à choisir ; derniers SMR et ASMR de la HAS avec le lien vers l'avis ; MITM ; agrément aux collectivités.
- ✅ COD05 Mises à jour des référentiels : une nouvelle version attend la validation, ses effets sur nos articles sont listés,
  et chaque ligne modifiée, ajoutée ou retirée se lit dans une fenêtre avant de l'appliquer ;
  écartée, elle ne revient pas ; appliquée, elle remplace celle en place ; un fichier amputé ne s'applique jamais d'office.
  Lecture des listes en sus de l'ATIH (suppressions, radiations partielles, dates) : `test_outils.py`.
- ✅ COD06 Avancement de la vérification d'une source : pourcentage et temps restant, sans faux pourcentage pendant les calculs de la
  base, blocage signalé ; interrompue par un redémarrage, la vérification est reprise.

## Tarifs : PRX

- ✅ PRX01 Un seul fournisseur principal par portée : en désigner un autre fait passer l'ancien au rang 2.
- ✅ PRX02 Prix propre à un établissement, à côté du prix du groupe.
- ✅ PRX03 Écart au-delà de `ecart_prix_alerte` : refusé sans confirmation, accepté une fois confirmé.
- ✅ PRX04 Prix saisi en commande ou en réception : le tarif ne change pas, et la liste « payés à un autre prix » le montre.
- ✅ PRX05 Tarifs d'un fournisseur appliqués en une fois, après relecture.
- ✅ PRX06 Prix changés par le bloc sur sa commande, et au choix dans le tarif de son établissement (jamais celui du groupe) ; gros écart à confirmer ; « Prix modifiés » : qui, quand, ancien, nouveau, écart, commande ; effacé si la commande est remise en préparation ; refusé sans le droit.

## Commandes : CMD

- ✅ CMD01 Commande validée, reçue en deux fois, un retour remplacé, le reliquat soldé.
- ✅ CMD02 Stupéfiants commandés avec le reste (défaut) : une seule commande, chaque ligne de stupéfiant repérée pour le bon.
- ✅ CMD03 Besoins : point de commande atteint, quantité proposée jusqu'au maxi, déduction de ce qui est déjà en commande.
- ✅ CMD04 Commande validée annulée sans réception ; une commande annulée ne se rouvre pas.
- ✅ CMD05 Commande de la PUI centrale pour le dépôt du Sud.
- ✅ CMD06 Commande entière renvoyée au fournisseur d'un coup.
- ✅ CMD07 Commandes passées d'un clic chez deux fournisseurs : une commande par fournisseur ; envoi des bons noté, annulé, effacé par la remise en préparation, implicite si l'envoi n'est pas suivi.
- ✅ CMD08 Franco et minimum : place jusqu'au maxi pour anticiper, commandes en préparation listées et complétées par le panier, même passées avec un autre fournisseur.
- ✅ CMD09 Besoin d'après la consommation : moyenne par jour (sorties moins retours de service, période ramenée à l'ancienneté de l'article), déclenché sous délai + sécurité, de quoi couvrir délai + jours à couvrir + sécurité ; jours imposés à l'écran (jusqu'à 5 ans) : tout article consommé qui ne les tient pas est proposé, même réglé aux seuils (sans jours imposés ou sans consommation, il garde ses seuils).
- ✅ CMD10 Niveau commandé au choix : la boîte (N1), le carton (N2) ou la palette (N3) du même produit, au tarif de ce niveau s'il en a un ; changé sur une commande en préparation, cumulé dans le plus petit, reçu en cartons.
- ✅ CMD11 L'arsenal commande seul, des dispositifs médicaux seulement : livré sur place ou à la pharmacie qui le remplit (préférence de l'arsenal, changée sur la commande, figée à la validation) ; destination sur chaque ligne, reçu à la pharmacie puis transféré, « en route » entre les deux ; chacun ne voit que ce qui le concerne.
- ✅ RUP01 Ruptures et tensions de l'ANSM (BDPM) : vue « Articles en rupture » d'un magasin (fiche, produits touchés, jours de stock, équivalents du livret), et la même fiche sur l'article et le produit de chaque fournisseur au réapprovisionnement.
- ⬜ RUP02 Produit en rupture chez un fournisseur, disponible chez un autre : retenu d'office (attend un produit réellement en rupture dans l'extrait des référentiels d'essai).

## Réceptions : REC

- ✅ REC01 Colis reçu sans commande : numéro REC, document, prix.
- ✅ REC02 Réception en boîtes (nombre × contenance) ou à l'unité.
- ✅ REC03 Magasin qui ne reçoit pas des fournisseurs (dépôt) : refusé, sauf s'il « reçoit aussi des fournisseurs ».
- ✅ REC04 Bon magasin :
  - économat dans un magasin de PUI : refusé ;
  - médicament à l'économat : refusé.
- ✅ REC05 Traçabilité à l'entrée :
  - lot et péremption obligatoires ;
  - n° de série d'un DMI, en quantité 1 ;
  - une série déjà en stock est refusée.
- ✅ REC06 Un lot = une péremption ; le même lot chez un autre fabricant se distingue par son GTIN.
- ✅ REC07 Article réfrigéré reçu hors du frigo : accepté ; alerte de conservation selon l'emplacement d'arrivée, frigo proposé à la réception (vérifiés dans le code de l'écran, `tests/front.py`).
- ✅ REC08 Une réception ne se modifie pas ; un retour ne dépasse pas ce qui a été reçu.
- ✅ REC09 Lots déjà connus proposés à la réception (lot et péremption repris d'un clic) : en stock dans le magasin d'abord, puis livrés par ce fournisseur, puis les derniers reçus ; périmés écartés.
- ✅ REC10 Article à plusieurs produits : la ligne dit lequel arrive et ne propose que ses conditionnements ; un produit que le fournisseur du colis ne vend pas est signalé, et le fournisseur ne change que sur demande.
- ✅ REC11 Colis refusés en même temps, plus nombreux que les connexions à la base : chacun reçoit son motif, le serveur continue de répondre.
- ✅ REC12 Réception directe à l'arsenal, par un compte sans les prix ni les commandes, limité à ce lieu : DM acheté (au tarif, sans voir les prix), dépôt sous la convention de l'arsenal
  ou de la pharmacie qui le remplit, prêt ; tout y reste ; retours au fournisseur ; refusés : un médicament, une armoire, un article sans tarif, la pharmacie hors périmètre.

## Bons : BON

- ✅ BON01 Sortie vers une UF : les lignes d'un même jour et d'un même destinataire vont sur un seul bon SOR ; une autre UF ouvre un autre bon.
- ✅ BON02 Sortie nominative obligatoire (DMI) : séjour ou IPP.
- ✅ BON03 Lots pris au premier périmé ; stock insuffisant refusé.
- ✅ BON04 Retour de service (RSV) : lots attendus, quantité rendue.
- ✅ BON05 Transfert de la réserve vers une armoire (TRF), selon le magasin d'approvisionnement.
- ✅ BON06 Déplacement entre emplacements (DEP) : le propriétaire ne change pas.
- ✅ BON07 Cession entre deux PUI (des Pins aux Oliviers), valorisée au PUMP de celui qui cède ; rapport des cessions.
- ✅ BON08 Du Nord au dépôt du Sud (même PUI, autre établissement) : propriétaire et valorisation.
- ✅ BON09 Destruction (DES), motif obligatoire.
- ✅ BON10 UF d'un autre établissement : refusée.
- ✅ BON11 Circuit de l'économat : magasin de l'économat → UF.
- ✅ BON12 Un bon ne se modifie pas et ne s'efface pas.
- ✅ BON13 Bon imprimé (tous les types) : destinataire, séjour, lots et péremptions ; stupéfiants à part, quantité en lettres ; signatures.
- ✅ BON14 Médicament à risque signalé à la sortie et sur le bon : liste de la PUI pour tous, liste du service pour lui seul.
- ✅ BON15 Transfert vers un autre site :
  - magasin par défaut de l'établissement proposé, désigné sur la fiche du magasin ou déduit, jamais une armoire ;
  - « Sélection… » : réception reprise pour ce qui en reste en stock, dotation d'une UF, arrivée complétée à son maximum.
- ✅ BON16 Article à plusieurs produits : le lot dit lequel sort ou revient ; chaque lot reçoit la boîte de son produit, celle d'un autre est refusée.

## Produits en sus : SUS

- ✅ SUS01 Indication d'une sortie de médicament en sus :
  - choisie parmi celles de son UCD, dans la liste de l'activité de l'UF ;
  - le code d'un autre médicament est refusé ; obligatoire ou seulement signalée (réglage) ;
  - oubliée, elle se complète dans « Produits en sus délivrés » : seul ce code change, le journal le garde.
- ✅ SUS02 Liste en sus propre au SMR (AMBISOME, sorti de celle du MCO) :
  - en sus pour une UF de SMR, avec ses indications S ; rien à demander en MCO ; en HAD, coûteux hors liste, sans indication ;
  - l'inscription se lit à la date de la sortie ; la délivrance paraît dans « Produits en sus délivrés ».
- ✅ SUS03 FICHCOMP et lignes de facture, selon l'activité de l'UF et le secteur de l'établissement :
  - public : FICHCOMP de la liste en sus et des accès dérogatoires ; privé : lignes pour la facture du séjour (MCO, SMR), FICHCOMP en HAD ;
  - enregistrements à la position près ; prix d'achat TTC du lot délivré ; retours déduits ;
  - il manque l'indication, le séjour ou le n° de facture : la délivrance reste hors du fichier, avec son motif.
- ✅ SUS04 DMI en sus (liste LPP), en MCO :
  - public : FICHCOMP type 02, 92 caractères, à la date de pose ; privé : lignes pour la facture (RSF P), avec lot et n° de série ;
  - dispositif rendu déduit ; prix d'achat TTC du lot posé.
- ✅ SUS05 Envoi au logiciel de facturation (HL7 DFT^P03) :
  - une délivrance ne part qu'une fois ; un message refusé se renvoie ; un retour ou une indication corrigée part en crédit ;
  - un séjour absent du dossier patient ne part pas, et se signale.

## Dossier patient : DPI

- ✅ DPI01 Parcours d'un séjour reçu en HL7 (IHE PAM France) : préadmission, entrée, mutation annulée, mutation insérée après coup, sortie ; l'UF se retrouve par le code de l'UF ou sa correspondance.
- ✅ DPI02 Identités : fusion (les séjours suivent), IPP corrigé, dossier réattribué, message en erreur rejoué.
- ✅ DPI03 Messages : émetteur inconnu ou connexion inactive refusés, accents en ISO 8859-15, liaison MLLP, émetteur sans segment ZBE, annulation reçue avant son mouvement.
- ✅ DPI04 Sortie au bon séjour : retrouvé par le nom, avec son UF ; séjour inconnu signalé, ou refusé si le réglage l'exige ; saisie libre dans un établissement non relié ; patient nommé sur le bon imprimé.
- ✅ DPI05 Dates du séjour : une sortie avant l'entrée, après la sortie du patient ou sur un séjour prévu est signalée, ou refusée si le réglage l'exige ; au jour près, retours non concernés.
- ✅ DPI06 Messages sortants rejoués par plus de postes à la fois que de connexions à la base : chacun a sa réponse.
- ✅ API01 API FHIR R4 en lecture :
  - patient, séjour et dispensation (codes CIP, UCD et ATC, lot, péremption, ce qui a été rendu) avec le jeton de la connexion ;
  - rien sans jeton, avec un jeton retiré ou remplacé, une connexion inactive, ou celui d'un autre établissement ;
  - critère inconnu refusé, jamais ignoré ; aucune écriture possible.

## API

- ✅ API02 Demande illisible : refusée en français, en nommant le champ ; nombres et textes tels qu'un formulaire les envoie compris.
- ✅ Chaque appel des tests suit la description de l'API (`contrat.py`, `test_contrat.py`).

## Dotations de service : DOT

- ✅ DOT01 Dotation d'un service dont le stock n'est pas suivi :
  - plein-vide (une ligne par article) ou dotation complète ; au-delà de la dotation, signalé ;
  - stupéfiant renouvelé sans séjour, sur l'état d'administration, jamais au-delà de la dotation pour un même état ; au registre et sur le bon ;
  - refusée pour un article déjà suivi dans l'armoire de l'UF, et inversement.

## Lots et traçabilité : LOT

- ✅ LOT01 Rappel de lot : stock restant et sorties par UF.
- ✅ LOT02 Lot qui périme dans 3 mois : signalé dans la vue du stock.
- ✅ LOT03 DMI suivi de bout en bout : réception (lot et série), sortie nominative, rappel.
- ✅ LOT04 DMI en lot ou en série : l'un des deux au moins à chaque ligne, entrée et sortie ; « sans objet » des deux refusé.

## Stupéfiants : STU

- ✅ STU01 Contrôle strict (Pins) : stupéfiant hors coffre refusé.
- ✅ STU02 Contrôle souple (Littoral) : on passe outre avec un motif, c'est marqué « hors règle » et visible au registre.
- ✅ STU03 Registre : entrées, sorties, soldes.
- ✅ STU04 Lot obligatoire en sortie.

## Évolution du stock : EVO

- ✅ EVO01 Stock consolidé de tout le groupe (toutes PUI) : courbe et valeur ; un transfert interne ne compte ni en entrée ni en sortie.
- ✅ EVO02 Fiche article : la case « En stock » est la somme des produits, dans le lieu et dans le groupe ; stock sans lot montré à part, périmés signalés.

## Valorisation : VAL

- ✅ VAL01 PUMP recalculé à chaque réception (deux prix), noté sur chaque réception (historique), courbe du PUMP.
- ✅ VAL02 Un PUMP par propriétaire (Pins ≠ Nord ≠ Sud).
- ✅ VAL03 Retour au fournisseur au prix reçu (réduction d'achat), PUMP recalculé sans la réception renvoyée ; sans réception désignée, au PUMP.
- ✅ VAL04 Évolution de la valeur du stock, chaque date au PUMP de cette date.
- ✅ DEP01 Dépôt et prêt d'un fournisseur :
  - dépôt reçu sans prix ni valeur, hors PUMP (le PUMP du même article ne compte que le stock acheté) ;
  - pose = achat au tarif du déposant ; ce qui n'est pas posé lui est rendu, sans avoir ;
  - prêt posé sans avoir été reçu : seul le DMI posé se saisit, le jour de la pose ou après (date passée gardée par le bon et la réception) ;
  - refus : pose à venir, dépôt d'un article d'économat, destruction, rendu à un autre fournisseur.
- ✅ DEP02 Convention de dépôt et stock hybride :
  - régime proposé d'office à la réception d'un produit sous convention ; achat possible s'il est choisi ; colis mêlé refusé ;
  - acheté et en dépôt au même endroit : l'ordre de la convention départage, sans erreur ; une ligne peut être choisie à la main ;
  - acheté, en dépôt (armoires comprises), convenu, écart ; stocks hybrides ; le besoin ne compte que l'acheté ; avis à la commande ;
  - refus : même produit sous deux conventions aux mêmes dates et au même endroit.
- ✅ DEP03 Prêt reçu à l'avance, sans séjour : date d'intervention et commentaire ; liste d'attente, interventions passées signalées ; pose de la pièce
  choisie ou reconnue au scan, sans ressaisie ; pièce non posée rendue sans avoir.

## Inventaires : INV

- ✅ INV01 Inventaire : écarts en plus et en moins, motif obligatoire (bon INV).
- ✅ INV02 Comptage d'un magasin : lots attendus (ceux du frigo de la pharmacie compris), pas ceux d'un autre magasin.

## Listes : LST

- ✅ LST01 Grille des listes : tri et filtre de chaque colonne, y compris celles des fiches liées ; contient, valeur, bornes (« 2030 », « >10 », « 10..20 »), vide ; filtre illisible refusé.
- ✅ LST02 Recherche sans accents, partout (listes, cases des colonnes, valeurs proposées, achats, séjours, référentiels, recherches à l'écran) : « parace » = « paracé » = « PARACÉ » ; « coeur » trouve « cœur ».
- ✅ LST03 Filtre de période commun « ‹ Décembre 2026 › » : raccourcis du calendrier et glissants, flèches sans trou ni recouvrement, libellé ; même filtre que la case de la colonne.

## Comptes et profils : CPT

Profils d'essai « Lecture seule » et « Aucun prix » : dans les tests seulement.

- ✅ CPT01 Sans session, tout est refusé (401) ; même message que l'identifiant existe ou non ; un autre site ne peut rien demander.
- ✅ CPT02 Un profil est une liste de droits : lecture seule et aucun prix ; sans le droit, 403 qui le nomme ; plusieurs profils s'ajoutent.
- ✅ CPT03 Désactiver un compte, changer ses profils ou son mot de passe vaut aussitôt pour ses sessions ouvertes.
- ✅ CPT04 Une session expire après un temps sans activité, et dans tous les cas après sa durée maximale (réglages).
- ✅ CPT05 Il reste toujours un compte capable de gérer les comptes ; personne ne change ses propres profils ; un compte ne s'efface pas.
- ✅ CPT06 Journal, mouvements, réceptions et bons portent le nom de la personne connectée.
- ✅ CPT07 Un programme s'identifie par un jeton, avec le seul droit de son travail ; retiré ou remplacé, il ne vaut plus rien.
- ✅ CPT08 Ni mot de passe, ni jeton, ni leur empreinte, dans les réponses de l'API ou au journal.
- ✅ CPT09 Essais ratés ralentis : 30 secondes après le cinquième, puis le double, 15 minutes au plus ; un identifiant inconnu aussi.
- ✅ CPT10 Plus personne ne peut entrer : la commande du serveur rétablit un compte, avec tous les droits et un mot de passe provisoire.
- ✅ CPT11 Connexion par l'annuaire (OIDC) : compte créé ici d'avance, relié à la personne et non à son nom ; un inconnu, un compte local et un retour forgé sont refusés.
- ✅ CPT12 Connexion par LDAP : même identifiant et même mot de passe que l'annuaire ; mot de passe vide, inconnu et filtre forgé refusés ; retour au compte local.
- ✅ Chaque route et chaque fichier refuse sans droit (403) et sans session (401) : `cargo test`, `src/routes/mod.rs`.
- ✅ À l'écran (`front/parcours/session.spec.ts`) : connexion, session expirée pendant une saisie et dans une fenêtre, changement d'utilisateur, poste verrouillé, refus faute de droit.

## Paramètres : PAR

Les réglages globaux sont changés, vérifiés, puis remis en place.

- ✅ PAR01 `commande_stupefiants_a_part` = oui : stupéfiants sur une commande à part.
- ✅ PAR02 `ecart_prix_alerte` = 0 : jamais de confirmation.
- ✅ PAR03 Alerte de conservation coupée.
- ✅ PAR04 Réglages enregistrés par plus de postes à la fois que de connexions à la base : chacun aboutit.
- ✅ MET01 Métiers (pharmacie, économat, bloc, comptabilité, commissaire aux comptes) : menu à leur mesure, listes ouvertes sur leurs types de produits, lieux de travail de leurs rôles de magasin (un arsenal est un lieu à lui seul) ; pas un droit.

## Règles de la base : SQL

Testées directement en SQL, puisque l'API les protège déjà.

- ✅ SQL01 Le journal d'audit ne se modifie ni ne s'efface.
- ✅ SQL02 Stock, lots et valorisation : écrits seulement par les mouvements, même en SQL direct.
- ✅ SQL03 Mouvements, réceptions et bons ne se modifient pas.
- ✅ SQL04 Une sauvegarde (`pg_dump`) se restaure sans erreur, chaque table à l'identique.

## Écrans

- ✅ Chaque écran et chaque liste lisent la base sans erreur (`test_ecrans.py`).
- ☐ Page « Cas d'essai » : chaque cas, ce qu'il faut voir, et des liens vers ses fiches (`web/cas_essai.json`).
- ☐ Plus tard : essais d'écran dans un vrai navigateur à 1366×577.

## Périmètre : PER

À qui un profil est donné sur un lieu, le reste ne se montre pas et ne s'écrit pas.

- ✅ PER01 Profil donné sur une PUI : stock, mouvements, commandes et réceptions des autres absents ; y écrire est refusé ; un transfert vers eux reste possible.
- ✅ PER02 Facturation d'un seul établissement : ses patients, ses délivrances (même faites par la PUI centrale), au même prix ; rien des autres.
- ✅ PER03 Stupéfiants : les manier, les détruire et passer outre une règle ont chacun leur droit, quel que soit l'écran.
- ✅ PER04 Limité à toutes les entités juridiques, on voit exactement ce que voit « partout » ; aucune table, vue ni règle nouvelle n'échappe au périmètre.
