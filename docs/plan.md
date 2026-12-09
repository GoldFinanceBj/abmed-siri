# SIRI ABMed (`abmed-siri`) — plateforme de régulation complète, phase 2

## Context

REG-PHARMA phase 2 (cahier des charges DAJ_M003, offre technique A M Conseil v3) : livrer le **Système d'Information de Régulation Intégré** des ANRP, **en commençant exclusivement par l'ABMed** (Bénin).
- Le CdC fixe trois fonctions prioritaires : homologation, inspection, vigilances.
- Il vise les indicateurs GBT SR02.02, SR03.02, SR03.04, SR05.07 et SR09.08.
- L'utilisateur demande **toutes** les fonctionnalités, y compris celles des lots ultérieurs (les 9 fonctions GBT), dans une plateforme interopérable et ergonomique, en continuité du SIRI de la mission.

**Décisions de l'utilisateur (08/12/2026)**
- **Pile** : Next.js 16 + Supabase. On continue sur le socle du SIRI actuel. La § 4.3 de l'offre (Laravel/Vue/Keycloak) est réécrite, mais ses principes sont gardés : données par pays, API ouvertes, briques libres, tout installable dans le pays.
- **Produit distinct** :
  - nouveau dépôt privé `GoldFinanceBj/abmed-siri`, que l'utilisateur crée vide ;
  - le socle est recopié depuis `siri-reg-pharma`, qui reste la plateforme de la mission, inchangée.
- **Instance ABMed** : `abmed-siri.amconseil.me`, sur un nouveau projet Supabase géré (Paris).
  - Le code reste portable : Postgres standard et stockage S3. Le transfert vers l'infrastructure désignée par le Bénin se fera par simple restauration.
  - L'ANMAPS sera plus tard un second paramétrage du même code, dans un second projet.
- **Documents PDF** : Gotenberg sur un serveur, comme dans l'offre.
- **Connexion (révisée le 08/12)** : un **Keycloak par pays**, en OpenID Connect, comme l'exige TEC-05 (obligatoire). Keycloak porte les comptes, le double facteur et la révocation centralisée. SIRI, client OIDC, garde ses rôles et ses droits métier.
- **Accès aux données (révisé le 08/12)** : **Postgres en SQL direct** (pilote `postgres`) et stockage par l'**API S3 standard**, sans la bibliothèque Supabase. Le même code tourne sur Supabase ou sur l'infrastructure béninoise (TEC-02).
- **Accès de tous les intervenants (08/12)** : SIRI est accessible à toute personne qui intervient, de près ou de loin, dans une procédure. Chaque couloir de chaque logigramme cartographié reçoit un profil et ses écrans ; un couloir sans profil bloque la matrice. Onze profils : agent, signataire, membre d'instance, expert externe ou observateur, organisme partenaire, usager professionnel, déclarant, intervenant de terrain sans compte, public, tutelle, administration. Registre : `docs/exigences/acteurs.csv` (19 couloirs ABMed homologation + inspection, 19 acteurs des autres fonctions à confirmer), exigences ACC-01 à 15.
- **Calendrier** : offres le 11/12, audition le 14/12, notification le 21/12/2026, exécution jusqu'au 31/03/2027 (180 H/J). La maquette est le livrable du S0, **après** la notification ; elle ne sert pas à l'offre.
- **Sources reçues (DCE)** :
  - CdC détaillé, livrable 3 : exigences TEC-01 à 17, REF, PAR, TRA, INS, HOM, SEC, DON, ERG, EXP ;
  - stratégie de transformation, livrable 4 : 5 choix, 6 principes, 3 piliers ;
  - questions-réponses : aucun accès aux données des ANRP avant le cadrage.
  - Le livrable 3 met les vigilances hors marché, alors que le DAJ_M003 et l'offre les incluent ; elles restent dans le périmètre voulu par l'utilisateur.
