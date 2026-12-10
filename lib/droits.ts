// Les droits que l'on peut donner à un rôle (Paramétrage → Rôles). Un droit
// ouvre un écran ou une action ; l'accès à un dossier dépend en plus de
// l'étape (rôle de l'étape, attribution, suppléance) : lib/autorisation.ts.

export const DROITS = {
  "administration.comptes": "Ouvrir, modifier et désactiver les comptes ; affectations et suppléances",
  "administration.roles": "Rôles, directions et droits",
  "parametrage.circuits": "Circuits, étapes, délais, relances et escalades",
  "parametrage.referentiels": "Nomenclatures et calendrier des jours fériés",
  "parametrage.modeles": "Modèles de documents (AMM, lettres, rapports, attestations)",
  "parametrage.inspection": "Grilles d'inspection, règle de conclusion, arbre de gravité, délais et barèmes de l'inspection",
  "parametrage.homologation": "Types de demande d'homologation, pièces, redevances, voies, avis, délais, pénalités, prix et sessions de dépôt",
  "homologation.representants": "Enregistrer les représentants des titulaires sur la foi de leur mandat, et y mettre fin",
  "homologation.quittances": "Enregistrer une redevance réglée à l'agence (quittance)",
  "homologation.signer": "Signer les actes de l'homologation : AMM, renouvellements, variations, prix, suspensions et retraits (directeur général)",
  "homologation.mesures": "Préparer la suspension, le retrait ou la levée de suspension d'une autorisation de produit",
  "parametrage.demarches": "Démarches des autres fonctions (licences, marché, laboratoire, essais, lots, textes) : types, circuits, formulaires, pièces attendues et effets",
  "parametrage.vigilance": "Délais, recherche des doublons, méthode d'imputabilité, instances saisies, avis et mesures des signaux de la vigilance",
  "vigilance.lire": "Consulter les cas de vigilance",
  "vigilance.saisir": "Enregistrer une déclaration reçue par courrier, téléphone ou fiche, et les informations complémentaires recueillies",
  "vigilance.trier": "Trier les déclarations (validité, doublons, informations demandées) et désigner l'évaluateur ; alerté des délais dépassés",
  "vigilance.evaluer": "Évaluer les cas : codage, gravité, imputabilité, avis, clôture",
  "vigilance.signaux": "Ouvrir et piloter les signaux : validation, analyse, cas rattachés, saisine d'une instance, mesures, clôture",
  "vigilance.psur": "Recevoir et évaluer les rapports périodiques de sécurité (PSUR) des titulaires : compléments, conclusion, réponse à l'homologation",
  "vigilance.alertes": "Rédiger les alertes sur les produits de qualité inférieure ou falsifiés ; les transmettre aux partenaires, inscrire les accusés reçus hors plateforme, relancer",
  "vigilance.alertes.diffuser": "Diffuser une alerte qualité (public, établissements visés), la compléter et la lever",
  "vigilance.echanges": "Échanger les cas au format E2B(R3) avec VigiFlow : préparer les envois, importer les lots reçus et les accusés de réception",
  "administration.instances": "Instances (commissions, comités) : secrétariat, quorum et mandats de leurs membres",
  "administration.interfaces": "Interfaces avec les systèmes tiers : ouvrir, régler et couper les connecteurs ; jetons des partenaires ; suivi des appels",
  "administration.reprise": "Reprendre le stock d'AMM et d'établissements tenu hors de SIRI (fichiers CSV) ; rapports de reprise et fichiers sources",
  "administration.support": "Support et usages : traiter les demandes de support, suivre l'adoption, la satisfaction et l'audience, tenir le registre des traitements",
  "journal.lire": "Consulter le journal d'audit et vérifier sa chaîne",
  "referentiels.lire": "Consulter produits, établissements, organisations et autorisations",
  "referentiels.modifier": "Saisir et corriger les référentiels",
  "licences.lire": "Licences et autorisations : consulter les démarches (établissements, licences, autorisations d'importation)",
  "licences.ouvrir": "Licences et autorisations : ouvrir une démarche reçue hors plateforme ou d'office",
  "marche.lire": "Surveillance du marché : consulter les campagnes, prélèvements, plaintes et retraits",
  "marche.ouvrir": "Surveillance du marché : ouvrir une campagne, une plainte ou une démarche reçue hors plateforme",
  "laboratoire.lire": "Laboratoire : consulter les demandes d'analyse, résultats et certificats",
  "laboratoire.ouvrir": "Laboratoire : ouvrir une demande d'analyse",
  "essais.lire": "Essais cliniques : consulter les demandes et le registre des essais",
  "essais.ouvrir": "Essais cliniques : ouvrir une démarche reçue hors plateforme",
  "essais.registre": "Essais cliniques : tenir le registre (suspendre, reprendre ou retirer un essai ; rattacher ses événements indésirables graves)",
  "liberation.lire": "Libération de lots : consulter les demandes et certificats de libération",
  "liberation.ouvrir": "Libération de lots : ouvrir une demande reçue hors plateforme",
  "systeme.lire": "Système réglementaire : consulter les textes, décisions et réclamations",
  "systeme.ouvrir": "Système réglementaire : ouvrir un texte, une décision ou une réclamation",
  "dossiers.lire_tous": "Consulter tous les dossiers, hors de ses étapes",
  "dossiers.ouvrir": "Ouvrir un dossier pour le compte d'un demandeur",
  "dossiers.attribuer": "Attribuer une étape à un agent",
  "documents.produire": "Produire un document depuis un modèle, hors des étapes du circuit",
  "documents.annuler": "Annuler un document émis (la vérification publique l'indique)",
  "inspection.lire": "Programme annuel et missions d'inspection, en lecture",
  "inspection.programmer": "Préparer le programme annuel, programmer et préparer les missions d'inspection",
  "inspection.inspecter": "Être désigné dans l'équipe d'une mission d'inspection",
  "inspection.relire": "Relire les rapports d'inspection soumis (chef de service, antenne régionale)",
  "inspection.valider": "Viser le programme annuel ; valider, renvoyer ou annuler les missions d'inspection ; approuver les rapports",
  "inspection.signer": "Signer le programme annuel, les lettres, certificats et décisions de l'inspection (directeur général)",
  "inspection.signalements": "Recevoir et instruire les signalements : recevabilité, cotation du risque, investigation, transmission des résultats",
  "inspection.importations": "Contrôler sur site les lots importés (contrôle technique à l'importation, marges de péremption)",
  "inspection.penal": "Proposer et consulter les suites pénales d'une inspection, et les pièces transmises (accès restreint)",
  "pilotage.lire": "Tableaux de pilotage et indicateurs (délais, volumes, retards, par service et par agent)",
  "pilotage.tutelle": "Tableaux de la tutelle : pilotage agrégé, sans nom d'agent ni objet de dossier",
  "pilotage.preuves": "Preuves GBT : verser les documents de l'agence pour l'évaluation de l'OMS (avec le droit du pilotage)",
} as const;

export type Droit = keyof typeof DROITS;

export const TOUS_LES_DROITS = Object.keys(DROITS) as Droit[];

export function estDroit(x: string): x is Droit {
  return Object.hasOwn(DROITS, x);
}
