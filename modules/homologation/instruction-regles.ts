import { z } from "zod";
import { actionsDe, type Definition } from "@/modules/circuits/definition";
import type { Parametre, TypeDemande, Voie } from "@/modules/homologation/regles";

// Règles pures de l'instruction d'une demande d'homologation (lot 3, #53c) :
// quel geste se fait à l'étape ouverte, ce qu'un examen conclut, ce qu'une
// saisie doit contenir. Sans base : testées seules, lues par le module et
// par les écrans.

/** Gestes de l'instruction. Chacun se fait à l'étape dont une suite suit son déclencheur. */
export const GESTES = [
  "completude",
  "reponse",
  "rendez_vous",
  "reception",
  "administrative",
  "affectation",
  "evaluation",
  "commission",
  "reponse_avis",
  "edition",
  "signature",
  "publication",
] as const;
export type Geste = (typeof GESTES)[number];

export const LIBELLES_GESTE: Record<Geste, string> = {
  completude: "Examen de complétude",
  reponse: "Réponse aux questions",
  rendez_vous: "Rendez-vous de dépôt des échantillons",
  reception: "Réception des échantillons",
  administrative: "Évaluation administrative",
  affectation: "Affectation aux experts",
  evaluation: "Évaluation technique",
  commission: "Avis de l'instance",
  reponse_avis: "Réponse à l'avis de l'instance",
  edition: "Édition de l'acte",
  signature: "Signature de l'acte",
  publication: "Notification et publication",
};

/** Le côté qui fait le geste : l'agence, ou le demandeur (l'agence pour une demande reçue sur papier). */
export function gesteDuDemandeur(g: Geste): boolean {
  return g === "reponse" || g === "rendez_vous" || g === "reponse_avis";
}

/**
 * Geste attendu à une étape : celui dont le déclencheur fait franchir une de
 * ses suites. Une étape sans ces déclencheurs se franchit à la main, depuis la
 * fiche du dossier (circuit d'une autre forme).
 */
export function gesteDeLEtape(def: Definition, etape: string): Geste | null {
  const d = new Set(actionsDe(def, etape).flatMap((t) => (t.declencheur ? [t.declencheur] : [])));
  if (d.has("dossier_complet")) return "completude";
  if (d.has("recevable")) return "administrative";
  if (d.has("reponse_deposee")) return "reponse";
  if (d.has("rendez_vous_pris")) return "rendez_vous";
  if (d.has("echantillons_conformes") || d.has("echantillons_refuses")) return "reception";
  if (d.has("experts_affectes")) return "affectation";
  if (d.has("evaluations_rendues")) return "evaluation";
  // L'avis s'arrête en séance (modules/homologation/commission.ts), pas depuis la fiche.
  if (d.has("avis_favorable") || d.has("avis_reserve") || d.has("avis_ajourne") || d.has("avis_defavorable")) return "commission";
  if (d.has("reponse_avis_deposee")) return "reponse_avis";
  // Actes (modules/homologation/actes.ts).
  if (d.has("acte_prepare")) return "edition";
  if (d.has("acte_signe")) return "signature";
  if (d.has("acte_publie")) return "publication";
  return null;
}

/** Déclencheur qu'une étape franchit d'elle-même quand le type n'attend aucun échantillon. */
export function declencheurSansEchantillons(def: Definition, etape: string): string | null {
  const g = gesteDeLEtape(def, etape);
  if (g === "rendez_vous") return "rendez_vous_pris";
  if (g === "reception") return "echantillons_conformes";
  return null;
}

// ── Examens ─────────────────────────────────────────────────────────────

export const NATURES_EXAMEN = ["completude", "administrative"] as const;
export type NatureExamen = (typeof NATURES_EXAMEN)[number];

export const STATUTS_VERDICT = ["conforme", "a_completer"] as const;
export type StatutVerdict = (typeof STATUTS_VERDICT)[number];
export const LIBELLES_VERDICT: Record<NatureExamen, Record<StatutVerdict, string>> = {
  completude: { conforme: "Conforme", a_completer: "À compléter" },
  administrative: { conforme: "Conforme", a_completer: "Non conforme" },
};

export type ConclusionExamen = "conforme" | "questions" | "rejet";
export const LIBELLES_CONCLUSION: Record<NatureExamen, Record<ConclusionExamen, string>> = {
  completude: { conforme: "Dossier complet", questions: "Compléments demandés", rejet: "Rejet : toujours incomplet" },
  administrative: { conforme: "Recevable", questions: "Compléments demandés", rejet: "Rejet : toujours non recevable" },
};

/** Point examiné : une pièce attendue (complétude) ou un critère (évaluation administrative). */
export type PointExamen = { code: string; libelle: string; /** Version de la pièce examinée ; nulle : pièce non déposée. */ version: number | null };

