# SIRI ABMed — Système d'information de régulation intégré

Contexte permanent du produit. À lire au début de chaque session, avant toute
modification. Contexte du marché, décisions et calendrier : `context.md`.
Plan complet : `docs/plan.md`. Exigences : `docs/exigences.md` et
`docs/exigences/*.csv`.

---

## 1. Ce que c'est

La plateforme de régulation pharmaceutique de l'**Agence Béninoise du
Médicament (ABMed)** — marché REG-PHARMA phase 2 (Expertise France, DAJ_M003,
conduit par A M Conseil). Une plateforme unique pour les **neuf fonctions GBT**
(homologation, inspection, vigilances, puis LI, MC, LT, CT, LR, NRS), où
travaille **toute personne qui intervient dans une procédure** : agents,
signataires, membres d'instance, experts, partenaires, déposants, déclarants,
public, tutelle. L'ANMAPS (Gabon) viendra ensuite, comme **second paramétrage
du même code** (pays `ga`).

Produit **distinct** du SIRI de la mission (`siri-reg-pharma`) : rien de ses
modules (demandes, livrables, cartographie) n'est repris ici ; seul le socle
technique et la charte l'ont été.

La **maquette validée** (artifact « Maquette SIRI ABMed », charte « SIRI Design
System ») fait foi pour l'interface : ses feuilles de style sont reprises à
l'identique dans `app/styles/` (`jetons.css`, `systeme.css`, `ecrans.css`) ;
les réglages propres au produit vont dans `produit.css`. Un écran se construit
d'après son équivalent dans la maquette, avec les mêmes classes.

## 2. Contraintes non négociables

1. **Un code, des pays ; une base, un stockage, un Keycloak et un secret de
   session par pays.** Le nom d'hôte de la requête désigne le pays
   (`SIRI_HOTES`, `lib/pays.ts`). Un hôte inconnu : 404, aucune donnée atteinte.
   `base(pays)` (`lib/base.ts`) et `stockage(pays)` (`lib/stockage.ts`) sont les
   **seules** portes vers les données. Aucun code ne reçoit deux pays à la fois.
   Deux pays ne partagent jamais base, bucket, secret ni fournisseur
   d'identité (`verifierCloisonnement`, testé).
2. **Portabilité** : Postgres standard en SQL direct (pilote `postgres`),
   stockage par l'API S3 standard (`aws4fetch`). Pas de bibliothèque Supabase :
   le même code tourne sur Supabase (départ) ou sur l'infrastructure du pays
   (MinIO/SeaweedFS, Postgres), par simple restauration (TEC-02).
3. **Identité dans Keycloak, droits dans SIRI** (TEC-05). Keycloak du pays,
   deux royaumes (`agents`, `usagers`), OpenID Connect code + PKCE (`lib/oidc.ts`).
   SIRI vérifie le jeton d'identité (émetteur, audience, nonce, signature,
   adresse vérifiée, `acr` si exigé), puis ouvre **sa** session (cookie signé
   par le secret du pays, 8 h glissantes, 12 h au plus). Un agent doit avoir été
   ouvert dans SIRI (même adresse) ; un usager naît à sa première connexion.
4. **`lib/autorisation.ts` est le point de passage obligé.** Aucune page,
   aucune route ne lit la base sans y être passée. Le compte est relu à chaque
   requête. Hors de ses droits, rien n'existe : 404, jamais 403. Les droits
   d'étape (rôle, attribution, suppléance, demandeur) s'évaluent **sous le
   verrou du dossier** (rappel `autoriser` de `franchir`).
5. **Le navigateur ne parle qu'à SIRI.** Aucune clé, aucun client de base ou
   de stockage côté navigateur ; aucune variable `NEXT_PUBLIC_` (refusée au
   démarrage). Fichiers en bucket privé, lus par URL signée de 60 s après
   contrôle des droits. Exception à venir (dépôt de gros fichiers) : URL de
   dépôt signée à usage unique, décidée et documentée avant d'être codée.
6. **RLS activée sur toutes les tables, sans policy** ; `anon` et
   `authenticated` (Supabase) n'ont accès à rien.
