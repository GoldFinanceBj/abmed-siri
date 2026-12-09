import { z } from "zod";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import { CANAUX } from "@/modules/inspection/suites-regles";

// Règles des actions immédiates sur site (migration 0018), pures : alerte de
// risque immédiat, mesure conservatoire et son procès-verbal, échéances,
// maintien et levée. Partagées par le serveur, l'écran et la tablette ;
// testées seules.

export const TYPES_ALERTE = ["produit_nocif", "produit_falsifie", "conditions_dangereuses"] as const;
export type TypeAlerte = (typeof TYPES_ALERTE)[number];
export const LIBELLES_ALERTE: Record<TypeAlerte, string> = {
  produit_nocif: "Produit nocif",
  produit_falsifie: "Produit falsifié",
  conditions_dangereuses: "Conditions dangereuses",
};

export const TYPES_MESURE = ["quarantaine", "arret_activite", "scelles"] as const;
export type TypeMesure = (typeof TYPES_MESURE)[number];
export const LIBELLES_MESURE: Record<TypeMesure, string> = {
  quarantaine: "Mise en quarantaine",
  arret_activite: "Arrêt d'activité",
  scelles: "Apposition de scellés",
};

/** Qui signe le procès-verbal d'une mesure, sur la tablette. */
export const ROLES_PV = ["inspecteur", "etablissement", "opj"] as const;
export type RolePv = (typeof ROLES_PV)[number];
export const LIBELLES_ROLE_PV: Record<RolePv, string> = {
  inspecteur: "Inspecteur",
  etablissement: "Représentant de l'établissement",
  opj: "Officier de police judiciaire",
};

export const rolesRequis = (opj: boolean): RolePv[] => (opj ? ["inspecteur", "etablissement", "opj"] : ["inspecteur", "etablissement"]);

/**
 * Le procès-verbal est-il complet ? Une signature par signataire requis :
 * l'inspecteur et l'officier de police judiciaire (s'il y a eu appui)
 * signent ; le représentant de l'établissement signe ou refuse, et son
 * refus s'inscrit. Rend le motif du refus, ou null.
 */
export function pvIncomplet(opj: boolean, signatures: readonly { role: RolePv; refus: boolean }[]): string | null {
  const requis = rolesRequis(opj);
  for (const s of signatures) {
    if (!requis.includes(s.role)) return `Le procès-verbal ne porte pas de signature « ${LIBELLES_ROLE_PV[s.role]} » sans appui d'un officier de police judiciaire.`;
    if (s.refus && s.role !== "etablissement") return `${LIBELLES_ROLE_PV[s.role]} : seul le représentant de l'établissement peut refuser de signer.`;
  }
  for (const r of requis) {
    const n = signatures.filter((s) => s.role === r).length;
    if (n === 0) return `Signature manquante au procès-verbal : ${LIBELLES_ROLE_PV[r].toLowerCase()}.`;
    if (n > 1) return `Deux signatures « ${LIBELLES_ROLE_PV[r]} » au même procès-verbal.`;
  }
  return null;
}

const HEURE_MS = 3_600_000;

/** Échéances d'une alerte, comptées depuis l'heure où elle a été donnée sur le terrain. */
export function echeancesAlerte(donneeLe: Date, r: { evaluation_heures: number; information_dg_heures: number }) {
  return {
    evaluation: new Date(donneeLe.getTime() + r.evaluation_heures * HEURE_MS),
    informationDg: new Date(donneeLe.getTime() + r.information_dg_heures * HEURE_MS),
  };
}

/** Date limite de la décision sur une mesure : jour de la mesure + n jours calendaires. */
export const decisionAvant = (jourMesure: string, jours: number) => ajouterJours(jourMesure, jours);

// ─── Gestes de la direction ────────────────────────────────────────────────

const jour = (quoi: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `Indiquez ${quoi}.`);
const texte = (quoi: string, max = 2000) =>
  z
    .string()
    .trim()
    .min(3, `${quoi} : 3 caractères au moins.`)
    .max(max, `${quoi} : ${max} caractères au plus.`);
