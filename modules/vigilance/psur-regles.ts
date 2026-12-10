import { z } from "zod";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";

// Rapports périodiques de sécurité des titulaires (0033, VIG-09) et
// demande de l'homologation au renouvellement (EX-RS-P3.2, EX-RS-E3.10).
// Pur : numéros, libellés, saisies, échéances, gestes permis.

export const ETATS_PSUR = ["a_evaluer", "complements", "evalue"] as const;
export type EtatPsur = (typeof ETATS_PSUR)[number];
export const LIBELLES_ETAT_PSUR: Record<EtatPsur, string> = {
  a_evaluer: "À évaluer",
  complements: "Compléments demandés",
  evalue: "Évalué",
};
/** Vu du titulaire. */
export const LIBELLES_ETAT_PSUR_PORTAIL: Record<EtatPsur, string> = {
  a_evaluer: "En évaluation",
  complements: "Compléments demandés",
  evalue: "Évalué",
};
export const TAG_ETAT_PSUR: Record<EtatPsur, string> = { a_evaluer: "t-warn", complements: "t-cours", evalue: "t-fait" };

export const DECISIONS_PSUR = ["inchange", "maj_rcp", "signal"] as const;
export type DecisionPsur = (typeof DECISIONS_PSUR)[number];
export const LIBELLES_DECISION_PSUR: Record<DecisionPsur, string> = {
  inchange: "Bénéfice/risque inchangé",
  maj_rcp: "Mettre à jour le RCP",
  signal: "Ouvrir un signal",
};
/** Ce que la conclusion dit au titulaire. */
export const SUITE_DECISION_PSUR: Record<DecisionPsur, string> = {
  inchange: "Aucune suite n'est demandée.",
  maj_rcp: "Déposez une demande de variation pour mettre à jour le RCP et la notice.",
  signal: "L'agence analyse un signal sur ce produit ; elle peut vous solliciter.",
};

export const SOURCES_PSUR = ["portail", "hors_plateforme", "renouvellement"] as const;
export type SourcePsur = (typeof SOURCES_PSUR)[number];
export const LIBELLES_SOURCE_PSUR: Record<SourcePsur, string> = {
  portail: "Déposé au portail par le titulaire",
  hors_plateforme: "Reçu hors plateforme",
  renouvellement: "Transmis par l'homologation (renouvellement)",
};

export const CANAUX_PSUR = ["courriel", "courrier", "main_propre", "support", "autre"] as const;
export type CanalPsur = (typeof CANAUX_PSUR)[number];
export const LIBELLES_CANAL_PSUR: Record<CanalPsur, string> = {
  courriel: "Courriel",
  courrier: "Courrier",
  main_propre: "Remis en main propre",
  support: "Clé USB ou disque",
  autre: "Autre",
};

// ─── Numéros et liens ──────────────────────────────────────────────────────

export const numeroPsur = (annee: number, n: number) => `PSUR ${annee}-${String(n).padStart(3, "0")}`;
export const slugPsur = (numero: string) => numero.replace(/^PSUR /, "");
export function numeroPsurDeSaisie(s: string): string | null {
  const m = /^(?:PSUR[\s-]*)?(\d{4})-(\d{3,})$/i.exec(s.trim());
  return m ? `PSUR ${m[1]}-${m[2]}` : null;
}
export const lienPsur = (numero: string) => `/vigilance/psur/${slugPsur(numero)}`;
export const lienPsurPortail = (numero: string) => `/mon-espace/psur/${slugPsur(numero)}`;

// ─── Échéances ─────────────────────────────────────────────────────────────

const JOUR_MS = 86_400_000;
/** Jours écoulés de a à b (dates AAAA-MM-JJ). */
export const ecartJours = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / JOUR_MS);

/** À évaluer avant : réception + délai d'évaluation. */
export const evaluerAvant = (recuLe: string, jours: number) => ajouterJours(recuLe, jours);

/** Reprise après compléments : l'échéance recule du temps où l'horloge était arrêtée. */
export function echeanceApresReprise(evaluerAvantLe: string, arreteeLe: string, reprise: string): string {
  return ajouterJours(evaluerAvantLe, Math.max(0, ecartJours(arreteeLe, reprise)));
}

// ─── Saisies ───────────────────────────────────────────────────────────────

const vide = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const texte = (min: number, max: number, nom: string) =>
  z.string({ error: `${nom} : à renseigner.` }).trim().min(min, `${nom} : ${min} caractères au moins.`).max(max, `${nom} : ${max} caractères au plus.`);
const facultatif = (min: number, max: number, nom: string) => z.preprocess(vide, texte(min, max, nom).nullable()).default(null);
const date = (nom: string) => z.string({ error: `${nom} : à renseigner.` }).regex(/^\d{4}-\d{2}-\d{2}$/, `${nom} : date au format JJ/MM/AAAA.`);
const pages = z.preprocess(
  (v) => (vide(v) === null ? null : typeof v === "string" ? Number(v) : v),
  z.number({ error: "Nombre de pages : un nombre entier." }).int("Nombre de pages : un nombre entier.").min(1, "Une page au moins.").max(100000).nullable(),
).default(null);