export type Verdict = { code: string; libelle: string; version: number | null; statut: StatutVerdict; observation: string };
export type Question = { motif: string | null; texte: string; point: string | null };
export type DecisionReference = { autorite: string; numero: string; date: string };

/** Passage en cours : le premier, plus un par série de questions déjà envoyée. */
export function passageCourant(seriesEnvoyees: number): number {
  return seriesEnvoyees + 1;
}

/**
 * Pièces examinées à la complétude : les pièces attendues obligatoires, et les
 * facultatives déposées (une facultative absente n'est pas examinée ; si elle
 * manque au dossier, c'est une question à part).
 */
export function piecesExaminees(t: Pick<TypeDemande, "pieces">, versions: ReadonlyMap<string, number>): PointExamen[] {
  return t.pieces
    .filter((p) => p.obligatoire || versions.has(p.libelle))
    .map((p) => ({ code: p.code, libelle: p.libelle, version: versions.get(p.libelle) ?? null }));
}

export function criteresExamines(p: Pick<Parametre, "instruction">): PointExamen[] {
  return p.instruction.criteres.map((c) => ({ code: c.code, libelle: c.libelle, version: null }));
}

const observation = z.string().trim().max(2000, "Observation : 2 000 caractères au plus.").default("");
const jourIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date invalide.");

export const schemaSaisieExamen = z.object({
  verdicts: z.record(z.string(), z.object({ statut: z.enum(STATUTS_VERDICT).nullable().default(null), observation })).default({}),
  questions: z
    .array(
      z.object({
        motif: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/).nullable().default(null),
        texte: z.string().trim().max(2000, "Question : 2 000 caractères au plus."),
      }),
    )
    .max(30, "Trente questions au plus.")
    .default([]),
  voie: z.string().regex(/^[a-z0-9][a-z0-9_]{1,40}$/).nullable().default(null),
  reference: z
    .object({
      autorite: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/, "Choisir l'autorité de référence."),
      numero: z.string().trim().max(120),
      date: jourIso.or(z.literal("")),
    })
    .nullable()
    .default(null),
});
export type SaisieExamen = z.input<typeof schemaSaisieExamen>;

export type ExamenControle = {
  verdicts: Verdict[];
  questions: Question[];
  conclusion: ConclusionExamen;
  voie: Voie | null;
  reference: DecisionReference | null;
};

/**
 * Contrôle d'un examen à conclure : chaque point statué, une observation pour
 * chaque point à compléter (elle devient une question au demandeur). Tout est
 * conforme et sans autre question : conforme (évaluation administrative : la
 * voie retenue, et sa décision de référence si la voie l'exige) ; sinon
 * questions, ou rejet au dernier passage permis.
 */
export function controlerExamen(
  nature: NatureExamen,
  points: readonly PointExamen[],
  brut: unknown,
  c: { passage: number; passagesMax: number; voies: readonly Voie[]; autorites: ReadonlySet<string>; jour: string; motifs: ReadonlySet<string> },
): { ok: true; examen: ExamenControle } | { ok: false; erreurs: Record<string, string> } {
  const p = schemaSaisieExamen.safeParse(brut);
  if (!p.success) return { ok: false, erreurs: { _: p.error.issues[0]?.message ?? "Saisie incomplète." } };
  const s = p.data;
  const erreurs: Record<string, string> = {};
  const verdicts: Verdict[] = [];
  for (const pt of points) {
    const v = s.verdicts[pt.code];
    if (!v?.statut) {
      erreurs[pt.code] = nature === "completude" ? "Statuer sur cette pièce." : "Statuer sur ce critère.";
      continue;
    }
    if (v.statut === "a_completer" && v.observation.length < 3) {
      erreurs[pt.code] = "Dire au demandeur ce qui manque ou ce qu'il faut corriger.";
      continue;
    }
    verdicts.push({ code: pt.code, libelle: pt.libelle, version: pt.version, statut: v.statut, observation: v.observation });
  }
  if (nature === "completude") {
    for (const pt of points) if (pt.version === null && s.verdicts[pt.code]?.statut === "conforme") erreurs[pt.code] = "Cette pièce n'a pas été déposée : elle ne peut pas être conforme.";
  }
  const libres: Question[] = [];
  s.questions.forEach((q, i) => {
    if (!q.texte && !q.motif) return;
    if (q.motif && !c.motifs.has(q.motif)) erreurs[`question_${i}`] = "Motif inconnu : choisir dans la liste.";
    else if (q.texte.length < 3) erreurs[`question_${i}`] = "Rédiger la question.";
    else libres.push({ motif: q.motif, texte: q.texte, point: null });
  });
  if (Object.keys(erreurs).length) return { ok: false, erreurs };

  const questions: Question[] = [
    ...verdicts.filter((v) => v.statut === "a_completer").map((v) => ({ motif: null, texte: v.observation, point: v.libelle })),
    ...libres,
  ];
  if (questions.length) {
    return { ok: true, examen: { verdicts, questions, conclusion: c.passage >= c.passagesMax ? "rejet" : "questions", voie: null, reference: null } };
  }
  if (nature === "completude") return { ok: true, examen: { verdicts, questions: [], conclusion: "conforme", voie: null, reference: null } };

  const voie = s.voie ? c.voies.find((v) => v.code === s.voie) ?? null : null;
  if (!voie) return { ok: false, erreurs: { voie: "Choisir la voie d'évaluation." } };
  let reference: DecisionReference | null = null;
  if (voie.reference) {
    const r = s.reference;
    if (!r || !c.autorites.has(r.autorite)) return { ok: false, erreurs: { reference: "Choisir l'autorité de référence de la liste de reconnaissance." } };
    if (r.numero.length < 2) return { ok: false, erreurs: { reference: "Indiquer la référence de la décision (numéro ou intitulé)." } };
    if (!r.date || r.date > c.jour) return { ok: false, erreurs: { reference: "Indiquer la date de la décision de référence (pas dans le futur)." } };
    reference = { autorite: r.autorite, numero: r.numero, date: r.date };
  }
  return { ok: true, examen: { verdicts, questions: [], conclusion: "conforme", voie, reference } };
}