const facultatif = z.preprocess((x) => (x === "" || x === undefined ? null : x), jour("une date").nullable());

export const schemaEvaluation = z.object({ evaluation: texte("Évaluation") });

export const schemaMaintien = z.object({
  le: jour("la date de la décision"),
  motif: texte("Fondement et motif"),
  levee_prevue: facultatif,
});

export const schemaNotificationMesure = z.object({
  le: jour("la date de notification"),
  canal: z.enum(CANAUX, { error: "Choisissez le canal de notification." }),
});

export const schemaLevee = z.object({
  le: jour("la date de levée"),
  verification_le: facultatif,
  motif: texte("Motif de la levée"),
  notifiee_le: jour("la date de notification à l'établissement"),
  canal: z.enum(CANAUX, { error: "Choisissez le canal de notification." }),
});

type Ok<T> = { ok: true; v: T } | { ok: false; erreur: string };
const premier = (e: z.ZodError) => e.issues[0]?.message ?? "Saisie incomplète.";

/** Maintien décidé par le directeur général : daté entre la mesure et aujourd'hui ; levée prévue après. */
export function controlerMaintien(brut: unknown, jourMesure: string, jourCourant: string): Ok<z.output<typeof schemaMaintien>> {
  const r = schemaMaintien.safeParse(brut);
  if (!r.success) return { ok: false, erreur: premier(r.error) };
  const v = r.data;
  if (v.le < jourMesure) return { ok: false, erreur: "La décision ne précède pas la mesure." };
  if (v.le > jourCourant) return { ok: false, erreur: "La date de la décision n'est pas dans le futur." };
  if (v.levee_prevue !== null && v.levee_prevue < v.le) return { ok: false, erreur: "La levée prévue suit la décision." };
  return { ok: true, v };
}

/** Notification d'un maintien : après la décision, pas dans le futur. */
export function controlerNotificationMesure(brut: unknown, decidee: string, jourCourant: string): Ok<z.output<typeof schemaNotificationMesure>> {
  const r = schemaNotificationMesure.safeParse(brut);
  if (!r.success) return { ok: false, erreur: premier(r.error) };
  if (r.data.le < decidee) return { ok: false, erreur: "La notification suit la décision." };
  if (r.data.le > jourCourant) return { ok: false, erreur: "La date de notification n'est pas dans le futur." };
  return { ok: true, v: r.data };
}

/**
 * Levée datée : après la mesure (et le maintien, s'il y en a un), pas dans
 * le futur ; la vérification sur place, si elle est indiquée, la précède ;
 * la notification à l'établissement la suit.
 */
export function controlerLevee(brut: unknown, apres: string, jourMesure: string, jourCourant: string): Ok<z.output<typeof schemaLevee>> {
  const r = schemaLevee.safeParse(brut);
  if (!r.success) return { ok: false, erreur: premier(r.error) };
  const v = r.data;
  if (v.le < apres) return { ok: false, erreur: apres === jourMesure ? "La levée ne précède pas la mesure." : "La levée ne précède pas la décision de maintien." };
  if (v.le > jourCourant) return { ok: false, erreur: "La date de levée n'est pas dans le futur." };
  if (v.verification_le !== null && (v.verification_le < jourMesure || v.verification_le > v.le)) {
    return { ok: false, erreur: "La vérification sur place se situe entre la mesure et la levée." };
  }
  if (v.notifiee_le < v.le) return { ok: false, erreur: "La notification suit la levée." };
  if (v.notifiee_le > jourCourant) return { ok: false, erreur: "La date de notification n'est pas dans le futur." };
  return { ok: true, v };
}

/** État d'une mesure, lu par l'écran et la tablette. */
export type EtatMesure = "en_vigueur" | "maintenue" | "levee";
export const LIBELLES_ETAT_MESURE: Record<EtatMesure, string> = {
  en_vigueur: "En vigueur, décision attendue",
  maintenue: "Maintenue par le directeur général",
  levee: "Levée",
};
