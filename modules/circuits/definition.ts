import { z } from "zod";
import { echeance, retrancherJoursOuvres, ajouterJoursOuvres, type Feries } from "@/modules/circuits/jours-ouvres";

// Définition d'un circuit, paramétrée sans code (écran Paramétrage →
// Circuits) et rangée en JSON dans circuit_version.definition. Une version
// publiée ne change plus (trigger de 0003). Pur : testé seul.

const code = z.string().regex(/^[a-z0-9][a-z0-9_]{1,40}$/, "Code : minuscules, chiffres et _ (2 à 41 caractères).");

export const FONCTIONS = ["nrs", "rs", "ri", "li", "mc", "vl", "ct", "lt", "lr", "transverse"] as const;
export type Fonction = (typeof FONCTIONS)[number];

/** Fonctions du référentiel GBT de l'OMS (et le transverse). */
export const LIBELLES_FONCTIONS: Record<Fonction, string> = {
  nrs: "Système national de réglementation",
  rs: "Homologation",
  ri: "Inspection",
  li: "Licences et autorisations d'établissement",
  mc: "Surveillance et contrôle du marché",
  vl: "Vigilances",
  ct: "Essais cliniques",
  lt: "Laboratoire de contrôle",
  lr: "Libération des lots",
  transverse: "Transverse",
};

const delai = z.object({
  jours: z.number().int().min(0).max(3650),
  unite: z.enum(["ouvres", "calendaires"]).default("ouvres"),
});

const etape = z.object({
  code,
  libelle: z.string().min(2).max(200),
  /** Qui agit : un agent de l'agence (rôle), le demandeur (horloge arrêtée), ou SIRI lui-même. */
  acteur: z.enum(["agence", "demandeur", "systeme"]).default("agence"),
  /** Code du rôle qui agit, pour une étape de l'agence. */
  role: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,40}$/).optional(),
  delai: delai.optional(),
  /** Relances, en jours ouvrés avant l'échéance (ex. [3, 1]). */
  relances: z.array(z.number().int().min(1).max(365)).max(5).default([]),
  /** Escalade : n jours ouvrés après l'échéance, vers un rôle (chef de service…). */
  escalade: z.object({ apres: z.number().int().min(0).max(365), role: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,40}$/) }).optional(),
  finale: z.boolean().default(false),
  /** Pour une étape finale : le dossier est clos (issue normale, favorable ou non) ou abandonné. */
  issue: z.enum(["clos", "abandonne"]).optional(),
});

const transition = z.object({
  de: code,
  vers: code,
  action: code,
  libelle: z.string().min(2).max(120),
  motif: z.enum(["interdit", "facultatif", "obligatoire"]).default("facultatif"),
  /** Documents produits en franchissant l'étape (codes de modèles : AMM, lettre de refus…). */
  documents: z.array(code).max(5).default([]),
  /**
   * Stade du travail métier qui fait franchir la suite d'elle-même
   * (modules/circuits/declencheurs.ts) ; sans lui, un agent la franchit.
   */
  declencheur: code.optional(),
});

export const schemaDefinition = z.object({
  initiale: code,
  /** Délai réglementaire global (ex. 120 jours ouvrés pour une AMM), prolongé des arrêts d'horloge. */
  delai_global: delai.optional(),
  etapes: z.array(etape).min(1).max(80),
  transitions: z.array(transition).max(300),
});

export const schemaEtape = etape;
export const schemaTransition = transition;

export type Definition = z.infer<typeof schemaDefinition>;
export type Etape = Definition["etapes"][number];
export type Transition = Definition["transitions"][number];

