# SIRI ABMed — contexte du projet

*Au 09/12/2026 : dépôt `GoldFinanceBj/abmed-siri` amorcé, lot 1 commencé
(voir `CLAUDE.md` §7). Plan détaillé : `docs/plan.md`. Aucun secret ici.*

---

## En une phrase

Le **Système d'Information de Régulation Intégré** de l'Agence Béninoise du
Médicament, marché REG-PHARMA phase 2 (Expertise France, DAJ_M003 ; offre
A M Conseil v3) : une plateforme unique pour les neuf fonctions GBT, où
travaille **toute personne qui intervient dans une procédure**, de l'agent au
déposant, du membre de commission au public. L'ANMAPS (Gabon) viendra ensuite,
comme second paramétrage du même code.

## Calendrier

| Date | Étape |
|---|---|
| 11/12/2026 | Remise des offres |
| 14/12/2026 | Audition |
| 21/12/2026 | Notification |
| S0 (après notification) | Maquette validée, architecture, plan de mise en œuvre (R1.OS1) |
| 29/01/2027 | Lots 1 (socle) et 2 (inspection) |
| 26/02 et 26/03/2027 | Lots 3 (homologation), 4 (vigilances), 5 (pilotage, API, reprise) |
| après mars 2027 | Lots 6 (six autres fonctions) et 7 (ANMAPS), hors enveloppe |

Exécution jusqu'au 31/03/2027, 180 H/J. Garantie d'un mois (avril 2027).

## Décisions de l'utilisateur (08/12/2026)

