import type { Definition } from "@/modules/circuits/definition";

// Circuit d'exemple d'une demande d'AMM, d'après la procédure cartographiée
// (HO-PC-0002) et la maquette validée : point de départ d'un premier
// paramétrage (Paramétrage → Circuits), à relire avec l'agence. Rôles
// génériques ; délais de la procédure, en hypothèse de travail. Les suites
// tenues par un déclencheur avancent d'elles-mêmes, au rythme des gestes de
// l'instruction (dépôt, complétude, réponses, échantillons, évaluation
// administrative, experts, avis de l'instance arrêté en séance, réponse du
// demandeur à une réserve ou à un ajournement, acte préparé, signé ou
// renvoyé au rédacteur, notifié et publié).

export const ROLES_HOMOLOGATION_EXEMPLE = [
  { code: "collaborateur_homologation", libelle: "Collaborateur du service de l'homologation", profil: "agent" },
  { code: "charge_suivi_homologation", libelle: "Chargé du suivi des dossiers d'homologation", profil: "agent" },
  { code: "expert_evaluateur", libelle: "Expert évaluateur", profil: "expert" },
  { code: "secretariat_commission", libelle: "Secrétariat de la commission", profil: "agent" },
  { code: "signataire", libelle: "Signataire", profil: "signataire" },
] as const;