/** Contrôle complet d'une définition : forme, puis cohérence du graphe. Rend la liste des erreurs (vide : valide). */
export function controlerDefinition(brut: unknown): { ok: true; definition: Definition } | { ok: false; erreurs: string[] } {
  const r = schemaDefinition.safeParse(brut);
  if (!r.success) {
    return { ok: false, erreurs: r.error.issues.map((i) => `${i.path.join(".") || "définition"} : ${i.message}`) };
  }
  const d = r.data;
  const erreurs: string[] = [];
  const codes = new Map<string, Etape>();
  for (const e of d.etapes) {
    if (codes.has(e.code)) erreurs.push(`Étape « ${e.code} » en double.`);
    codes.set(e.code, e);
    if (e.acteur === "agence" && !e.role) erreurs.push(`Étape « ${e.code} » : indiquer le rôle qui agit.`);
    if (e.acteur !== "agence" && e.role) erreurs.push(`Étape « ${e.code} » : un rôle ne s'indique que pour une étape de l'agence.`);
    if (e.finale && (e.delai || e.relances.length || e.escalade)) erreurs.push(`Étape finale « ${e.code} » : ni délai, ni relance, ni escalade.`);
    if (e.issue && !e.finale) erreurs.push(`Étape « ${e.code} » : seule une étape finale a une issue.`);
    if ((e.relances.length || e.escalade) && !e.delai) erreurs.push(`Étape « ${e.code} » : une relance ou une escalade suppose un délai.`);
  }
  if (!codes.has(d.initiale)) erreurs.push(`Étape initiale « ${d.initiale} » inconnue.`);
  if (codes.get(d.initiale)?.finale) erreurs.push("L'étape initiale ne peut pas être finale.");
  const sorties = new Map<string, Transition[]>();
  const vues = new Set<string>();
  for (const t of d.transitions) {
    if (!codes.has(t.de)) erreurs.push(`Transition « ${t.action} » : étape de départ « ${t.de} » inconnue.`);
    if (!codes.has(t.vers)) erreurs.push(`Transition « ${t.action} » : étape d'arrivée « ${t.vers} » inconnue.`);
    if (codes.get(t.de)?.finale) erreurs.push(`Transition « ${t.action} » : une étape finale n'a pas de suite.`);
    const cle = `${t.de}/${t.action}`;
    if (vues.has(cle)) erreurs.push(`Action « ${t.action} » en double sur l'étape « ${t.de} ».`);
    if (t.declencheur) {
      // Franchie par SIRI : personne pour motiver, et les documents naissent des gestes eux-mêmes.
      if (t.motif === "obligatoire") erreurs.push(`Suite « ${t.action} » : franchie d'elle-même, elle ne peut pas exiger de motif.`);
      if (t.documents.length) erreurs.push(`Suite « ${t.action} » : franchie d'elle-même, elle ne produit pas de document.`);
      const meme = `${t.de}#${t.declencheur}`;
      if (vues.has(meme)) erreurs.push(`Étape « ${t.de} » : deux suites suivent le même déclencheur.`);
      vues.add(meme);
    }
    vues.add(cle);
    sorties.set(t.de, [...(sorties.get(t.de) ?? []), t]);
  }
  for (const e of d.etapes) {
    if (!e.finale && !sorties.get(e.code)?.length) erreurs.push(`Étape « ${e.code} » : aucune suite, et elle n'est pas finale.`);
  }
  // Toute étape doit être atteignable, et toute étape doit pouvoir mener à une fin.
  const atteintes = new Set<string>([d.initiale]);
  const pile = [d.initiale];
  while (pile.length) {
    for (const t of sorties.get(pile.pop()!) ?? []) {
      if (!atteintes.has(t.vers)) {
        atteintes.add(t.vers);
        pile.push(t.vers);
      }
    }
  }
  for (const e of d.etapes) if (!atteintes.has(e.code)) erreurs.push(`Étape « ${e.code} » : jamais atteinte depuis l'étape initiale.`);
  const menentAFin = new Set(d.etapes.filter((e) => e.finale).map((e) => e.code));
  let change = true;
  while (change) {
    change = false;
    for (const t of d.transitions) {
      if (menentAFin.has(t.vers) && !menentAFin.has(t.de)) {
        menentAFin.add(t.de);
        change = true;
      }
    }
  }
  if (!d.etapes.some((e) => e.finale)) erreurs.push("Le circuit n'a aucune étape finale.");
  else for (const e of d.etapes) if (!menentAFin.has(e.code)) erreurs.push(`Étape « ${e.code} » : aucune issue ne mène à une fin.`);
  return erreurs.length ? { ok: false, erreurs } : { ok: true, definition: d };
}

/**
 * Profils d'intervenants externes (expert, membre d'instance, organisme
 * partenaire) : leur rôle ne donne pas accès aux dossiers du circuit, seulement
 * à ceux où ils sont désignés (vue designation_dossier). ACC-04, ACC-09.
 */
export const PROFILS_SUR_DESIGNATION = ["expert", "membre_instance", "partenaire"] as const;

export function etapeDe(d: Definition, codeEtape: string): Etape {
  const e = d.etapes.find((x) => x.code === codeEtape);
  if (!e) throw new Error(`Étape « ${codeEtape} » absente du circuit.`);
  return e;
}

/** Actions possibles depuis une étape. */
export function actionsDe(d: Definition, codeEtape: string): Transition[] {
  return d.transitions.filter((t) => t.de === codeEtape);
}

/** Les suites qu'un agent franchit : celles qui suivent un déclencheur avancent d'elles-mêmes. */
export function actionsManuelles(d: Definition, codeEtape: string): Transition[] {
  return actionsDe(d, codeEtape).filter((t) => !t.declencheur);
}

export type Planification = {
  echeance: string | null;
  taches: { type: "relance" | "depassement" | "escalade"; du_le: string; destinataire_role: string | null }[];
};

/**
 * Échéance d'une étape commencée le jour `entree` (ou celle que le métier lui
 * impose : délai de réponse d'une demande, délai de la voie), et tâches de l'échéancier :
 * relances avant l'échéance (jamais avant l'entrée), dépassement le
 * lendemain ouvré de l'échéance, escalade n jours ouvrés après.
 */
export function planifier(e: Etape, entree: string, feries: Feries, finImposee?: string): Planification {
  if ((!e.delai && !finImposee) || e.finale) return { echeance: null, taches: [] };
  const fin = finImposee ?? echeance(entree, e.delai!, feries);
  const taches: Planification["taches"] = [];
  const destinataire = e.acteur === "agence" ? e.role ?? null : null;
  for (const n of [...new Set(e.relances)].sort((a, b) => b - a)) {
    const jour = retrancherJoursOuvres(fin, n, feries);
    if (jour > entree) taches.push({ type: "relance", du_le: jour, destinataire_role: destinataire });
  }
  taches.push({ type: "depassement", du_le: ajouterJoursOuvres(fin, 1, feries), destinataire_role: destinataire });
  if (e.escalade) {
    taches.push({ type: "escalade", du_le: ajouterJoursOuvres(fin, Math.max(1, e.escalade.apres), feries), destinataire_role: e.escalade.role });
  }
  return { echeance: fin, taches };
}
