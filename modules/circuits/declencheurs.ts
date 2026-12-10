import type { Fonction } from "@/modules/circuits/definition";

// Déclencheurs : un stade du travail métier qui fait franchir une suite du
// circuit d'elle-même, pour que l'agent n'ait pas à pousser le dossier à côté
// de son travail. Le module de la fonction dit quand chacun est atteint ; le
// paramétrage (Paramétrage → Circuits) choisit la suite qu'il fait franchir.
// Pur : lu par le moteur, l'écran de paramétrage et le module.

export type Declencheur = { code: string; libelle: string };

const DEPOT_DEMARCHE: readonly Declencheur[] = [
  { code: "demarche_deposee", libelle: "Démarche déposée : formulaire complet, pièces obligatoires jointes" },
];
// Décision favorable appliquée au référentiel depuis le dossier (« Délivrer »,
// modules/demarches/decisions.ts) : établissement inscrit, transféré ou fermé,
// licence, agrément ou autorisation d'importation délivrés.
const DECISION_DEMARCHE: Declencheur = {
  code: "decision_accordee",
  libelle: "Décision accordée : autorisation délivrée, référentiel mis à jour",
};

export const DECLENCHEURS: Partial<Record<Fonction, readonly Declencheur[]>> = {
  // Une mission couvre un ou plusieurs établissements : sauf le premier, un
  // stade n'est atteint que lorsque tous les établissements y sont parvenus.
  ri: [
    { code: "releve_commence", libelle: "Premier relevé reçu du terrain" },
    { code: "visites_closes", libelle: "Visite close dans chaque établissement" },
    { code: "preliminaires_remis", libelle: "Rapport préliminaire remis pour chaque établissement" },
    { code: "rapports_conclus", libelle: "Rapport soumis, conclusion retenue, pour chaque établissement" },
    { code: "rapports_diffuses", libelle: "Rapport diffusé pour chaque établissement" },
    { code: "plans_recus", libelle: "Réponse au plan d'actions reçue pour chaque établissement (ou aucun plan attendu)" },
    { code: "complement_demande", libelle: "Information complémentaire demandée à un établissement" },
    { code: "plans_acceptes", libelle: "Plan d'actions accepté pour chaque établissement (ou aucun plan attendu)" },
    { code: "inspections_closes", libelle: "Inspection close dans chaque établissement" },
  ],
  // Demande d'homologation : le demandeur la dépose quand ses pièces
  // obligatoires sont jointes et la redevance réglée (portail ou quittance) ;
  // puis chaque geste de l'instruction (modules/homologation/instruction.ts)
  // fait franchir la suite qu'il conclut, depuis l'étape où il se fait.
  rs: [
    { code: "demande_deposee", libelle: "Demande déposée : pièces obligatoires jointes, redevance réglée" },
    { code: "dossier_complet", libelle: "Examen de complétude : chaque pièce conforme" },
    { code: "questions_envoyees", libelle: "Questions envoyées au demandeur (horloge arrêtée)" },
    { code: "rejet_passages", libelle: "Insuffisances au dernier passage permis : rejet" },
    { code: "reponse_deposee", libelle: "Réponse du demandeur aux questions déposée" },
    { code: "rendez_vous_pris", libelle: "Rendez-vous de dépôt des échantillons fixé (ou aucun échantillon attendu)" },
    { code: "echantillons_conformes", libelle: "Échantillons reçus et conformes (ou aucun échantillon attendu)" },
    { code: "echantillons_refuses", libelle: "Échantillons non conformes : nouveau dépôt" },
    { code: "recevable", libelle: "Évaluation administrative : recevable, voie retenue" },
    { code: "experts_affectes", libelle: "Experts désignés" },
    { code: "evaluations_rendues", libelle: "Rapport transmis par chaque expert désigné" },
    // Commission (modules/homologation/commission.ts) : l'avis arrêté en
    // séance s'applique au dossier à la clôture de la séance, selon son sens.
    { code: "avis_favorable", libelle: "Avis favorable de l'instance (séance close)" },
    { code: "avis_reserve", libelle: "Avis avec réserve de l'instance (séance close) : réponse du demandeur attendue" },
    { code: "avis_ajourne", libelle: "Avis d'ajournement de l'instance (séance close) : compléments attendus" },
    { code: "avis_defavorable", libelle: "Avis défavorable de l'instance (séance close)" },
    { code: "reponse_avis_deposee", libelle: "Réponse du demandeur à l'avis de l'instance déposée" },
    // Actes (modules/homologation/actes.ts) : préparés depuis le dossier,
    // signés au parapheur, notifiés au titulaire et publiés au répertoire.
    { code: "acte_prepare", libelle: "Acte préparé depuis le dossier : au parapheur du signataire" },
    { code: "acte_renvoye", libelle: "Acte renvoyé au rédacteur par le signataire, avec un motif" },
    { code: "acte_signe", libelle: "Acte signé : l'autorisation, son renouvellement, sa variation ou son prix prennent effet" },
    { code: "acte_publie", libelle: "Acte notifié au titulaire, autorisation inscrite au répertoire public" },
  ],
  // Démarches des six autres fonctions (lot 6, modules/demarches) : le dépôt
  // fait franchir l'étape initiale ; une démarche ouverte d'office par
  // l'agence part aussitôt, sans déclencheur.
  li: [...DEPOT_DEMARCHE, DECISION_DEMARCHE],
  mc: [
    ...DEPOT_DEMARCHE,
    { code: "prelevements_confies", libelle: "Prélèvements terminés : chacun confié au laboratoire" },
    { code: "analyses_rendues", libelle: "Résultat rendu par le laboratoire pour chaque prélèvement" },
  ],
  lt: [
    ...DEPOT_DEMARCHE,
    { code: "resultat_inscrit", libelle: "Résultat de l'analyse inscrit (laboratoire de l'agence ou partenaire)" },
    { code: "analyse_impossible", libelle: "Analyse déclarée impossible par le laboratoire" },
    { code: "resultat_rendu", libelle: "Résultat validé et rendu au dossier d'origine" },
  ],
  ct: [...DEPOT_DEMARCHE, DECISION_DEMARCHE],
  lr: [
    ...DEPOT_DEMARCHE,
    DECISION_DEMARCHE,
    { code: "analyse_conforme", libelle: "Analyse du lot rendue conforme par le laboratoire" },
    { code: "analyse_non_conforme", libelle: "Analyse du lot rendue non conforme par le laboratoire" },
  ],
  nrs: [...DEPOT_DEMARCHE, DECISION_DEMARCHE],
};

export function declencheursDe(f: Fonction | string): readonly Declencheur[] {
  return DECLENCHEURS[f as Fonction] ?? [];
}

export function libelleDeclencheur(f: Fonction | string, code: string): string {
  return declencheursDe(f).find((x) => x.code === code)?.libelle ?? code;
}