- **Produit distinct** du SIRI de la mission (`siri-reg-pharma`, inchangé).
  Dépôt privé `GoldFinanceBj/abmed-siri` (l'utilisateur le crée vide),
  instance `abmed-siri.amconseil.me`, projet Supabase géré à Paris au départ.
- **Pile** : Next.js 16 (socle du SIRI recopié) ; **Postgres en SQL direct**
  (pilote `postgres`) et stockage par l'**API S3 standard**, sans la
  bibliothèque Supabase, pour pouvoir migrer vers l'infrastructure béninoise
  par simple restauration (TEC-02) ; **Keycloak par pays** en OpenID Connect
  (TEC-05, obligatoire) ; **Gotenberg** pour les PDF ; ClamAV à côté.
- **Une base par pays** ; l'hôte de la requête désigne le pays
  (`lib/pays.ts`) ; aucun code ne joint deux pays.
- **Périmètre** : toutes les fonctions du cahier des charges, lots ultérieurs
  compris (les neuf fonctions GBT). Les vigilances, hors du livrable 3 mais
  dans le DAJ_M003 et l'offre, restent dans le périmètre.
- **Accès de tous les intervenants** : chaque couloir de chaque logigramme a
  un profil et ses écrans ; un couloir sans profil fait échouer la matrice.
  Onze profils : agent, signataire, membre d'instance, expert externe ou
  observateur, organisme partenaire, usager professionnel, déclarant,
  intervenant de terrain sans compte, public, tutelle, administration.
  Chacun ne voit que ce qui le concerne, contrôlé sur le serveur.
- **Maquette d'abord** : **prototype cliquable** à données fictives (demande
  de l'utilisateur, 08/12 : « cliquable + avec des dummy data », mécanique
  d'interaction de la refonte SPID, mais menu latéral de SIRI) — artifact
  « Maquette SIRI ABMed » https://claude.ai/artifact/MWNhCuqXintm3BFqdMHNFx,
  sur la charte du « SIRI Design System »
  (https://claude.ai/artifact/N9AkJoT1HC7NgvVmJqRZzr), bandeau « Maquette ·
  données fictives », sans logo de l'ABMed. 14 profils, 52 écrans, tiroirs,
  parcours en étapes, ⌘K, index « Toutes les fonctions » ; chaque écran cite
  ses exigences. Sources : dossier `proto/` de la session (React 18 + htm,
  sans compilation). Le canevas Design d'abord essayé
  (SAyjzphhAUq55q4d9zJ5kB) est abandonné. Rien n'est codé sur
  un écran non validé. Livrable du S0, après la notification.
- **Arbitrages ouverts** (conclusions d'inspection, seuils, délais
  contradictoires…) : paramétrables, jamais tranchés par défaut dans le code.

## Où en est-on

| Phase | Contenu | État |
|---|---|---|
| A | Matrice des exigences | **397 exigences, 38 acteurs** ; tout est reçu ; la feuille de route (livrable 2) serait un complément |
| B | Prototype cliquable, par profil | **v19 publiée le 09/12** (84 écrans) : 387 exigences montrées, 10 hors maquette, 0 restante ; en revue par l'utilisateur |
| C | Amorçage du dépôt | Attend la création du dépôt |
| D | Lots 1 à 7 | — |

**Exigences** (`docs/exigences/`, produites par `outils/exigences.py`) :
`matrice.csv`, `acteurs.csv`, `profils.csv`, résumé dans `docs/exigences.md`.
Sources : cahier des charges détaillé (TEC, REF, PAR, TRA, INS, HOM, SEC, DON,
ERG, EXP), DAJ_M003 (VIG), offre (OF), GBT et stratégie (GBT, STR), accès
(ACC), cartographies ABMed homologation (EX-RS, 12 procédures HO-PC, 138
étapes, 11 couloirs) et inspection (EX-RI, 10 procédures IP, 83 étapes,
8 couloirs), arbitrages (ARB). Statut d'une exigence : à maquetter →
maquettée → développée → recettée → en service.

**Entrées reçues** : offre technique v3, DAJ_M003, DCE partiel (CdC détaillé,
stratégie, questions-réponses), cartographies JSON `abmed:rs` et `abmed:ri`.
Aucune donnée de l'ABMed ne sera accessible avant le cadrage (réponse du DCE).

## Ce qu'il faut de l'utilisateur

- Créer le dépôt privé vide `GoldFinanceBj/abmed-siri`.
- Facultatif : la feuille de route (livrable 2 de la phase 1), qui porte les
  neuf chantiers. Le cahier des charges fonctionnel est le livrable 3, reçu
  dans le DCE (et incorporé au DAJ_M003, page 7) : c'est la source principale
  de la matrice. Le .pptx « Portfolio_Management-exercises » reçu est un
  exercice de finance, sans rapport.
- Plus tard : projet Supabase de l'ABMed et ses clés, DNS
  `abmed-siri.amconseil.me`, serveur pour Keycloak, Gotenberg et ClamAV.
- De l'ABMed et des tiers : accès PNSP (ASIN), VigiFlow, extraction du stock
  d'AMM, arbitrages, licence MedDRA, cartographie des vigilances et des six
  autres fonctions.

## Méthode de travail (économie de tokens, 08/12/2026)

Demande de l'utilisateur : ne pas consommer pour rien, choisir le mode selon
la tâche.

| Tâche | Mode |
|---|---|
| Décision de structure (nouveau lot, architecture, schéma) | Mode plan, une fois, puis on s'y tient |
| Documentation, données, petites modifications | Exécution directe, sans plan ni sous-agent |
| Extraction ou inventaire volumineux | Script qui produit un fichier ; on ne lit que son résumé |
| Travail indépendant en parallèle, audit | Sous-agent, modèle léger si la tâche est mécanique ; jamais pour refaire ce qui est fait |
| Revue de sécurité avant mise en service | Agent `securite-donnees` |
| Orchestration multi-agents | Seulement sur demande explicite |
| Preuve d'un changement | CI verte ; pas de build local redondant |
| Ce que d'autres doivent lire ou valider | Artifact ; le reste en fichier |

Lectures ciblées (recherche, plages de lignes) plutôt que fichiers entiers ;
pas de récapitulatif de ce qui vient d'être fait.

## Règles reprises du SIRI de la mission

Clé serveur jamais dans le navigateur ; aucun accès direct du navigateur à la
base ; aucun document en URL publique (URL signées brèves) ; chaque lecture de
pièce confidentielle journalisée ; interface et schéma en français ; pas de
suppression physique ; versions et décisions immuables, journal en ajout seul
(triggers comme la migration 0015 de la mission) ; une organisation ne voit
que ce qui la concerne, vérifié dans le contrôle des droits. Adaptations :
pages publiques (lecture d'un schéma publié seulement) et comptes externes.


## Maquette v3 (08/12/2026) : le rôle d'abord

Retours de l'utilisateur : trop de texte, l'agent n'a pas à voir l'activité des
autres, trois boutons de trop, « Dossiers » et « Complétude » incompréhensibles
pour l'homologation. Règle retenue : **chaque écran part de la question « quel
est mon rôle dans ce processus ? »**.
- Circuits recopiés de la cartographie (HO-PC-0002 à 0009, IP-PC-0001) : étape,
  couloir, délai, repère, geste, parcours.
- Profils = couloirs (`v`) ; ajout du chargé du suivi des évaluations et de la
  cheffe du service. « Mes tâches » : les dossiers dont l'étape courante revient
  à mon couloir, groupés par étape, un geste par ligne. « Mes dossiers » : où en
  est chacun, chez qui, ma prochaine intervention.
- Un bouton principal (le geste de l'étape), le reste dans « Plus ».
  Notifications sous la cloche, adressées au seul couloir suivant.
- Plus de paragraphes d'introduction, plus de « Fil de la journée », plus de
  « Recherche globale » (⌘K suffit) ; exigences derrière un bouton de l'atelier.


## Maquette v6 (08/12/2026) : téléphone et paramétrage sans code

Artifact https://claude.ai/artifact/MWNhCuqXintm3BFqdMHNFx, version 6.
- **Vue téléphone** : barre d'onglets (4 + « Menu »), bouton flottant pour
  enclencher une procédure, panneaux en feuille basse, tableaux en cartes,
  cadre de téléphone dans l'atelier (« Vue téléphone »). Onboarding abandonné
  à la demande de l'utilisateur.
- **Paramétrage confronté au CdC** (`proto/ecrans-param.js`) : tout passe par
  un **brouillon** (une ligne par réglage, avant → après), une **recette** sur
  un dossier fictif (échéances en jours ouvrés avec les fériés, alertes,
  documents, contrôles bloquants), puis une **version publiée** ; les dossiers
  en cours gardent leur version. Écrans : circuits (logigramme redessiné en
  direct, étapes et décisions éditables), délais et calendrier, nomenclatures
  (codes, désactivation), modèles et libellés (Bénin / Gabon), grilles par type
  d'établissement et règle de conclusion à seuils, journal (retour arrière,
  export, import dans le brouillon), interfaces (configuration complète).
- Restent hors maquette : rôles et directions éditables, notion de pays dans
  un même circuit, signature électronique des modèles.

## Maquette v7 (08/12/2026) : formulaires et séances des instances

Artifact https://claude.ai/artifact/MWNhCuqXintm3BFqdMHNFx, version 7.
- **Formulaires par type de dossier** (PAR-09, ajoutée à la matrice) :
  écran Paramétrage → Formulaires, un formulaire par circuit (13). Sections,
  champs (type, code, obligatoire, aide), listes liées aux nomenclatures,
  recherche dans les répertoires, étape de saisie, condition d'affichage ;
  aperçu en direct, étape par étape. Masquer un champ déjà rempli, jamais
  l'effacer. La recette bloque : liste sans valeur active, condition sur une
  valeur retirée, étape retirée du circuit, code en double, code de modèle
  inconnu. Le portail du demandeur lit le formulaire publié (champs de
  l'étape 0) ; les modèles proposent les codes du formulaire.
- **Séances des instances** : « Session de la CNHPS » (étape 2.8 de la
  cartographie) n'a pas de délai en jours ; le dossier attend la prochaine
  séance. Unités « à la séance », « N j avant », « N j après », instance
  CNHPS, Commission tarifaire ou CTVPS ; calendrier des séances (dates
  fictives) dans Délais → onglet « Séances des instances ». La recette
  inscrit le dossier d'essai à la séance suivante et bloque s'il n'y en a pas.
  Le « 5 j ouvrés supposés » d'avant était un bouche-trou.
- **Correctif** : l'état publié est photographié une fois pour toutes
  (`instantane`) ; abandonner le brouillon défait aussi le premier réglage.

## Maquette v8–v9 (08/12/2026) : documents produits, pilotage

Artifact https://claude.ai/artifact/MWNhCuqXintm3BFqdMHNFx (version 16 puis
17) et copie Vercel (branche `claude/maquette-abmed`, jamais fusionnée).
- **Partout, une fiche** : tout élément listé s'ouvre et dit quoi faire ;
  une seule action rapide par ligne ; motifs en filigrane conservés ;
  procédures rangées par fonction GBT, comme dans la cartographie.
- **Documents produits** (`proto/ecrans-documents.js`) : chaque modèle en
  vigueur, rempli avec le dossier, donne une page A4. Son état se déduit du
  circuit (projet → à parapher → paraphé → à signer → signé → notifié) ; le
  parapheur ouvre la page, la signature demande le second facteur, la page
  signée porte un code et un QR vérifiables sans compte (« Vérifier un
  document », profil public). Onglet Documents dans chaque dossier ;
  Paramétrage → Modèles : aperçu rempli, mise en page en direct, import Word.
- **Pilotage** (`proto/ecrans-pilotage.js`) : trois ans de dossiers fictifs
  (environ 3 100) tirés des circuits de la cartographie, plus les dossiers de
  la maquette, mesurés en jours ouvrés, horloge arrêtée déduite (les étapes
  du demandeur ne comptent ni dans le délai de l'ABMed ni dans les retards).
  Filtres : période (comparée à la même période un an plus tôt ; un mois se
  choisit dans le graphique), fonction › procédure › étape (le fil est le
  filtre, pas de doublon), voie, service (ABMed / hors ABMed), agent (agents
  et experts). On descend fonction → procédure → étape → dossier → trajet du
  dossier (chaque étape, son temps, sa cible). Barres empilées par famille
  d'acteurs (agents, instances et experts, signature, demandeur). Panneau par
  personne ou par service, « En retard maintenant ». Périmètre selon le
  profil : la cheffe du service ne voit que l'homologation, le directeur de
  l'inspection l'inspection ; la tutelle voit les mêmes chiffres sans aucun
  nom (ni agent, ni demandeur). Cibles de bout en bout en hypothèse de
  travail (`CIB`), à fixer avec l'ABMed. Preuves GBT SR03.04 calculées et
  reliées au pilotage filtré sur la voie de confiance.
- **Directions et rôles** (Paramétrage, `param-organisation`, dans
  `proto/ecrans-param.js`) : organigramme modifiable (directions, services,
  sigle, chef, suppléant, rattachement, membres ; une unité ne se retire que
  vide) ; les 25 rôles des procédures, c'est-à-dire les couloirs des
  logigrammes, rangés en agents de l'ABMed, instances, extérieurs, demandeurs,
  automatique : nom affiché, unité, titulaires, escalade déduite de
  l'organigramme (chef de service → directeur → directeur général, un poste
  vacant passe la main au niveau du dessus), procédures où le rôle agit ;
  ajout d'un rôle, aussitôt proposé dans « Qui agit » des circuits. Comme le
  reste du paramétrage : brouillon, recette (rôle sans titulaire bloquant,
  poste vacant signalé), publication ; une fois publié, le nouveau nom
  s'affiche dans tous les logigrammes, le titulaire dans « chez … », le nom
  du service dans le pilotage, et l'escalade nomme les personnes dans Délais.
  Les **absences** valent tout de suite, sans publication : le suppléant
  (celui de l'unité par défaut) reçoit les tâches et les escalades pendant
  l'absence ; visible aussi dans l'équipe de la cheffe. Organigramme fictif
  (DG, DHE, DIRP, DLVS, DN), à remplacer par celui de l'ABMed.

## Maquette v10 (09/12/2026) : toute la matrice

Artifact https://claude.ai/artifact/MWNhCuqXintm3BFqdMHNFx (version 19) et
copie Vercel. Les 264 exigences encore sans écran ont chacune reçu un écran
qui les montre vraiment, ou la mention « hors maquette » avec sa raison.
- **Mesure en direct** : chaque écran porte ses identifiants (`x`) ;
  `proto/exigences.js` reprend la matrice ; Index → « Exigences » montre la
  barre d'état (maquettée, à trancher, hors maquette, à maquetter), la
  recherche, et ouvre chaque écran avec le bon profil. 387 montrées, 10 hors
  maquette (TEC-02, 04, 09, 12, 14, SEC-01, 05, 06, DON-01, VIG-10 :
  hébergement, choix techniques, performance, reprise de GESDAM, Git et CI,
  TLS et sauvegardes, test d'intrusion, OWASP, conformité juridique,
  cartographie des vigilances).
- **Ajouts visibles** (`proto/ecrans-couverture.js`) : points à trancher
  avec l'ABMed dans chaque circuit, réglés en attendant (paramétrage) ;
  numéro de plateforme et passage n sur 3 ; recours au silence de 4 mois ;
  voie « confiance réglementaire » avec décision de référence ; durée d'une
  suspension ; motif obligatoire d'un avis défavorable ; procédure ATU/RTU ;
  relevés de température et rendez-vous de dépôt (échantillothèque) ;
  variations mineures vues par la CNHPS ; historique des prix et variations
  d'un produit ; autorisations temporaires (EUA, ATU) ; évaluations à payer
  (DAF) ; doublon d'établissement à fusionner ; note de risque et
  réinspection due ; aide et tutoriels ; instances Bénin / Gabon, versions et
  reprise des données ; « Support et usages » (adoption, saisie unique, SUS,
  demandes de support sous garantie, registre des traitements).
- **Matrice** : colonne `statut` remplie depuis la maquette (« maquettée ·
  écrans », « maquettée, à trancher » pour les ARB, « hors maquette ·
  raison »).

## Note d'architecture (09/12/2026)

Doc Claude « Note d'architecture du SIRI — ABMed »
https://claude.ai/artifact/FtxVovX8hFeS5GydDyyc9t (livrable R1.OS1, avec la
maquette). Application commune, espace de données par pays (PostgreSQL, S3,
Keycloak, ClamAV dans le pays ; Gotenberg dans l'application, sans
conservation) ; pile TypeScript / Next.js ; hébergement provisoire à Paris
puis restauration au Bénin ; correspondance TEC, SEC, DON, EXP, OF-01 à 03 ;
huit décisions attendues, dont trois bloquantes pour l'inspection.
Point à trancher par l'utilisateur : l'offre v3 (§ 4.3) cite encore Laravel,
avec pour raison « exigence de la feuille de route ».
