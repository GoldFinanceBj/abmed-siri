import { z } from "zod";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import { ajouterMois, suiteDe, type FamilleSuite, type Parametre, type TypeSuite } from "@/modules/inspection/regles";

// Règles des décisions et suites d'une inspection close (migration 0017),
// pures : ce qu'appelle la conclusion, contrôle des suites choisies
// (bibliothèque et incompatibilités des réglages), validité d'un certificat,
// échéances de contrôle. Partagées par le serveur et l'écran ; testées seules.

export const NATURES_DECISION = ["certificat", "suivi", "decision", "classement"] as const;
export type NatureDecision = (typeof NATURES_DECISION)[number];
export const LIBELLES_NATURE_DECISION: Record<NatureDecision, string> = {
  certificat: "Certificat de conformité",
  suivi: "Inspection de suivi",
  decision: "Décision du directeur général",
  classement: "Classement sans suite",
};

export const STATUTS_DECISION = ["preparee", "signee", "notifiee", "decidee", "retiree"] as const;
export type StatutDecision = (typeof STATUTS_DECISION)[number];
export const LIBELLES_STATUT_DECISION: Record<StatutDecision, string> = {
  preparee: "Au parapheur du directeur général",
  signee: "Signée, à notifier",
  notifiee: "Notifiée",
  decidee: "Décidée",
  retiree: "Retirée",
};

export const RESULTATS_CONTROLE = ["executee", "non_executee"] as const;
export type ResultatControle = (typeof RESULTATS_CONTROLE)[number];
export const LIBELLES_RESULTAT: Record<ResultatControle, string> = { executee: "Mise en œuvre constatée", non_executee: "Non mise en œuvre" };

/** Modèles de documents (Paramétrage → Modèles) : codes fixes, attendus par SIRI. */
export const MODELES_DECISIONS = {
  certificat: "inspection_certificat",
  decision: "inspection_decision",
  saisine: "inspection_saisine",
} as const;

/**
 * Ce qu'appelle une inspection close : la suite de la conclusion (réglages de
 * la mission) ; une inspection de suivi quand le plan clos l'a requise et que
 * la conclusion n'appelle pas de décision. Nul : aucune suite (classement).
 */
export function natureAttendue(p: Pick<Parametre, "conclusions">, conclusion: string, suiviRequis: boolean): Exclude<NatureDecision, "classement"> | null {
  const c = p.conclusions.find((x) => x.code === conclusion);
  const s = c ? suiteDe(c) : "decision";
  if (s === "decision") return "decision";
  if (s === "suivi" || suiviRequis) return "suivi";
  return s === "certificat" ? "certificat" : null;
}

/** Date proposée pour l'inspection de suivi : celle du plan clos, sinon le seuil des réglages après la fin de l'inspection ; jamais avant aujourd'hui. */
export function suiviProposeLe(p: Pick<Parametre, "plan">, fin: string, duPlan: string | null, jour: string): string {
  const d = duPlan ?? ajouterMois(fin, p.plan.suivi_au_dela_mois);
  return d < jour ? jour : d;
}

/** Un certificat vaut, à compter de sa signature, le nombre de mois des réglages (veille de la date anniversaire comprise). */
export function validiteCertificat(p: Pick<Parametre, "certificat_validite_mois">, signeLe: string): { du: string; au: string } {
  return { du: signeLe, au: ajouterJours(ajouterMois(signeLe, p.certificat_validite_mois), -1) };
}

export function echeanceControle(notifieeLe: string, jours: number): string {
  return ajouterJours(notifieeLe, jours);
}

/** Les paires de suites qui ne se cumulent pas, parmi celles choisies (libellés). */
export function incompatibilites(p: Pick<Parametre, "suites">, codes: readonly string[]): [string, string][] {
  const choisis = new Set(codes);
  const nom = (c: string) => p.suites.catalogue.find((x) => x.code === c)?.libelle ?? c;
  return p.suites.incompatibles.filter(([a, b]) => choisis.has(a) && choisis.has(b)).map(([a, b]) => [nom(a), nom(b)]);
}