export const CIRCUIT_AMM_EXEMPLE: Definition = {
  initiale: "soumission",
  delai_global: { jours: 120, unite: "ouvres" },
  etapes: [
    { code: "soumission", libelle: "Soumission en ligne", acteur: "demandeur", relances: [], finale: false },
    { code: "completude", libelle: "Examen de complétude", acteur: "agence", role: "collaborateur_homologation", delai: { jours: 10, unite: "ouvres" }, relances: [3, 1], finale: false },
    { code: "regularisation", libelle: "Compléments au dossier", acteur: "demandeur", delai: { jours: 30, unite: "calendaires" }, relances: [7], finale: false },
    { code: "echantillons_rdv", libelle: "Dépôt des échantillons", acteur: "demandeur", relances: [], finale: false },
    { code: "reception_echantillons", libelle: "Réception des échantillons", acteur: "agence", role: "collaborateur_homologation", delai: { jours: 2, unite: "ouvres" }, relances: [], finale: false },
    { code: "evaluation_admin", libelle: "Évaluation administrative", acteur: "agence", role: "collaborateur_homologation", delai: { jours: 15, unite: "calendaires" }, relances: [3], finale: false },
    { code: "complements_admin", libelle: "Compléments à l'évaluation administrative", acteur: "demandeur", delai: { jours: 90, unite: "calendaires" }, relances: [15], finale: false },
    { code: "affectation", libelle: "Affectation aux experts", acteur: "agence", role: "charge_suivi_homologation", delai: { jours: 2, unite: "ouvres" }, relances: [], finale: false },
    { code: "evaluation_technique", libelle: "Évaluation technique", acteur: "agence", role: "expert_evaluateur", delai: { jours: 7, unite: "ouvres" }, relances: [2], finale: false },
    { code: "rapports", libelle: "Rapports consolidés", acteur: "agence", role: "charge_suivi_homologation", relances: [], finale: false },
    { code: "commission", libelle: "Session de la commission", acteur: "agence", role: "secretariat_commission", relances: [], finale: false },
    { code: "reponse_avis", libelle: "Réponse à l'avis de la commission", acteur: "demandeur", delai: { jours: 90, unite: "calendaires" }, relances: [15], finale: false },
    { code: "edition", libelle: "Édition des actes", acteur: "agence", role: "collaborateur_homologation", delai: { jours: 15, unite: "calendaires" }, relances: [3], finale: false },
    { code: "signatures", libelle: "Signatures", acteur: "agence", role: "signataire", delai: { jours: 45, unite: "calendaires" }, relances: [7], finale: false },
    { code: "publication", libelle: "Publication", acteur: "agence", role: "collaborateur_homologation", delai: { jours: 30, unite: "ouvres" }, relances: [5], finale: false },
    { code: "autorisee", libelle: "AMM délivrée et publiée", acteur: "systeme", relances: [], finale: true, issue: "clos" },
    { code: "rejetee", libelle: "Demande rejetée", acteur: "systeme", relances: [], finale: true, issue: "clos" },
    { code: "abandonnee", libelle: "Demande abandonnée", acteur: "systeme", relances: [], finale: true, issue: "abandonne" },
  ],
  transitions: [
    { de: "soumission", vers: "completude", action: "deposer", libelle: "Déposer la demande", motif: "interdit", documents: [], declencheur: "demande_deposee" },
    { de: "soumission", vers: "abandonnee", action: "abandonner", libelle: "Abandonner la demande", motif: "facultatif", documents: [] },
    { de: "completude", vers: "echantillons_rdv", action: "dossier_complet", libelle: "Dossier complet", motif: "interdit", documents: [], declencheur: "dossier_complet" },
    { de: "completude", vers: "regularisation", action: "demander_complements", libelle: "Demander des compléments", motif: "facultatif", documents: [], declencheur: "questions_envoyees" },
    { de: "completude", vers: "rejetee", action: "rejeter_incomplet", libelle: "Rejeter : dossier toujours incomplet", motif: "facultatif", documents: [], declencheur: "rejet_passages" },
    { de: "regularisation", vers: "completude", action: "complements_deposes", libelle: "Compléments déposés", motif: "interdit", documents: [], declencheur: "reponse_deposee" },
    { de: "regularisation", vers: "abandonnee", action: "abandonner", libelle: "Abandonner la demande", motif: "facultatif", documents: [] },
    { de: "echantillons_rdv", vers: "reception_echantillons", action: "rendez_vous_pris", libelle: "Rendez-vous pris", motif: "interdit", documents: [], declencheur: "rendez_vous_pris" },
    { de: "reception_echantillons", vers: "evaluation_admin", action: "echantillons_conformes", libelle: "Échantillons conformes", motif: "interdit", documents: [], declencheur: "echantillons_conformes" },
    { de: "reception_echantillons", vers: "echantillons_rdv", action: "echantillons_non_conformes", libelle: "Échantillons non conformes", motif: "facultatif", documents: [], declencheur: "echantillons_refuses" },
    { de: "evaluation_admin", vers: "affectation", action: "recevable", libelle: "Recevable", motif: "interdit", documents: [], declencheur: "recevable" },
    { de: "evaluation_admin", vers: "complements_admin", action: "non_recevable", libelle: "Compléments nécessaires", motif: "facultatif", documents: [], declencheur: "questions_envoyees" },
    { de: "evaluation_admin", vers: "rejetee", action: "rejeter_non_recevable", libelle: "Rejeter : toujours non recevable", motif: "facultatif", documents: [], declencheur: "rejet_passages" },
    { de: "complements_admin", vers: "evaluation_admin", action: "complements_deposes", libelle: "Compléments déposés", motif: "interdit", documents: [], declencheur: "reponse_deposee" },
    { de: "affectation", vers: "evaluation_technique", action: "experts_affectes", libelle: "Experts affectés", motif: "interdit", documents: [], declencheur: "experts_affectes" },
    { de: "evaluation_technique", vers: "rapports", action: "evaluations_rendues", libelle: "Évaluations rendues", motif: "interdit", documents: [], declencheur: "evaluations_rendues" },
    { de: "rapports", vers: "commission", action: "transmettre", libelle: "Transmettre à la commission", motif: "interdit", documents: [] },
    { de: "commission", vers: "edition", action: "avis_favorable", libelle: "Avis favorable", motif: "facultatif", documents: [], declencheur: "avis_favorable" },
    { de: "commission", vers: "reponse_avis", action: "avis_reserve", libelle: "Avis avec réserve", motif: "facultatif", documents: [], declencheur: "avis_reserve" },
    { de: "commission", vers: "reponse_avis", action: "avis_ajourne", libelle: "Avis d'ajournement", motif: "facultatif", documents: [], declencheur: "avis_ajourne" },
    { de: "commission", vers: "rejetee", action: "avis_defavorable", libelle: "Avis défavorable", motif: "facultatif", documents: [], declencheur: "avis_defavorable" },
    { de: "reponse_avis", vers: "rapports", action: "reponse_deposee", libelle: "Réponse déposée", motif: "interdit", documents: [], declencheur: "reponse_avis_deposee" },
    { de: "reponse_avis", vers: "abandonnee", action: "abandonner", libelle: "Abandonner la demande", motif: "facultatif", documents: [] },
    { de: "edition", vers: "signatures", action: "actes_edites", libelle: "Actes édités", motif: "interdit", documents: [], declencheur: "acte_prepare" },
    { de: "signatures", vers: "publication", action: "actes_signes", libelle: "Actes signés", motif: "interdit", documents: [], declencheur: "acte_signe" },
    { de: "signatures", vers: "edition", action: "renvoyer_actes", libelle: "Renvoyer au rédacteur", motif: "facultatif", documents: [], declencheur: "acte_renvoye" },
    { de: "publication", vers: "autorisee", action: "publier", libelle: "Publier", motif: "interdit", documents: [], declencheur: "acte_publie" },
  ],
};

