import { z } from "zod";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import type { Gravite, Parametre } from "@/modules/inspection/regles";

// Règles des suites du rapport (migration 0016), pures : délais du plan
// d'actions, état de chaque écart d'après les réponses et les avis, issue de
// l'évaluation, inspection de suivi. Partagées par le serveur et l'écran ;
// testées seules.

export const STATUTS_PLAN = ["transmission", "attente", "evaluation", "complement", "accepte", "cloture"] as const;
export type StatutPlan = (typeof STATUTS_PLAN)[number];
export const LIBELLES_STATUT_PLAN: Record<StatutPlan, string> = {
  transmission: "Rapport à transmettre",
  attente: "Plan d'actions attendu",
  evaluation: "Réponse à évaluer",
  complement: "Complément attendu",
  accepte: "Plan accepté",
  cloture: "Inspection close",
};

export const CANAUX = ["courrier", "main_propre", "courriel"] as const;
export type Canal = (typeof CANAUX)[number];
export const LIBELLES_CANAL: Record<Canal, string> = { courrier: "Courrier", main_propre: "Remis en main propre", courriel: "Courriel" };

export const AVIS = ["validee", "complement", "insuffisante"] as const;
export type Avis = (typeof AVIS)[number];
export const LIBELLES_AVIS: Record<Avis, string> = {
  validee: "Validée",
  complement: "Information complémentaire requise",
  insuffisante: "Insuffisante",
};

export const NATURES_COURRIER = ["transmission", "relance", "complement", "cloture"] as const;
export type NatureCourrier = (typeof NATURES_COURRIER)[number];
export const LIBELLES_COURRIER: Record<NatureCourrier, string> = {
  transmission: "Lettre de transmission du rapport",
  relance: "Lettre de relance",
  complement: "Demande d'information complémentaire",
  cloture: "Lettre de clôture",
};
/** Modèles de documents (Paramétrage → Modèles) : codes fixes, attendus par SIRI. */
export const MODELES_SUITES = {
  rapport: "inspection_rapport",
  transmission: "inspection_transmission",
  relance: "inspection_relance",
  complement: "inspection_complement",
  cloture: "inspection_cloture",
} as const;

type Plan = Parametre["plan"];

/** Délais de réponse et de complément de la catégorie de l'établissement, sinon ceux de tous les établissements. */
export function delaisPlan(p: Plan, categorie: string): { reponse: number; complement: number } {
  const c = p.categories.find((x) => x.categorie === categorie);
  return { reponse: c?.reponse_jours ?? p.reponse_jours, complement: c?.complement_jours ?? p.complement_jours };
}

/** Le même jour, n mois plus tard (fin de mois gardée : 31/08 + 6 mois → 28/02). */
export function ajouterMois(j: string, n: number): string {
  const [a, m, d] = j.split("-").map(Number) as [number, number, number];
  const mois = m - 1 + n;
  const annee = a + Math.floor(mois / 12);
  const mm = ((mois % 12) + 12) % 12;
  const dernier = new Date(Date.UTC(annee, mm + 1, 0)).getUTCDate();
  return `${annee}-${String(mm + 1).padStart(2, "0")}-${String(Math.min(d, dernier)).padStart(2, "0")}`;
}

/** Un écart appelle-t-il une action ? Tous, sauf les mineurs quand les réglages les en dispensent. */
export function actionRequise(p: Pick<Plan, "mineurs_sans_action">, gravite: Gravite): boolean {
  return !(gravite === "mineur" && p.mineurs_sans_action);
}

export type EtatEcart = "sans_reponse" | "sans_action" | "proposee" | Avis;
export const LIBELLES_ETAT_ECART: Record<EtatEcart, string> = {
  sans_reponse: "Sans réponse",
  sans_action: "Correction attendue, sans action à proposer",
  proposee: "Action proposée, à évaluer",
  ...LIBELLES_AVIS,
};

export type ActionLue = { ecartId: string; reponse: number; avis: Avis | null };

/**
 * État de chaque écart : l'action la plus récente qui le concerne (réponse au
 * plus grand numéro) et son avis ; sans action, « sans réponse », ou « sans
 * action » pour un mineur dispensé.
 */
export function etatsEcarts(
  p: Pick<Plan, "mineurs_sans_action">,
  ecarts: readonly { id: string; gravite: Gravite }[],
  actions: readonly ActionLue[],
): Map<string, EtatEcart> {
  const r = new Map<string, EtatEcart>();
  for (const e of ecarts) {
    const a = actions.filter((x) => x.ecartId === e.id).sort((x, y) => y.reponse - x.reponse)[0];
    r.set(e.id, a ? (a.avis ?? "proposee") : actionRequise(p, e.gravite) ? "sans_reponse" : "sans_action");
  }
  return r;
}

/** Écarts sur lesquels l'établissement doit (encore) répondre : ceux qui ne sont ni validés ni dispensés. */
export function ecartsOuverts(etats: ReadonlyMap<string, EtatEcart>): string[] {
  return [...etats].filter(([, e]) => e !== "validee" && e !== "sans_action").map(([id]) => id);
}

/** Issue de l'évaluation : le plan est accepté quand plus aucun écart n'attend de réponse ni d'avis favorable. */
export function issueEvaluation(etats: ReadonlyMap<string, EtatEcart>): "acceptee" | "complement" {
  return ecartsOuverts(etats).length === 0 ? "acceptee" : "complement";
}

/**
 * Inspection de suivi : appelée quand une action validée a son échéance au-delà
 * du seuil des réglages (mois après la fin de l'inspection) ; elle se tient à
 * ce seuil (« inspection de suivi à six mois »).
 */
