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