// Circuit d'exemple d'une mesure sur une AMM (HO-PC-0011) : suspension,
// retrait, levée de la suspension. La procédure cartographiée ne décrit ni
// instruction, ni refus, ni phase contradictoire (EX-RS-P11.1, ARB-RS-05) :
// l'exemple prévoit un examen par le service, qui propose la mesure ou classe
// le dossier sans suite, puis l'acte (édition, signature, notification et
// publication). L'agence l'ajuste à l'écran (Paramétrage → Circuits), par
// exemple pour inviter le titulaire à présenter ses observations. Une mesure
// ouverte d'office franchit d'elle-même l'étape initiale ; une demande du
// titulaire (arrêt de commercialisation) la franchit à son dépôt.
export const CIRCUIT_MESURE_EXEMPLE: Definition = {
  initiale: "ouverture",
  delai_global: { jours: 60, unite: "calendaires" },
  etapes: [
    { code: "ouverture", libelle: "Ouverture de la mesure", acteur: "demandeur", relances: [], finale: false },
    { code: "examen", libelle: "Examen par le service", acteur: "agence", role: "collaborateur_homologation", delai: { jours: 10, unite: "ouvres" }, relances: [3], finale: false },
    { code: "edition", libelle: "Édition de l'acte", acteur: "agence", role: "collaborateur_homologation", delai: { jours: 5, unite: "ouvres" }, relances: [2], finale: false },
    { code: "signatures", libelle: "Signature", acteur: "agence", role: "signataire", delai: { jours: 10, unite: "ouvres" }, relances: [3], finale: false },
    { code: "publication", libelle: "Notification et publication", acteur: "agence", role: "collaborateur_homologation", delai: { jours: 5, unite: "ouvres" }, relances: [2], finale: false },
    { code: "prise", libelle: "Mesure prise et publiée", acteur: "systeme", relances: [], finale: true, issue: "clos" },
    { code: "sans_suite", libelle: "Classée sans suite", acteur: "systeme", relances: [], finale: true, issue: "clos" },
    { code: "abandonnee", libelle: "Demande retirée", acteur: "systeme", relances: [], finale: true, issue: "abandonne" },
  ],
  transitions: [
    { de: "ouverture", vers: "examen", action: "deposer", libelle: "Ouvrir la mesure", motif: "interdit", documents: [], declencheur: "demande_deposee" },
    { de: "ouverture", vers: "abandonnee", action: "abandonner", libelle: "Retirer la demande", motif: "facultatif", documents: [] },
    { de: "examen", vers: "edition", action: "proposer", libelle: "Proposer la mesure", motif: "facultatif", documents: [] },
    { de: "examen", vers: "sans_suite", action: "classer", libelle: "Classer sans suite", motif: "obligatoire", documents: [] },
    { de: "edition", vers: "signatures", action: "acte_edite", libelle: "Acte édité", motif: "interdit", documents: [], declencheur: "acte_prepare" },
    { de: "edition", vers: "sans_suite", action: "classer", libelle: "Classer sans suite", motif: "obligatoire", documents: [] },
    { de: "signatures", vers: "publication", action: "acte_signe", libelle: "Acte signé", motif: "interdit", documents: [], declencheur: "acte_signe" },
    { de: "signatures", vers: "edition", action: "renvoyer_acte", libelle: "Renvoyer au rédacteur", motif: "facultatif", documents: [], declencheur: "acte_renvoye" },
    { de: "publication", vers: "prise", action: "publier", libelle: "Publier", motif: "interdit", documents: [], declencheur: "acte_publie" },
  ],
};
