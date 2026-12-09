import type { Definition } from "@/modules/circuits/definition";

// Circuit fictif des tests : recevabilité, compléments (horloge arrêtée), décision.
export const CIRCUIT_ESSAI: Definition = {
  initiale: "recevabilite",
  delai_global: { jours: 20, unite: "ouvres" },
  etapes: [
    { code: "recevabilite", libelle: "Recevabilité", acteur: "agence", role: "evaluateur", delai: { jours: 5, unite: "ouvres" }, relances: [2], escalade: { apres: 2, role: "chef_service" }, finale: false },
    { code: "complements", libelle: "Compléments du demandeur", acteur: "demandeur", delai: { jours: 30, unite: "calendaires" }, relances: [], finale: false },
    { code: "decision", libelle: "Décision", acteur: "agence", role: "signataire", delai: { jours: 3, unite: "ouvres" }, relances: [], finale: false },
    { code: "accorde", libelle: "Accordé", acteur: "systeme", relances: [], finale: true },
    { code: "rejete", libelle: "Rejeté", acteur: "systeme", relances: [], finale: true },
    { code: "abandon", libelle: "Abandonné", acteur: "systeme", relances: [], finale: true, issue: "abandonne" },
  ],
  transitions: [
    { de: "recevabilite", vers: "decision", action: "recevable", libelle: "Déclarer recevable", motif: "facultatif", documents: [] },
    { de: "recevabilite", vers: "complements", action: "demander", libelle: "Demander des compléments", motif: "obligatoire", documents: [] },
    { de: "complements", vers: "recevabilite", action: "repondre", libelle: "Répondre", motif: "facultatif", documents: [] },
    { de: "complements", vers: "abandon", action: "abandonner", libelle: "Abandonner", motif: "facultatif", documents: [] },
    { de: "decision", vers: "accorde", action: "accorder", libelle: "Accorder", motif: "interdit", documents: [] },
    { de: "decision", vers: "rejete", action: "rejeter", libelle: "Rejeter", motif: "obligatoire", documents: [] },
  ],
};

// Circuit fictif d'une mission d'inspection (neuf étapes de la maquette, IP-PC-0001).
export const CIRCUIT_MISSION_ESSAI: Definition = {
  initiale: "preparation",
  etapes: [
    { code: "preparation", libelle: "Préparation", acteur: "agence", role: "inspecteur", relances: [], finale: false },
    { code: "site", libelle: "Inspection sur site", acteur: "agence", role: "inspecteur", relances: [], finale: false },
    { code: "preliminaire", libelle: "Rapport préliminaire", acteur: "agence", role: "inspecteur", delai: { jours: 3, unite: "ouvres" }, relances: [1], finale: false },
    { code: "conformite", libelle: "Statut de conformité", acteur: "agence", role: "inspecteur", relances: [], finale: false },
    { code: "rapport", libelle: "Rapport d'inspection", acteur: "agence", role: "inspecteur", delai: { jours: 15, unite: "ouvres" }, relances: [3], finale: false },
    { code: "plan", libelle: "Plan d'actions", acteur: "agence", role: "inspecteur", delai: { jours: 15, unite: "calendaires" }, relances: [], finale: false },
    { code: "evaluation", libelle: "Évaluation du plan", acteur: "agence", role: "inspecteur", delai: { jours: 10, unite: "ouvres" }, relances: [], finale: false },
    { code: "cloture", libelle: "Clôture", acteur: "agence", role: "directeur_inspection", relances: [], finale: false },
    { code: "close", libelle: "Mission close", acteur: "systeme", relances: [], finale: true },
  ],
  transitions: [
    { de: "preparation", vers: "site", action: "partir", libelle: "Partir sur site", motif: "interdit", documents: [], declencheur: "releve_commence" },
    { de: "site", vers: "preliminaire", action: "terminer_visite", libelle: "Terminer la visite", motif: "interdit", documents: [], declencheur: "visites_closes" },
    { de: "preliminaire", vers: "conformite", action: "transmettre", libelle: "Transmettre le rapport préliminaire", motif: "interdit", documents: [], declencheur: "preliminaires_remis" },
    { de: "conformite", vers: "rapport", action: "conclure", libelle: "Conclure", motif: "facultatif", documents: [], declencheur: "rapports_conclus" },
    { de: "rapport", vers: "plan", action: "diffuser", libelle: "Diffuser le rapport", motif: "interdit", documents: [], declencheur: "rapports_diffuses" },
    { de: "plan", vers: "evaluation", action: "recevoir_plan", libelle: "Plan reçu", motif: "interdit", documents: [], declencheur: "plans_recus" },
    { de: "evaluation", vers: "plan", action: "reprendre", libelle: "Plan à reprendre", motif: "facultatif", documents: [], declencheur: "complement_demande" },
    { de: "evaluation", vers: "cloture", action: "accepter", libelle: "Plan acceptable", motif: "interdit", documents: [], declencheur: "plans_acceptes" },
    { de: "cloture", vers: "close", action: "clore", libelle: "Clore la mission", motif: "facultatif", documents: [], declencheur: "inspections_closes" },
  ],
};