/** Verdicts d'un brouillon : ceux déjà statués, sans rien exiger. */
export function verdictsDuBrouillon(points: readonly PointExamen[], brut: unknown): { verdicts: Verdict[]; questions: Question[] } {
  const p = schemaSaisieExamen.safeParse(brut);
  if (!p.success) return { verdicts: [], questions: [] };
  const verdicts: Verdict[] = [];
  for (const pt of points) {
    const v = p.data.verdicts[pt.code];
    if (v?.statut || v?.observation) verdicts.push({ code: pt.code, libelle: pt.libelle, version: pt.version, statut: v.statut ?? "conforme", observation: v.observation });
  }
  return { verdicts, questions: p.data.questions.filter((q) => q.texte.length > 0).map((q) => ({ motif: q.motif, texte: q.texte, point: null })) };
}

/** Résumé des questions, repris en motif de la suite du circuit et au journal. */
export function resumeQuestions(q: readonly Question[]): string {
  const t = q.map((x) => (x.point ? `${x.point} : ${x.texte}` : x.texte)).join(" ; ");
  const s = `${q.length} question${q.length > 1 ? "s" : ""} au demandeur : ${t}`;
  return s.length > 1900 ? `${s.slice(0, 1897)}…` : s;
}

// ── Réponse du demandeur ────────────────────────────────────────────────

export const schemaReponse = z.object({
  reponse: z.string().trim().min(3, "Répondre aux questions (quelques mots suffisent si les pièces disent tout).").max(8000, "Réponse : 8 000 caractères au plus."),
});

/**
 * Pièces à compléter encore sans nouvelle version depuis l'examen de
 * complétude : la réponse attend une nouvelle version de chacune (ou la
 * pièce, si elle manquait).
 */
export function piecesSansNouvelleVersion(verdicts: readonly Verdict[], versions: ReadonlyMap<string, number>): string[] {
  return verdicts
    .filter((v) => v.statut === "a_completer")
    .filter((v) => {
      const n = versions.get(v.libelle);
      return n === undefined || (v.version !== null && n <= v.version);
    })
    .map((v) => v.libelle);
}

// ── Échantillons ────────────────────────────────────────────────────────

export function schemaRendezVous(jour: string) {
  return z.object({
    rendez_vous: jourIso.refine((d) => d >= jour, "Le rendez-vous ne peut pas être dans le passé."),
    lots: z.string().trim().min(1, "Indiquer les numéros des lots déposés.").max(500, "Lots : 500 caractères au plus."),
  });
}

export const schemaReception = z.object({
  recu_le: jourIso,
  controles: z.record(z.string(), z.boolean()).default({}),
  emplacement: z.string().trim().max(120, "Emplacement : 120 caractères au plus.").default(""),
  observation: z.string().trim().max(2000, "Observation : 2 000 caractères au plus.").default(""),
});

export type Controle = { code: string; libelle: string; conforme: boolean };