7. **Journal en ajout seul et chaîné** (`evenement`, migration 0001) : numéro,
   heure et empreintes posés par la base ; ni modification ni effacement
   (sauf l'adresse IP à douze mois, hors empreinte) ; `verifier_journal()`
   décèle toute retouche. Écrire le journal **en dernier** dans une transaction
   (le verrou de la chaîne est tenu jusqu'à la validation), en isolation
   `read committed`. Chaque lecture de fichier confidentiel est journalisée.
8. **Immuabilité** : une version de circuit publiée, une étape franchie, une
   décision, une version de document ne se modifient plus — la base le refuse
   (triggers), même avec la clé du serveur. On corrige par une nouvelle version.
9. **Pas de suppression physique** des objets métier : `actif`, `fin`,
   `statut`. Un dossier doit rester reconstituable.
10. **Rien n'est tranché par défaut dans le code** quand un arbitrage est
    ouvert avec l'agence (conclusions d'inspection, seuils, signature
    électronique…) : ce qui reste ouvert devient **paramétrable**.
11. **Interface entièrement en français**, dates `JJ/MM/AAAA`, heures dans le
    fuseau du pays (`PAYS[pays].fuseau`), `timestamptz` en base ; dates saisies
    en `date`, lues comme chaînes `AAAA-MM-JJ` (type `dateSeule`). Délais
    réglementaires en **jours ouvrés** (calendrier des fériés du pays).
12. **Noms de tables et de colonnes en français.**
13. **Données réelles** : aucune donnée de l'agence avant le cadrage, et
    jamais dans le dépôt. Comptes et données d'essai : fictifs, adresses en
    `.invalid`.

## 3. Pile

- **Next.js 16** (App Router, `proxy.ts` sous Node), React 19, TypeScript 5.9
  strict. Lire `node_modules/next/dist/docs/` avant d'écrire du code Next.
- **Postgres 16** (pilote `postgres` 3.4), **S3** (`aws4fetch`), **Keycloak 26**,
  **Gotenberg 8** (documents PDF), **ClamAV** (antivirus des dépôts), le
  serveur **SMTP** du pays (courriels de notification, `nodemailer`).
- `zod`, `jose`, `server-only`. Toute autre dépendance : justification écrite
  dans la PR. pnpm refuse les paquets publiés il y a moins de 24 h.
- Outillage : ESLint 9, Vitest (unitaires + intégration sur base réelle).

## 4. Organisation du dépôt

```
proxy.ts                       hôte → pays, session glissante (confort, pas contrôle)
app/
  connexion/                   choix agent / usager → Keycloak du pays
  (agents)/aujourdhui/         « Mes tâches » : la corbeille, par étape
  (agents)/dossiers/           dossiers lisibles ; fiche d'un dossier (/dossiers/RS-2027-00001, encart de la
                               demande d'homologation : redevance, quittance) ; nouvelle (demande d'homologation
                               reçue hors plateforme) et [numero]/demande (sa saisie avant le dépôt) ; mesure
                               (suspension, retrait, levée d'une AMM, ouverte d'office depuis sa fiche)
  (agents)/referentiels/       produits et AMM, établissements, organisations : liste, fiche et saisie
                               (fiche organisation : représentants du titulaire au portail, ?vue=representant|fin)
                               en panneau (?id=, &vue=modifier|nouveau|autorisation)
  (agents)/parametrage/        listes des formulaires (?liste=, &code=, &vue=nouveau), jours fériés (?annee=),
                               circuits (liste ; fiche /parametrage/circuits/[code] : parcours, brouillon,
                               panneaux ?vue=etape|suite|reglages, ?etape=, ?suite=de/action)
                               modèles de documents (liste ; fiche /parametrage/modeles/[code] : éditeur,
                               aperçu rempli, versions, ?depuis=N, ?vue=reglages), export et import du paramétrage
                               (/parametrage/transfert : téléchargement, aperçu puis import d'un fichier),
                               réglages de l'inspection (/parametrage/inspection : version en vigueur ?v=vigueur,
                               brouillon, éditeur en onglets, historique des versions)
                               réglages de l'homologation (/parametrage/homologation : même écran, onglets
                               types de demande, voies et avis, délais et règles, sessions de dépôt)
                               types de démarches des autres fonctions (/parametrage/demarches : même écran)
  (agents)/administration/     organigramme (/administration/directions : arbre, panneau ?d=code, ?vue=nouveau
                               &parent=), rôles et droits (liste ; fiche /administration/roles/[code] : droits par
                               familles, titulaires, circuits, retrait, ?vue=reglages), comptes des agents
                               (liste ?q=&etat=, ?vue=nouveau ; fiche /administration/comptes/[id] :
                               affectations, suppléances, connexion, désactivation, panneaux
                               ?vue=identite|affectation|terminer&a=|suppleance), journal d'audit (chaîne vérifiée),
                               interfaces (/administration/interfaces : connecteurs, jetons, appels ?appels=refus),
                               reprise des données (/administration/reprise : analyse, reprise, à corriger, lots ;
                               /administration/reprise/modele?nature=, /[lot]/rapport, /[lot]/source),
                               support et usages (/administration/support : demandes, ?vue=engagements, adoption,
                               satisfaction, saisie unique, audience, registre ?t=code ; fiche /administration/support/SUP-0001)
  (agents)/inspection/         programme annuel (/inspection/programme ?annee=&mois=&jour= : version et jalons,
                               prévus par trimestre, calendrier du mois avec fériés, volet du jour ou « À programmer »),
                               missions (liste ?f=a_valider|toutes ; fiche /inspection/missions/2027-T1-04 : validation,
                               établissements, équipe, préparation ; /inspection/missions/programmer en trois étapes,
                               ?mission= pour corriger, ?etablissement= pour préremplir ; carte « Relevé de terrain »),
                               rapport par établissement (/inspection/missions/2027-T1-01/rapport?e=id : délais,
                               écarts, « À verser au rapport », conclusion, circuit, historique),
                               décisions et suites (/inspection/decisions ?vue=a_traiter|toutes, ancre #r-<rapport> :
                               certificat, suivi, décision du DG, classement ; signature, notification, transmissions,
                               contrôles)
  (agents)/pilotage/           tableaux de pilotage (/pilotage, filtres dans l'adresse : per, fn, pr, et, voie, svc,
                               ag ; vue=ag|svc ; d=trajet en panneau) et de la tutelle (/pilotage/tutelle, sans nom
                               d'agent ni objet) ; export/ (CSV de la vue, journalisé) ; rapport/ et
                               tutelle/rapport/ (PDF mensuel ou trimestriel, ?per=) ; gbt/ (preuves GBT, ?i= en
                               panneau, ?annee=) et gbt/export/ (dossier de preuves en PDF, ?annee=, ?i=)
  (agents)/support/            « Aide et support » d'un agent : ses demandes, nouvelle (?depuis= l'écran d'où il
                               signale), fiche /support/SUP-0001, avis (questionnaire SUS d'une campagne ouverte)
  (agents)/fonctions/[fn]/     écran d'une autre fonction (licences, marche, laboratoire, essais, liberation, systeme) :
                               dossiers en cours / terminés (?f=), chiffres ; ouvrir/ (choix du type, ?type= formulaire)
  (agents)/parapheur/          parapheur du signataire : lettres et décisions à signer, signées ces 30 jours, programmes visés
  terrain/                     relevé hors connexion sur tablette (/terrain, hors coquille, installable)
  (agents)/recherche/          recherche globale, page complète (?q=) : 20 résultats par groupe
  (usagers)/mon-espace/        portail : « Mes demandes » (à faire, en cours, terminées), fiche d'un dossier
                               (même composant, vue usager) ; demandes/nouvelle et demandes/[numero]
                               (préparation : formulaire, pièces, paiement et dépôt), produits, paiements,
                               mandats (homologation, sous une représentation) ; support (mêmes écrans
                               que /support, sans questionnaire) ; demarches (catalogue des démarches en
                               ligne des autres fonctions, ?type= formulaire)
  verifier/                    page publique « Vérifier un document » (code ou QR code), sans compte
  etablissements/              page publique des établissements agréés (?q=, ?departement=), vue publiée seule
  notifications/               toutes les notifications du compte (agents et usagers)
  actions/dossier.ts           gestes sur un dossier (franchir, attribuer, écrire, documents), server actions
  actions/notifications.ts     ouvrir une notification (lue, puis le dossier), tout marquer comme lu
  actions/referentiels.ts      saisie des référentiels (droit referentiels.modifier, relu à chaque geste)
  actions/parametrage.ts       listes et jours fériés (droit parametrage.referentiels, relu à chaque geste)
  actions/circuits.ts          brouillon d'un circuit, étapes, suites, publication (droit parametrage.circuits)
  actions/modeles.ts           modèles de documents : création, version, réglages, retrait, aperçu (parametrage.modeles)
  actions/rapport.ts           gestes du rapport d'inspection (droits relus à chaque geste dans le module)
  actions/suites.ts            suites du rapport : lettres, réponse, avis, relance, délai, clôture (PDF après la réponse)
  actions/decisions.ts         décisions et suites d'une inspection close : préparer, signer, notifier, retirer,
                               transmettre, contrôler (PDF après la réponse)
  actions/ordre-mission.ts     ordre de mission : générer, signer (parapheur), retirer (PDF après la réponse)
  api/inspection/photos/[id]   photo saine du relevé : droits, journal, URL signée de 60 s
  actions/inspection-parametrage.ts  réglages de l'inspection : brouillon, enregistrement, abandon, publication
                               (parametrage.inspection)
  actions/homologation-parametrage.ts  la même chose pour l'homologation (parametrage.homologation)
  actions/inspection.ts        programme annuel (ouvrir, enregistrer, soumettre, viser, signer, renvoyer, abandonner)
                               et missions (programmer ou corriger, valider, renvoyer, annuler, format, préparation)
  actions/roles.ts             rôles : création, réglages, droits, retrait (administration.roles)
  actions/directions.ts        organigramme : création, nom et rattachement, retrait (administration.roles)
  actions/comptes.ts           comptes des agents : ouverture, nom, affectations, suppléances, désactivation,
                               identité Keycloak (administration.comptes)
  api/auth/{connexion,retour,deconnexion,fermeture/[espace]}/   OpenID Connect (fermeture : appelée par Keycloak)
  api/envois/                  dépôt d'une pièce par morceaux (ouvrir, morceaux/[n], fin)
  api/pieces/versions/[id]     téléchargement : droits, antivirus, journal, URL signée 60 s
  api/documents/[id]           téléchargement d'un document produit : droits, journal, URL signée 60 s
  api/modeles/[code]/essai     PDF d'essai d'une version de modèle (dossier fictif, « SPÉCIMEN », rien d'enregistré)
  api/parametrage/{export,import}   fichier siri-parametrage/1 (GET) ; aperçu ou import d'un fichier (POST multipart)
  api/recherche                recherche globale de la palette (?q=), selon les droits ; 404 hors agents
  api/terrain/                 tablette : moi, missions (à précharger), missions/[mission] (paquet),
                               missions/[mission]/fichiers (photo ou signature), missions/[mission]/synchroniser
  api/v1/                      API ouverte aux partenaires (jeton) : repertoire, produits, autorisations,
                               organisations, etablissements (liste et /[id]), nomenclatures, alertes ;
                               index et openapi.json sans jeton
  api/usages                   balise de mesure d'audience (POST public : gabarit d'écran, espace, durée ; rien d'autre)
  api/taches                   cron (secret BJ_CRON_SECRET) : échéancier, antivirus, envois, documents, courriels
  styles/                      feuilles de la maquette (à l'identique) + produit.css
lib/
  pays.ts                      pays, configuration par pays, cloisonnement, hôtes
  base.ts, stockage.ts         les seules portes vers les données d'un pays
  oidc.ts, flux-connexion.ts   client OpenID Connect
  jeton.ts, session.ts         session SIRI (par pays)
  comptes.ts                   rattachement identité Keycloak ↔ compte SIRI
  keycloak-admin.ts            identités des agents dans Keycloak (création, réactivation, désactivation
                               et fermeture des sessions), par le client de service du pays ; ne lève jamais
  autorisation.ts              le point unique de contrôle des droits
  droits.ts                    les droits que l'on donne à un rôle
  journal.ts                   journal chaîné
  api.ts                       contexte des routes d'API (pays, compte, origine), erreurs JSON
  courriel.ts                  envoi SMTP du pays (TLS exigé hors relais local)
  etat-form.ts                 état d'un formulaire (refus métier → phrase à l'écran, saisie gardée)
  csv.ts                       CSV pour Excel en français (« ; », BOM, formules neutralisées), repris de la mission
  reponse-pdf.ts               réponse PDF (en ligne, nom de fichier sûr) et page de message courte des routes PDF
  xml.ts                       lecteur et écrivain XML maison, sûrs (DOCTYPE et entités externes refusés)
modules/
  circuits/                    moteur : définition (zod), jours ouvrés, moteur, corbeille
  dossiers/                    fiche 360° (lecture), liste, échanges avec le demandeur
  ged/                         pièces : règles (types, signatures), envoi par morceaux, assemblage,
                               versions, téléchargement ; antivirus (clamd) ; analyse en tâche de fond
  documents/                   documents produits : gabarit (champs, contrôle, code, QR, mise en page A4),
                               gotenberg (PDF/A), documents (modèles, demande, production, vérification),
                               gestes (droits : production à la demande, annulation, téléchargement)
  notifications/               cloche (résumé, liste, lecture) et courriel récapitulatif
  referentiels/                referentiels.ts (lecture, recherche), saisie.ts (contrôle zod, journal)
  recherche/                   recherche globale : dossiers lisibles, référentiels, comptes, par groupes
  parametrage/                 listes.ts : éléments des listes (retrait sans effacement), jours fériés ;
                               circuits.ts : brouillon, contrôle (rôles, modèles), publication, ordre du parcours
                               modeles.ts : versions de modèles, usages dans les circuits, retrait, aperçu ;
                               transfert.ts : export et import du paramétrage (aperçu rejoué puis annulé)
                               reglages.ts : réglages versionnés communs (brouillon, verrou, publication,
                               journal), utilisés par l'inspection et l'homologation
  administration/              roles.ts : profils, droits par familles, usages dans les circuits, garde du
                               dernier administrateur des rôles ; directions.ts : arbre, déplacement sans
                               boucle, retrait d'une direction vide ; comptes.ts : ouverture, affectations
                               datées, suppléances, désactivation, même garde du dernier administrateur
  echeancier/                  tâches de fond d'un pays (cron et pnpm echeancier)
  demarches/                   autres fonctions (LI, MC, LT, CT, LR, NRS) : regles.ts (pur : forme zod des types,
                               effet, parties, ce qui manque au dépôt, mode d'ouverture), parametrage.ts (contrôle
                               en base, versions), demarches.ts (types ouverts, ouverture agent et usager,
                               formulaire, dépôt, état, liste par fonction), decisions.ts et decision-regles.ts
                               (décision appliquée au référentiel), laboratoire.ts et laboratoire-regles.ts
                               (prélèvements, analyses, partenaire), essais.ts et essais-regles.ts (registre des
                               essais, EIG), registres.ts (lots libérés, textes ; vues publiques), exemple.ts et
                               circuit-exemple.ts
  homologation/                regles.ts (pur : forme zod des réglages, cohérence, durées et montants en clair,
                               session ouverte, pénalités, critères du prix, rubriques modifiées), exemple.ts
                               (valeurs fictives de la maquette), parametrage.ts (contrôle en base : circuits rs,
                               listes ; versions), depot-regles.ts (pur : produit déclaré, formulaire du type,
                               pièces attendues, ce qui manque au dépôt, doublons, référence de paiement),
                               depot.ts (représentations, ouverture, état, paiement et dépôt, quittance),
                               circuit-exemple.ts (circuits d'une AMM, HO-PC-0002, et d'une mesure, HO-PC-0011 ;
                               rôles génériques), echeances.ts (fin des suspensions, expiration des AMM,
                               alertes au titulaire avant l'échéance, appelé par l'échéancier),
                               saisie.ts (pur : noms des champs du formulaire de dépôt, lecture d'un envoi,
                               préremplissage), portail.ts (produits, paiements, utilisateurs d'un titulaire ;
                               invitation et fin d'une représentation par le responsable ; compteur du menu),
                               representants.ts (ouverture d'une représentation, commune au portail et à
                               l'agence ; représentants d'un titulaire, mandat enregistré et fin par l'agence)
  inspection/                  regles.ts (pur : forme zod du réglage, cohérence, conclusion calculée, gravité
                               proposée, délais, note de risque, rubriques modifiées), exemple.ts (valeurs
                               fictives de la maquette, point de départ d'une première version),
                               parametrage.ts (versions : brouillon, contrôle en base, publication),
                               programmation.ts (pur : référence, validation requise, équipe, préparation,
                               établissements à programmer, grille d'un mois), programme.ts (programme annuel
                               versionné), missions.ts (programmation, validation qui ouvre le dossier, renvoi,
                               correction, annulation, préparation ; lectures pour les écrans),
                               releve-regles.ts (pur, partagé avec la tablette : réponses, contrôle de l'envoi,
                               décision sur un conflit, statut d'un produit), releve.ts (paquet, fichiers,
                               synchronisation, lecture pour la fiche mission), rapport-regles.ts (pur : codes
                               C1/M1/m1, conclusion, échéances, contrôle d'un écart et de la soumission),
                               rapport.ts (ouverture préremplie, écarts, soumission, relecture, approbation, renvoi),
                               suites-regles.ts (pur : délais du plan, état de chaque écart, issue, inspection de
                               suivi, contrôles), suites.ts (lettres, réponses de l'établissement, avis, relance,
                               délai supplémentaire, clôture ; lectures pour les écrans),
                               decisions-regles.ts (pur : nature attendue, suites typées, non-cumul, pénal,
                               validité du certificat, échéances de contrôle), decisions.ts (préparation,
                               signature, notification, retrait, transmission, contrôle ; lectures),
                               mesures-regles.ts (pur : types, signataires du PV, échéances, maintien,
                               levée), mesures.ts (alertes et mesures reçues de la tablette, PV, évaluation,
                               maintien, notification, levée ; lectures et compteur),
                               ordre-mission.ts (génération après validation, signature du DG, point de
                               préparation, avis aux inspecteurs, retrait ; lectures),
                               parapheur.ts (pièces à signer d'un compte, compteur du menu)
  vigilance/                   regles.ts (pur : réglages, délais, imputabilité, classification des MAPI,
                               instances saisies), cas-regles.ts et cas.ts (déclaration, tri, doublons,
                               évaluation, versions, clôture), comites-regles.ts (pur : rapport
                               d'investigation, saisine, avis, ce qui empêche de clore), comites.ts
                               (investigation, saisine, inscription et avis en séance, escalade),
                               points.ts (cas inscrits à une séance : résumé sans identité, application
                               de l'avis à la clôture), parametrage.ts (versions des réglages),
                               signaux-regles.ts et signaux.ts (signaux et mesures), psur-regles.ts,
                               psur.ts et psur-objet.ts (rapports périodiques), alertes-regles.ts et
                               alertes.ts (alertes qualité : diffusion, accusés, relances, public),
                               e2b-xml.ts (pur : lots ICSR et accusés E2B(R3), écriture et lecture),
                               e2b-regles.ts (pur : cas → rapport, rapport → cas, contrôles, accusé
                               d'un lot reçu), e2b.ts (envoi, import d'un lot ou d'un accusé, lectures)
  pilotage/                    regles.ts (pur : trajets, périodes, mesures en jours ouvrés, séries, groupes,
                               retards), vue.ts (pur : filtres assainis, niveaux fonction › procédure › étape,
                               lignes, panneau d'un trajet, lignes de l'export), sources.ts (trajets des dossiers,
                               cas de vigilance et signalements ; catalogue des procédures publiées),
                               pilotage.ts (données d'un écran, export CSV journalisé),
                               gbt-regles.ts (pur : six indicateurs GBT, preuves, ce qui manque), gbt.ts (constat
                               lu en base, pièces versées), gbt-objet.ts (un indicateur comme objet de la GED),
                               indicateurs.ts (pur : indicateurs de l'offre § 6), rapport-html.ts (pur : mise en
                               page A4 des rapports et du dossier de preuves), rapport.ts (relevé en base,
                               production des PDF journalisée)
  support/                     regles.ts (pur : heures ouvrées, échéances, suivi, score SUS, gabarit d'écran,
                               part dans SIRI, doublons), support.ts (demandes et messages, engagements, campagnes,
                               audience, adoption, saisie unique, registre des traitements)
  interfaces/                  regles.ts (pur : portées, jetons, refus, adresses), interfaces.ts (connecteurs,
                               jetons, test, suivi des appels), api-v1.ts (points, schémas zod, OpenAPI),
                               passerelle.ts (jeton → portée → limite → lecture → appel inscrit)
  reprise/                     regles.ts (pur : décodage UTF-8 / Windows-1252, CSV, en-têtes, lecture d'une ligne,
                               doublons, sort face à SIRI, décompte, rapport, modèle), reprise.ts (analyse, reprise
                               en une transaction, état, rapport et source d'un lot)
  <fonction>/                  un module par fonction GBT (rs, ri, vl, li, mc, lt, ct, lr, nrs)
composants/                    coquille, palette (recherche Ctrl K / ⌘ K, « / »), cloche, barre du bas, tiroir (panneau ?id=), formulaire décrit
                               par ses champs (saisie refusée rendue telle quelle), référentiels/,
                               parametrage/editeur-modele.tsx (texte, champs à insérer, aperçu A4 isolé),
                               parametrage/import-parametrage.tsx (fichier, sections à cocher, aperçu, confirmation),
                               parametrage/editeur-inspection.tsx (grilles, conclusion, arbre, délais, décisions et
                               suites, préparation),
                               inspection/ (programmer.tsx : les trois étapes ; gestes.tsx : motif, format ;
                               commun.tsx : période, avancement d'une mission ; releve.tsx : relevé synchronisé ;
                               rapport.tsx : écart avec l'arbre de gravité, discussion, conclusion ;
                               suites.tsx : geste à saisie, réponse de l'établissement écart par écart ;
                               decisions.tsx : proposition au DG, suites cochées avec non-cumul),
                               terrain/ (tablette : coffre.ts IndexedDB chiffré, etat.ts état local pur,
                               terrain.tsx écrans et synchronisation, mission.tsx relevé, signature.tsx,
                               urgences.tsx risque immédiat et mesure conservatoire avec son PV)
                               pilotage/ (tableau.tsx : tableau et panneau d'un trajet ; ecran.tsx ; pastille.tsx :
                               filtre en liste déroulante ; repli.tsx : liste repliée ; gbt.tsx : preuves GBT)
                               support/ (pages.tsx : écrans partagés agents / usagers ; demandes.tsx : liste, fiche,
                               engagements ; nouvelle-demande.tsx ; questionnaire.tsx : SUS ; lien-aide.tsx : bouton
                               de l'en-tête) ; mesure-audience.tsx (balise, sans cookie)
public/sw.js, app/manifest.ts  service worker (portée /terrain) et manifeste de l'application installable
migrations/                    NNNN_nom.sql, jamais modifiées une fois appliquées
scripts/                       migrer.ts, amorcer.ts, echeancier.ts, verifier-journal.ts, publier-modele.ts ;
                               chargeur.mjs (alias « @/ », server-only et entrées « next/… » pour les scripts)
infra/                         services de développement (Keycloak, S3, Postgres)
infra/keycloak/lien-magique/   extension Keycloak : connexion par lien magique (Java, Apache 2.0)
infra/keycloak/Dockerfile      image Keycloak d'un pays, avec l'extension (voir LISEZ-MOI.md)
infra/keycloak/production/     domaines Keycloak en ligne (pnpm keycloak:production), sans compte ni adresse de dev
infra/serveur/                 serveur d'un pays en ligne : Keycloak, Gotenberg, ClamAV (tunnel TLS), Caddy, échéancier
infra/modeles/                 modèles de documents fictifs (développement, recette), jamais en production
tests/                         unitaires et intégration (bases d'essai recréées)
docs/                          plan, exigences, profils, acteurs ; mise-en-ligne.md (guide pas à pas)
```

## 5. Commandes

```bash
pnpm run keycloak:extension              # extension Keycloak (Java 21, Maven), avant le premier compose up
docker compose up -d                     # Postgres, Keycloak, S3, Gotenberg, Mailpit (développement)
docker compose --profile antivirus up -d antivirus   # ClamAV (premier démarrage : quelques minutes)
cp .env.exemple .env.local               # puis poser BJ_SESSION_SECRET
pnpm migrer -- --pays bj                 # migrations (--essai pour lister sans appliquer)
pnpm amorcer -- --pays bj --courriel admin.essai@siri.invalid --nom Essai --prenom Ada
pnpm dev                                 # http://localhost:3000
pnpm echeancier -- --pays bj             # relances, analyses en attente, envois abandonnés, documents à produire
pnpm modele:publier -- --pays bj --code decision_amm --fonction rs --libelle "…" --fichier infra/modeles/decision_amm.html
pnpm homologation:exemple -- --pays bj --par admin.essai@siri.invalid [--reglages]   # rôles et circuit d'AMM d'exemple
pnpm demarches:exemple -- --pays bj --par admin.essai@siri.invalid [--reglages] [--mettre-a-jour]  # rôles, circuits et types des autres fonctions
pnpm journal:verifier -- --pays bj       # chaîne du journal intacte ?
pnpm keycloak:production                 # domaines Keycloak en ligne, tirés de ceux du développement
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

Comptes Keycloak de développement (fictifs) : `infra/keycloak/*.json`. Pas de
mot de passe : connexion par lien, lu dans Mailpit (http://127.0.0.1:8025).

Composants : `composants/coquille.tsx` (coque), `composants/dossier/` (fiche
dossier : rendue sur le serveur ; `gestes.tsx`, seul composant client, ne fait
qu'appeler les server actions).

## 6. Conventions

- Une migration par changement de schéma, numérotée ; `migrer` refuse une
  migration modifiée après application. Corriger = nouvelle migration.
- Identifiants `uuid` générés par la base. Codes métier en minuscules.
- Messages à l'utilisateur : une phrase, en français, qui dit quoi faire
  (`ErreurMetier`) ; `Introuvable` → 404.
- Un circuit se paramètre sans code (`modules/circuits/definition.ts`,
  contrôlé : étapes atteignables, issue vers une fin, rôles, délais). Un
  dossier reste attaché à la version sous laquelle il a été ouvert.
- Qui voit un dossier : son demandeur ; un agent qui tient un rôle du circuit,
  y est intervenu (ou supplée qui y est intervenu) ; `dossiers.lire_tous`.
  `peutLireDossier` et la liste SQL (`modules/dossiers/liste.ts`) disent la
  même chose : un test le vérifie. Le demandeur ne voit ni le nom des agents,
  ni leurs motifs internes, ni le journal du dossier.
- Un message ne se modifie ni ne s'efface ; la notification et le journal ne
  reprennent jamais son texte.
- Pièces : le navigateur envoie le fichier **à SIRI** par morceaux de 4 Mio
  (empreinte SHA-256 de chacun, début du fichier contrôlé contre son
  extension), jamais directement au stockage ; un envoi coupé se reprend
  (48 h). SIRI relit et assemble les morceaux, calcule l'empreinte du fichier
  entier et crée une version `en_attente` ; seul `saine` (ou `non_analysee`,
  développement seulement, `SIRI_SANS_ANTIVIRUS=1`) se télécharge. Une
  version ne change plus (triggers) ; seul le côté qui a déposé une pièce en
  ajoute une version ; une pièce `interne` n'existe pas pour le demandeur.
  Chaque téléchargement est journalisé. Le nom du fichier finit la clé de
  stockage (minuscules, sans accents) : certains stockages S3 ignorent le
  nom demandé dans l'URL signée.
- `analyse` est un mot réservé de Postgres : colonne `etat_analyse`.
- Scripts : `node --import ./scripts/chargeur.mjs` (Node lit le TypeScript
  tel quel). Un module atteint par un script n'importe pas
  `lib/autorisation.ts` (React, Next) et n'utilise pas de syntaxe TypeScript
  non effaçable (propriétés de paramètre, enum).
- La preuve d'un changement : des checks verts (CI) et la recette sur la
  préproduction.

## 7. Décisions

- **08/12/2026** (utilisateur) : produit distinct, Next.js 16 + Postgres/S3
  standard, Keycloak par pays, Gotenberg, une base par pays ; périmètre :
  toutes les fonctions, lots ultérieurs compris. Voir `context.md`.
- **09/12/2026** (utilisateur : « construire la plateforme ») : amorçage du
  dépôt et lot 1 commencés sans attendre la fin du plan de mise en œuvre.
  Faits : configuration par pays et cloisonnement, migrations 0001–0004
  (socle, référentiels, circuits, notifications), journal chaîné, moteur de
  circuits (jours ouvrés, arrêt d'horloge, relances, dépassements, escalades,
  suppléances), connexion Keycloak (agents et usagers), « Mes tâches »,
  journal d'audit, espace usager. Dépendances ajoutées : `postgres` 3.4.10
  (la 4.x venait de sortir), `aws4fetch` 1.0.20 (signature S3 sans SDK).
- **09/12/2026** (utilisateur : « crée main et continue le lot 1 ») : `main`
  créée. Fiche dossier 360° (0005, échanges), puis pièces (0006) : envoi par
  morceaux via SIRI plutôt que par URL de dépôt signée (règle 5 respectée
  telle quelle ; les liens directs vers le stockage national de l'OF-03
  restent une option une fois hébergé dans le pays). ClamAV par le
  protocole clamd (sans dépendance), après la réponse (`after`) et repris
  par la cron. Assemblage d'un gros fichier par le serveur : `maxDuration`
  300 s sur Vercel (1 Gio au plus).
- **09/12/2026** (utilisateur : « ne te calque pas sur ce calendrier. On fait
  tout ce qui est relatif à l'ABMed immédiatement ») : plus de calendrier par
  lots. Tout ce qui concerne l'ABMed (lots 1 à 6, les neuf fonctions) se
  construit d'affilée, sans attendre d'échéance ni de validation de la
  maquette écran par écran. Seule l'ANMAPS (lot 7) attend. Restent bloqués
  par des tiers, et seulement eux : accès PNSP et VigiFlow, stock d'AMM,
  licence MedDRA ; le code est fait, branché sur des données d'essai.
- **09/12/2026** : déconnexion complète. La déconnexion ferme aussi la
  session Keycloak (`id_token_hint`, cookie `siri_idt` limité à `/api/auth`),
  et Keycloak peut fermer une session SIRI (back-channel logout,
  `/api/auth/fermeture/{agents|usagers}`). Une session fermée est inscrite
  dans `fermeture_session` (0007) et refusée à la requête suivante, même si
  le jeton est encore valable. En développement, Keycloak joint SIRI par
  `host.docker.internal` ; les comptes d'essai ont des identifiants fixes.
- **09/12/2026** (utilisateur : « la connexion n'est pas par mot de passe,
  c'est par magic link ») : plus de mot de passe. Lien à usage unique (10 min)
  envoyé par courriel, confirmé par un bouton (un antivirus de messagerie qui
  ouvre le lien ne connecte personne) ; la page d'origine poursuit seule, le
  lien peut donc s'ouvrir sur le téléphone. Extension Keycloak écrite pour
  SIRI (`infra/keycloak/lien-magique`, Apache 2.0) : celle de Phase Two est
  sous ELv2, non libre. Usagers : compte créé à la confirmation. Double
  facteur après le lien pour qui l'a configuré. Mailpit en développement.
- **09/12/2026** : documents produits par SIRI (lot 1). Un modèle HTML
  (versions immuables, `{{champs}}` contrôlés, rien d'exécutable ni
  d'extérieur) est rempli avec les valeurs du dossier figées à la demande,
  puis converti en PDF/A-2b par Gotenberg après la réponse (`after()`) ;
  la cron reprend ce qui a échoué, cinq essais au plus. Une transition du
  circuit cite les modèles qu'elle produit (`documents`, refusés s'ils
  n'existent pas) ; un agent qui en a le droit en produit aussi à la demande.
  Chaque document : numéro `DOC-AAAA-NNNNN`, code de vérification de 12
  caractères (sans 0 O 1 I L) et QR code vers `/verifier/<code>`, page
  publique qui ne dit que numéro, titre, date, état et empreinte, et compare
  localement un PDF reçu (rien n'est envoyé). Un document ne se modifie ni ne
  s'efface (triggers de 0008) : il s'annule, motif obligatoire, journalisé.
  Le demandeur ne voit que les documents « adressés au demandeur », une fois
  prêts. Dépendance `uqr` (QR code, MIT, sans dépendance, rendu SVG côté
  serveur) : seule bibliothèque libre et légère qui produit la matrice sans
  canvas ni navigateur. `ESSAI_GOTENBERG` active le test avec le vrai service.
- **09/12/2026** (utilisateur : « j'espère que le design du log in ce n'est
  pas ce que je vois ») : thème Keycloak `siri` (dans l'extension,
  `theme/siri/login`), aux couleurs de la page de connexion de SIRI : carte,
  sceau, surtitre « Espace agents / usagers », titres en IBM Plex Serif
  (celles de `public/polices`, copiées par Maven). Hérite des gabarits de keycloak.v2 :
  seules la mise en page et la feuille de style changent, PatternFly gardé
  pour la structure des pages rares (profil, double facteur). Thème clair
  seul, comme l'application. La page « Confirmer ma connexion » et le
  courriel du lien suivent la même charte ; la page de confirmation charge la
  feuille du thème et garde une CSP stricte (`style-src 'self'`). Profil de
  première connexion : pas d'erreur rouge avant le premier envoi. Libellés
  reformulés dans `messages/messages_fr.properties`. Domaines : `loginTheme`
  à `siri` (fichiers `bj-*.json` ; un domaine déjà importé se règle dans
  Keycloak ou par `kcadm.sh update realms/<domaine> -s loginTheme=siri`).
- **09/12/2026** : notifications (lot 1). Cloche dans la barre du haut (non
  lues, les huit plus récentes) et page `/notifications` (agents et usagers) ;
  ouvrir une notification la marque lue et mène au dossier, qui refait ses
  contrôles de droits. Une notification ne contient qu'un titre et un numéro
  de dossier, jamais le contenu d'un message, d'une pièce ni l'issue d'une
  décision (« Décision rendue », pas « Rejeté »). Nouveaux avis : au
  demandeur quand le circuit attend une action de lui et à la clôture ; au
  demandeur quand un document qui lui est adressé est prêt ; à l'agent dont
  le document n'a pas pu être produit. Courriel : la cron envoie à chaque
  compte actif un récapitulatif de ses notifications non lues et pas encore
  envoyées (sept derniers jours), par le serveur SMTP du pays
  (`BJ_SMTP_URL`, `BJ_COURRIEL_EXPEDITEUR` ; sans eux, rien ne part). Une
  transaction par compte : marqué envoyé seulement si le serveur a accepté,
  journalisé (`notification_courriel`), arrêt après trois refus de suite.
  Dépendance `nodemailer` 10.6.4 (MIT-0, aucune dépendance) : client SMTP
  complet (STARTTLS, authentification, délais) ; le réécrire serait plus
  risqué que de l'ajouter. Mailpit reçoit les courriels en développement.
- **09/12/2026** : navigation sur téléphone (≤ 760 px), d'après la « Vue
  téléphone » de la maquette : barre d'onglets en bas (quatre écrans, puis
  « Menu » : tout le menu, l'identité, « Se déconnecter »), en-tête réduit
  (sceau, titre, cloche), tableaux en cartes (libellés `data-l`). Les règles
  `.mob` de la maquette sont reprises dans `produit.css` sous une requête de
  largeur : rien ne dépend de JavaScript pour la mise en page.
- **09/12/2026** : référentiels (lot 1) — produits et AMM, établissements,
  organisations. Lecture : droit `referentiels.lire` (sinon 404) ; saisie :
  `referentiels.modifier`, relu dans chaque action. Recherche (nom, DCI,
  numéro, ATC, titulaire… ; motifs LIKE neutralisés) et filtres en adresse ;
  la fiche, la saisie et l'inscription d'une autorisation s'ouvrent dans un
  panneau lié à l'adresse (`?id=`, `&vue=`), qui se partage et se ferme par
  Échap. Rien ne s'efface : une organisation se désactive (refusé tant
  qu'un de ses dossiers est en cours), un établissement se ferme, une
  autorisation change de statut avec un motif obligatoire. Chaque création
  et correction est journalisée avec les valeurs d'avant (`changements`) ;
  la composition d'un produit est réécrite en entier, l'ancienne reste au
  journal. Une autorisation valide dont la date de fin est passée se lit
  « Expirée » sans écriture en base. Un numéro est unique par type
  d'autorisation. La fiche ne montre que les dossiers que l'agent peut
  ouvrir (même règle SQL que la liste des dossiers). Migration 0009 : listes
  de départ génériques (formes, voies, unités, catégories d'établissement),
  modifiables ensuite sans code. Correction au passage : un agent sans aucun
  rôle faisait échouer la liste des dossiers (liste de rôles vide).
- **09/12/2026** : paramétrage des listes et du calendrier (lot 1), droit
  `parametrage.referentiels` (sinon 404), groupe « Paramétrage » du menu.
  Listes des formulaires (formes, voies, unités, catégories
  d'établissement) : un élément s'ajoute (code tiré du libellé s'il est
  vide, puis figé : les fiches s'y rattachent), se corrige (libellé, rang)
  ou se retire — jamais effacé. Retiré, il n'est plus proposé ni accepté
  pour une nouvelle valeur, mais une fiche qui l'emploie le garde et se
  corrige sans le perdre (contrôle côté serveur, `controlerCodes`) ; les
  écrans montrent « (retiré de la liste) ». Deux libellés identiques dans
  une liste sont refusés. Jours fériés par année : ajout, retrait (permis :
  c'est du paramétrage, et journalisé), reprise des jours à date fixe de
  l'année précédente (cases à cocher ; ni 29 février ni doublon). Les
  échéances déjà fixées ne changent pas. Journal : action `parametrage`,
  entités `nomenclature` (`liste:code`) et `calendrier_ferie`. Une date
  inexistante (30/02) est refusée par une phrase, plus par la base
  (`estDateIso`, aussi pour les référentiels).
- **09/12/2026** : paramétrage des circuits (lot 1), droit
  `parametrage.circuits` (sinon 404). Une version publiée ne se modifie
  pas : on ouvre un **brouillon** (copie de la version en vigueur, numéro
  suivant), on y ajoute ou corrige étapes (code figé une fois créé), suites
  (action, motif, documents), réglages (libellé, étape initiale, délai
  global), puis on **publie**. Un brouillon par circuit au plus (migration
  0010, index unique) ; il s'abandonne (effacé : rien ne s'y rattache). La
  publication relit le numéro du brouillon, refuse s'il reste une erreur
  (définition incomplète, rôle inconnu ou inactif, modèle de document
  absent ; un rôle sans titulaire n'est qu'un avertissement), retire
  l'ancienne version et publie la nouvelle d'un trait. Les dossiers en
  cours restent sur leur version ; les nouveaux prennent la publiée.
  Journal : action `parametrage`, entité `circuit` — création, ouverture et
  abandon du brouillon, publication avec la liste des changements
  (`changements` : étapes et suites ajoutées, retirées, modifiées) ; les
  retouches du brouillon ne sont pas journalisées une à une. Le parcours
  s'affiche dans l'ordre logique (depuis l'étape initiale, issues en
  dernier).
- **09/12/2026** : paramétrage des modèles de documents (lot 1), droit
  `parametrage.modeles` (sinon 404). Le texte d'un modèle est du HTML simple
  avec des champs `{{famille.champ}}`, saisi dans un éditeur : boutons de
  mise en forme (titre, paragraphe, tableau, signature, saut de page),
  champs à insérer par familles, et **aperçu A4 rempli avec un dossier
  fictif** (`valeursSpecimen`), recalculé par le serveur à chaque pause de
  la frappe et affiché dans un cadre `sandbox` sans script. Chaque
  enregistrement est une **nouvelle version** (trigger de 0008) ; la
  version lue est revérifiée (le travail d'un collègue n'est pas écrasé),
  un texte inchangé ou contenant une erreur est refusé. « Repartir de cette
  version » reprend une version ancienne dans l'éditeur. PDF d'essai par
  Gotenberg, barré « SPÉCIMEN », ni numéroté ni enregistré. Réglages : nom
  (titre des documents), fonction, destinataire (demandeur ou interne).
  Un modèle se retire (plus proposé ni produit) mais pas s'il est produit
  par un circuit en vigueur : la fiche dit lequel. Journal : action
  `parametrage`, entité `modele_document`, opérations creation, version
  (champs ajoutés et retirés), reglages (`changements`), retrait, reprise.
  Au passage : `controlerGabarit` refuse aussi `<img/onerror=…>` (attribut
  collé à une barre oblique ou à un guillemet) ; les documents produits
  prennent le **libellé** des listes (« Comprimé », « µg ») et non leur
  code ; la classe `.cal-s` de produit.css, homonyme d'une classe de la
  maquette (pastilles du calendrier), est devenue `.par-s` — elle mettait
  les titres des cartes de Circuits et Jours fériés à côté de leur liste.
  Pas encore : import d'un modèle Word, signataire et paraphe, mise en page
  commune paramétrable (en-tête, pied), libellés de l'interface.
- **09/12/2026** : rôles et droits (lot 1), droit `administration.roles`
  (sinon 404), entrée « Rôles et droits » du groupe Administration. Liste
  des rôles (agents, puis usagers du portail) avec profil, nombre de droits,
  titulaires du jour et étapes de circuits en vigueur ; fiche : droits à
  cocher par familles (dossiers, documents, référentiels, pilotage,
  paramétrage, administration, journal), titulaires, circuits où le rôle
  agit ou reçoit l'escalade (brouillons signalés), retrait et reprise.
  Un rôle naît **sans droit** ; son code, tiré du nom, ne change plus.
  L'**espace suit le profil** : déclarant, usager professionnel et public
  font un rôle du portail, qui ne reçoit aucun droit d'agent ; les réglages
  ne font pas passer un rôle d'un espace à l'autre. Un rôle ne s'efface
  pas : retiré, ses titulaires perdent ses droits (affectations gardées) ;
  **refusé s'il intervient dans un circuit en vigueur** (la phrase dit
  lequel et à quelle étape). **Garde du dernier administrateur** : retirer
  `administration.roles` à un rôle, ou retirer ce rôle, est refusé s'il ne
  reste pas un autre rôle actif portant ce droit, tenu aujourd'hui par un
  compte agent actif par sa propre affectation (une suppléance ne compte
  pas). Les droits changés valent dès la page suivante (`chargerCompte`
  relit les rôles à chaque requête). Journal : action `parametrage`,
  entité `role`, opérations creation, reglages (`changements`), droits
  (`ajoutes`, `retires`), retrait, reprise.
- **09/12/2026** : organigramme (lot 1), même droit `administration.roles`
  (« Rôles, directions et droits »), entrée « Organigramme » du groupe
  Administration, avant « Rôles et droits ». Arbre des directions et
  services (classes `.org-a/.oa/.ou` de la maquette), sigle tiré du code
  (ou des initiales du nom si le code est long), agents affectés du jour et
  nombre de services ; panneau d'une direction (`?d=code`) : agents, services,
  nom et rattachement, retrait. Code tiré des initiales du nom (« Direction
  de la pharmacie et du médicament » → `dpm`), figé ensuite. Un même nom est
  permis à deux endroits (un « Secrétariat » par direction), pas sous le même
  parent. **Pas de boucle** : une direction ne se rattache ni à elle-même ni
  à l'un de ses services (contrôle en base, table verrouillée pendant le
  déplacement) ; un service se déplace avec les siens. **Retrait d'une
  direction vide** seulement : ni service en activité, ni agent affecté
  aujourd'hui ou plus tard ; la reprise suppose un parent en activité, et
  l'on ne crée rien sous une direction retirée. Journal : action
  `parametrage`, entité `direction`, opérations creation, reglages
  (`changements` du nom et du parent, par code), retrait, reprise.
- **09/12/2026** : comptes des agents (lot 1), droit `administration.comptes`
  (sinon 404), entrée « Comptes des agents » en tête du groupe
  Administration. L'administration **ouvre** le compte (adresse, nom,
  première affectation) ; SIRI crée en même temps l'**identité Keycloak**
  (sans mot de passe, adresse vérifiée, nom d'utilisateur = adresse) par
  un **client de service** du domaine des agents (`siri-comptes`, rôles
  `manage-users` et `view-users` de `realm-management`,
  `{PAYS}_KEYCLOAK_ADMIN_CLIENT` / `_SECRET`, facultatifs) : l'agent
  demande aussitôt un lien magique ; sa première connexion relie l'identité
  au compte (`lib/comptes.ts`). Sans client de service, ou si Keycloak ne
  répond pas, le compte est ouvert quand même et l'écran dit quoi faire
  dans Keycloak ; « Mettre à jour l'identité » recrée ou réactive ensuite.
  L'issue Keycloak (`creee`, `existante`, `reactivee`, `desactivee`,
  `non_configure`, `echec`) est journalisée. L'adresse ne change plus (elle
  relie les deux identités) ; le nom se corrige. **Affectations** : un rôle
  d'agent en service, une direction en activité (ou toute l'agence), un
  début (pas avant aujourd'hui), une fin facultative ; pas deux fois le même
  rôle dans la même direction sur des dates qui se chevauchent. Une
  affectation **se termine** (dernier jour : hier au plus tôt, jamais avant
  son début, jamais pour la prolonger) ; seule une affectation qui n'a pas
  commencé s'annule (effacée, journalisée). **Suppléances** : un agent actif
  autre que le titulaire, du premier au dernier jour d'absence (pas avant
  aujourd'hui), motif facultatif, sans chevauchement pour le même couple ;
  le suppléant exerce les rôles du titulaire en plus des siens
  (`chargerCompte`). Arrêter une suppléance en cours la termine hier soir ;
  une suppléance qui n'a pas commencé s'annule. **Désactiver** : refusé sur
  son propre compte ; SIRI refuse le compte dès la page suivante, l'identité
  Keycloak est désactivée et ses sessions fermées ; rien n'est effacé ; la
  réactivation rend les rôles des affectations encore en cours. **Garde du
  dernier administrateur** : terminer une affectation ou désactiver un
  compte est refusé s'il ne reste pas un autre compte agent actif tenant,
  par une affectation **sans date de fin**, un rôle actif portant
  `administration.roles`. Journal : `creation` / `maj` / `desactivation`
  (entité `compte` ; `changements`, `reactivation`, `identite_keycloak`),
  `affectation` (ajout, fin, annulation), `suppleance` (ajout,
  fin_anticipee, annulation). Les titulaires d'un rôle et les agents d'une
  direction mènent à leur fiche de compte. En développement, le client
  `siri-comptes` est dans `infra/keycloak/bj-agents.json`.
- **09/12/2026** : recherche globale (lot 1). Une barre dans l'en-tête de
  chaque écran des agents ouvre une **palette** (aussi Ctrl K / ⌘ K, et
  « / » hors d'un champ) : écrans du menu filtrés sur place, puis dossiers,
  produits et AMM, établissements, organisations et comptes, cinq par
  groupe, avec « Tous les … » vers la liste filtrée et « Tous les
  résultats » vers `/recherche?q=` (vingt par groupe). Deux caractères au
  moins. **Selon les droits** (`modules/recherche/recherche.ts`) : les
  dossiers sont ceux que la liste des dossiers montre déjà (`visibles`),
  les référentiels exigent `referentiels.lire`, les comptes
  `administration.comptes` ; rien pour un usager (404 sur
  `/api/recherche`). Numéro exact d'abord, puis dossiers en cours, puis les
  plus récents. **Sans accents ni casse** : migration 0011 (`unaccent`,
  fonctions immuables `sans_accent` et `contient`), employée aussi par les
  listes des référentiels et des comptes (« paracetamol » trouve
  « Paracétamol »). Ni journal (lecture de fiches déjà lisibles), ni
  historique des recherches conservé.
- **09/12/2026** : export et import du paramétrage (lot 1, GBT SR02.02
  « circuits exportables », OF-09 pour l'ANMAPS). Écran Paramétrage →
  **Export et import** (`/parametrage/transfert`). Un fichier JSON ouvert,
  `siri-parametrage/1` : listes, jours fériés, organigramme (parent par
  code), rôles et droits, **dernière version** des modèles, **version en
  vigueur** des circuits, pays et instance d'origine, date et auteur de
  l'export, empreinte SHA-256 du contenu (JSON canonique). Jamais de compte,
  d'affectation, d'adresse ni de dossier. **Pas de droit nouveau** : chacun
  exporte et importe les seules sections qu'il paramètre (listes et jours
  fériés : `parametrage.referentiels` ; organigramme et rôles :
  `administration.roles` ; modèles, circuits : leur droit) ; sans aucune,
  404. L'export est journalisé (`export`, entité `parametrage`, empreinte,
  taille, sections). **Import** : le fichier reste dans le navigateur ; un
  **aperçu** rejoue l'import dans une transaction annulée (rien d'écrit ni
  de journalisé) et montre, section par section, nouveaux, modifiés,
  identiques, écartés (avec la raison) et les éléments de la base absents du
  fichier (gardés). Les sections se cochent ; les jours fériés d'un autre
  pays ne sont pas cochés d'office. Un fichier dont l'empreinte ne
  correspond plus est signalé « Modifié depuis l'export », pas refusé.
  **Règles** : l'import ajoute ce qui manque et met à jour ce qui diffère,
  **il ne retire rien** (un retrait garde ses contrôles à l'écran ; il est
  signalé), sauf les éléments de listes (statut aligné) et les **droits
  d'un rôle**, alignés sur le fichier sous la garde du dernier
  administrateur des rôles (sinon tout l'import est refusé). Codes jamais
  changés ; homonymes refusés comme à l'écran ; un rôle ne change pas
  d'espace ; un modèle dont le texte diffère reçoit une version suivante ;
  un circuit dont la définition diffère est **publié** en version suivante
  (les dossiers en cours gardent la leur), après le contrôle de
  publication (rôles et modèles cités, y compris ceux que l'import ajoute),
  sauf s'il a un brouillon en cours ici, ou une autre fonction. Ordre :
  listes, fériés, directions (parents d'abord, boucle refusée), rôles,
  modèles, circuits ; chaque élément dans un point de reprise : un refus
  l'écarte, le reste s'importe. Une seule importation à la fois (verrou).
  Journal : un événement par élément changé, avec les opérations de
  l'écran (`creation`, `reglages`, `droits`, `version`, `publication`,
  `ajout`, `modification`, `reprise`) et `import` (empreinte courte), puis
  un résumé (entité `import` : fichier, empreinte, conformité, bilan).
- **09/12/2026** : réglages de l'inspection (lot 2, PAR-05 ; socle de INS-04, 06, 10).
  Écran Paramétrage → **Grilles d'inspection** (`/parametrage/inspection`),
  droit nouveau `parametrage.inspection`. **Les arbitrages ouverts
  deviennent des réglages**, rien n'est tranché dans le code : liste des
  conclusions ; seuils ordonnés (critiques, majeurs, mineurs, en « ou » ; le
  premier atteint l'emporte, sinon la conclusion par défaut) ; conclusion
  **calculée** (proposée puis motivée) ou **motivée** ; statut → conclusion
  → suite ; **arbre de gravité** (étapes, questions à gravité facultative,
  combinaisons, cumuls ; la gravité proposée est la plus forte atteinte :
  couvre le mode séquentiel comme le cumul) ; écart non discuté bloquant à
  l'inscription ou à la soumission du rapport ; délais par document
  (préliminaire, rapport, clôture) × type d'inspection (vide = tous) × avec
  ou sans écart critique, en heures, jours ou jours ouvrés ; plan
  d'actions ; barème du risque (notes, périodicité, poids, mois sans
  inspection) ; préparation (points, bloquants ou non) ; équipe ; photos ;
  alertes ; mesure conservatoire ; certificat ; **circuit des missions**
  (fonction `ri`). Une grille par catégorie d'établissement (nomenclature),
  points avec référence opposable et gravité par défaut.
  **Un seul document JSON versionné** (migration 0012, `parametre_inspection`)
  contrôlé par `modules/inspection/regles.ts` : un brouillon à la fois, une
  version en vigueur, une version publiée **ne change plus** (trigger) ; une
  mission gardera la version sous laquelle elle a été programmée. La
  première version part de l'exemple **fictif** de la maquette, signalé
  comme tel à l'écran. Contrôle avant publication : forme, cohérence
  (codes uniques, seuils et statuts vers des conclusions connues, une ligne
  « tous types » par document…), catégories, types et circuit connus dans
  la base ; catégorie active sans grille, circuit absent ou non publié :
  avertissement. Nomenclatures ajoutées : types d'inspection, textes de
  référence (valeurs génériques). Journal : `brouillon`,
  `abandon_brouillon`, `publication` (version, version remplacée, rubriques
  modifiées, avertissements), entité `inspection`. **Export et import** :
  septième section, la version en vigueur, publiée en version suivante à
  l'import si elle diffère (même contrôle), sauf brouillon en cours ici.
- **09/12/2026** : programme annuel et missions d'inspection (lot 2, INS-01 ;
  socle de INS-02 et 03 : ordre de mission et départ sur tablette). Menu **Inspection** (droits nouveaux `inspection.lire`,
  `.programmer`, `.inspecter`, `.valider`, `.signer`, famille « Inspection »).
  **Programme annuel versionné** (migration 0013, `programme_inspection`) :
  projet → soumis au directeur de l'inspection → visé → signé par le
  directeur général, renvoi motivé à chaque stade ; une version signée ne
  change plus (trigger), une révision ouvre une version suivante qui la
  remplace une fois signée. **Mission** = N établissements (un rapport par
  établissement, au lot suivant), équipe (le premier est principal), dates,
  type ; référence `MIS AAAA-Tn-NN` tenue au trimestre du début ; garde la
  version des réglages sous laquelle elle a été programmée. Elle attend la
  validation du directeur de l'inspection, **sauf** les types dispensés par
  le réglage `types_sans_validation` (arbitrage devenu réglage, « Routine »
  par défaut) quand le programme de l'année est signé ; on peut la soumettre
  quand même. **La validation ouvre le dossier** (fonction `ri`, circuit des
  réglages, `preparerDossier`), dans la même transaction, journal en
  dernier. Renvoyée : motif, correction dans le même trimestre, nouvelle
  soumission ; non validée : annulation motivée, jamais effacée. Contrôles
  serveur : réglages en vigueur, dates (pas dans le passé, 60 jours au
  plus), type actif, établissements actifs avec grille, inspecteurs (droit
  `inspection.inspecter` au jour dit), règle d'équipe (bloquante ou non),
  recouvrement avec une autre mission. **Préparation** : points des réglages,
  horodatés, en ajout seul (trigger) ; le format (sur site, à distance,
  documentaire) compte comme point ; « Départ bloqué » tant qu'un point
  bloquant manque (le blocage du départ à l'étape du circuit viendra avec le
  relevé). `etablissement.niveau_risque` (faible, moyen, élevé ; saisie avec
  la fiche établissement, au lot suivant) nourrit la liste « À programmer »
  (note de risque, réinspection due, mois sans inspection). L'ordre de
  mission sera un modèle de document (`dossier.donnees` : mission, équipe,
  établissements, dates). Journal : action `inspection`, entités
  `programme_inspection` et `mission`. Le stockage S3 local plafonne ses
  volumes à 64 Mo (`-master.volumeSizeLimitMB`) : SeaweedFS en
  préallouait 1 Go chacun et remplissait le disque de la session.
- **09/12/2026** : relevé de terrain hors connexion (lot 2, INS-03, OF-08,
  TEC-09). **Application installable** `/terrain` (manifeste, service
  worker de portée `/terrain` : page en réseau d'abord, gardée pour
  s'ouvrir sans réseau, et sans aucune donnée ; statiques en cache d'abord ;
  jamais d'API en cache). **Coffre** IndexedDB chiffré (AES-GCM 256, clé
  PBKDF2-SHA256 310 000 itérations) par un code de déverrouillage que SIRI
  ne connaît pas ; dix essais puis effacement ; verrouillage après 15 min
  sans geste ; un coffre appartient à un compte, la synchronisation est
  refusée sous un autre. **Préchargement** (`paquetMission`, journal
  `prechargement`) : fiches, autorisations, historique, grille, relevé déjà
  reçu, référentiel des produits (20 000 au plus) pour le statut d'un
  produit sans réseau. **Relevé** (migration 0014) : jalons ouverture →
  visite → retour du jour → huis clos → clôture (le premier reçu fait foi ;
  position prise à l'ouverture seulement, refus noté), constats par point de
  la grille, photos JPEG réduites (1 600 px, `photos_max` par point),
  signature de clôture sur la liste des écarts lue au responsable, ou refus
  de signer motivé. Tout est en **ajout seul** (triggers) : une saisie
  corrigée crée une révision. **Conflit** : la tablette envoie la révision
  sur laquelle elle a saisi ; si le serveur en a une plus récente, rien
  n'est écrasé, l'inspecteur choisit sur la tablette (« ma saisie » devient
  une révision de plus ; « déjà sur le serveur » garde la mienne en version
  écartée, `revision` nulle, `arbitrage='serveur'`). Fichiers : identifiant
  venu de la tablette (envoi rejouable), SHA-256 vérifié, antivirus comme
  les pièces ; effacés de la tablette dès leur réception. **Effacement**
  automatique de la mission sur la tablette quand tout est reçu, sans
  conflit, et chaque établissement clos. Droit : `peutReleverMission`
  (espace agents, `inspection.inspecter`, membre de l'équipe) sur une
  mission validée, sinon 404. Journal : `prechargement`, `synchronisation`
  (action `inspection`), `depot_fichier`. Repoussés au lot suivant : niveau
  de risque saisi au huis clos, procès-verbaux, mesures conservatoires,
  photos dans le rapport.
- **09/12/2026** : rapport d'inspection par établissement (lot 2, INS-04,
  INS-05 ; migration 0015). **Un rapport par établissement** d'une mission
  validée, ouvert par un inspecteur de l'équipe (`peutRedigerRapport`) et
  **prérempli** des écarts du relevé (dernière révision de chaque point en
  écart) dont la référence de grille commence par un texte connu de la
  nomenclature `texte_reference` (« BPO 4.2 » → BPO, article 4.2) ; les
  autres attendent dans « À verser au rapport », référence choisie à la
  main : **pas d'écart sans référence opposable**. La discussion avec
  l'établissement est reprise de la signature de clôture recueillie après
  le constat (signée ou refusée), sinon saisie (« Discutés au retour du
  jour… »). **Gravité** : proposée par l'arbre dès qu'on y répond, sinon
  celle du terrain ; retenir une autre gravité exige un motif. Codes
  affichés C1, M1, m1 (rang dans la gravité, ordre d'inscription).
  **Conclusion** calculée par les seuils ; en mode « motivée », choisie par
  l'inspecteur, motivation exigée si elle s'écarte de la calculée (en mode
  « calculée », toujours). **Arbitrages rendus réglables** (réglages de
  l'inspection, rubrique « Circuit du rapport ») : relecture par le chef de
  service (droit `inspection.relire`, nouveau) ou non, diffusion proposée
  (publique, restreinte, non diffusable) ; `non_discute` (bloquer un écart
  non discuté dès l'inscription ou à la soumission) et le mode de
  conclusion existaient déjà. **Circuit** : rédaction → préliminaire remis
  (principal, une fois) → soumission (principal ; conclusion figée) →
  relecture → approbation (directeur, `inspection.valider`) ; renvoi motivé
  par le relecteur (rapport soumis) ou le directeur (soumis ou relu) ; la
  conclusion se recalcule à la soumission suivante. **Approuvé**, le
  rapport ne change plus (seul « approuvé → diffusé » à contenu identique,
  pour les lettres de #39b) et son niveau de risque devient celui de
  l'établissement (journal `maj` de l'établissement). Les trois délais
  (préliminaire, rapport, clôture ; heures comptées en jours ouvrés
  entamés) partent de la clôture relevée sur la tablette, sinon du dernier
  jour de la mission. **Immuabilité** par triggers : pas d'effacement de
  rapport, écarts modifiables seulement en rédaction (numéro et origine
  figés), historique en ajout seul avec la copie du rapport et de ses
  écarts à chaque geste. Un écart retiré du brouillon est effacé ; son
  contenu reste au journal (`ecart_retire`). Photos saines du relevé
  servies par `/api/inspection/photos/[id]` (droits de lecture de
  l'inspection, journal `telechargement`, URL signée 60 s). Journal :
  action `inspection`, entité `rapport_inspection`. À suivre (#39b) :
  lettres, plan d'actions et CAPA, relances, clôture.
- **09/12/2026** : suites du rapport (lot 2, EX-RI-E5.6 à 5.8, E6.1 à 6.9,
  P06 ; migration 0016). Section « Plan d'actions » sous le rapport
  approuvé (maquette `S.PlanActions`). **Lettres** produites par les
  modèles à code fixe `inspection_rapport`, `_transmission`, `_relance`,
  `_complement`, `_cloture` (Paramétrage → Modèles ; refus clair s'ils
  manquent ; exemples fictifs dans `infra/modeles/`), rattachées au dossier
  de la mission, PDF produits après la réponse (`lib/produire-apres.ts`).
  **Transmission** : lettre à signer par le directeur général (droit
  `inspection.signer`, signature manuscrite attestée à sa date), rapport
  joint ; son envoi diffuse le rapport (`approuvé → diffusé`). **Le délai de
  réponse court de la réception** de la lettre (accusé de réception ;
  réglages : 15 jours, par catégorie d'établissement possible, p. ex. 30
  pour les fabricants). **Réponses de l'établissement** reçues hors
  plateforme et saisies par l'inspection (pas encore de compte
  établissement, ACC-07) : numérotées, dans le délai ou non, une action par
  écart ouvert ; un mineur se corrige sans action si les réglages le
  disent. **Évaluateur** : l'inspecteur principal par défaut, un autre
  membre de l'équipe sur désignation ; avis **par action** (validée,
  information complémentaire, insuffisante ; observations exigées sauf
  validée), modifiable jusqu'à la fin de l'évaluation. Plan accepté quand
  plus aucun écart n'attend ; sinon demande d'information complémentaire
  (motifs des avis) et nouvelle échéance. **Relance** seulement après
  l'échéance (lettre, échéance repoussée de `relance_jours`) ; **délai
  supplémentaire** une fois, plafonné, motivé. **Clôture** : lettre signée
  par le DG ; sans plan accepté, seul le directeur de l'inspection la
  prépare, motif exigé ; inspection de suivi **requise** quand une action
  validée finit au-delà de `suivi_au_dela_mois` après la fin de
  l'inspection (date proposée : ce seuil). Le dossier d'une mission
  (fonction `ri`) se lit désormais de quiconque voit l'inspection
  (`peutLireDossier`), pour que le DG ouvre les lettres à signer.
  **Immuabilité** par triggers : plan clos figé, signature, envoi et
  réception inscrits une fois, réponses et actions en ajout seul, avis figé
  une fois la réponse évaluée, pas d'effacement. Journal : action
  `inspection`, entité `rapport_inspection` (`transmission_preparee`,
  `courrier_signe`, `rapport_diffuse`, `accuse_reception`, `relance`,
  `prolongation`, `reponse_recue`, `avis_action`, `evaluation_terminee`,
  `cloture_preparee`, `inspection_close`…). À suivre (#39c) : décision et
  mesures du DG, procès-verbaux, programmation de l'inspection de suivi.
- **09/12/2026** : décisions et suites d'une inspection close (lot 2,
  IP-POS-0010, EX-RI-E7.1 à 7.8, P07 ; migration 0017). Écran « Décisions et suites »
  (maquette `ins-suites`, cartes `Conclue`) et **parapheur** du signataire.
  La conclusion n'est pas ressaisie : elle vient du rapport approuvé et
  **appelle une nature de décision** réglable (Paramétrage → Inspection →
  « Décisions et suites ») : certificat de conformité, inspection de suivi,
  décision du directeur général, ou selon la teinte. **Certificat** et
  **décision** sont préparés par le directeur de l'inspection
  (`inspection.valider`) sur les modèles `inspection_certificat` et
  `inspection_decision`, puis signés par le DG (`inspection.signer`,
  signature manuscrite attestée à sa date, jamais avant la préparation) et
  notifiés (date, canal) ; **suivi** et **classement sans suite** sont
  décidés sans signature. Un certificat vaut `certificat_validite_mois` à
  compter de la signature. Une décision se **retire avant signature**
  (motif), puis se refait ; signée, elle ne change plus. **Suites typées**
  (bibliothèque réglable : famille administrative, pénale, disciplinaire ;
  durée, montant, vérification sur place, destinataire, délai de contrôle)
  et **non-cumul** réglable par paires. Suites **pénales** : droit nouveau
  `inspection.penal` pour les proposer et les voir en clair (les autres
  lisent « Suite à accès restreint ») ; à attribuer aux rôles dans
  Paramétrage → Rôles (donné à `directeur_inspection` en développement
  seulement). Une suite à destinataire (procureur, Ordre) se **transmet**
  par une lettre (`inspection_saisine`) avec les pièces cochées (décision,
  rapport, lettres) ; chaque suite reçoit un **contrôle** (exécutée ou non,
  observation). Les **échéances de contrôle** comptent depuis la
  notification ; une vérification sur place due et un suivi décidé
  passent en tête de « À programmer » (programme annuel), avec un lien
  « Programmer le suivi » (`type=SUIVI`). Parapheur : entrée « Mon
  travail » avec compteur, lettres à signer (#39b) et décisions, signées
  ces 30 jours, programmes visés ; la signature y revient. Les trois
  modèles fictifs sont dans `infra/modeles/` ; **à publier dans chaque
  instance** avant le premier usage (refus clair sinon). **Immuabilité**
  par triggers : décision signée figée, signature, notification,
  transmission et contrôle inscrits une fois, pas d'effacement. Journal :
  action `inspection`, entité `rapport_inspection` (`decision_preparee`,
  `decision_signee`, `decision_notifiee`, `decision_retiree`,
  `suite_transmise`, `suite_controlee`…). `scripts/chargeur.mjs` résout
  désormais `next/navigation` et `next/headers` (l'échéancier, qui lit
  `lib/autorisation.ts`, échouait). À suivre (#39c-2) : mesures
  conservatoires, procès-verbaux, alerte de risque immédiat.
- **09/12/2026** : actions immédiates sur site (lot 2, migration 0018).
  Sur la tablette, deux boutons au-dessus de la grille : **Risque
  immédiat** (produit nocif, falsifié, conditions dangereuses ; ce que
  l'inspecteur voit ; qui est prévenu, avec les délais du réglage) et
  **Mesure conservatoire** (quarantaine, arrêt d'activité, scellés ; objet,
  numéros de scellés, appui d'un officier de police judiciaire). Le
  **procès-verbal se signe sur la tablette** : inspecteur, représentant de
  l'établissement (qui peut refuser, motif inscrit), OPJ s'il y a eu appui ;
  incomplet, il ne se clôt pas, et la base le refuse aussi (trigger différé).
  Hors connexion, rien n'est envoyé (aucune promesse de SMS) : l'alerte et
  la mesure partent à la synchronisation, la mesure seulement après les
  images de ses signatures. La date donnée par la tablette doit tomber
  dans la période de la mission, l'établissement dans la mission, l'auteur
  dans l'équipe. Numéro **MC AAAA-nnn** par pays. Le PV devient un PDF du
  dossier de la mission (modèle `inspection_pv`, fictif, **à publier dans
  chaque instance**) ; sans modèle, la mesure s'inscrit quand même et le
  PDF se produit ensuite depuis « Décisions et suites ». Notifications
  critiques au directeur de l'inspection et au DG. Côté bureau, écran
  « Décisions et suites » : **alerte** évaluée par le directeur de
  l'inspection (`inspection.valider`), qui informe le DG (échéances
  `alerte.evaluation_heures` et `information_dg_heures`, réglables) ;
  **mesure** maintenue par le DG (`inspection.signer`, fondement, levée
  prévue facultative, avant `mesure_decision_jours`), maintien notifié
  (date, canal), puis **levée datée** (vérification sur place facultative,
  motif, notification à l'établissement), par l'un ou l'autre. Compteur du
  menu : alertes non évaluées et mesures en vigueur. **Immuabilité** par
  triggers : évaluation, maintien, notification et levée inscrits une
  fois ; pas d'effacement ni de troncature. Journal : `alerte_evaluee`,
  `mesure_maintenue`, `maintien_notifie`, `mesure_levee`, `pv_produit`,
  et la synchronisation compte alertes et mesures.
- **09/12/2026** : ordre de mission (lot 2, migration 0019). Une fois la
  mission **validée**, l'équipe (droit de préparer la mission) **génère**
  l'ordre depuis la fiche mission, point « Lettres et ordre de mission » :
  un document du dossier de la mission (modèle `inspection_ordre_mission`,
  fictif, **à publier dans chaque instance** ; refus clair sinon), prérempli
  (référence, type, dates, format, équipe avec l'inspecteur principal,
  établissements avec catégorie et adresse). Il part au **parapheur** du
  DG (`inspection.signer`), qui le signe (date ni future ni antérieure à la
  préparation) : le point de préparation `ordre_mission` est alors fait à
  son nom, et les inspecteurs de l'équipe sont **notifiés** (hors
  signataire). Avant signature, il se **retire** avec un motif (document
  annulé) et se génère de nouveau ; un seul ordre en cours par mission.
  La **tablette** précharge l'ordre signé et l'affiche (numéro, date,
  signataire, code de vérification à présenter à l'ouverture) ; sans
  ordre signé, elle le signale. **Immuabilité** par triggers : ordre né
  préparé après la validation, passage préparé → signé ou retiré
  seulement, signature et retrait inscrits une fois, pas d'effacement.
  Journal : `ordre_prepare`, `ordre_signe`, `ordre_retire`. Correction au
  passage : les signatures du PV (#39c-2) étaient comptées comme
  signatures de clôture du relevé (`objet = 'cloture'` manquait) ; test
  de non-régression ajouté.
- **09/12/2026** : liste de présence et documents demandés (lot 2,
  migration 0020). Sur la tablette, « Ouverture » ouvre la **liste de
  présence** : l'équipe (l'inspecteur principal en tête) et le responsable
  sont proposés, chacun se coche, et l'on ajoute nom, qualité et **statut
  explicite** (établissement, équipe d'inspection, expert, observateur) ;
  un inspecteur présent au moins. La **clôture** reprend la liste de
  l'ouverture, à recocher. **Documents demandés** sur site : suggestions
  tirées de la grille de la catégorie (champ `documents` du paramétrage,
  une ligne par document) ou saisie libre, puis état **fourni / non fourni
  / accès refusé** ; un refus se **documente** (ce qui a été refusé, par
  qui). Tout part à la synchronisation (`presences`, `documents`,
  `etats_documents`), en ajout seul : un même nom noté par deux tablettes
  n'entre qu'une fois, un nouvel état s'ajoute au précédent. Côté bureau,
  la fiche mission (relevé de terrain) et le rapport (section « Présents
  et documents demandés ») les montrent ; un **accès refusé** s'y verse
  comme écart, prérempli. Le PDF du rapport reçoit `rapport.presents` et
  `rapport.documents` (modèle `inspection_rapport` modifié, **à republier
  dans chaque instance**). **Immuabilité** par triggers : rien avant la
  validation de la mission, ni modification, ni effacement, ni
  troncature. Journal : la synchronisation compte présents, documents et
  états.
- **09/12/2026** : signalements (lot 2, migration 0021, IP-POS-0001).
  **Guichet unique** : page publique `/signaler`, sans compte (origine,
  objet, lieu, produit, date des faits non future, description,
  coordonnées facultatives ; champ piège contre les robots ; cinq envois
  par adresse IP et par heure), ou saisie par un agent de l'inspection
  d'un signalement reçu par courrier, courriel, téléphone, à l'accueil ou
  d'une autre direction (Inspection → Signalements → « Enregistrer »).
  Numéro **SIG AAAA-nnn** par pays. Le signalant reçoit **une fois** un
  code de suivi (seule son empreinte SHA-256 est gardée) et lit l'état en
  clair sur `/signaler/suivi` (numéro + code, envoyés en POST, jamais dans
  l'adresse) : rien de l'instruction. **Instruction** : nouveau droit
  `inspection.signalements` (instruire) ; le directeur de l'inspection
  (`inspection.valider`) **désigne** l'instructeur (ou le remplace) ;
  sans désignation, le premier instructeur qui dit la recevabilité prend
  l'instruction. **Recevabilité** sous `signalement.recevabilite_heures`
  (24 h par défaut), motif obligatoire si non recevable (classé) ;
  **cotation** du risque (faible, moyen, élevé) et qualification, qui
  ouvre l'investigation et fait courir `signalement.transmission_heures`
  (72 h) ; établissement du référentiel et **mission** d'investigation
  rattachés (lien « Inspection inopinée » vers la programmation) ;
  **transmission** des résultats à une direction, dont les agents
  affectés sont prévenus et lisent alors la fiche (`peutLireSignalement`).
  Délais réglables dans le paramétrage de l'inspection. L'échéancier
  (`escaladerSignalements`, tâches de fond) prévient le directeur de
  l'inspection et l'instructeur d'un délai dépassé, une fois par délai.
  **Données du signalant** : lues seulement par qui instruit ou dirige
  l'inspection (`peutVoirSignalant`), jamais au journal ni dans les
  notifications. Les notifications portent désormais un **lien** (colonne
  `notification.lien`) quand elles ne visent pas un dossier. Compteur du
  menu : signalements à qualifier. Lien « signaler un problème » sur la
  page de connexion. **Immuabilité** par triggers : réception figée,
  recevabilité, cotation, établissement, mission, transmission et
  escalades inscrites une fois, pas d'effacement ni de troncature.
  Journal : action `signalement` (`recu`, `designation`, `recevabilite`,
  `etablissement`, `cotation`, `mission`, `transmission`) et `escalade`.
  **À faire dans chaque instance** : donner `inspection.signalements` aux
  rôles qui instruisent (en dev : inspecteur et directeur de
  l'inspection).
- **09/12/2026** : contrôle technique à l'importation (lot 2, migration
  0022, IP-POS-0002, étapes C3.1 à C3.6). Tables dédiées
  (`controle_import`, `controle_import_lot`, `controle_import_inspecteur`),
  pas de dossier de circuit. **Demande** : l'importateur la dépose depuis
  son espace (Mon espace → Mes importations), ou un agent de l'inspection
  enregistre celle reçue par courriel, courrier ou à l'agence. Numéro
  **IMP AAAA-nnnn** par pays. Établissement actif du référentiel ;
  autorisation d'importation facultative, rattachée si le référentiel la
  connaît et refusée si elle est délivrée à un autre. Arrivée déclarée
  (jour et heure du pays) : **préavis** calculé au dépôt
  (`importation.preavis_heures`, 72 h) ; hors délai, la demande est reçue
  mais signalée. **Lots** (jusqu'à 60) : produit du référentiel (son AMM
  est vérifiée à l'arrivée, échéance comprise) ou hors référentiel,
  péremption au mois, **marge** à l'arrivée calculée et figée au dépôt :
  `importation.marge_mois` (6 mois) pour un produit homologué,
  `fraction_numerateur/denominateur` (2/3) de la durée de vie pour un
  produit à homologuer. **Priorité proposée** par le risque, raisons
  dites en clair (antécédents de consignation ou de refoulement sur douze
  mois, lots sous la marge, chaîne du froid, produits à homologuer,
  préavis) ; élevée d'office si une AMM ou l'autorisation n'est pas
  valable. La liste se trie par priorité puis arrivée, pas par l'ordre de
  dépôt. **Programmation** par la direction de l'inspection
  (`inspection.valider` ou `inspection.programmer`) : priorité retenue,
  date, `inspecteurs_min` à `inspecteurs_max` inspecteurs habilités ; se
  refait tant que le contrôle n'est pas inscrit. **Contrôle sur site** par
  un inspecteur désigné (nouveau droit `inspection.importations`) :
  documentaire et physique, lots non conformes cochés (ceux sans AMM
  valable proposés cochés), un lot sous la marge est non conforme
  d'office, constats. **Décision** par `inspection.valider` : mainlevée
  (refusée s'il reste un lot non conforme), consignation des lots non
  conformes avec mainlevée du reste (refusée s'il n'y en a aucun) ou
  refoulement, motivée sauf mainlevée ; un **code de vérification** que
  la douane lit sur `/verifier/<code>` (issue et lots consignés, rien des
  constats ni des personnes). L'importateur lit l'état, ses lots, la
  décision et le code, jamais la priorité, les constats ni les noms des
  inspecteurs. Notifications avec lien ; compteur du menu : demandes à
  programmer. L'échéancier (`escaladerImports`) prévient la direction,
  une fois, d'une arrivée passée sans contrôle programmé. **Immuabilité**
  par triggers : demande et lots figés au dépôt, contrôle, résultat de
  chaque lot, décision et escalade inscrits une fois, désignation figée
  une fois le contrôle inscrit, pas d'effacement ni de troncature.
  Journal : action `importation` (`depot`, `programmation`, `controle`,
  `decision`) et `escalade`. **Limites** : pas encore d'avis en PDF ni de
  pièces jointes (GED) ; le lien entre le compte de l'importateur et son
  établissement n'est pas vérifié avant ACC-07 (comptes d'établissement).
  **À faire dans chaque instance** : donner `inspection.importations` aux
  rôles qui contrôlent (en dev : inspecteur).
- **09/12/2026** : fiche d'inspection de l'établissement et note de
  risque relatif calculée (lot 2, IP-POS-0001, objets « Établissement
  pharmaceutique » et « Note de risque relatif », EX-RI-P01.2, E1.2,
  PC1.2, R14). Pas de migration. **Note** : `facteursRisque` — note du
  niveau établi par le dernier rapport approuvé (`etablissement.niveau_risque`,
  écrit à l'approbation), plus `poids_critique` et `poids_majeur` des
  réglages par écart critique ou majeur de ce même rapport
  (`ecartsDuDernierRapport`) ; calculée, jamais saisie, avec son détail
  facteur par facteur. Les poids valent 0 dans l'exemple (arbitrage
  ouvert) : la fiche le dit quand des écarts existent. La programmation
  (« À programmer ») classe désormais avec ces écarts. **Fiche**
  `/inspection/etablissements/<id>`, réservée à `peutVoirInspection` (404
  sinon) : note et détail, rapport dont elle est issue, dernière
  inspection, réinspection due (périodicité du niveau), mission à venir
  ou « Programmer une inspection » ; conformité (conclusion du dernier
  rapport approuvé, lien vers le rapport), certificat notifié en cours ;
  **en cours** : inspection de suivi décidée non programmée, mesures
  conservatoires en vigueur, décisions à signer ou à notifier, plans
  d'actions ouverts, suites dont la mise en œuvre reste à contrôler (les
  pénales seulement avec `inspection.penal`) ; historique des inspections
  (conclusion, écarts, lien vers le rapport) ; signalements et contrôles à
  l'importation qui le visent. Liens depuis le programme, la mission, le
  rapport, le signalement et la demande d'importation. **Répertoire** :
  colonne « Risque » (niveau et note) et bloc « Inspection » dans la fiche
  du répertoire, pour qui tient aussi un droit de l'inspection.
  **Page 404 en français** (`app/not-found.tsx`) : « introuvable » sert
  aussi au refus de droit, comme partout. **À faire dans chaque
  instance** : donner `referentiels.lire` aux rôles de l'inspection qui
  consultent le répertoire (en dev : inspecteur et directeur de
  l'inspection) ; la fiche d'inspection, elle, ne l'exige pas.
- **09/12/2026** : critère de sortie du lot 2 et dossier de la mission qui
  suit le travail. **Parcours** (`tests/inspection-parcours.test.ts`,
  base réelle, rejoué en CI) : programme signé, mission validée et son
  ordre signé, relevé hors réseau sur deux tablettes (renvoi sans
  doublon, conflit tranché), rapports versés, discutés, soumis, relus,
  approuvés, lettres signées, plan d'actions accepté, clôtures,
  certificat notifié, contre-visite programmée, fiche d'inspection,
  journal intact. Calendrier ancré sur la date du jour (les signatures
  sont contrôlées contre l'horloge de la base). **Déclencheurs** : une
  suite de circuit peut avancer d'elle-même (`transition.declencheur`,
  liste fermée par fonction dans `modules/circuits/declencheurs.ts`,
  aujourd'hui l'inspection seule) ; elle n'a alors ni bouton, ni motif
  obligatoire, ni document, et deux suites d'une étape ne suivent pas le
  même déclencheur (`controlerDefinition`, contrôlé aussi à la
  publication contre la fonction du circuit). Paramétrage → Circuits →
  suite : « Qui la fait avancer » (un agent, ou un déclencheur).
  **Avancement** (`modules/inspection/avancement.ts`) : chaque geste qui
  change le stade d'un établissement (synchronisation, rapport ouvert,
  préliminaire remis, rapport soumis, lettre envoyée, réponse saisie,
  évaluation terminée, inspection close) recalcule les déclencheurs
  atteints et fait franchir au dossier, dans la même transaction, les
  suites qui en dépendent, une après l'autre ; le journal inscrit le
  déclencheur de chaque passage. Le premier relevé suffit à partir ; les
  autres attendent tous les établissements ; un stade atteint vaut pour
  les précédents (mission documentaire) ; sans écart appelant une action,
  le plan est réputé accepté dès la diffusion. Un dossier reste attaché à
  sa version de circuit : seules les missions validées après la
  publication d'une version à déclencheurs avancent seules. **À faire
  dans chaque instance** : publier une nouvelle version du circuit
  « inspection » avec ses déclencheurs (fait en dev, version 2).
- **09/12/2026** : **jour de préparation** (migration 0023) des lettres,
  décisions et ordres de mission (`prepare_le`, une date, le jour du
  métier à la préparation ; figé par les triggers). La règle « la
  signature ne précède pas la préparation » le compare à la date de
  signature, au lieu de l'horodatage système `cree_le` lu dans le fuseau :
  une seule horloge pour la règle, et des tests datés qui ne cassent plus
  le jour où leur date passe. Contrainte `check` en base. Reprise :
  jour de `cree_le` en UTC+1.
- **09/12/2026** (lot 3, #53a) : **réglages de l'homologation** versionnés
  (migration 0024, `parametre_homologation`, même règle que l'inspection :
  un brouillon, une version publiée, immuable une fois publiée ; une
  demande gardera la version sous laquelle elle a été déposée). Contenu
  (`modules/homologation/regles.ts`, zod) : types de demande (nature,
  circuit, redevance, dépôt en ligne, sessions, échantillons, pièces
  attendues, champs du formulaire, avis possibles, délai de régularisation,
  autorisation délivrée et sa validité), voies d'instruction (priorité,
  délai de l'évaluation technique, décision de référence exigée), avis de
  l'instance (liste fermée, suite, réponse du demandeur, motif), natures de
  variation, passages avant rejet, recours, pénalités de renouvellement,
  règle des prix, alertes d'expiration, sessions de dépôt. Les arbitrages
  ouverts (ARB-RS-01 à 07) deviennent ces réglages ; l'exemple
  (`exemple.ts`) reprend la maquette, à relire avec l'ABMed avant
  publication. Un type sans circuit est permis (avertissement) : ses
  demandes ne pourront pas être déposées. Nomenclatures ajoutées :
  autorités de référence, motifs de complément. Le mécanisme commun
  (brouillon, verrou consultatif, publication, journal `parametrage`) est
  sorti dans `modules/parametrage/reglages.ts`, utilisé par l'inspection et
  l'homologation ; le transfert de paramétrage (export / import) porte les
  deux. Droit `parametrage.homologation` (accordé à l'administrateur en
  dev ; **à accorder dans chaque instance**, avec la migration 0024).
- **09/12/2026** (lot 3, #53c) : **instruction d'une demande
  d'homologation** (migration 0026, `modules/homologation/instruction.ts`,
  règles pures dans `instruction-regles.ts`, écrans dans
  `composants/homologation/instruction*.tsx`, sur la fiche du dossier).
  - **Le geste suit le circuit** : à chaque étape, le geste est celui que
    désignent les déclencheurs de ses suites (`gesteDeLEtape`) — examen de
    complétude (pièce par pièce), réponse du demandeur, rendez-vous et
    réception des échantillons, évaluation administrative (critères, voie,
    décision de référence si la voie l'exige), affectation des experts,
    rapports. Un circuit sans ces déclencheurs n'affiche aucun geste : le
    circuit d'exemple les porte depuis sa version 2 ; `pnpm
    homologation:exemple -- … --mettre-a-jour` publie la version suivante
    si la version publiée diffère (les dossiers en cours restent sur la
    leur). **À faire dans chaque instance.**
  - **Passages** : passage = 1 + séries de questions conclues ; des
    insuffisances au dernier passage permis (`passages_max`) rejettent la
    demande. Les questions arrêtent l'horloge jusqu'à l'échéance de la
    réponse (délai du type, ou `reponse_administrative`). Une réponse attend
    une nouvelle version de chaque pièce à compléter. Un type sans
    échantillons saute leurs étapes de lui-même.
  - **Échéance d'une étape** : seule une étape ouverte voit son échéance
    fixée (trigger `etape_dossier_immuable` redéfini en 0026), au plus tôt
    le jour de son entrée ; l'échéancier est replanifié
    (`fixerEcheanceTx`). L'échéance des experts vient de la voie retenue.
  - **Experts sur désignation** (`accesParDesignation`) : un compte qui
    n'entre dans un dossier que par sa désignation (expert, membre
    d'instance) lit le dossier et les pièces partagées avec le demandeur,
    mais ni les pièces internes, ni le journal, ni la messagerie, ni le
    dépôt ; il ne « prend » pas l'étape (commune aux désignés,
    `peutAttribuer`). Déclaration d'intérêts avant le rapport ; un lien le
    récuse. Le suivi du dossier (rôle de l'étape d'affectation) retire un
    expert, avec un motif.
  - Le demandeur ne voit que les questions posées et ses réponses, jamais
    le nom des agents ni les verdicts conformes.
  - Réglages : onglet « Instruction » (critères administratifs, contrôles
    des échantillons, sections du rapport, délai de réponse, nombre
    d'experts).
- **10/12/2026** (lot 3, #53d) : **commission** (CNHPS, comité d'experts,
  commission tarifaire : autant d'**instances** que l'agence en déclare ;
  migration 0027, `modules/homologation/commission.ts`, règles pures dans
  `commission-regles.ts`, actions `app/actions/commission.ts`, écrans
  `/seances`, `/seances/[id]`, `/seances/[id]/pv`,
  `/administration/instances`).
  - **Instance** : sigle, quorum, rôle du secrétariat. Nouveau droit
    `administration.instances` (créer une instance, nommer ses membres,
    mettre fin à un mandat), **à accorder dans chaque instance** ; puis
    créer la CNHPS et ses mandats. Un **mandat** est daté (début, fin,
    acte de nomination), ne se modifie ni ne s'efface ; on y met fin avec
    un motif. Les membres sont des agents ; ils siègent par leur mandat
    (`peutSieger`), pas par un rôle.
  - **Secrétariat** (titulaires du rôle de l'instance, `peutTenirSeances`)
    : calendrier des séances, une par jour et par instance ; dossiers
    **prêts** = à l'étape tenue par ce rôle dont les suites portent les
    déclencheurs `avis_*` (un dossier resté sur une version de circuit sans
    ces déclencheurs n'apparaît pas). Ordre du jour (rang, rapporteur,
    synthèse), invités, convocations (notification et courriel, lien
    `/seances/<id>`), ouverture au jour dit avec le quorum des présents,
    avis arrêté point par point (modifiable jusqu'à la clôture ; quorum
    recompté sans les membres déportés), clôture.
  - **Membre** : déclaration d'intérêts par séance avant de lire les
    dossiers ; un lien le déporte et lui masque le dossier. Vote une fois,
    sans retour ; le secrétariat arrête l'avis de l'instance.
  - **Clôture** : chaque avis s'applique au dossier par son déclencheur
    (favorable → actes ; réserve ou ajournement → réponse du demandeur, avec
    échéance ; défavorable → rejet) ; un point sans avis est reporté. Le
    procès-verbal est figé (jsonb) avec son empreinte SHA-256, vérifiée à
    chaque lecture ; imprimable.
  - **Fiche du dossier** : l'agence voit la séance où le dossier est
    inscrit et les avis rendus ; le demandeur, les avis et le formulaire de
    réponse à une réserve (retour à l'étape des rapports, pour un nouvel
    avis). Un compte désigné (expert, membre) n'y voit rien : le membre a
    la séance.
- **09/12/2026** (lot 3, #53b-3) : **côté agence du dépôt**.
  - **Représentants** : sur la fiche d'une organisation (Référentiels →
    Organisations), un agent qui a `homologation.representants` voit qui
    agit pour le titulaire au portail (qualité, périmètre, mandat, depuis
    quand, jamais connecté), enregistre un représentant **sur la foi d'un
    mandat cité** (référence et date obligatoires ; responsable,
    collaborateur ou mandataire ; produits dont le titulaire détient une
    AMM) et met fin à une représentation, celle d'un responsable comprise,
    **avec un motif**. Journal `representation` : `mandat` ou `fin`
    (`par: "agence"`, motif). Le droit est propre : il ne suit pas
    `referentiels.modifier`, et la section n'est montrée qu'à qui l'a (les
    adresses des utilisateurs du portail n'ont pas à circuler). L'ouverture
    d'une représentation (compte créé s'il n'existe pas, contrôle du
    périmètre, notification) est commune au portail et à l'agence
    (`ouvrirRepresentationTx`).
  - **Demande reçue hors plateforme** (Dossiers → « Demande reçue hors
    plateforme », droit `dossiers.ouvrir`) : titulaire (recherche), type —
    tous, y compris ceux qui ne se déposent pas en ligne —, produit ou AMM
    et champs du type ; puis `/dossiers/[numero]/demande`, la même page de
    préparation que le portail (`composants/homologation/preparation.tsx`)
    en vue agence : pièces numérisées (une pièce attendue déposée par un
    agent est partagée avec le titulaire, jamais interne), quittance,
    dépôt. **Jamais de paiement simulé côté agence** : la redevance s'y
    règle par quittance (ou est nulle).
  - **Quittance** : sur la page de saisie, et sur la fiche de tout dossier
    d'homologation encore impayé (encart « Demande d'homologation » :
    type, provenance, déposée ou non, redevance et sa référence), droit
    `homologation.quittances`. Si rien d'autre ne manque, la demande est
    déposée dans la foulée (vu en navigateur : renouvellement saisi,
    quatre pièces, quittance → examen de complétude, délai lancé).
- **09/12/2026** (lot 3, #53b-2) : **écrans du déposant**, d'après la
  maquette (« Mes demandes », « Nouvelle demande », « Mes produits »,
  « Paiements », « Utilisateurs et mandats »).
  - « Mes demandes » : en tête ce qui attend le compte (demande à déposer,
    étape au demandeur), puis en cours à l'agence (anneau et barre
    d'étapes, `composants/avancement.tsx`), puis terminées. Le compteur du
    menu compte ce qui attend le compte ; Produits, Paiements et Mandats
    n'apparaissent que sous une représentation en cours.
  - **Nouvelle demande** : titulaire (s'il y en a plusieurs), type (les
    types fermés restent montrés avec leur raison ; session annoncée),
    puis identification du produit — ou l'AMM visée — et champs du type.
    La demande naît alors avec son numéro et se prépare sur
    `/mon-espace/demandes/[numero]` : formulaire, une ligne par pièce
    attendue (déposée sous son intitulé, `DepotPiece libelleFixe`), ce qui
    manque encore, la redevance et « Payer et déposer ». Un champ
    obligatoire du type ne l'est qu'au dépôt (le brouillon s'enregistre
    incomplet). Produit proche d'une AMM ou d'une demande : avertissement.
  - Sans plateforme de paiement raccordée (hors développement), la page le
    dit et renvoie à la quittance de l'agence ; rien n'est transmis avant
    le dépôt.
  - **Mandats** : le responsable d'un titulaire invite un collaborateur ou
    un autre responsable (compte du portail créé s'il n'existe pas,
    rattaché à sa première connexion ; périmètre inclus dans le sien),
    et met fin à la représentation d'un autre, jamais à la sienne. Les
    mandataires extérieurs sont enregistrés par l'agence (#53b-3).
  - « Mes produits » : AMM du périmètre, fin de validité, renouvellement
    en cours ou « Renouveler » (nouvelle demande préremplie).
- **09/12/2026** (lot 3, #53b-1) : **dépôt d'une demande d'homologation**
  (migration 0025, `modules/homologation/depot.ts`).
  - **On agit pour un titulaire sous une représentation** (`representation` :
    compte du portail, organisation, qualité responsable / collaborateur /
    mandataire, périmètre de produits facultatif, référence du mandat,
    début et fin). Elle ne se modifie pas : on y met fin (la fin s'avance,
    jamais ne recule) et on en enregistre une autre. Sur une demande
    d'homologation (dossier rs avec une ligne `demande_homologation`), ce
    sont **les représentants en cours** qui suivent le dossier comme son
    demandeur (`PorteeDossier.representants`) — celui qui l'a ouverte
    compris, mais seulement tant que sa représentation court : un
    collaborateur parti ne voit plus rien. Les autres dossiers gardent la
    règle du demandeur seul.
  - **Le dossier naît à l'étape initiale du circuit du type**, à la main du
    demandeur (horloge arrêtée), dès l'ouverture : les pièces passent par la
    GED du dossier, sans rien y changer ; une pièce attendue se reconnaît à
    son intitulé, figé par la version des réglages de la demande. Le
    formulaire (identification du produit, champs du type) se contrôle au
    brouillon sans exiger l'obligatoire, puis complet au dépôt.
  - **Dépôt** : rien ne manque (pièces obligatoires saines ou en analyse,
    formulaire complet, session de dépôt ouverte si le type l'exige),
    redevance réglée → `depose_le`, puis SIRI franchit l'étape initiale par
    le déclencheur `demande_deposee` (rs). Un circuit d'homologation ne
    convient au dépôt que si son étape initiale est au demandeur et suivie
    de ce déclencheur (`circuitPretAuDepot`) ; sinon les réglages
    l'annoncent en avertissement et le type reste fermé au portail.
    Après le dépôt, produit, formulaire et jour du dépôt sont figés (trigger).
  - **Paiement** : la plateforme nationale (PNSP) n'est pas raccordée.
    Hors développement, seule une **quittance** enregistrée par un agent
    (droit `homologation.quittances`) règle la redevance — la demande part
    alors d'elle-même si rien d'autre ne manque. En développement,
    `SIRI_PAIEMENT_SIMULATION=1` règle la redevance au portail (canal
    `simulation`, sans effet si `NODE_ENV=production`). Un paiement reçu,
    échoué ou annulé ne change plus.
  - **Demande reçue sur papier** : un agent qui ouvre les dossiers
    (`dossiers.ouvrir`) l'ouvre pour le titulaire (canal `hors_plateforme`,
    sans demandeur) et la complète ; le titulaire la suit au portail sans
    la préparer.
  - Doublons signalés à l'ouverture : AMM valides ou suspendues, demandes
    initiales en cours, de même nom ou de même composition et même forme.
  - Droits ajoutés (famille Homologation) : `homologation.representants`,
    `homologation.quittances`, **à accorder dans chaque instance**, avec la
    migration 0025. `pnpm homologation:exemple` installe les rôles
    génériques et le circuit d'AMM d'exemple (HO-PC-0002 : soumission,
    complétude, échantillons, évaluations, commission, actes, signatures,
    publication), à relire avec l'ABMed.
- **10/12/2026** (lot 3, #58a-d) : **actes de l'homologation et répertoire
  public** (HOM-07, REF-06, EX-RS-P4.1, EX-RS-P7.1 ; migration 0028).
  - **Acte** : la décision qui suit l'avis favorable (délivrance,
    renouvellement, variation, prix ; mesures depuis 0029). Préparé depuis
    le dossier, sans ressaisie, à l'étape d'édition : le document part au
    parapheur (`/parapheur`, droit `homologation.signer`, **à accorder dans
    chaque instance**) ; le signataire atteste sa signature manuscrite,
    datée, et l'acte prend effet ; puis notification au titulaire et
    inscription au répertoire. Renvoi au rédacteur avec motif : l'acte est
    retiré, son document annulé. Préparé, signé, publié ou retiré : rien
    d'autre ne change.
  - **Numéro** réservé dès la préparation (il figure dans l'acte), repris si
    l'acte est préparé de nouveau ; une autorisation ne naît qu'une fois par
    dossier. Format `numeroAutorisation` : « BJ-AMM-2026-0001 » (pays,
    sigle, année, rang) — **différent du stock repris**
    (« AMM-BJ-2022-0188 ») : à revoir avec l'ABMed, et à rendre
    paramétrable si elle garde son format.
  - **Validité** : délivrance, celle des réglages à compter de la signature
    (veille de la date anniversaire) ; renouvellement, à la suite de la
    période précédente s'il est signé avant l'échéance, sinon à la
    signature (hypothèse de travail, à relire avec l'ABMed). Le produit
    déclaré entre au référentiel à la signature (substances, fabricant,
    présentations).
  - **Vie d'une autorisation** (`vie_autorisation`, ajout seul) : chaque
    changement s'inscrit, daté, avec l'acte qui le fonde ; le prix est une
    valeur datée par décision, jamais remplacée. Fiche produit : histoire
    et prix en vigueur.
  - **Répertoire public** (`/medicaments`, `/medicaments/[numero]`, sans
    compte) : vue `repertoire_public`, autorisations de produits publiées,
    ce qui est public seulement ; recherche par nom, substance, titulaire,
    numéro ou code ATC, sans accents ni casse ; filtres en vigueur ou
    suspendus (par défaut), en vigueur, suspendus, retirés ou expirés. Le
    stock saisi au référentiel est public, comme il l'était.
  - Modèles `decision_amm`, `decision_renouvellement`, `decision_variation`,
    `decision_prix` (`infra/modeles/`, **à publier dans chaque instance**).
- **10/12/2026** (lot 3, #58e) : **mesures sur une AMM et échéances**
  (HO-PC-0011, EX-RS-P11.1/P11.2, ARB-RS-05 ; migration 0029).
  - **Une mesure est un dossier** de la fonction rs, famille `mesure` des
    réglages : chaque type dit la mesure qu'il décide (`mesure` :
    suspension, retrait, levée) et suit son circuit, paramétrable —
    l'instruction, le refus et la phase contradictoire que la procédure ne
    décrit pas se règlent là, sans code (ARB-RS-05). Circuit d'exemple
    `homologation-mesure` (examen par le service : proposer ou classer sans
    suite ; édition, signature ou renvoi, notification et publication) et
    types d'exemple (suspension, retrait, levée, arrêt de commercialisation
    à la demande du titulaire), posés par `pnpm homologation:exemple --
    --reglages` si les réglages n'en ont aucun.
  - **Ouverture d'office** : fiche de l'AMM → « Suspendre ou retirer » /
    « Lever la suspension ou retirer » → `/dossiers/mesure`, réservé au
    droit `homologation.mesures` (**à accorder dans chaque instance**).
    Canal `office` : ni demandeur ni redevance, origine obligatoire (service,
    instance, signalement), déposée à l'ouverture, l'étape initiale franchie
    aussitôt. Les représentants du titulaire suivent le dossier comme pour
    une demande reçue sur papier (contradictoire). Au portail, seuls les
    types de mesure « en ligne » apparaissent (arrêt de commercialisation).
  - **Une seule mesure en cours par AMM** ; chacune ne vise que certains
    statuts (suspension : en vigueur ; retrait : en vigueur, suspendue ou
    échue ; levée : suspendue). Si le statut change avant la signature
    (suspension arrivée à son terme…), l'acte est bloqué et la fiche le dit :
    renvoyer au rédacteur ou classer sans suite.
  - **Acte** : même parcours que les autres actes (édition → parapheur →
    notification et publication), effet à la signature. Suspension et
    retrait exigent une motivation (elle figure dans l'acte) ; la suspension
    a une durée en mois, ou court jusqu'à sa levée. Modèles
    `decision_suspension`, `decision_retrait`, `decision_levee`
    (`infra/modeles/`, **à publier dans chaque instance**). La levée rend
    l'AMM en vigueur, ou échue si son terme est passé pendant la suspension.
  - **Échéancier** (`traiterEcheancesAutorisations`, chaque jour) : fin d'une
    suspension le lendemain de son dernier jour ; AMM en vigueur échue le
    lendemain de son terme (hypothèse de travail, à confirmer avec l'ABMed :
    pas de délai de grâce) ; alertes aux représentants du titulaire aux
    seuils des réglages (`alertes_expiration`), une fois par seuil et par
    échéance (table `alerte_expiration`, ajout seul), la plus pressante
    seulement si plusieurs seuils sont atteints le même jour, aucune tant
    qu'un renouvellement est en cours. Chaque changement s'inscrit à
    l'histoire de l'AMM (`fin_suspension`, `expiration`) et au journal.
  - Non automatisé : la suspension au troisième avis avec réserve
    (EX-RS-P3.3) reste une mesure ouverte à la main.
- **10/12/2026** (lot 3, #58f) : **critère de sortie du lot 3**.
  **Parcours** (`tests/homologation-parcours.test.ts`, base réelle, rejoué
  en CI) : instance et mandats, dépôt d'une AMM et d'un renouvellement
  pendant une session de dépôt, instruction par les vraies fonctions
  (complétude, rendez-vous et réception des échantillons, évaluation
  administrative, experts, rapports, transmission), séance (convocations,
  déclarations, ouverture, avis, clôture, procès-verbal scellé), acte
  préparé, signé, publié ; AMM trouvée au répertoire public ; AMM du stock
  renouvelée sans interruption ; variation sur la nouvelle AMM, sa
  validité inchangée ; journal intact. Les modèles d'actes publiés sont
  ceux d'`infra/modeles/`. **Parcours navigateur** joué le 10/12/2026 sur
  la base de développement, sans erreur (session de dépôt ouverte dans
  les réglages, AMM du stock reprise au référentiel, comité d'experts créé
  dans l'administration : une seule séance par instance et par jour).
  Rappels : une AMM ne se dépose que pendant une session de dépôt
  (`sessions: true`) ; la commission reconnaît ses dossiers par
  `instance.role_secretariat`.
- **10/12/2026** (lot 4, #76a) : **cas de vigilance** (migration 0030,
  `modules/vigilance/`). La vigilance de l'ABMed n'est pas encore
  cartographiée (VIG-10, sprint 0) : ce qui suit est une **hypothèse de
  travail à revoir avec l'ABMed**, et tout ce qui peut varier est un réglage.
  - **Table propre** `cas_vigilance` (pas le cœur dossier + circuit : un cas
    n'a ni déposant ni décision) ; contenu en **versions immuables**
    (`cas_version` : déclaration, compléments du déclarant ou de l'agence,
    E2B), évaluations et gestes en ajout seul, réception figée, cas fusionné
    ou non retenu définitif. Éléments ICH E2B(R3) ; gravité selon ICH E2A ;
    critères minimaux d'un cas valide selon ICH E2D (affichés, pas
    bloquants) ; codage MedDRA facultatif (licence à obtenir).
  - **Entrées** : formulaire public sans compte (numéro « VIG AAAA-NNNN »
    et code de suivi, dont seule l'empreinte est gardée ; cinq envois par
    heure et par adresse ; piège à robots), saisie par un agent (courrier,
    courriel, téléphone, sur place, fiche), portail du titulaire (avec une
    représentation de l'organisation).
  - **Circuit** : à trier → (information demandée) → évaluation → clos ;
    non retenu ou fusionné (doublon) au tri. Délais en jours calendaires
    (réglages `parametre_vigilance` : tri 2 j, évaluation 7 j si grave,
    30 j sinon, réponse du déclarant 15 j ; doublons cherchés sur 30 j) ;
    l'échéancier prévient une fois d'un tri ou d'une évaluation en retard.
    L'évaluation porte sur la **dernière version** (revérifiée) : chaque
    effet codé, chaque couple produit suspect × effet imputé (catégories
    OMS-UMC par défaut, modifiables) ; la clôture l'exige ; une information
    nouvelle rouvre un cas clos.
  - **Données personnelles** : nom et coordonnées du déclarant visibles du
    seul trieur et des évaluateurs ; jamais au journal, dans une
    notification ni dans un échange E2B.
  - **Droits nouveaux, à attribuer** : `vigilance.lire`, `vigilance.saisir`,
    `vigilance.trier`, `vigilance.evaluer`, `parametrage.vigilance`. Un
    évaluateur évalue les cas qui lui sont désignés (ou qu'il prend), ou
    ceux de qui il supplée. Réglages publiables, exportables avec le reste
    du paramétrage.
- **10/12/2026** (lot 4, #76b) : **écrans des cas**. Page publique
  `/declarer` en quatre temps (vous êtes, le médicament, l'effet, vous
  recontacter ; mots du public, pas ceux d'ICH) et son suivi
  `/declarer/suivi` ; liens depuis la connexion, le guichet des signalements
  et le répertoire des médicaments. Côté agence : liste `/vigilance/cas`
  (compteurs, filtres, échéance en clair), saisie structurée, fiche (tri,
  doublons et rattachement, désignation, évaluation : gravité, terme et
  code MedDRA par effet, tableau d'imputabilité, avis ; clôture ; versions
  et historique), « ajouter une information », réglages
  `/parametrage/vigilance` (brouillon, publication). **Portail du
  titulaire** `/mon-espace/vigilance` : il voit ce qu'il a déclaré, et ce
  que ses collègues ont déclaré s'il représente le titulaire sans
  restriction de produits ; il ne lit ni l'évaluation ni ce que l'agence a
  recueilli ailleurs ; une **demande d'information** lui est montrée (motif
  compris : le libellé du tri le dit) et il en est prévenu par une
  notification sans contenu ; sa réponse devient une version nouvelle.
- **10/12/2026** (lot 4, #76c) : **MAPI et comités** (migration 0031,
  `modules/vigilance/comites.ts`, `points.ts`). Hypothèses de travail à
  revoir avec l'ABMed, toutes en réglages :
  - **Investigation d'une MAPI** (`investigation_mapi`) : ouverte par le tri
    ou l'évaluateur du cas sur une MAPI valide en cours d'évaluation, une à
    la fois, confiée à un enquêteur (agent) prévenu ; rapport attendu sous
    7 j (`delais.investigation_jours`), escaladé une fois par échéance ;
    rapport structuré (vaccination, vaccins et lots, chaîne du froid,
    pratiques, même lot, prélèvements, constats, **hypothèse de
    l'enquêteur**, recommandations), immuable une fois rendu ; annulation
    motivée ; un autre enquêteur peut être désigné.
  - **Saisine d'une instance** (`saisine_comite`) : l'évaluateur soumet le
    cas, avec une question, à une instance **désignée dans les réglages**
    (`comites`, ex. CTVPS ; Paramétrage → Vigilance) ; son secrétariat est
    prévenu. Une saisine à la fois ; retirable tant que le cas n'est pas
    inscrit. Un cas n'est pas clos tant qu'une investigation ou une saisine
    est en cours (`empecheClore`).
  - **Séance** : le moteur des séances de l'homologation (0027) sert aussi
    les cas (`point_vigilance`) : inscription par le secrétariat,
    rapporteur (l'évaluateur, l'enquêteur ou un membre), convocations,
    déclaration d'intérêts (case par cas), quorum compté parmi les présents
    sans lien déclaré. **Les membres ne votent pas sur un cas** : le
    secrétariat arrête en séance l'avis de l'instance — classification
    (catégories MAPI OMS 2018 par défaut, `mapi.categories`), conclusion,
    recommandation — modifiable jusqu'à la clôture, qui l'applique au cas
    (l'évaluateur est prévenu) et le reprend au procès-verbal scellé ; un
    cas sans avis est reporté. Les membres ne lisent qu'un **résumé de
    délibération** (produits, lots, effets, âge et sexe, évaluation,
    investigation), jamais l'identité du patient ni du déclarant.
  - **Article devant un sigle** : `articles()` (commission-regles.ts) tire
    le genre du premier mot du nom de l'instance (« du CTVPS », « de la
    CNHPS ») ; les gestes du cas gardent le nom de l'instance pour
    l'historique.
  - **Parcours navigateur** joué le 10/12/2026 sur la base de
    développement : instance CTVPS créée et désignée dans les réglages,
    MAPI saisie, triée, investiguée, soumise, inscrite, avis arrêté, séance
    close, procès-verbal, avis sur la fiche ; aucune erreur.
- **10/12/2026** (lot 4, #76d, VIG-07, SUR-02) : **signaux et mesures**
  (migration 0032, `modules/vigilance/signaux.ts`, `signaux-regles.ts`,
  droit `vigilance.signaux`). Hypothèses de travail à revoir avec l'ABMed,
  toutes en réglages (`signaux` : avis préalable, avis possibles, mesures,
  prochain point de surveillance) :
  - **Signal** : rattaché à un **produit du référentiel** et à un effet
    (code MedDRA facultatif), numéroté « SIG AAAA-NN », d'origine
    notifications, PSUR, littérature, autre autorité, étude ou autre ;
    mené par un **pilote** (l'agent qui l'ouvre, ou un autre qui tient le
    droit), seul à le faire avancer. États : à valider → en analyse →
    (sous surveillance | soumis à une instance) → mesures en cours → clos
    (confirmé ou non). Ouvert depuis la liste ou **depuis un cas**
    (« Ouvrir un signal à partir de ce cas ») ; les cas valides s'y
    rattachent depuis le signal ou depuis leur fiche, se détachent avec un
    motif ; le constat du pilote est versionné à l'historique, jamais au
    journal.
  - **Avis d'une instance** : même moteur de séance que les cas
    (`saisine_comite.signal_id`, vue `objet_saisine`) ; les membres lisent
    produit, effet, origine, nombre de cas et constat. Si les réglages
    désignent une instance d'**avis préalable**, aucune mesure ne se décide
    sans son avis (par défaut : aucune, l'agence décide seule).
  - **Mesures** : celles des réglages, chacune d'une nature — suivie par la
    vigilance (lettre, RCP, restriction : mise en œuvre constatée par le
    pilote) ou **suspension / retrait d'AMM**, qui vise une AMM du produit
    et passe par l'homologation : le détenteur de `homologation.mesures`
    est prévenu (lien `/dossiers/mesure/signal/{id}`), ouvre le dossier de
    mesure prérempli (`demande_homologation.mesure_signal_id`, une seule
    fois, même AMM, même nature) ; le pilote est prévenu et ne constate la
    mise en œuvre qu'une fois l'AMM changée de statut (acte signé). Une
    mesure s'annule avec un motif, pas si son dossier est en cours.
    Échéance facultative ; l'échéancier prévient le pilote une fois du
    retard et du point de surveillance atteint.
  - **Parcours navigateur** joué le 10/12/2026 sur la base de
    développement : droit donné au rôle, signal ouvert depuis une MAPI,
    validé, trois cas liés, soumis au CTVPS et inscrit à la séance du
    17/12 ; second signal : lettre aux professionnels constatée, suspension
    d'AMM transmise, dossier RS-2026-00019 ouvert depuis le signal ; aucune
    erreur.
- **10/12/2026** (lot 4, #76d, VIG-09, EX-RS-P3.2, EX-RS-E3.10) :
  **rapports périodiques de sécurité (PSUR)** (migration 0033,
  `modules/vigilance/psur.ts`, `psur-regles.ts`, `psur-objet.ts`, droit
  `vigilance.psur`). Hypothèses de travail à revoir avec l'ABMed, toutes en
  réglages (`psur` : évaluation 60 j, compléments 30 j, réponse à
  l'homologation proposée 15 j, jours calendaires) :
  - **Rapport** (`rapport_periodique`, « PSUR AAAA-NNN ») : une AMM du
    référentiel (produit et titulaire en découlent), une période, une date
    de réception, un résumé (exposition, sécurité, conclusion du
    titulaire). Trois sources : **déposé au portail** par un représentant
    du titulaire (menu « Rapports périodiques », sous une représentation
    en cours), **reçu hors plateforme** (date et canal, saisi par
    `vigilance.psur` ou `vigilance.saisir`), ou **transmis par
    l'homologation** au renouvellement.
  - **GED élargie** : `piece` et `envoi` portent désormais
    `objet_type` dossier | rapport_periodique ; les droits d'un objet
    passent par `ObjetPieces` (`modules/ged/objets.ts`) — dossier :
    inchangé ; rapport : la vigilance voit tout, le titulaire ses pièces
    partagées, dépôt tant que le rapport n'est pas évalué. Un rapport ne
    se conclut pas sans fichier.
  - **Évaluation** : l'évaluateur désigné (ou, sans désignation, tout agent
    du droit) conclut — bénéfice/risque inchangé, mise à jour du RCP
    (commentaire exigé ; le titulaire est invité à déposer une variation,
    aucune lettre générée en V1), ou **ouverture d'un signal** (origine
    « rapport périodique », pilote du droit des signaux) — ou demande des
    **compléments** : l'horloge s'arrête jusqu'à la réponse (portail, ou
    enregistrée par l'évaluateur), l'échéance recule du temps d'attente.
    Une évaluation ne se modifie plus (trigger). L'échéancier prévient une
    fois d'une évaluation en retard et relance une fois un titulaire
    silencieux.
  - **Renouvellement** : sur le dossier, l'encart « Rapport sur le dernier
    PSUR » ; l'agent qui y intervient choisit la pièce du dossier, la
    période et l'**échéance** de la réponse, pose sa question ; la
    dernière version est **copiée** (même empreinte, même analyse) sur un
    rapport ouvert pour l'occasion — pas d'accès croisé entre objets.
    Demande et réponse au journal du dossier et du rapport ; l'agent est
    prévenu de la réponse et la lit sur l'encart. Une seule demande
    ouverte par dossier.
  - **Portail** : le titulaire ne lit ni la question de l'homologation, ni
    le nom de l'évaluateur, ni les gestes internes (désignation, retard).
  - **Parcours navigateur** joué le 10/12/2026 sur la base de
    développement : droit donné, dépôt au portail avec fichier,
    compléments, réponse, mise à jour du RCP lue au portail ; rapport reçu
    par courrier puis signal ouvert ; PSUR transmis depuis le
    renouvellement RS-2026-00007 ; aucune erreur.
- **10/12/2026** (lot 4, #76e, VIG-06, SUR-02) : **alertes sur les
  produits de qualité inférieure ou falsifiés** (migration 0034,
  `modules/vigilance/alertes.ts`, `alertes-regles.ts`, droits
  `vigilance.alertes` — rédiger, transmettre, accusés hors plateforme,
  relancer — et `vigilance.alertes.diffuser` — diffuser, compléter,
  lever). Hypothèses de travail à revoir avec l'ABMed, toutes en réglages
  (`alertes`) : accusé attendu sous 2 jours calendaires ; mesures « retrait
  et rappel », « quarantaine », « information des professionnels et du
  public » ; catégories cochées d'office : officines, grossistes, dépôts,
  établissements de santé ; partenaires : douanes, OMS (GSMS), Ordre des
  pharmaciens.
  - **Alerte** (`alerte_qualite`, « AL AAAA-NN », numérotée dès le
    brouillon) : nature (typologie OMS), titre, produit tel qu'il circule
    (et produit du référentiel s'il est connu), lots, fabricant déclaré,
    constat, conduite à tenir, mesure, origine (signal, cas, signalement,
    surveillance, autre autorité…), note interne jamais publiée.
  - **Brouillon puis diffusion** : rien ne sort avant le geste de qui tient
    le droit de diffuser (prévenu de chaque brouillon). La diffusion fixe
    le public (page publique ou alerte interne), les catégories et, au
    besoin, les départements : chaque établissement actif visé devient un
    destinataire ; les comptes du portail qui représentent son
    organisation sont prévenus une fois (notification + courriel du
    résumé). Une alerte diffusée ne se modifie plus (trigger) : elle se
    **complète** (texte daté, publié) ou se **lève** (motif publié).
  - **Accusés** : au portail (menu « Alertes qualité »), par
    établissement, avec la **détention des lots** (aucun, quarantaine,
    retour, quantité facultative) — l'auteur est prévenu des lots
    détenus ; hors plateforme (téléphone, courrier, visite…), inscrits par
    l'agence avec date et canal. Les partenaires s'inscrivent à la main
    (canal, date de transmission), puis leur accusé. Un accusé ne se
    réécrit pas.
  - **Relances** : geste « Relancer » (établissements sans accusé qui ont
    un compte) ; l'échéancier relance une fois après l'échéance et prévient
    l'auteur du nombre d'établissements sans accusé, dont ceux à joindre
    hors plateforme. Pas de SMS ni de courriel à des adresses libres.
  - **Public** : `/alertes` et `/alertes/AAAA-NN`, sans compte, lus dans
    les vues `alertes_publiques` et `complements_alertes_publiques` (ni la
    note interne, ni l'origine, ni les destinataires) ; recherche par
    produit, lot ou numéro ; les alertes levées restent consultables.
    Liens depuis « Médicaments autorisés » et « Signaler ».
  - **Inspection** : les agents qui lisent l'inspection (ou ses
    signalements, ses importations) voient les alertes en lecture ; une
    alerte s'émet aussi depuis la fiche d'un signal.
  - **Parcours navigateur** joué le 10/12/2026 sur la base de
    développement : droits donnés au rôle, rédaction, diffusion au public
    et à six établissements, transmission aux douanes, accusé par
    téléphone, accusé au portail par le fabricant (lots en quarantaine),
    complément, pages publiques (bureau et téléphone), levée ; aucune
    erreur.
- **10/12/2026** (lot 4, #76f, VIG-08, TEC-06, TEC-07) : **échanges ICH
  E2B(R3) avec VigiFlow** (migration 0035, `modules/vigilance/e2b.ts`,
  `e2b-regles.ts`, `e2b-xml.ts`, `lib/xml.ts`, droit
  `vigilance.echanges` — le contrôle du nom d'un droit refuse les
  chiffres, d'où ce nom). **Par fichiers**, faute d'accès à VigiFlow :
  SIRI écrit le lot, l'agent le dépose dans VigiFlow, puis importe
  l'accusé qu'il rend. L'API de VigiFlow viendra à l'ouverture de
  l'accès ; le format ne changera pas.
  - **Aucune dépendance** : lecteur et écrivain XML maison
    (`lib/xml.ts`), qui refusent DOCTYPE et entités (pas d'XXE, pas de
    bombe d'entités) ; 4 Mo par fichier, 200 rapports par lot.
  - **Identifiants : hypothèses de travail**, en réglages (`e2b`) :
    expéditeur `BJ-ABMED`, destinataire `VIGIFLOW-BJ`, MedDRA 29.0, à
    confirmer avec l'OMS-UMC. Lot `BJ-ABMED-E2B-AAAA-NNNN`, message
    `<lot>-<rang>`, rapport `BJ-ABMED-AAAA-NNNN` (le numéro du cas, stable
    d'un envoi à l'autre : VigiFlow reconnaît le cas), accusé
    `BJ-ABMED-ACK-AAAA-NNNN`. Messages numérotés « E2B AAAA-NNNN ».
  - **Envoi** : un cas part quand sa dernière version est évaluée et que
    chaque effet porte un code MedDRA (E.i.2.1b) ; ni fusionné, ni non
    retenu. Bloqué tant que l'accusé du précédent envoi de la même
    version manque, ou si cette version est déjà acceptée (CA). Le
    rapport ne porte ni le nom du déclarant ni celui du patient (initiales
    seulement) ; l'avis de l'évaluateur va en H.4.
  - **Accusé de VigiFlow** : rattaché au lot par son identifiant (N.1.2) ;
    chaque rapport reçoit CA ou CR avec son motif ; un refus prévient
    l'évaluateur (sinon les détenteurs du droit) et ouvre « Corriger et
    renvoyer » : le rapport garde son identifiant, le lot en change.
  - **Lot reçu** (titulaire, autre centre) : chaque rapport crée un cas,
    à trier, ou complète le cas qui porte le même numéro
    mondial ou le même identifiant (nouvelle version, ou « rien de
    nouveau ») ; une annulation (C.1.11.1) ne touche pas au cas mais
    prévient trieurs et évaluateur. Un rapport illisible est refusé avec
    sa raison. Le nom du patient n'est gardé que s'il tient en initiales.
    SIRI écrit l'accusé à renvoyer à l'expéditeur (AA ou AE). Un même lot
    ne s'importe pas deux fois.
  - **Immuable** : fichiers, empreintes SHA-256 et accusés ne se réécrivent
    pas (triggers) ; chaque envoi, import, accusé et téléchargement est
    au journal. Écrans : « Échanges VigiFlow (E2B) » (à transmettre,
    import, messages), fiche d'un message, encart de la fiche du cas.
  - **Parcours navigateur** joué le 10/12/2026 sur la base de
    développement : droit donné au rôle, deux cas évalués et codés, lot
    préparé et téléchargé, accusé AE de VigiFlow (un rapport refusé,
    motif affiché, « Corriger et renvoyer »), lot d'un titulaire importé
    (un cas créé, un rapport refusé, accusé à renvoyer) ; bureau et
    téléphone ; aucune erreur.
- **10/12/2026** (lot 4, #76g) : **critère de sortie du lot 4**.
  **Parcours** (`tests/vigilance-parcours.test.ts`, base réelle, rejoué
  en CI) : déclaration publique sans compte (hospitalisation) et suivi par
  numéro et code ; tri (valide, grave, évaluatrice désignée) ; évaluation
  codée MedDRA avec imputabilité ; signal ouvert sur le cas, validé,
  mesure « Modification du RCP et de la notice » décidée puis constatée,
  signal clos (confirmé), cas clos ; envoi à VigiFlow : le lot écrit se
  relit, sans la base, en un contenu identique à la version envoyée
  (`memeContenu`), codage compris, sans l'identité de la déclarante ;
  accusé AA inscrit ; le même lot réimporté ne crée ni ne complète rien ;
  journal intact. Chaque étape a aussi son parcours navigateur (guichet
  public, fiche du cas, signaux, échanges E2B), joués sur la base de
  développement sans erreur ; pas de parcours navigateur d'un seul tenant.
- **10/12/2026** (lot 5, #5a ; TEC-06, TEC-07, PAR-06, REF-09) :
  **passerelle d'interfaces et API v1** (migration 0036,
  `modules/interfaces/`, `app/api/v1/`, droit `administration.interfaces`,
  écran Administration → Interfaces).
  - **Connecteurs** : un par système tiers (PNSP, VigiFlow, ANCQ, douanes,
    traçabilité, AMA), avec son sens, son mode (API, fichiers, service),
    son environnement (recette, production) et son état (prévu, ouvert,
    coupé). L'interrupteur coupe un connecteur seul, aussitôt, avec un
    motif ; un connecteur ne s'efface pas. **Écart à la maquette** : elle
    rangeait les changements dans le brouillon du paramétrage ; ici,
    réglages, ouverture et coupure prennent effet tout de suite et
    s'inscrivent au journal (action `interface`), car une coupure ne peut
    pas attendre une publication.
  - **VigiFlow** : seul connecteur ouvert d'office (en recette) ; coupé,
    il bloque la préparation d'un lot E2B et l'import d'un fichier.
  - **Jetons** : `siri_<pays>_<8>_<32>` ; seule l'empreinte SHA-256 est
    gardée, le jeton n'est montré qu'une fois et le journal n'en porte
    que le préfixe. Portées `repertoire.lire`, `referentiels.lire`,
    `alertes.lire`, à la fois sur le jeton et sur le connecteur.
    90, 180 ou 365 jours ; le renouvellement laisse l'ancien valable
    24 h ; la révocation exige un motif. Rien ne se repousse ni ne
    s'efface (triggers).
  - **API v1** : lecture seule, paginée (200 au plus), décrite en OpenAPI
    3.1 depuis les schémas zod (aucune dépendance). Ne sort que ce qui est
    publiable : AMM publiées, produits dont une AMM l'est, alertes
    diffusées ; ni courriel ni téléphone des organisations, ni responsable
    des établissements, ni conditions ni dossier des autorisations, aucune
    donnée de personne physique. Refus : 401 (jeton), 403 (connecteur
    coupé ou prévu, portée), 429 (limite par minute, réglable), 400
    (paramètre). **Chaque appel est inscrit** (`appel_api`, refus compris),
    sans modification possible ; l'adresse IP s'efface à douze mois
    (`purger_adresses_ip()`, désormais appelée par l'échéancier).
  - **Service sortant** (PNSP) : le test de connexion refuse les adresses
    internes ; le secret vit dans une variable d'environnement
    (`BJ_CONNECTEUR_<CODE>_SECRET`), jamais affiché ni exporté.
  - **Parcours navigateur** joué le 10/12/2026 sur la base de
    développement : droit donné au rôle, « Douanes » ouvert, jeton créé
    (affiché une fois), appels 200, 401 et 403 (hors portée), suivi des
    appels, coupure (403), réouverture ; bureau et téléphone ; aucune
    erreur.
- **10/12/2026** (lot 5, #5b ; GBT-SR03.02, OF-12, ACC-12, STR-03) :
  **pilotage** (`modules/pilotage/`, `/pilotage`, `/pilotage/tutelle`,
  droits `pilotage.lire` et `pilotage.tutelle`).
  - **Trajets** : un dossier (toutes fonctions), un cas de vigilance ou
    un signalement, avec ses passages d'étape (qui, quand, service). Ne
    comptent pas : les demandes encore en brouillon au portail, le passage
    du dépôt lui-même, les étapes « système », les cas fusionnés.
  - **Mesures** en jours ouvrés (calendrier du pays) ; l'horloge arrêtée
    (temps du demandeur) est montrée à part et ne compte pas dans le délai
    de l'agence ; les cibles sont celles des circuits publiés ; seuil
    d'avertissement à 75 % dans les délais, comme la maquette.
  - **Niveaux** : fonction › procédure › étape › dossiers de l'étape ;
    procédures et étapes dans l'ordre du circuit publié (le dernier
    publié, sinon la dernière version). Filtres dans l'adresse : période
    (12 mois, année, trimestre, mois `mois:AAAA-MM`, 30 jours), voie,
    service, agent ; un filtre inconnu est ignoré.
  - **Écarts à la maquette** : un clic sur un dossier ouvre un **panneau
    du trajet** (étapes, délais, « Ouvrir la fiche ») plutôt que la fiche
    elle-même ; pas de « Relancer » manuel (l'échéancier relance déjà) ;
    l'export est un **CSV** (pas de .xlsx : pas de dépendance) ; la
    signature (DG) n'entre pas dans « Par personne », comme dans la
    maquette.
  - **Tutelle** : mêmes tableaux sans nom d'agent, sans objet de dossier
    ni lien vers la fiche ; l'export de la tutelle n'a pas de colonne
    « Agent ». `pilotage.lire` ouvre aussi la vue de la tutelle.
  - **Export** : la vue à l'écran (mêmes filtres), par dossier ou par
    passage d'étape, inscrit au journal (`export`, entité `pilotage`).
- **10/12/2026** (lot 5, #5b, suite ; GBT-SR02.02, SR03.02, SR03.04,
  SR05.07, SR09.08, offre § 2.5 et § 6) : **preuves GBT, indicateurs de
  l'offre, rapports PDF, établissements publics** (migration 0037, droit
  `pilotage.preuves`).
  - **Preuves GBT** (`/pilotage/gbt`, menu « Preuves GBT ») : six
    indicateurs (SR02.02, SR03.02, SR03.04, SR05.07, SR09.08 et PERF,
    « chaque fonction suit ses performances »). Pour chacun, ce que SIRI
    montre (constat lu en base, liens vers les écrans que la personne peut
    ouvrir) et **ce qui manque** ; « prêt » quand rien ne manque. SR02.02
    exige des étapes franchies dans l'année ; SR03.04, la procédure signée
    de la voie de confiance, **versée par l'agence**.
  - **Pièces versées sur un indicateur** : la GED accepte un troisième
    objet, `indicateur_gbt` (numéro « GBT SR03.04 »). Qui pilote les voit ;
    verser exige `pilotage.preuves` ; **pièces internes d'office** (la base
    le refuse autrement), sans choix de visibilité à l'écran.
  - **Étapes « fin »** : l'arrivée à une étape finale, inscrite par le
    moteur, ne compte ni comme décision (SR02.02) ni comme acte (ind. 17).
  - **Indicateurs de l'offre** calculés par SIRI (§ 6, n° 17 à 39 ; les
    autres ont leur source hors de SIRI) ; cibles de l'offre, sinon
    « référence à fixer au cadrage ». Une lettre de suites partie avant la
    fin prévue de la mission compte pour zéro jour.
  - **Rapports PDF** (Gotenberg) : **mensuel** (comité ad hoc,
    `/pilotage/rapport`, dernier mois terminé par défaut) et
    **trimestriel** (tutelle, `/pilotage/tutelle/rapport`, dernier
    trimestre terminé) ; **dossier de preuves** (`/pilotage/gbt/export`,
    pièces versées avec leur SHA-256). Le rapport de la tutelle **ne nomme
    ni agent ni dossier**, pas même son producteur. Chaque production est
    journalisée (`export`, entités `rapport_pilotage` et `preuves_gbt`,
    empreinte et taille) ; les rapports de pilotage de l'année font la
    preuve PERF. Sans Gotenberg : message en français (503).
  - **Établissements agréés** (`/etablissements`, sans compte) : la vue
    `etablissements_publics` (0037) — établissement actif, licence ou
    agrément valide, sans responsable ni coordonnées ; une autorisation
    échue au jour du pays ne s'affiche plus.
  - **CSS** : la classe `.pc` des pastilles débordait sur les cartes de
    pièces de la GED (titres longs hors de la carte) ; réservée désormais
    à `.doc-k.pc`.
  - **Parcours navigateur** joué le 10/12/2026 : menu, 3/6 puis 4/6 prêts
    après versement d'une procédure sur SR03.04, sans bouton de versement
    sans le droit ; les cinq PDF produits en 1 à 1,6 s, indicateur inconnu
    en 404 ; page publique sur bureau et téléphone, sans erreur.
- **10/12/2026** (lot 5, #5c ; REF-08, critère de sortie « reprise
  réconciliée à 98 % ») : **reprise des données** (migration 0038,
  `modules/reprise/`, droit `administration.reprise`, écran
  Administration → Reprise des données).
  - **Écart à la maquette** : elle mettait trois chiffres et un bouton
    « Rapport de reprise » dans l'écran Exploitation ; la reprise a ici son
    propre écran (chiffres repris : AMM reprises sur le total, établissements,
    anomalies à corriger, plus le taux de réconciliation et sa cible).
  - **Deux natures** : stock d'AMM et produits ; établissements et leurs
    licences ou agréments. Fichier CSV tiré du tableur ou de l'ancienne base
    (UTF-8 ou Windows-1252 d'Excel, « ; », « , » ou tabulation, 4 Mo,
    20 000 lignes) ; en-têtes reconnus par leurs libellés usuels ; modèle
    téléchargeable. Pas de dépendance nouvelle (pas de lecture .xlsx :
    « Enregistrer sous CSV »). Les **dossiers en cours** ne sont pas repris
    par fichier : ils entrent comme demandes reçues hors plateforme.
  - **Analyse d'abord, sans rien écrire** ; puis reprise confirmée. Chaque
    ligne a un sort : **reprise**, **déjà dans SIRI** (mêmes valeurs,
    numéro comparé sans casse ni espaces) ou **écartée** avec sa raison.
    **Le fichier n'écrit jamais par-dessus SIRI** : un numéro déjà inscrit
    avec d'autres valeurs est écarté, les deux valeurs nommées. Un doublon
    exact suit le sort de la première ligne ; deux lignes d'un même numéro
    aux valeurs différentes sont toutes écartées. Une ligne déjà dans SIRI
    n'écrit rien : ses avertissements de lecture tombent.
  - **Ce que crée la reprise** : produit, substances, présentation,
    fabricant, AMM publiée (date de délivrance, sinon jour de la reprise) ;
    titulaires et fabricants absents créés (pays non renseigné : Bénin, avec
    un avertissement pour corriger la fiche). Établissement rapproché d'un
    établissement inscrit sur nom et commune (fiche inchangée, signalé),
    sinon créé. Listes (forme, voie, catégorie, unités) rapprochées par code
    ou libellé ; hors liste : avertissement (forme, voie) ou ligne écartée
    (catégorie).
  - **Lot de reprise immuable** (`lot_reprise`, `ligne_reprise`, triggers
    d'ajout seul) : fichier source gardé tel quel (S3, SHA-256), une ligne
    de rapport par ligne du fichier, journal `reprise` en dernier. Une seule
    reprise à la fois (verrou). Rapport CSV de l'analyse et de chaque lot ;
    source par URL signée de 60 s, journalisée (`telechargement`).
  - **Réconciliation** = lignes du fichier présentes dans SIRI avec les
    mêmes valeurs, relues après écriture ; l'état d'ensemble compte chaque
    numéro une fois, sur sa dernière lecture, tous lots confondus. « À
    corriger » : numéros dont la dernière lecture est écartée.
  - **Parcours navigateur** joué le 10/12/2026 (fichiers fictifs) : stock
    d'AMM Windows-1252 (6 reprises, 3 déjà, 4 écartées, 3 organisations
    créées), établissements (5 reprises, 2 écartées), second passage du même
    stock (9 déjà, sans avertissement parasite), rapports, source, AMM au
    répertoire public, téléphone ; sans erreur.
- **10/12/2026** (lot 5, #5d ; maquette `adm-support` ; EXP-02, EXP-03,
  OF-11, OF-14, TEC-16, DON-02, STR-01, STR-04) :
  **support et usages** (migration 0039, `modules/support/`, droit
  `administration.support`, écran Administration → Support et usages).
  - **Demandes de support** : tout compte, agent ou usager, signale un
    problème ou pose une question depuis l'en-tête (bouton « message »,
    l'écran d'où il vient est joint sous forme de gabarit, sans
    identifiant). Numéro `SUP-0001`, priorité choisie par son effet
    (bloquant, majeur, mineur, question), échanges, prise en charge,
    résolution, réouverture par l'auteur. Le support (droit
    `administration.support`) voit toutes les demandes ; l'auteur, les
    siennes ; les autres : 404. Notifications : au support à chaque
    demande, message ou réouverture ; à l'auteur à chaque réponse ou
    changement d'état.
  - **Engagements** (réglage, journalisé) : heures ouvrées du support,
    délais de prise en charge et de résolution par priorité, comptés en
    heures ouvrées sur le calendrier des jours fériés, fin de la garantie.
    Par défaut : prise en charge sous 4 h ouvrées (bloquant) et 2 jours
    ouvrés (majeur) ; résolution sous 1 et 5 jours ouvrés jusqu'au
    30/04/2027 ; après la garantie, plus d'échéance de résolution.
  - **Adoption par fonction** : part des dossiers tenus dans SIRI, mois par
    mois ; SIRI compte les siens, le support déclare le volume traité hors
    SIRI (« hors ? » tant qu'il n'est pas déclaré). **Fin du papier** par
    fonction : date après laquelle la cible est 100 %.
  - **Satisfaction (SUS)** : une campagne à la fois, proposée dans « Mes
    tâches » ; dix affirmations, échelle de 1 à 5. **Écart assumé** : seuls
    les totaux sont gardés (réponses par affirmation additionnées, nombre
    de répondants) ; la participation ne retient que le compte, pour ne pas
    répondre deux fois. Le score ne s'affiche qu'à partir de 5 réponses.
  - **Mesure d'audience** hébergée dans l'instance : balise `/api/usages`
    (publique, sans cookie) qui ne transmet que le gabarit de l'écran
    (`/support/:n`), l'espace et la durée de chargement ; compteurs par
    jour. **Écart assumé** : publique, elle peut être gonflée ; elle ne
    compte que des écrans, jamais des personnes.
  - **Saisie unique** : fiches de référentiel probablement saisies deux
    fois (même nom, même titulaire, même commune), à ouvrir pour corriger.
  - **Registre des traitements** (DON-02) : une ligne par traitement
    (finalité, base légale, données, destinataires, conservation, analyse
    d'impact), mise à jour journalisée, jamais effacée (trigger).
    Conservation et bases légales **à préciser avec l'ABMed**.
  - **Liens des notifications** sous forme de chemin
    (`/administration/support/SUP-0001`) : le contrôle du lien refuse `?`
    et `=`.
  - **Parcours navigateur** joué le 10/12/2026 : engagements, volume
    déclaré, fin du papier, campagne et réponse, demande d'un usager prise
    en charge, échangée et résolue, registre, téléphone ; sans erreur.
- **10/12/2026** (lot 6, #6a) : **socle
  des démarches des six autres fonctions** (LI, MC, LT, CT, LR, NRS ;
  migration 0040, `modules/demarches/`, droit `parametrage.demarches`).
  - **Types de démarches** en réglages versionnés (même écran que
    l'homologation) : fonction, libellé, effet attendu de la décision,
    parties (organisation, établissement, produit : requise, facultative,
    aucune), champs du formulaire, pièces attendues, circuit, ouverture
    (en ligne par l'usager, à l'agence, d'office). L'effet n'est encore
    qu'**annoncé** : il s'appliquera fonction par fonction (#6b et suivants).
  - **Droits** par fonction : `licences`, `marche`, `laboratoire`, `essais`,
    `liberation`, `systeme`, chacun `.lire` et `.ouvrir` ; nouvelles
    familles dans `FAMILLES_DROITS`. Écran `/fonctions/[fn]` pour qui lit
    la fonction ; menu « Autres fonctions ».
  - **Ouverture** : au portail, sous une représentation, formulaire et pièces
    à compléter puis dépôt (le déclencheur « démarche déposée » fait avancer
    le circuit) ; à l'agence, reçue sur papier (canal `hors_plateforme`,
    complétée et déposée par l'agent) ou d'office (formulaire complet à
    l'ouverture, le circuit part aussitôt). À l'agence, **l'organisation se
    déduit de l'établissement** choisi quand elle n'est pas donnée. Une même
    démarche ne s'ouvre pas deux fois sur un établissement tant que la
    première est en cours.
  - **Représentants** : comme pour l'homologation, la représentation d'une
    organisation suit tous ses dossiers, ceux reçus sur papier compris ;
    l'usager ne complète que les démarches ouvertes au portail.
  - **Exemple fictif** : `pnpm demarches:exemple` crée les rôles (agent de
    chaque fonction, avec leurs droits), publie un circuit par fonction et,
    avec `--reglages`, les types d'exemple. Journal : `demarche`
    (ouverture, formulaire, dépôt).
  - **Parcours navigateur** joué le 10/12/2026 : transfert reçu sur papier
    (organisation déduite), campagne de prélèvement d'office, ouverture d'un
    établissement en ligne (5 pièces jointes, dépôt) ; sans erreur.
- **10/12/2026** (lot 6, #6b) : **la décision des démarches LI s'applique
  au référentiel** (migration 0041, `modules/demarches/decisions.ts` et
  `decision-regles.ts`, encart du dossier `composants/demarches/decision.tsx`).
  - **Qui délivre** : qui tient l'étape où le circuit attend la décision,
    c'est-à-dire l'étape dont une suite suit le nouveau déclencheur
    `decision_accordee` (« Décision accordée »). Personne d'autre (404).
    Un type dont l'effet s'applique exige cette suite dans son circuit
    (`circuitPret`) ; les circuits d'exemple v2 la portent (« Signer
    l'autorisation », « Viser l'autorisation »). Un dossier ouvert sur la v1
    reste sur la v1 : sa signature ferme le circuit sans rien appliquer.
  - **Ce qui change**, dans la même transaction, effet par effet :
    ouverture → établissement inscrit et licence d'exploitation ; transfert →
    nouvelle adresse, licence en vigueur retirée et remplacée ; fermeture →
    établissement fermé, licences, agréments et autorisations d'importation
    de l'établissement retirés ; licence du pharmacien responsable →
    responsable inscrit, agrément remplacé ; autorisation d'importation →
    produits retenus ou écartés (motif obligatoire si un produit est écarté),
    autorisation délivrée à l'organisation.
  - **Valeurs proposées** depuis le formulaire du demandeur, corrigées au
    besoin par l'agent ; date d'effet jamais dans le futur. La décision
    s'inscrit une fois (`decision_demarche`, ni modifiée ni effacée) ;
    chaque délivrance ou retrait s'écrit dans `vie_autorisation` avec la
    décision (`decision_id`).
  - **Acte délivré** réglable par type (Paramétrage → Démarches : libellé,
    sigle, validité en mois, vide = sans terme), par défaut : licence
    d'exploitation `LE` sans terme, agrément `AGR` sans terme, autorisation
    d'importation `AI` 6 mois (hypothèses de travail, à confirmer avec
    l'ABMed). Numéro `BJ-{sigle}-AAAA-NNNN` ; un numéro déjà pris (référentiel
    repris) est sauté.
  - **Produits à importer** (`ligne_importation`) : déclarés avant le dépôt
    (cent au plus), chacun rapproché d'une AMM du référentiel (en vigueur,
    suspendue, retirée, expirée, inconnue, sans AMM) ; seule une AMM en
    vigueur est cochée d'office. Figés au dépôt, même en base ; la retenue
    s'inscrit une fois.
  - **Inspection** : un contrôle à l'importation qui cite une autorisation
    délivrée par SIRI affiche les produits qu'elle a retenus, à rapprocher
    des lots présentés.
  - Journal : `demarche` (`decision`, `ligne_ajoutee`, `ligne_retiree`).
  - **Parcours navigateur** joué le 10/12/2026 : demande en ligne de
    l'importateur (trois produits : AMM en vigueur, suspendue, sans AMM),
    dépôt, examen, visa (BJ-AI-2026-0001, deux produits écartés), puis
    demande de contrôle citant l'autorisation, vue de l'inspection ; sans
    erreur.
- **10/12/2026** (lot 6, #6c) : **surveillance du marché et laboratoire**
  (migration 0042, `modules/demarches/laboratoire.ts` et
  `laboratoire-regles.ts`, encarts `composants/demarches/laboratoire.tsx`).
  - **Prélèvements** d'une campagne (`prelevement`) : inscrits à l'étape où
    le circuit attend le déclencheur `prelevements_confies` ; lieu ou
    établissement obligatoire, date jamais dans le futur, AMM rapprochée du
    référentiel. Code `P-01`… Retirer un prélèvement : seulement tant qu'il
    n'est pas confié (`retire_le`, rien ne s'efface).
  - **Confier au laboratoire** ouvre d'office une demande d'analyse LT
    (`ouvrirDemarcheTx`, droit vérifié côté campagne), avec produit, lot,
    échantillons et essais (texte par défaut modifiable). La campagne passe
    à « Analyses » quand chaque prélèvement actif est confié, puis aux
    conclusions quand chaque analyse est rendue (`analyses_rendues`).
  - **Demande d'analyse** (`analyse_laboratoire`) : réception (étape du
    circuit), rangement (échantillothèque), puis résultat inscrit par le
    laboratoire de l'agence, ou analyse confiée à un **laboratoire
    partenaire** (organisation de type laboratoire ou partenaire, avec ses
    représentants). Le partenaire répond depuis son portail (« Analyses
    demandées », `/mon-espace/analyses`) : certificat joint obligatoire, sauf
    « analyse impossible ». L'agence valide et rend : le résultat revient à la
    campagne et ne change plus (triggers de 0042). Résultat impossible : rendu
    d'office. Une demande d'analyse s'ouvre aussi seule (dossier d'origine
    facultatif).
  - **Retrait de lot** : un prélèvement non conforme rendu propose « Décider
    un retrait de lot », qui préremplit une alerte qualité (titre, produit,
    lot, constat, origine « surveillance du marché »).
  - **Échantillothèque** sur l'écran Laboratoire : demandes d'analyse et
    échantillons reçus à l'homologation, emplacement et état.
  - Droits `marche.lire|ouvrir`, `laboratoire.lire|ouvrir` ; le partenaire
    n'agit que sous une représentation en cours
    (`peutRepondrePourLaboratoire`). Notifications au partenaire (lien vers
    son portail) et à l'agence (réponse, résultat rendu).
  - Circuits d'exemple v2 (campagne, analyse) portent les déclencheurs ;
    `pnpm demarches:exemple -- --mettre-a-jour` les publie.
  - Journal : `demarche` (`prelevement`, `prelevement_retire`,
    `prelevement_confie`, `prelevements_termines`, `echantillons_ranges`,
    `analyse_confiee`, `resultat`, `resultat_rendu`).
  - **Parcours navigateur** joué le 10/12/2026 : campagne lancée, deux
    prélèvements, deux analyses ouvertes ; l'une confiée au laboratoire
    partenaire qui dépose son certificat et répond « non conforme » au
    portail, l'autre analysée par l'agence (« conforme ») ; résultats rendus,
    campagne aux conclusions, alerte de retrait préremplie, échantillothèque ;
    sans erreur.
- **10/12/2026** (lot 6, #6d–#6f) : **essais cliniques, libération de lots,
  textes réglementaires** (migration 0043, `modules/demarches/essais.ts`,
  `essais-regles.ts`, `registres.ts`, encarts `composants/demarches/essai.tsx`
  et `EncartLot`, pages publiques `/essais` et `/textes`).
  - La décision favorable s'applique, comme pour les licences, par le geste
    « Délivrer » de qui tient l'étape où le circuit attend la décision
    (`decision_demarche`). Les valeurs proposées viennent du formulaire du
    demandeur ; l'agent les corrige au besoin (un type publié avant ces
    réglages n'a pas tous les champs : titre public, produit, pathologie, fin
    prévue se saisissent alors à la décision).
  - **Essais (CT)** : l'autorisation (ou l'autorisation **en urgence**, type
    `essai_urgence`, terme obligatoire) inscrit l'essai au registre
    (`essai_clinique`, numéro `BJ-EC-AAAA-NNNN`). Une **modification
    substantielle** (essai choisi parmi ceux du promoteur, avant/après sur
    sites, participants, fin prévue) et le **rapport final** (fin non
    antérieure à l'autorisation, résultats publiés, essai archivé)
    s'inscrivent dans son histoire (`evenement_essai`, ajout seul).
    Suspendre, lever la suspension, retirer l'autorisation : depuis la fiche,
    droit `essais.registre` (`peutTenirRegistreEssais`), motif et date
    obligatoires, promoteur prévenu.
  - **Événements indésirables graves** : un cas de vigilance grave se
    rattache à l'essai (`eig_essai`) ; il se détache avec un motif, jamais ne
    s'efface ; la fiche du cas dit « Survenu dans l'essai … » (lien vers le
    dossier pour qui lit la fonction CT).
  - **Lots (LR)** : à l'étape « Analyse », « Demander l'analyse du lot » ouvre
    d'office une demande d'analyse LT ; son résultat rendu fait avancer le
    lot (déclencheurs `analyse_conforme` / `analyse_non_conforme`). Le
    certificat (`lot_libere`, `BJ-CL-AAAA-NNNN`) dit s'il a été délivré
    après analyse ou sur protocole seul ; un lot ne se libère qu'une fois.
  - **Textes (NRS)** : ouverts d'office (rédaction → signature →
    publication), publiés au répertoire (`texte_reglementaire`) avec nature,
    référence unique, dates de signature et de publication, domaine,
    diffusion **publique** ou **interne** (documents qualité) ; un texte
    peut en abroger un autre (marqué abrogé, jamais effacé).
  - **Public** : `/essais` (recherche, état, fiche avec histoire ; ni
    investigateur ni conditions) et `/textes` (nature, en vigueur ou avec
    les abrogés) lisent les seules vues publiées (`essais_publics`,
    `evenements_essais_publics`, `textes_publics`). Les écrans de fonction
    affichent le registre des essais, les lots libérés et les textes publiés.
  - Immuabilité en base (triggers de 0043) : histoire des essais, lots
    libérés, champs figés des essais et des textes ; TRUNCATE refusé.
  - Messages de saisie en français même pour un champ absent
    (`z.string({ message })` dans `decision-regles.ts`).
  - Circuits d'exemple v3 (essai, urgence, rapport, lot, texte) ;
    `pnpm demarches:exemple -- --mettre-a-jour --reglages` les publie avec
    le type `essai_urgence`.
  - Journal : `essai` (`suspension`, `reprise`, `retrait`, `eig_rattache`,
    `eig_detache`) et `demarche` (`decision`).
  - **Parcours navigateur** joué le 10/12/2026 : essai reçu hors plateforme,
    déposé, instruit et autorisé (BJ-EC-2026-0001), EIG rattaché,
    suspension puis reprise ; lot de vaccin avec analyse au laboratoire
    (conforme) puis certificat BJ-CL-2026-0001 ; décision rédigée, signée,
    publiée ; registre et répertoire publics, téléphone compris ; sans
    erreur.
- **10/12/2026** (lot 6, #6g) : **critère de sortie du lot 6 atteint** — un
  dossier par fonction parcourt son circuit, dans
  `tests/demarches-parcours.test.ts` (base réelle) :
  - **LI** : ouverture d'officine, recevable → avis de l'Ordre → conforme →
    autorisation signée (BJ-LE), établissement passé actif ;
  - **MC et LT** : campagne de prélèvement ouverte d'office, prélèvement
    confié au laboratoire, analyse inscrite et rendue (le laboratoire clôt
    sa demande), la campagne avance seule puis se clôt « conforme » ;
  - **CT** : essai autorisé (BJ-EC) puis rapport final accepté, l'essai
    passe « terminé » au registre public ;
  - **LR** : protocole résumé conforme, certificat de libération (BJ-CL) ;
  - **NRS** : décision rédigée, signée, publiée au répertoire public.
  - Ensuite : aucun dossier en cours, chaque fonction compte au moins une
    démarche terminée sur 30 jours (`resumeFonction`), journal vérifié
    intact (`verifierJournal`).
  - Le lot 7 (ANMAPS) ne commence qu'avec l'accord de l'utilisateur.
- **10/12/2026** — **mise en ligne préparée** (préproduction de l'ABMed), à
  la demande de l'utilisateur (« Préparer en ligne ») ; guide pas à pas :
  `docs/mise-en-ligne.md`. Rien n'est encore en ligne : l'utilisateur crée
  le projet Supabase (Paris), loue le serveur, pose les adresses (GoDaddy),
  le projet Vercel et l'environnement GitHub `preproduction`.
  - **Répartition** : application sur Vercel (`vercel.json`, `cdg1`) ; base
    et fichiers sur Supabase (pooler en mode transaction, port 6543, pour
    l'application ; mode session, port 5432, pour les migrations, qui
    prennent un verrou de session) ; sur un serveur : Keycloak, Gotenberg,
    ClamAV, Caddy (HTTPS automatique) et l'échéancier
    (`infra/serveur/compose.yaml`).
  - **Secrets** : tirés au hasard sur le serveur par `infra/serveur/preparer.sh`
    (`.env` du serveur, `.env.vercel` à recopier dans Vercel), jamais dans
    le dépôt ni dans une conversation.
  - **Migration 0044** : sur Supabase, les rôles de son API (`anon`,
    `authenticated`, `service_role`) reçoivent d'office tous les droits sur
    ce que `postgres` crée dans `public`. 0044 les leur retire (tables,
    séquences, fonctions, et objets futurs) ; sans ces rôles, elle ne fait
    rien. `tests/mise-en-ligne.test.ts` le vérifie sur une base qui imite
    Supabase.
  - **Keycloak** : domaines de production tirés de ceux du développement
    (`scripts/keycloak-production.ts`, un test vérifie qu'ils sont à jour) ;
    valeurs propres à l'instance en repères `${NOM}`, remplacés à l'import.
    Console d'administration par tunnel SSH seulement ; depuis Internet,
    seule l'API d'administration des utilisateurs du domaine des agents
    répond (client `siri-comptes`). L'image construit elle-même
    l'extension (étape Maven, non jouée hors du serveur faute d'accès à
    Maven Central).
  - **Services par Internet** : Gotenberg derrière Caddy avec
    authentification de base (`https://siri:…@services…`, seule la
    conversion HTML → PDF répond) ; antivirus par un tunnel TLS 1.2 à clé
    partagée (stunnel, `tls-psk://siri:clé@services…:3311`,
    `modules/ged/antivirus.ts`). L'échéancier du serveur appelle
    `/api/taches` toutes les cinq minutes (plus de Vercel Cron).
  - **Initialisation sans secret dans la conversation** : workflow manuel
    « Exploitation » (`.github/workflows/exploitation.yml`, environnement
    GitHub `preproduction`) : lister et appliquer les migrations, créer le
    premier administrateur (identité Keycloak comprise : `pnpm amorcer` la
    crée quand le client de service est configuré, sinon dit de la créer à
    la main ; un échec Keycloak n'écrit rien dans SIRI), charger les
    réglages d'exemple, vérifier le journal. Les scripts d'exploitation ne
    demandent plus que `BJ_BASE_URL` (`baseDuScript`).
  - **Essayé ici** : pile du serveur jouée de bout en bout (domaines
    importés, adresses fermées, jeton du client de service, PDF protégé,
    antivirus par le tunnel avec EICAR, fausses clés refusées) ; scripts
    d'exploitation et `amorcer` contre le Keycloak de développement ;
    `preparer.sh` et la configuration qu'il produit relue par
    `lireConfigPays`.
- **17/12/2026** — **préproduction simplifiée : Vercel, Supabase, Resend,
  GitHub** (« Utilisons l'architecture simple vercel supabase resend
  github »), sans serveur. Choix de l'utilisateur, options recommandées :
  lien de connexion envoyé par SIRI, pièces « non analysées », PDF par
  Chromium dans Vercel. Guide : `docs/mise-en-ligne.md` ; l'architecture
  complète (Keycloak, Gotenberg, ClamAV, `infra/serveur`) reste celle de la
  production, guide renommé `docs/mise-en-ligne-serveur.md`.
  - **Connexion par lien** (instance sans `BJ_OIDC_*`, `modeConnexion` de
    `lib/pays.ts` ; le courriel est alors exigé) : `/connexion` demande
    l'adresse et l'espace, `/api/auth/lien` envoie un lien (Resend, SMTP)
    sans dire si l'adresse a un compte (agent : compte ouvert et actif ;
    usager : actif ou pas encore inscrit) ; une adresse, un lien par
    minute ; une connexion, dix liens par quart d'heure. Migration **0045**
    (`lien_connexion`) : seule l'empreinte SHA-256 du jeton (256 bits),
    quinze minutes, une fois, seul le dernier lien d'une adresse vaut ; ne se
    modifie que pour être utilisé, ne s'efface qu'expiré depuis un jour
    (`purger_liens_connexion()`, échéancier). Le lien ouvre
    `/connexion/lien`, qui ne connecte pas : c'est **Confirmer ma connexion**
    (POST) qui utilise le lien (les filtres de messagerie ouvrent les
    liens). Un usager nouveau donne son prénom et son nom
    (`/connexion/profil`, cookie signé de quinze minutes) avant que son
    compte naisse. Chaque session venue d'un lien a son propre `sid`
    (`lien-…`) : se déconnecter ferme celle-là. Journal : `connexion` et
    `refus_connexion` avec `mode: "lien"`. **Pas de double facteur** :
    acceptable avec des données fictives seulement ; la production garde
    Keycloak (TEC-05). Les routes Keycloak répondent 404 sans Keycloak ;
    l'administration des comptes et `pnpm amorcer` n'évoquent plus
    d'identité à créer.
  - **Antivirus** : `BJ_ANTIVIRUS=aucun` (accepté en production, choisi et
    visible dans la configuration) marque les versions « non analysée —
    Aucun antivirus sur cette instance. ». Les photos du relevé non
    analysées s'ouvrent et entrent au rapport, comme les pièces (elles
    étaient refusées).
  - **PDF** : `BJ_PDF=chromium` (exclusif de `BJ_GOTENBERG`) —
    `modules/documents/chromium.ts` (puppeteer-core 26.2.0 et
    @sparticuz/chromium 158.0.1, libres ; puppeteer-core 26.3.0, publié le
    jour même, a été écarté : pnpm l'avait ajouté d'office à
    `minimumReleaseAgeExclude`, retiré), mêmes réglages que Gotenberg sans
    PDF/A, aucun script exécuté, toute requête autre que `data:` bloquée
    (`tests/chromium.test.ts`, qui échoue sans ce blocage). Polices des
    gabarits incorporées (Liberation Sans et Serif, OFL,
    `modules/documents/polices/`), le Chromium sans serveur n'ayant
    qu'Open Sans. `convertisseurDuPays` choisit Gotenberg, Chromium ou rien.
    Chromium (73 Mo) n'est embarqué que dans six routes
    (`outputFileTracingIncludes` de `next.config.ts`, vérifié dans les
    traces du build) : `/api/taches`, les rapports, l'essai d'un modèle et
    `/api/documents/produire`, à qui `produireApres` confie la production
    après un geste (secret des tâches, `lib/secret-taches.ts`) ; une
    production manquée reste « en préparation » pour l'échéancier.
  - **Échéancier** : `.github/workflows/echeancier.yml`, toutes les cinq
    minutes, appelle `/api/taches` (secret `BJ_CRON_SECRET` et variable
    `BJ_ADRESSE` de l'environnement GitHub `preproduction` ; sans eux,
    l'appel est sauté). GitHub peut retarder l'appel de quelques minutes et
    suspend le workflow après 60 jours sans activité.
  - **CI** : le Chrome du runner sert aux tests du PDF (`SIRI_CHROMIUM`).
  - **Essayé ici** : tests du lien (base réelle, Postgres 16 local, Docker
    Hub refusant les images ce jour-là), de la configuration, de Chromium ;
    build et traces.
  - **Pooler de Supabase, mode session** (constaté en préproduction le
    17/12/2026) : derrière le pooler en mode transaction (port 6543),
    `/aujourdhui` restait sans réponse jusqu'au délai de 300 s (le pilote
    `postgres` envoie des requêtes à la suite sur une même connexion, ce
    que ce pooler ne suit pas ; `max_pipeline: 0`, qui l'empêcherait, casse
    `sql.begin`). En mode session (port 5432), la page répond en moins
    d'une seconde, mais le pooler plafonne à 15 clients
    (`EMAXCONNSESSION`) : `BJ_BASE_CONNEXIONS` (1 à 20, 5 par défaut) règle
    le pool de chaque instance, 2 sur Vercel. Suite complète éprouvée avec
    un pool d'une seule connexion : seul le dépôt d'une pièce bloquait (les
    destinataires lus hors de la transaction qui tenait la connexion),
    corrigé (`modules/ged/pieces.ts`). Les adresses en
    `db.<ref>.supabase.co` ne répondent qu'en IPv6 : ni Vercel ni GitHub
    Actions ne les joignent.