const periode = {
  periode_debut: date("Début de la période"),
  periode_fin: date("Fin de la période"),
};
const periodeValide = (v: { periode_debut: string; periode_fin: string }) => v.periode_fin > v.periode_debut;
const MESSAGE_PERIODE = { message: "La fin de la période vient après son début.", path: ["periode_fin"] };

/** Dépôt du titulaire au portail : le résumé est demandé. */
export const schemaDepot = z
  .object({
    autorisation: z.uuid("Choisissez l'AMM visée."),
    ...periode,
    exposition: texte(3, 4000, "Exposition"),
    securite: texte(3, 4000, "Ce que le rapport dit de la sécurité"),
    conclusion: texte(3, 4000, "Conclusion du titulaire"),
    pages,
  })
  .refine(periodeValide, MESSAGE_PERIODE);
export type Depot = z.infer<typeof schemaDepot>;

/** Rapport reçu hors plateforme, enregistré par l'agence : date et canal obligatoires, résumé facultatif. */
export const schemaEnregistrement = z
  .object({
    autorisation: z.uuid("Choisissez l'AMM visée."),
    ...periode,
    recu_le: date("Reçu le"),
    canal: z.enum(CANAUX_PSUR, { error: "Dites comment le rapport est arrivé." }),
    exposition: facultatif(3, 4000, "Exposition"),
    securite: facultatif(3, 4000, "Sécurité"),
    conclusion: facultatif(3, 4000, "Conclusion du titulaire"),
    pages,
  })
  .refine(periodeValide, MESSAGE_PERIODE)
  .refine((v) => v.recu_le >= v.periode_fin, { message: "Un rapport se reçoit après la fin de sa période.", path: ["recu_le"] });
export type Enregistrement = z.infer<typeof schemaEnregistrement>;

/** Transmission par l'homologation : la pièce du dossier, la période, l'échéance de la réponse. */
export const schemaTransmission = z
  .object({
    piece: z.uuid("Choisissez la pièce du dossier qui porte le PSUR."),
    ...periode,
    repondre_avant: date("Réponse attendue avant le"),
    question: facultatif(3, 2000, "Question à la vigilance"),
  })
  .refine(periodeValide, MESSAGE_PERIODE);

export const schemaEvaluateur = z.object({ evaluateur: z.uuid("Choisissez l'évaluateur.") });

/** Conclure sans signal : le commentaire est exigé, sauf « inchangé ». */
export const schemaConclusion = z
  .object({
    decision: z.enum(["inchange", "maj_rcp"], { error: "Choisissez votre conclusion." }),
    commentaire: facultatif(3, 4000, "Commentaire"),
  })
  .refine((v) => v.decision === "inchange" || v.commentaire !== null, {
    message: "Motivez la mise à jour du RCP : ce que le titulaire doit changer.",
    path: ["commentaire"],
  });

/** Conclure en ouvrant un signal : l'effet suivi et le motif ; le pilote, au choix (l'évaluateur, par défaut). */
export const schemaSignal = z.object({
  effet: texte(3, 300, "Effet"),
  commentaire: texte(3, 4000, "Ce qui justifie le signal"),
  pilote: z.preprocess(vide, z.uuid().nullable()).default(null),
});

export const schemaComplements = z.object({
  demande: texte(3, 4000, "Compléments demandés"),
  repondre_avant: date("Réponse attendue avant le"),
});

export const schemaReponse = z.object({ reponse: texte(3, 4000, "Réponse") });

// ─── Gestes permis ─────────────────────────────────────────────────────────

export type SituationPsur = {
  etat: EtatPsur;
  /** Le rapport a au moins un fichier. */
  fichier: boolean;
  /** Le compte peut l'évaluer (droit, et désigné ou personne ne l'est). */
  evaluateur: boolean;
  /** Le compte tient le droit des PSUR (désigner l'évaluateur). */
  designer: boolean;
};

export type GestesPsur = {
  designer: boolean;
  conclure: boolean;
  signal: boolean;
  complements: boolean;
  /** Réponse du titulaire reçue hors plateforme : l'évaluateur reprend. */
  reprendre: boolean;
  /** Pourquoi on ne peut pas encore conclure. */
  empeche: string | null;
};

export function gestesDuPsur(s: SituationPsur): GestesPsur {
  const aEvaluer = s.etat === "a_evaluer" && s.evaluateur;
  const empeche = aEvaluer && !s.fichier ? "Le rapport n'a pas encore de fichier : déposez-le avant de conclure." : null;
  return {
    designer: s.etat !== "evalue" && s.designer,
    conclure: aEvaluer && !empeche,
    signal: aEvaluer && !empeche,
    complements: aEvaluer,
    reprendre: s.etat === "complements" && s.evaluateur,
    empeche,
  };
}