export function suiviPropose(p: Pick<Plan, "suivi_au_dela_mois">, fin: string, echeances: readonly (string | null)[]): { requis: boolean; le: string } {
  const le = ajouterMois(fin, p.suivi_au_dela_mois);
  return { requis: echeances.some((x) => x !== null && x > le), le };
}

const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date invalide.");
const texte = (max: number, quoi: string) => z.string().trim().max(max, `${quoi} : ${max.toLocaleString("fr-FR")} caractères au plus.`).default("");

export const schemaActionSaisie = z.object({
  ecart: z.uuid(),
  cause: texte(2000, "Cause"),
  correction: texte(2000, "Correction"),
  action: texte(4000, "Action"),
  responsable: texte(200, "Responsable"),
  echeance: jour.nullable().default(null),
  preuve: texte(2000, "Preuve"),
});

export const schemaReponse = z.object({
  recue_le: jour,
  canal: z.enum(CANAUX, { error: "Indiquez comment la réponse est parvenue." }),
  actions: z.array(schemaActionSaisie).max(300),
});
export type SaisieReponse = z.input<typeof schemaReponse>;
export type ActionControlee = z.output<typeof schemaActionSaisie>;

/**
 * Contrôle d'une réponse de l'établissement : reçue ni dans le futur ni avant
 * la lettre ; une action par écart ouvert au plus ; pour un écart qui appelle
 * une action, l'action, son responsable et son échéance ; pour un mineur
 * dispensé, une correction suffit. Un écart ouvert sans action reste « sans
 * réponse » (il sera à compléter).
 */
export function controlerReponse(
  p: Pick<Plan, "mineurs_sans_action">,
  brut: unknown,
  o: { jour: string; recuDepuis: string; ouverts: ReadonlyMap<string, { code: string; gravite: Gravite }> },
): { ok: true; recue_le: string; canal: Canal; actions: ActionControlee[] } | { ok: false; erreur: string } {
  const r = schemaReponse.safeParse(brut);
  if (!r.success) return { ok: false, erreur: r.error.issues[0]?.message ?? "Saisie incomplète." };
  const s = r.data;
  if (s.recue_le > o.jour) return { ok: false, erreur: "La date de réception ne peut pas être dans le futur." };
  if (s.recue_le < o.recuDepuis) return { ok: false, erreur: "La réponse ne peut pas être reçue avant la lettre qui la demande." };
  const actions = s.actions.filter((a) => a.cause || a.correction || a.action || a.responsable || a.echeance || a.preuve);
  if (!actions.length) return { ok: false, erreur: "Saisissez au moins une action proposée par l'établissement." };
  const vus = new Set<string>();
  for (const a of actions) {
    const e = o.ouverts.get(a.ecart);
    if (!e) return { ok: false, erreur: "Un écart de la saisie est déjà validé ou n'est plus au rapport : rechargez la page." };
    if (vus.has(a.ecart)) return { ok: false, erreur: `${e.code} : une seule action par écart dans une réponse.` };
    vus.add(a.ecart);
    if (actionRequise(p, e.gravite) || a.action) {
      if (a.action.length < 3) return { ok: false, erreur: `${e.code} : décrivez l'action proposée.` };
      if (a.responsable.length < 2) return { ok: false, erreur: `${e.code} : indiquez qui en est responsable.` };
      if (!a.echeance) return { ok: false, erreur: `${e.code} : indiquez l'échéance de l'action.` };
    } else if (a.correction.length < 3) {
      return { ok: false, erreur: `${e.code} : décrivez la correction apportée.` };
    }
  }
  return { ok: true, recue_le: s.recue_le, canal: s.canal, actions };
}

export const schemaAvis = z.object({
  avis: z.enum(AVIS, { error: "Choisissez un avis." }),
  motif: z.string().trim().max(2000, "Observations : 2 000 caractères au plus.").default(""),
});

/** Avis sur une action : observations exigées sauf pour une action validée. */
export function controlerAvis(brut: unknown): { ok: true; avis: Avis; motif: string | null } | { ok: false; erreur: string } {
  const r = schemaAvis.safeParse(brut);
  if (!r.success) return { ok: false, erreur: r.error.issues[0]?.message ?? "Saisie incomplète." };
  const { avis, motif } = r.data;
  if (avis !== "validee" && motif.length < 3) return { ok: false, erreur: "Dites ce qu'il faut compléter ou reprendre : l'établissement le lira." };
  return { ok: true, avis, motif: motif.length >= 3 ? motif : null };
}

/** Délai supplémentaire : une fois, plafonné, motivé. */
export function controlerProlongation(p: Pick<Plan, "prolongation_max_jours">, jours: number, motif: string, deja: boolean): string | null {
  if (deja) return "Le délai supplémentaire a déjà été accordé : il ne s'accorde qu'une fois.";
  if (p.prolongation_max_jours < 1) return "Les réglages de cette mission ne prévoient pas de délai supplémentaire.";
  if (!Number.isInteger(jours) || jours < 1) return "Indiquez le nombre de jours accordés.";
  if (jours > p.prolongation_max_jours) return `Le délai supplémentaire est plafonné à ${p.prolongation_max_jours} jours.`;
  if (motif.trim().length < 3) return "Indiquez le motif de la demande de l'établissement.";
  return null;
}

/** Échéance après un envoi ou une réception : n jours calendaires. */
export function echeanceApres(le: string, jours: number): string {
  return ajouterJours(le, jours);
}
