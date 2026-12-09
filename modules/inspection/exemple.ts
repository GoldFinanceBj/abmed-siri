import { suitesParDefaut, type Parametre } from "@/modules/inspection/regles";

// Réglages d'EXEMPLE de l'inspection, repris de la maquette validée (données
// fictives). Ils servent aux tests et de point de départ au premier brouillon :
// rien n'est en vigueur tant que l'agence n'a pas relu et publié ses propres
// valeurs (seuils, conclusions, questions de l'arbre et délais sont des
// arbitrages ouverts). Les questions de l'arbre sont à reprendre mot pour mot
// de la procédure de l'agence.

const p = (code: string, libelle: string, reference: string, gravite: "critique" | "majeur" | "mineur") => ({ code, libelle, reference, gravite });

export const PARAMETRE_EXEMPLE: Parametre = {
  grilles: {
    GROSSISTE: {
      duree: { valeur: 1, unite: "jours" },
      points: [
        p("locaux_stockage", "Locaux et zones de stockage", "BPD 3.1", "majeur"),
        p("chaine_froid", "Chaîne du froid : enregistrement continu", "BPD 3.2", "majeur"),
        p("quarantaine", "Quarantaine des produits non conformes", "BPD 5.4", "critique"),
        p("rappel_lots", "Procédure de rappel de lots", "BPD 6.2", "majeur"),
        p("tracabilite_livraisons", "Traçabilité des livraisons", "BPD 5.1", "majeur"),
        p("formation", "Formation du personnel", "BPD 2.3", "mineur"),
      ],
      documents: ["Relevés de température, 12 mois", "Procédure de rappel de lots", "Liste du personnel et habilitations"],
    },
    OFFICINE: {
      duree: { valeur: 2, unite: "heures" },
      points: [
        p("pharmacien_titulaire", "Présence du pharmacien titulaire", "LOI, art. 40", "critique"),
        p("registre_stupefiants", "Registre des stupéfiants", "LOI, art. 42", "critique"),
        p("thermosensibles", "Conservation des produits thermosensibles", "BPO 4.2", "majeur"),
        p("preparations", "Préparations magistrales", "BPO 7.1", "majeur"),
        p("affichage", "Affichage obligatoire", "Déontologie, art. 31", "mineur"),
      ],
      documents: ["Registre des stupéfiants", "Diplôme et inscription du pharmacien titulaire", "Relevés de température du réfrigérateur"],
    },
    FABRICANT: {
      duree: { valeur: 3, unite: "jours" },
      points: [
        p("systeme_qualite", "Système qualité pharmaceutique", "BPF ch. 1", "critique"),
        p("liberation_lots", "Libération des lots par la personne qualifiée", "BPF ch. 2", "critique"),
        p("matieres_premieres", "Contrôle des matières premières", "BPF ch. 6", "majeur"),
        p("validation_procedes", "Validation des procédés", "BPF ann. 15", "majeur"),
      ],
      documents: ["Manuel qualité", "Dossiers de lots des six derniers mois", "Rapports de validation des procédés"],
    },
    LBM: {
      duree: { valeur: 1, unite: "jours" },
      points: [
        p("controle_qualite", "Contrôle de qualité interne", "GBEA 3.2", "majeur"),
        p("tracabilite_echantillons", "Traçabilité des échantillons", "GBEA 2.1", "majeur"),
        p("dechets", "Élimination des déchets", "GBEA 5.4", "mineur"),
      ],
      documents: ["Résultats du contrôle de qualité interne", "Registre des échantillons", "Contrat d'élimination des déchets"],
    },
    DEPOT: {
      duree: { valeur: 2, unite: "heures" },
      points: [
        p("liste_limitative", "Liste limitative respectée", "Arrêté dépôts, art. 8", "critique"),
        p("conditions_stockage", "Conditions de stockage", "BPD 3.1", "majeur"),
        p("autorisation_affichee", "Autorisation affichée", "Arrêté dépôts, art. 5", "mineur"),
      ],
      documents: ["Autorisation d'ouverture", "Liste des produits détenus"],
    },
  },
  conclusions: [
    { code: "conforme", libelle: "Conforme", niveau: "fait", suite: "certificat" },
    { code: "conforme_suivi", libelle: "Conforme avec suivi", niveau: "warn", suite: "suivi" },
    { code: "non_conforme", libelle: "Non conforme", niveau: "crit", suite: "decision" },
  ],
  seuils: [
    { conclusion: "non_conforme", critiques: 1, majeurs: 6, mineurs: null },
    { conclusion: "conforme_suivi", critiques: null, majeurs: 1, mineurs: null },
  ],
  conclusion_defaut: "conforme",
  mode: "calculee",
  statuts: [
    { libelle: "Niveau acceptable", conclusion: "conforme", suite: "Certificat de conformité" },
    { libelle: "Décision après évaluation du plan d'actions", conclusion: "conforme_suivi", suite: "Inspection de suivi" },
    { libelle: "Niveau inacceptable", conclusion: "non_conforme", suite: "Décision du directeur général" },
    { libelle: "Décision réglementaire immédiate", conclusion: "non_conforme", suite: "Mesure conservatoire" },
  ],
  arbre: {
    definition: "Critique : risque pour le patient ou produit nocif délivré.",
    etapes: [
      {
        libelle: "Risque pour le patient",
        questions: [
          { code: "nuire", libelle: "Le manquement peut-il nuire au patient ?", gravite: "majeur" },
          { code: "delivre", libelle: "Un produit concerné a-t-il pu être délivré ?", gravite: "majeur" },
          { code: "immediat", libelle: "Le risque est-il immédiat ?", gravite: "critique" },
        ],
      },
      {
        libelle: "Système qualité",
        questions: [
          { code: "exigence", libelle: "Une exigence essentielle est-elle en cause ?", gravite: "majeur" },
          { code: "repete", libelle: "Le manquement est-il répété ?", gravite: "majeur" },
          { code: "laisse_passer", libelle: "Le système qualité l'a-t-il laissé passer ?", gravite: "majeur" },
        ],
      },
      {
        libelle: "Données et traçabilité",
        questions: [
          { code: "integrite", libelle: "L'intégrité des données est-elle en cause ?", gravite: null },
          { code: "tracabilite", libelle: "La traçabilité des lots est-elle rompue ?", gravite: null },
          { code: "falsification", libelle: "Y a-t-il falsification ou dissimulation ?", gravite: "critique" },
        ],
      },
      {
        libelle: "Antécédents",
        questions: [
          { code: "deja_releve", libelle: "Le manquement avait-il déjà été relevé ?", gravite: null },
          { code: "promesse", libelle: "Une action promise n'a-t-elle pas été faite ?", gravite: null },
          { code: "connu", libelle: "L'établissement le savait-il sans agir ?", gravite: null },
        ],
      },
    ],
    combinaisons: [{ questions: ["nuire", "delivre"], gravite: "critique" }],
    cumuls: [{ nombre: 2, gravite: "majeur" }],
  },
  non_discute: "soumission",
  delais: [
    { document: "preliminaire", type: null, critique: { valeur: 72, unite: "heures" }, autre: { valeur: 120, unite: "heures" } },
    { document: "rapport", type: null, critique: { valeur: 15, unite: "jours" }, autre: { valeur: 30, unite: "jours" } },
    { document: "cloture", type: null, critique: { valeur: 50, unite: "jours" }, autre: { valeur: 90, unite: "jours" } },
  ],
  plan: {
    reponse_jours: 15,
    complement_jours: 10,
    relance_jours: 3,
    prolongation_max_jours: 10,
    suivi_au_dela_mois: 6,
    mineurs_sans_action: true,
    evaluation_jours: 10,
    categories: [{ categorie: "FABRICANT", reponse_jours: 30, complement_jours: 15 }],
  },
  risque: {
    niveaux: [
      { code: "faible", libelle: "Faible", note: 1.4, periodicite_mois: 36 },
      { code: "moyen", libelle: "Moyen", note: 2.8, periodicite_mois: 24 },
      { code: "eleve", libelle: "Élevé", note: 4.1, periodicite_mois: 12 },
    ],
    poids_critique: 0,
    poids_majeur: 0,
    sans_inspection_mois: 6,
  },
  preparation: [
    { code: "format", libelle: "Format", detail: "Sur site, à distance ou documentaire : fixe le circuit et les livrables.", bloquant: false },
    { code: "ordre_mission", libelle: "Lettres et ordre de mission", detail: "Signés par l'autorité compétente.", bloquant: false },
    { code: "annonce", libelle: "Annonce à l'établissement", detail: "Courrier envoyé par courriel ; pas d'annonce pour une inspection inopinée.", bloquant: false },
    { code: "documents", libelle: "Documents de l'établissement", detail: "Déposés en ligne par l'établissement.", bloquant: false },
    { code: "revue", libelle: "Revue de la documentation", detail: "Fiche, historique, derniers écarts.", bloquant: false },
    { code: "materiel", libelle: "Matériel", detail: "Thermomètre étalonné, kit de prélèvement, scellés et cachets.", bloquant: true },
    { code: "ressources", libelle: "Ressources", detail: "Véhicule et frais de mission confirmés.", bloquant: true },
    { code: "agenda", libelle: "Agenda", detail: "Durée au barème de la catégorie d'établissement.", bloquant: false },
  ],
  equipe: { min: 2, max: 3, bloquant: false },
  types_sans_validation: ["ROUTINE"],
  photos_max: 10,
  alerte: { evaluation_heures: 24, information_dg_heures: 48 },
  mesure_decision_jours: 8,
  signalement: { recevabilite_heures: 24, transmission_heures: 72 },
  importation: { preavis_heures: 72, marge_mois: 6, fraction_numerateur: 2, fraction_denominateur: 3, inspecteurs_min: 1, inspecteurs_max: 3 },
  certificat_validite_mois: 36,
  suites: suitesParDefaut(),
  rapport: { relecture: true, diffusion: "restreinte" },
  circuit: "inspection",
};
