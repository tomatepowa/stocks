# Profils et droits

Ces profils sont **livrés** (`001_schema.sql`), comme point de départ : chaque client les modifie dans Réglages › Comptes et profils. « Tous les droits » s'y
ajoute. Une personne peut en cumuler plusieurs, chacun partout ou sur un lieu. La répartition suit les tableaux ci-dessous ; les points de la fin restent
à valider avec des pharmaciens.

Donné sur un seul lieu, un profil n'ouvre pas ce qui est commun à tout le groupe : articles, fournisseurs, réglages, référentiels, échanges, comptes. Un
pharmacien gérant limité à sa PUI en règle les magasins, les seuils et le livret, mais ne crée pas d'article ; pour cela, lui donner un profil partout.

## Pharmacie

| Profil | Peut | Ne peut pas | Périmètre |
|---|---|---|---|
| Pharmacien gérant | Tout le circuit pharmacie, contrôle des stupéfiants (strict ou souple), passer outre avec motif, livret, tarifs | Gérer les comptes | Sa PUI |
| Pharmacien (adjoint, remplaçant) | Comme le gérant, passer outre compris | Changer les réglages de la PUI | Sa PUI ; date de fin pour un remplaçant |
| Préparateur | Réceptionner, délivrer, transférer, compter, préparer une commande, sortir des stupéfiants dans les règles | Valider une commande, passer outre, changer un tarif, détruire des stupéfiants | Sa PUI |
| Logisticien, magasinier | Réceptionner, ranger, transférer, compter | Stupéfiants, commandes, prix, patients | Ses magasins |
| Acheteur | Commandes, fournisseurs, tarifs, ruptures | Réceptionner, délivrer, voir les patients | Groupe ou PUI choisies |

## Bloc et services

| Profil | Peut | Ne peut pas | Périmètre |
|---|---|---|---|
| Bloc (IBODE, référent DMI) | Commander pour l'arsenal, sans la pharmacie (livré sur place ou à la pharmacie), changer un prix sur sa commande et, s'il le choisit, dans le tarif de son établissement (`TarifsCommander`) ; réceptionner à l'arsenal (achat, dépôt, prêt), rendre au fournisseur ; poser un DMI, prêté ou non ; stock et inventaire de l'arsenal ; rappel de lot | Changer le tarif du groupe, commander un médicament, régler les articles | Son arsenal, ses UF |
| Cadre de service | Voir le stock de l'armoire, les dotations, les consommations | Modifier le stock de la PUI | Ses UF |
| Soignant | Voir l'armoire ; déclarer une sortie ou un retour si le site le permet | Le reste | Ses UF |

## Économat, gestion et contrôle

| Profil | Peut | Ne peut pas | Périmètre |
|---|---|---|---|
| Responsable économat | Tout le circuit économat, tarifs compris | Pharmacie, patients | Ses économats |
| Agent d'économat | Réceptionner, distribuer, compter | Valider une commande, changer un tarif | Ses économats |
| Facturation, DIM | Produits en sus, indications, FICHCOMP, envoi à la facturation | Toucher au stock | Ses établissements |
| Comptabilité | Valeur du stock, cessions, achats, comptes, exports | Toucher au stock, voir les patients | Son entité juridique |
| Commissaire aux comptes | Lire valeur, mouvements, inventaires, journal | Écrire, voir les patients | Entité auditée, durée limitée |
| Direction | Lire tableaux de bord et valeurs | Écrire, voir les patients | Ses établissements |

## Technique

| Profil | Peut | Ne peut pas |
|---|---|---|
| Administrateur fonctionnel | Structure, magasins, types, compteurs, paramètres, référentiels | Mouvements de stock, passer outre |
| Administrateur des comptes | Créer les comptes, attribuer les profils | Se donner un droit, voir les patients |
| Comptes techniques (HL7, FHIR, collecteur) | Leur échange seulement | Ouvrir un écran |

Personne ne modifie le journal, un mouvement ni une réception : la base le refuse déjà à tous.

## Les droits du serveur

Le serveur les exige (`src/socle/droit.rs`) ; un profil est une liste de ces droits.

| Domaine | Droits |
|---|---|
| Accueil | ouvrir le logiciel |
| Articles, structure, réglages | consulter les articles ; gérer les articles ; gérer le livret, les seuils et les dotations ; gérer les établissements, les services et les magasins ; régler une PUI ; changer les réglages ; consulter l'historique des fiches |
| Stock | consulter le stock et les mouvements ; consulter la valeur du stock ; consulter le registre des stupéfiants ; réceptionner ; délivrer ; transférer ; renvoyer à un fournisseur ; détruire ; enregistrer un inventaire ; poser un produit en prêt ; gérer les conventions de dépôt ; recevoir, délivrer ou déplacer des stupéfiants ; détruire des stupéfiants ; passer outre une règle des stupéfiants |
| Achats | consulter les prix d'achat ; changer les tarifs ; gérer les fournisseurs ; consulter les commandes ; préparer une commande ; valider une commande |
| Patients et facturation | consulter les patients et leurs séjours ; consulter les produits en sus ; compléter et envoyer à la facturation |
| Référentiels officiels et catalogues | consulter les référentiels ; mettre à jour les référentiels ; envoyer les nouvelles versions des référentiels |
| Échanges avec les autres logiciels | gérer les échanges avec les autres logiciels ; envoyer des messages du dossier patient ; lire par l'API FHIR |
| Comptes | gérer les comptes ; gérer les profils |

Envoyer les nouvelles versions des référentiels et envoyer des messages du dossier patient sont le travail de programmes : le collecteur et le
logiciel relié par HTTP les reçoivent avec leur jeton, sans profil.

Les trois droits des stupéfiants s'ajoutent à celui du geste (réceptionner, délivrer, détruire) : un magasinier reçoit un colis, sauf si un stupéfiant s'y
trouve. Les seuils et les montants, ci-dessous, n'ont pas encore le leur. Un magasinier ne voit pas les commandes, donc pas les livraisons attendues.

## Droits sensibles, attribués un par un

Passer outre une règle des stupéfiants ; détruire des stupéfiants (à deux, au choix du site) ; valider un écart d'inventaire au-delà d'un
seuil, une commande au-delà d'un montant ; confirmer un tarif inhabituel ; voir l'identité des patients ; exporter des données.

## Cas à prévoir

- **Postes partagés** : changement rapide d'utilisateur et verrouillage automatique, **faits** ; pas encore de badge ni de code court.
- **Garde de nuit** : droit limité à des magasins et à des horaires, signalé au pharmacien le lendemain.
- **Deux sites** : le même profil attribué deux fois, avec deux périmètres.
- **Petite structure** où une personne commande, reçoit et change les prix : cumul permis, signalé dans un état de contrôle.
- **Urgence** : accès exceptionnel avec motif, tracé et relu, sans jamais contourner le registre.
- **Consultation d'un patient** : tracée, comme une modification.
- **Annuaire en panne** : garder un compte local ; `--compte-secours` en crée un.

## À valider

1. Le préparateur valide-t-il une commande, ou la prépare-t-il seulement ?
2. Les soignants se connecteront-ils vraiment au logiciel ?
3. Le gérant d'une PUI centrale a-t-il la main sur tous les sites desservis ?
4. Limites du préparateur et destruction des stupéfiants : posées par prudence, à vérifier avec un pharmacien gérant et les textes.
