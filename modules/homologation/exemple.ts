import { INSTRUCTION_PAR_DEFAUT, type Parametre } from "@/modules/homologation/regles";

// Réglages d'EXEMPLE de l'homologation, repris de la maquette validée et des
// procédures cartographiées (HO-PC-0002 à 0011). Ils servent aux tests et de
// point de départ au premier brouillon : rien n'est en vigueur tant que
// l'agence n'a pas relu et publié ses propres valeurs. Redevances, pénalités,
// délais par voie, avis possibles selon la procédure et sessions de dépôt sont
// des arbitrages ouverts (ARB-RS-01 à 07) ; les sessions sont fictives.

const p = (code: string, libelle: string, obligatoire = true, aide = "") => ({ code, libelle, obligatoire, aide });
const mois = (valeur: number) => ({ valeur, unite: "mois" as const });
const jo = (valeur: number) => ({ valeur, unite: "jours_ouvres" as const });

export const PARAMETRE_EXEMPLE: Parametre = {
  types: [
    {
      code: "amm",
      libelle: "Autorisation de mise sur le marché",
      famille: "initiale",
      circuit: null,
      en_ligne: true,
      redevance: 1_000_000,
      pieces: [
        p("lettre", "Lettre de demande"),
        p("formulaire", "Formulaire de demande"),
        p("rcp_notice", "RCP, notice et étiquetage"),
        p("bpf", "Certificat BPF du site de fabrication"),
        p("module3", "Module 3 — qualité"),
        p("module5", "Module 5 — bioéquivalence", false, "Exigé pour un générique à usage systémique."),
      ],
      champs: [
        { code: "responsable", libelle: "Responsable réglementaire", nature: "texte", liste: null, obligatoire: true, aide: "" },
        { code: "site_fabrication", libelle: "Site de fabrication", nature: "texte", liste: null, obligatoire: true, aide: "Nom et adresse du site." },
      ],
      echantillons: true,
      sessions: true,
      avis: ["accepte", "accepte_reserve", "ajourne", "rejete"],
      regularisation: mois(1),
      delivre: { libelle: "Autorisation de mise sur le marché", sigle: "AMM", validite_mois: 60, renouvelable: true },
    },
    {
      code: "renouvellement",
      libelle: "Renouvellement d'AMM",
      famille: "renouvellement",
      circuit: null,
      en_ligne: true,
      redevance: 500_000,
      pieces: [
        p("lettre", "Lettre de demande"),
        p("psur", "Dernier rapport périodique de sécurité (PSUR)"),
        p("rcp_notice", "RCP, notice et étiquetage en vigueur"),
        p("bpf", "Certificat BPF à jour"),
      ],
      champs: [],
      echantillons: true,
      sessions: false,
      avis: ["accepte", "rejete"],
      regularisation: mois(1),
      delivre: { libelle: "Autorisation de mise sur le marché", sigle: "AMM", validite_mois: 60, renouvelable: true },
    },
    {
      code: "variation",
      libelle: "Variation d'AMM",
      famille: "variation",
      circuit: null,
      en_ligne: true,
      redevance: 150_000,
      pieces: [p("lettre", "Lettre de demande"), p("description", "Description de la modification"), p("justificatifs", "Documents justificatifs")],
      champs: [{ code: "objet_variation", libelle: "Objet de la modification", nature: "texte_long", liste: null, obligatoire: true, aide: "" }],
      echantillons: false,
      sessions: false,
      avis: ["accepte", "accepte_reserve", "rejete"],
      regularisation: mois(3),
      delivre: null,
    },
    {
      code: "prix",
      libelle: "Variation du prix grossiste hors taxe",
      famille: "prix",
      circuit: null,
      en_ligne: true,
      redevance: 50_000,
      pieces: [p("lettre", "Lettre de demande"), p("structure_prix", "Structure du prix", true, "Prix de revient, marges, prix pratiqués dans la sous-région.")],
      champs: [{ code: "prix_demande", libelle: "Prix grossiste hors taxe demandé (FCFA)", nature: "nombre", liste: null, obligatoire: true, aide: "" }],
      echantillons: false,
      sessions: false,
      avis: ["accepte", "rejete"],
      regularisation: mois(3),
      delivre: null,
    },
    {
      code: "eua",
      libelle: "Autorisation d'utilisation d'urgence",
      famille: "temporaire",
      circuit: null,
      en_ligne: true,
      redevance: 0,
      pieces: [p("lettre", "Lettre de demande"), p("justification", "Justification de l'urgence"), p("rcp_notice", "RCP et notice")],
      champs: [],
      echantillons: false,
      sessions: false,
      avis: ["accepte", "accepte_reserve", "ajourne", "rejete"],
      regularisation: { valeur: 7, unite: "jours" },
      delivre: { libelle: "Autorisation d'utilisation d'urgence", sigle: "EUA", validite_mois: 12, renouvelable: true },
    },
  ],
  voies: [
    { code: "normale", libelle: "Normale", reference: false, priorite: 3, evaluation: jo(7), aide: "" },
    { code: "acceleree", libelle: "Accélérée", reference: false, priorite: 2, evaluation: jo(5), aide: "Besoin de santé publique : tous les délais sont raccourcis." },
    {
      code: "confiance",
      libelle: "Confiance réglementaire",
      reference: true,
      priorite: 1,
      evaluation: jo(5),
      aide: "Décision d'une autorité de la liste de reconnaissance de l'agence, jointe au dossier.",
    },
    { code: "collaborative", libelle: "Collaborative", reference: true, priorite: 1, evaluation: { valeur: 72, unite: "heures" }, aide: "Procédure régionale ou collaborative de l'OMS." },
  ],
  avis: [
    { code: "accepte", libelle: "Accepté", niveau: "fait", issue: "favorable", motif: false, reponse: null },
    { code: "accepte_reserve", libelle: "Accepté avec réserve", niveau: "warn", issue: "reserve", motif: true, reponse: mois(3) },
    { code: "ajourne", libelle: "Ajourné", niveau: "warn", issue: "ajourne", motif: true, reponse: mois(6) },
    { code: "rejete", libelle: "Rejeté", niveau: "crit", issue: "defavorable", motif: true, reponse: null },
  ],
  natures_variation: [
    { code: "IA", libelle: "Mineure de type IA", majeure: false },
    { code: "IB", libelle: "Mineure de type IB", majeure: false },
    { code: "II", libelle: "Majeure (type II)", majeure: true },
  ],
  passages_max: 3,
  recours: mois(4),
  penalites: { par_mois: 50_000, plafond: 500_000, paiement: { valeur: 30, unite: "jours" } },
  prix: { hausse_max_pct: 10, anciennete_min_ans: 5 },
  alertes_expiration: [180, 90, 30],
  sessions_depot: [
    { libelle: "Session de janvier 2027", du: "2027-01-04", au: "2027-01-29" },
    { libelle: "Session d'avril 2027", du: "2027-04-05", au: "2027-04-30" },
    { libelle: "Session de juillet 2027", du: "2027-07-05", au: "2027-07-30" },
    { libelle: "Session d'octobre 2027", du: "2027-10-04", au: "2027-10-29" },
  ],
  instruction: INSTRUCTION_PAR_DEFAUT,
};