- **Maquette d'abord**, validée avant tout code. C'est un artifact de type Design dans Claude (la Claude Design autonome ferme le 14/12/2026), construit sur le système de conception SIRI v2.
- **Entrées** que l'utilisateur téléverse ici :
  - le cahier des charges fonctionnel du SIRI de phase 1 (l'icône de la page 7 du DAJ_M003 ne contient pas le fichier) ;
  - la feuille de route L2 ;
  - le portefeuille de chantiers L3 ;
  - l'export HTML de la Cartographie GBT de la mission : logigrammes, étapes et champ « ce que le système doit faire ».

**Ce que l'exploration a établi** (dépôt `siri-reg-pharma`)
- **Réutilisable tel quel :**
  - connexion et verrous (`lib/connexion.ts`, `lib/code-acces.ts`, `lib/jeton.ts`, `lib/session.ts`, `proxy.ts`) ;
  - invitations et codes provisoires (`lib/membres.ts`, `modules/admin/admin.ts` : `inviterMembre`) ;
  - le patron d'autorisation (`lib/autorisation.ts` : gardes 404/null, prédicats `peut*` purs) ;
  - le contrôle des fichiers (`lib/fichiers.ts` : `controlerFichier`, SHA-256) ;
  - le dépôt signé en deux temps (`modules/livrables/livrables.ts` : `preparerDepot` / `finaliserDepot` / `cheminsDAttente`) et le téléchargement signé journalisé (`peutTelecharger`) ;
  - le journal en ajout seul (`lib/journal.ts` + triggers de `0015_immuabilite.sql`) ;
  - les courriels (`lib/notifications.ts`), le CSV (`lib/csv.ts`) et l'export ZIP par flux (`lib/export.ts`) ;
  - le fichier HTML autonome (`modules/cartographie/autonome.ts`, `scripts/construire-visionneuse.ts`) ;
  - la charte v2 (`app/v2.css`, `composants/v2/*` : `Coquille` avec palette ⌘K, `Sheet`, `Drop`/`envoyer`, `Tag`, `HoldButton`) ;
  - les tests (`tests/outils.ts`) et la CI (`.github/workflows/ci.yml`).
- **Propre à la mission, non recopié :** rôles cabinet/bailleur/agence, modules `demande`/`livrable`/cartographie, textes des courriels, table `fichier` à colonnes parent fixes.
- **Absent, donc nouveau :**
  - moteur de circuits paramétrables, échéancier (délais en jours ouvrés, relances) ;
  - génération de documents ;
  - pages publiques et comptes externes ;
  - API à jetons et OpenAPI ;
  - saisie hors connexion ;
  - isolation par pays au niveau de la base ;
  - journal chaîné, antivirus, envoi reprenable.
- Les cartographies BPMN (inspection et homologation ABMed/ANMAPS, référentiels `ref:rs/ri/li/mc/vl/ct`) existent en données, dans le bucket privé. Restent à cartographier : NRS, LT, LR, et les vigilances des agences.

## Périmètre fonctionnel cible (toutes fonctions, lots compris)

| Domaine | Contenu |
|---|---|
| **Socle de données** | Produits (DCI, forme, dosage, présentation, ATC), AMM et autorisations (titulaire, fabricant/site, statut, dates, conditions), établissements (type, agréments, sites, responsable), personnes, directions et rôles. Modèle conçu pour les 9 fonctions et aligné sur le format d'échange de l'Agence africaine du médicament. |
| **Socle transverse** | Connexion (2FA, comptes externes) ; droits par rôle et par direction, suppléances ; GED (versions, SHA-256, antivirus, envoi par morceaux reprenable) ; moteur de circuits (étapes, rôles, délais en jours ouvrés, relances, escalades) ; corbeille de tâches ; notifications (courriel et dans l'application) ; génération de documents (AMM, lettres, rapports ; signature manuscrite en V1, circuit prêt pour la signature électronique) ; journal d'audit chaîné ; recherche globale ; vue 360° d'un dossier. |
| **Homologation (RS)** | Dépôt (portail du déposant, PNSP), paiement (PNSP), recevabilité (complétude, liste de contrôle), évaluation (rapports d'évaluateur, questions au demandeur avec arrêt d'horloge), voie « confiance réglementaire » SR03.04 (préqualification OMS, autorité de référence, procédure régionale), commission (séances, ordre du jour, avis, PV), décision et délivrance de l'AMM, renouvellements, variations, suspension et retrait, consultation publique. |
| **Inspection (RI)** | Programme annuel fondé sur le risque, ordres de mission, préparation (fiche établissement, historique, grille), relevé hors connexion sur tablette (photos, horodatage, synchronisation, conflits), rapport, écarts critiques/majeurs/mineurs, conclusion (règles paramétrables, arbitrages ouverts), lettres de suites, suivi CAPA, contre-visite. |
| **Vigilances (VL)** | Déclaration (professionnels, patients, industriels ; formulaire public et portail), enregistrement, évaluation et imputabilité, suivi des cas, MAPI, signaux, mesures, alertes (produits de qualité inférieure ou falsifiés), échange ICH E2B(R3) avec VigiFlow, réception des rapports périodiques. |
| **Six autres fonctions** | **LI** (autorisations d'établissement, licences, autorisations d'importation, enlèvement) ; **MC** (surveillance du marché, prélèvements, retraits de lots) ; **LT** (laboratoire : échantillons, analyses, certificats) ; **CT** (essais cliniques : autorisation, amendements, urgence, registre, rapport final) ; **LR** (libération de lots) ; **NRS** (textes, décisions publiées, plan stratégique, comités). Toutes sur le même cœur dossier + circuit. |
| **Pilotage** | Par fonction et par direction : délais par étape, volumes, dépassements, alertes. Les indicateurs calculables parmi les 39 de l'offre (§ 6), les preuves GBT (§ 2.5) et le rapport mensuel du comité ad hoc. |
| **Paramétrage sans code** | Nomenclatures, types de dossiers et formulaires (champs paramétrables), circuits, délais, relances et calendrier des jours fériés, modèles de documents, grilles d'inspection, rôles et directions. Journal du paramétrage ; export et import d'un paramétrage (base de départ de l'ANMAPS). |
| **Portails** | Consultation publique sans compte (produits autorisés, décisions, alertes, établissements agréés). Espace usager externe (déposants : dossiers, pièces, échanges, paiements ; déclarants). |
| **Interopérabilité** | API REST versionnée `/api/v1` avec OpenAPI et jetons partenaires ; PNSP (dépôt et paiement) ; traçabilité (le référentiel produits de l'ABMed fait foi) ; VigiFlow E2B(R3) ; format de l'AMA ; webhooks. |
| **Migration et exploitation** | Reprise du stock d'AMM, des établissements et des dossiers en cours (extraction, nettoyage, reprise, réconciliation, rapport d'anomalies). Environnements recette, préproduction et production ; sauvegardes ; supervision ; plan de continuité ; export intégral en format ouvert. |

Ce tableau est la base de la **matrice des exigences**. Il sera recoupé ligne à ligne avec les documents téléversés (phase A).

## Démarche

### Phase A — Entrées et matrice des exigences
1. Lire les documents téléversés : CdC fonctionnel de phase 1, L2, L3, export HTML de la cartographie. De l'export, extraire pour l'ABMed (`abmed:ri`, `abmed:rs`) et pour les référentiels (`ref:*`) :
   - chaque étape (couloir, type, entrées et sorties, délai, objets C/L/M) ;
   - son champ `siri`, « ce que le système doit faire ».
2. Écrire `docs/exigences.md` dans `abmed-siri` : une exigence par ligne, avec identifiant (`EX-RS-012`), source (document et §, ou procédure et étape), fonction, profil, lot et priorité. Elle couvre aussi les 39 indicateurs, les preuves GBT et les engagements de l'offre (4.2 à 4.6, 9).
3. Dresser la liste des écarts et des arbitrages encore ouverts. Rien n'est tranché par défaut dans le code : ce qui reste ouvert devient **paramétrable**. Côté inspection, cela donne :
   - une liste de conclusions paramétrable ;
   - un seuil d'écarts majeurs paramétrable ;
   - une conclusion calculée ou motivée, au choix de l'agence ;
   - une unité de compte : la mission, qui couvre N établissements, avec un rapport par établissement.

### Phase B — Maquette (artifact Design, à valider avant tout code)
- **Point de départ.** `Artifact` en mode `quickstart`, intention `design`, système de conception SIRI v2 (projet « Modernist », dossier `siri/v2/`, s'il a été déplacé dans Claude ; sinon, le reconstituer depuis `app/v2.css` et `design/kit-siri`).
- **Contenu.** Un écran par tâche des processus validés, chacun étiqueté de ses identifiants d'exigences et de l'étape BPMN qu'il sert. Couverture visée : 100 % de la matrice, les 9 fonctions comprises.
- **Groupes d'écrans, par profil :**
  1. Connexion (2FA), « Aujourd'hui » par profil, corbeille de tâches, recherche, vue 360° d'un dossier.
  2. Référentiels : produits et AMM, établissements, personnes et rôles.
  3. Homologation, de bout en bout : dépôt, recevabilité, évaluation, questions et arrêt d'horloge, confiance réglementaire, commission, décision et AMM, renouvellement, variations.
  4. Inspection :
     - programme, ordre de mission, préparation ;
     - relevé sur **tablette hors connexion** (états hors ligne, synchronisation, conflit) ;
     - rapport, écarts, conclusion, lettres, CAPA.
  5. Vigilances : déclaration publique, enregistrement, évaluation, cas, signaux, mesures, alertes, E2B.
  6. LI, MC, LT, CT, LR, NRS : liste des dossiers, dossier type, écrans propres (prélèvements, analyses, libération de lots, registre des essais, textes).
  7. Pilotage : tableaux par fonction et par direction, indicateurs, preuves GBT.
  8. Paramétrage sans code : circuits (éditeur d'étapes, de rôles et de délais), nomenclatures, modèles de documents, grilles, calendrier, journal du paramétrage.
  9. Portail usager externe (déposant, déclarant) et **consultation publique**.
  10. Administration : comptes, rôles, directions, journal d'audit, sauvegardes, API et jetons.
- **Identité.** La charte est celle de SIRI. L'ABMed n'apparaît que comme nom d'instance, sans son logo, avec un bandeau « Maquette — données fictives ». Le partage aux référents de l'ABMed relève de l'utilisateur.
- **Validation.** Revue par l'utilisateur, corrections, puis validation par les référents de l'ABMed, ce qui correspond au livrable R1.OS1 du contrat. Rien n'est codé sur un écran non validé.

### Phase C — Amorçage du dépôt `abmed-siri`
- **Prérequis.** L'utilisateur crée le dépôt vide `GoldFinanceBj/abmed-siri`. Je le rattache (`add_repo`, accès en écriture), puis je recopie le socle (liste ci-dessus) en le renommant au besoin. Rien ne vient des modules de la mission.
- **Arborescence :**
  - `app/(agents)` : écrans métier ;
  - `app/(usagers)` : portail externe ;
  - `app/(public)` : consultation publique ;
  - `app/(parametrage)` : paramétrage ;
  - `app/(admin)` : administration ;
  - `app/api/v1/*` : API publique ;
  - `lib/` : socle transverse ;
  - `modules/<fonction>/` : un module par fonction GBT (`rs`, `ri`, `vl`, `li`, `mc`, `lt`, `ct`, `lr`, `nrs`) ;
  - `modules/{referentiels,circuits,ged,documents,pilotage}` : briques transverses.
- **Pays** (`lib/pays.ts`) :
  - le nom d'hôte de la requête désigne le pays : `abmed-siri.amconseil.me` → `bj` ;
  - les identifiants de base et de stockage de chaque pays viennent de l'environnement (`SUPABASE_URL_BJ`, …) ;
  - `base(pays)` et `stockage(pays)` sont les seuls accès aux données ;
  - aucun code ne peut joindre deux pays, et un test le vérifie.
- **Portabilité.** Postgres standard (migrations SQL numérotées) et stockage derrière une interface unique, avec URL signées, compatible S3 (MinIO ou SeaweedFS au Bénin).
- **CLAUDE.md propre au produit.** Il reprend les règles non négociables du socle (§ 3 du SIRI actuel), avec deux adaptations :
  - pages publiques autorisées, mais en lecture d'un schéma publié seulement ;
  - comptes externes.
- **CI.** Lint, types, build, tests et audit des dépendances, sur le runner auto-hébergé (`vars.RUNNER`).

### Esquisse du modèle de données (détaillée au lot 1, après la maquette)
- **Référentiels**
  - `produit`, `presentation`, `autorisation` : AMM, licences, agréments ;
  - `titulaire`, `fabricant_site`, `etablissement` : type, agréments, sites ;
  - `personne`, `direction`, `role`, `affectation` : avec suppléances.
- **Cœur commun aux 9 fonctions**
  - `dossier` : fonction, type, état, version de circuit, dates, parties ;
  - `etape_dossier`, `tache` : corbeille et échéances ;
  - `piece` et `piece_version` : rattachement générique `objet_type`/`objet_id`, SHA-256, état de l'analyse antivirus ;
  - `echange`.
- **Paramétrage**
  - circuits : `circuit`, `circuit_version`, `etape_circuit`, `transition` ;
  - délais : `regle_delai`, `calendrier_ferie` ;
  - `modele_document`, `nomenclature`, `type_dossier` (champs paramétrables en JSON validé), `grille_inspection` ;
  - `journal_parametrage`.
- **Spécifique par fonction**
  - homologation : `seance_commission`, `avis`, `decision`, `reference_confiance` ;
  - inspection : `programme`, `mission`, `constat`, `ecart`, `suite`, `capa` ;
  - vigilances : `cas`, `produit_suspect`, `effet`, `evaluation`, `signal`, `mesure`, `alerte` ;
  - autres fonctions : `prelevement`, `analyse`, `lot`, `essai`, `texte`.
- **Journal** : `evenement`, en ajout seul et chaîné par empreinte. Les décisions et les versions sont immuables, comme en 0015.
- **Échéancier** : `tache_planifiee`, traitée par un point d'entrée appelé par une cron (Vercel Cron, ou cron système une fois auto-hébergé).
- **Services sur le serveur** : antivirus (ClamAV) à côté de Gotenberg.

### Phase D — Lots de développement
Chaque lot suit le même cycle : écrans validés → code → tests → PR → CI verte → recette par l'utilisateur, puis par les référents. **Révisé le 09/12/2026 (utilisateur)** : pas de calendrier par lots. Tout ce qui concerne l'ABMed se construit d'affilée, tout de suite ; l'ordre ci-dessous n'est qu'un ordre de construction.

| Lot | Contenu | Critère de sortie |
|---|---|---|
| **1. Socle** | Comptes, 2FA, comptes externes, rôles et directions, suppléances. Référentiels produits/AMM, établissements, personnes. GED générique (pièces rattachées à n'importe quel objet, versions, SHA-256, envoi par morceaux reprenable, analyse antivirus). **Moteur de circuits** : définitions versionnées en base, dossier attaché à une version, transitions côté serveur, délais en jours ouvrés avec calendrier national, relances et escalades par un échéancier (`tache_planifiee`, déclenchée par une cron). Notifications. **Génération de documents** : modèles HTML ou Word édités par l'ABMed, convertis en PDF par **Gotenberg** (service libre sur le VPS OVH, puis sur l'infrastructure béninoise), appelé en tâche de fond. **Journal chaîné** : chaque événement porte l'empreinte du précédent, avec outil de vérification. Paramétrage sans code des briques. | Un circuit factice traverse dépôt → décision → document, avec relance et dépassement ; journal vérifié intact. |
| **2. Inspection** | Programme, missions, préparation, rapport, écarts, conclusion paramétrable, lettres, CAPA. **Hors connexion** : application web installable sur tablette, préchargement de la mission, saisie et photos en local chiffré, synchronisation avec détection de conflit, effacement après synchronisation. | Une mission ABMed jouée de bout en bout, dont un relevé hors réseau synchronisé avec un conflit tranché. |
| **3. Homologation** | Portail déposant, dépôt, paiement PNSP (échange à préciser avec l'ASIN), recevabilité, évaluation, questions et arrêt d'horloge, confiance réglementaire, commission, AMM générée, renouvellements, variations, suspension et retrait. **Consultation publique.** | Un dossier ABMed du dépôt à l'AMM publiée, une variation, un renouvellement. |
| **4. Vigilances** | Déclaration publique et professionnelle, enregistrement, évaluation et imputabilité, suivi, signaux, mesures, alertes, import et export E2B(R3). | Une déclaration, du formulaire public à la mesure ; un fichier E2B relu sans perte. |
| **5. Pilotage, API, migration** | Vues de pilotage par fonction et par direction, indicateurs calculés, preuves GBT, rapport mensuel. API `/api/v1` avec OpenAPI et jetons partenaires. Reprise du stock d'AMM et des établissements de l'ABMed, avec rapport de réconciliation. | Tableaux exacts sur un jeu de contrôle ; reprise réconciliée à au moins 98 %. |
| **6. Six autres fonctions** | LI, MC, LT, CT, LR, NRS : types de dossiers et circuits paramétrés sur le cœur, plus leurs écrans propres (prélèvements, analyses et certificats, libération de lots, registre des essais, textes). Cartographies NRS, LT et LR à faire avec l'ABMed. | Un dossier par fonction parcourt son circuit. |
| **7. ANMAPS** | Second projet de base, paramétrage importé depuis l'ABMed puis adapté, reprise de GESDAM (environ 2 500 AMM). | Instance ANMAPS isolée et en service. |

**Calendrier (révisé le 09/12/2026)** : l'ancien découpage (lots 1 et 2 au 29/01, 3 à 5 aux 26/02 et 26/03) venait du calendrier du DCE (exécution jusqu'au 31/03/2027) et du chronogramme de l'offre. Il est abandonné à la demande de l'utilisateur : les lots 1 à 6 (ABMed) s'enchaînent sans attendre ; seul le lot 7 (ANMAPS) est différé.

**Dépendances nouvelles.** Chacune est justifiée par écrit dans sa PR, comme le veut la règle du socle. Celles prévues :
- TOTP ;
- génération OpenAPI depuis zod ;
- aide IndexedDB pour le hors connexion ;
- lecture et écriture E2B (XML) ;
- import Excel pour la reprise.

## Vérification
- **Tests.** Vitest pour l'unitaire et l'intégration sur base réelle, avec une base de test par pays. Playwright pour les parcours de bout en bout, un par critère de sortie de lot.
- **Isolation.** Une requête reçue sur l'hôte A ne peut jamais lire B ; un test le vérifie à chaque lot.
- **Immuabilité.** Triggers comme en 0015, plus la vérification de la chaîne du journal.
- **Hors connexion.** Coupure réseau simulée sous Playwright, conflit, reprise d'un envoi interrompu.
- **Performance.** Moins de 2 s pour 95 % des écrans, à mesurer depuis Cotonou au S0.
- **Sécurité.** Analyse automatisée (ZAP) avant chaque mise en service ; audit des dépendances en CI ; agent `securite-donnees` adapté au produit.
- **Reprise.** Rapport de réconciliation. **Sauvegardes** : restauration testée chaque mois.
- **Preuve.** Les checks verts de la PR, plus la recette sur la préproduction.

## Ce qui dépend d'autres que moi
- **L'utilisateur :**
  - création du dépôt `abmed-siri` ;
  - téléversement des documents ;
  - nouveau projet Supabase pour l'ABMed et ses clés (variables sensibles) ;
  - DNS `abmed-siri.amconseil.me` ;
  - validation de la maquette.
- **L'ABMed et les tiers :**
  - accès PNSP (ASIN) et VigiFlow ;
  - extraction du stock d'AMM ;
  - grilles d'inspection ;
  - arbitrages ouverts (conclusions, seuil, signature électronique, répertoire des établissements) ;
  - licence MedDRA pour le codage des effets indésirables, gratuite pour les autorités de réglementation.