/** Contrôle d'une réception : chaque contrôle coché ou non ; conformes : un emplacement ; sinon un motif. */
export function controlerReception(
  p: Pick<Parametre, "instruction">,
  brut: unknown,
  c: { jour: string; rendezVousPrisLe: string },
): { ok: true; recuLe: string; controles: Controle[]; conforme: boolean; emplacement: string | null; observation: string | null } | { ok: false; erreur: string } {
  const s = schemaReception.safeParse(brut);
  if (!s.success) return { ok: false, erreur: s.error.issues[0]?.message ?? "Saisie incomplète." };
  const r = s.data;
  if (r.recu_le > c.jour) return { ok: false, erreur: "La réception ne peut pas être datée dans le futur." };
  if (r.recu_le < c.rendezVousPrisLe) return { ok: false, erreur: "La réception ne peut pas précéder la prise du rendez-vous." };
  const controles = p.instruction.controles_echantillons.map((x) => ({ code: x.code, libelle: x.libelle, conforme: r.controles[x.code] === true }));
  const conforme = controles.every((x) => x.conforme);
  if (conforme && r.emplacement.length < 2) return { ok: false, erreur: "Indiquer l'emplacement où les échantillons sont conservés." };
  if (!conforme && r.observation.length < 3) return { ok: false, erreur: "Dire au demandeur ce qui ne va pas : il devra déposer de nouveaux échantillons." };
  return { ok: true, recuLe: r.recu_le, controles, conforme, emplacement: conforme ? r.emplacement : null, observation: r.observation || null };
}

// ── Experts ─────────────────────────────────────────────────────────────

export const APPRECIATIONS = ["satisfaisant", "questions", "insuffisant"] as const;
export type Appreciation = (typeof APPRECIATIONS)[number];
export const LIBELLES_APPRECIATION: Record<Appreciation, string> = { satisfaisant: "Satisfaisant", questions: "Questions", insuffisant: "Insuffisant" };

export const CONCLUSIONS_EXPERT = ["favorable", "reserve", "questions", "defavorable"] as const;
export type ConclusionExpert = (typeof CONCLUSIONS_EXPERT)[number];
export const LIBELLES_CONCLUSION_EXPERT: Record<ConclusionExpert, string> = {
  favorable: "Favorable",
  reserve: "Favorable sous réserve",
  questions: "Questions au demandeur",
  defavorable: "Défavorable",
};
export const NIVEAU_CONCLUSION_EXPERT: Record<ConclusionExpert, "fait" | "warn" | "crit"> = {
  favorable: "fait",
  reserve: "warn",
  questions: "warn",
  defavorable: "crit",
};

export const schemaAffectation = z.object({
  experts: z.array(z.uuid()).min(1, "Choisir au moins un expert.").max(5),
});

export const schemaDeclaration = z.object({
  lien: z.boolean(),
  declaration: z.string().trim().max(2000, "Déclaration : 2 000 caractères au plus.").default(""),
});

export const schemaRapport = z.object({
  sections: z.record(z.string(), z.object({ appreciation: z.enum(APPRECIATIONS).nullable().default(null), observation })).default({}),
  conclusion: z.enum(CONCLUSIONS_EXPERT).nullable().default(null),
  synthese: z.string().trim().max(8000, "Synthèse : 8 000 caractères au plus.").default(""),
});

export type Section = { code: string; libelle: string; appreciation: Appreciation | null; observation: string };

/**
 * Sections d'un rapport, dans l'ordre des réglages. À la transmission : chaque
 * section appréciée, une observation pour chacune qui n'est pas
 * satisfaisante, la conclusion proposée et sa synthèse.
 */
export function controlerRapport(
  p: Pick<Parametre, "instruction">,
  brut: unknown,
  transmettre: boolean,
): { ok: true; sections: Section[]; conclusion: ConclusionExpert | null; synthese: string | null } | { ok: false; erreurs: Record<string, string> } {
  const s = schemaRapport.safeParse(brut);
  if (!s.success) return { ok: false, erreurs: { _: s.error.issues[0]?.message ?? "Saisie incomplète." } };
  const r = s.data;
  const sections = p.instruction.sections_rapport.map((x) => ({
    code: x.code,
    libelle: x.libelle,
    appreciation: r.sections[x.code]?.appreciation ?? null,
    observation: r.sections[x.code]?.observation ?? "",
  }));
  if (transmettre) {
    const erreurs: Record<string, string> = {};
    for (const x of sections) {
      if (!x.appreciation) erreurs[x.code] = "Apprécier cette section.";
      else if (x.appreciation !== "satisfaisant" && x.observation.length < 3) erreurs[x.code] = "Motiver cette appréciation.";
    }
    if (!r.conclusion) erreurs.conclusion = "Proposer une conclusion.";
    if (r.synthese.length < 3) erreurs.synthese = "Rédiger la synthèse du rapport.";
    if (Object.keys(erreurs).length) return { ok: false, erreurs };
  }
  return { ok: true, sections, conclusion: r.conclusion, synthese: r.synthese || null };
}