/** Les suites incompatibles avec celles déjà choisies (à griser à l'écran). */
export function exclues(p: Pick<Parametre, "suites">, codes: readonly string[]): Set<string> {
  const s = new Set<string>();
  for (const [a, b] of p.suites.incompatibles) {
    if (codes.includes(a)) s.add(b);
    if (codes.includes(b)) s.add(a);
  }
  return s;
}

export type SuiteChoisie = Pick<TypeSuite, "code" | "libelle" | "famille" | "destinataire" | "verification" | "controle_jours"> & {
  duree_jours: number | null;
  montant: number | null;
};

const entierPositif = (max: number) =>
  z.preprocess((x) => (x === "" || x === null || x === undefined ? null : typeof x === "string" ? Number(x.replace(/\s/g, "")) : x), z.number().int().min(1).max(max).nullable());

export const schemaDecision = z.object({
  motivation: z.string().trim().min(10, "Indiquez le fondement et la motivation de la décision (10 caractères au moins).").max(4000),
  suites: z
    .array(z.object({ code: z.string().regex(/^[a-z0-9][a-z0-9_]{0,40}$/), duree_jours: entierPositif(3650).default(null), montant: entierPositif(1_000_000_000_000).default(null) }))
    .min(1, "Choisissez au moins une suite.")
    .max(30),
});

/**
 * Contrôle des suites d'une décision : connues de la bibliothèque, pas en
 * double, compatibles entre elles, durée et montant quand le type les
 * demande ; une suite pénale exige l'habilitation dédiée.
 */
export function controlerSuites(
  p: Pick<Parametre, "suites">,
  brut: unknown,
  penalAutorise: boolean,
): { ok: true; motivation: string; suites: SuiteChoisie[] } | { ok: false; erreur: string } {
  const r = schemaDecision.safeParse(brut);
  if (!r.success) return { ok: false, erreur: r.error.issues[0]!.message };
  const codes = r.data.suites.map((x) => x.code);
  if (new Set(codes).size !== codes.length) return { ok: false, erreur: "Une même suite est choisie deux fois." };
  const suites: SuiteChoisie[] = [];
  for (const x of r.data.suites) {
    const t = p.suites.catalogue.find((y) => y.code === x.code);
    if (!t) return { ok: false, erreur: "Une suite choisie n'est plus dans la bibliothèque des réglages : rechargez la page." };
    if (t.famille === "penale" && !penalAutorise) return { ok: false, erreur: "Les suites pénales demandent une habilitation que vous n'avez pas." };
    if (t.duree && !x.duree_jours) return { ok: false, erreur: `${t.libelle} : indiquez la durée, en jours.` };
    if (t.montant && !x.montant) return { ok: false, erreur: `${t.libelle} : indiquez le montant, en francs CFA.` };
    suites.push({
      code: t.code,
      libelle: t.libelle,
      famille: t.famille,
      destinataire: t.destinataire,
      verification: t.verification,
      controle_jours: t.controle_jours,
      duree_jours: t.duree ? x.duree_jours : null,
      montant: t.montant ? x.montant : null,
    });
  }
  const [conflit] = incompatibilites(p, codes);
  if (conflit) return { ok: false, erreur: `« ${conflit[0]} » ne se cumule pas avec « ${conflit[1]} » : n'en garder qu'une.` };
  return { ok: true, motivation: r.data.motivation, suites };
}

const montantFr = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });

/** « Fermeture temporaire (30 jours) », « Sanction financière (500 000 F CFA) ». */
export function suiteEnClair(s: Pick<SuiteChoisie, "libelle" | "duree_jours" | "montant">): string {
  const plus = s.duree_jours ? ` (${s.duree_jours} jour${s.duree_jours > 1 ? "s" : ""})` : s.montant ? ` (${montantFr.format(s.montant).replace(/ /g, " ")} F CFA)` : "";
  return `${s.libelle}${plus}`;
}

export const ORDRE_FAMILLES: FamilleSuite[] = ["administrative", "penale", "disciplinaire"];
