import { z } from "zod";
import type { Parametre } from "@/modules/vigilance/regles";

// Règles pures des cas de vigilance (migration 0030) : listes fermées,
// contenu d'une version (calqué sur l'ICH E2B(R3)), saisies, validité,
// gravité, doublons, échéances.

// ─── Listes fermées ────────────────────────────────────────────────────────

export const NATURES_CAS = ["effet_indesirable", "mapi", "erreur_medicamenteuse"] as const;
export type NatureCas = (typeof NATURES_CAS)[number];
export const LIBELLES_NATURE_CAS: Record<NatureCas, string> = {
  effet_indesirable: "Effet indésirable",
  mapi: "Manifestation post-vaccinale (MAPI)",
  erreur_medicamenteuse: "Erreur médicamenteuse",
};

/** Qui déclare : qualification du déclarant (ICH E2B C.2.r.4), ou le titulaire. */
export const DECLARANTS = ["medecin", "pharmacien", "autre_professionnel", "patient", "titulaire", "autre"] as const;
export type Declarant = (typeof DECLARANTS)[number];
export const LIBELLES_DECLARANT: Record<Declarant, string> = {
  medecin: "Médecin",
  pharmacien: "Pharmacien",
  autre_professionnel: "Autre professionnel de santé",
  patient: "Patient ou proche",
  titulaire: "Titulaire d'AMM",
  autre: "Autre",
};
export const PROFESSIONNELS: readonly Declarant[] = ["medecin", "pharmacien", "autre_professionnel"];

export const CANAUX_CAS = ["formulaire", "portail", "courrier", "courriel", "telephone", "sur_place", "fiche", "e2b"] as const;
export type CanalCas = (typeof CANAUX_CAS)[number];
export const LIBELLES_CANAL_CAS: Record<CanalCas, string> = {
  formulaire: "Formulaire public",
  portail: "Portail du titulaire",
  courrier: "Courrier",
  courriel: "Courriel",
  telephone: "Téléphone",
  sur_place: "À l'accueil",
  fiche: "Fiche de notification papier",
  e2b: "Échange E2B(R3)",
};
/** Canaux d'une déclaration saisie par un agent. */
export const CANAUX_SAISIE = ["courrier", "courriel", "telephone", "sur_place", "fiche"] as const satisfies readonly CanalCas[];

/** Critères de gravité de l'ICH E2A (E2B E.i.3.2). */
export const CRITERES_GRAVITE = ["deces", "vie", "hospitalisation", "incapacite", "anomalie_congenitale", "medical"] as const;
export type CritereGravite = (typeof CRITERES_GRAVITE)[number];
export const LIBELLES_CRITERE: Record<CritereGravite, string> = {
  deces: "Décès",
  vie: "Mise en jeu du pronostic vital",
  hospitalisation: "Hospitalisation ou prolongation d'hospitalisation",
  incapacite: "Incapacité ou invalidité",
  anomalie_congenitale: "Anomalie ou malformation congénitale",
  medical: "Autre situation médicalement grave",
};
/** Les mêmes critères, dits pour le public. */
export const LIBELLES_CRITERE_PUBLIC: Record<CritereGravite, string> = {
  deces: "La personne est décédée",
  vie: "Sa vie a été en danger",
  hospitalisation: "Elle a été hospitalisée",
  incapacite: "Elle garde un handicap ou une incapacité",
  anomalie_congenitale: "Un bébé est né avec une malformation",
  medical: "Un médecin juge la situation grave",
};

/** Issue d'un effet (E2B E.i.7). */
export const ISSUES = ["retabli", "en_cours", "non_retabli", "sequelles", "deces", "inconnue"] as const;
export type Issue = (typeof ISSUES)[number];
export const LIBELLES_ISSUE: Record<Issue, string> = {
  retabli: "Rétabli",
  en_cours: "En cours de rétablissement",
  non_retabli: "Non rétabli",
  sequelles: "Rétabli avec séquelles",
  deces: "Décès",
  inconnue: "Inconnue",
};

/** Rôle d'un produit dans le cas (E2B G.k.1). */
export const ROLES_PRODUIT = ["suspect", "concomitant", "interaction"] as const;
export type RoleProduit = (typeof ROLES_PRODUIT)[number];
export const LIBELLES_ROLE_PRODUIT: Record<RoleProduit, string> = { suspect: "Suspect", concomitant: "Concomitant", interaction: "Interaction" };

/** Mesure prise sur le produit (E2B G.k.8). */
export const ACTIONS_PRODUIT = ["arret", "dose_reduite", "dose_augmentee", "inchangee", "inconnue", "sans_objet"] as const;
export type ActionProduit = (typeof ACTIONS_PRODUIT)[number];
export const LIBELLES_ACTION_PRODUIT: Record<ActionProduit, string> = {
  arret: "Arrêté",
  dose_reduite: "Dose réduite",
  dose_augmentee: "Dose augmentée",
  inchangee: "Inchangé",
  inconnue: "Inconnue",
  sans_objet: "Sans objet",
};

export const SEXES = ["F", "M"] as const;
export const LIBELLES_SEXE: Record<(typeof SEXES)[number], string> = { F: "Féminin", M: "Masculin" };
export const UNITES_AGE = ["annee", "mois", "semaine", "jour"] as const;
export type UniteAge = (typeof UNITES_AGE)[number];
export const LIBELLES_UNITE_AGE: Record<UniteAge, [string, string]> = {
  annee: ["an", "ans"],
  mois: ["mois", "mois"],
  semaine: ["semaine", "semaines"],
  jour: ["jour", "jours"],
};

export const ETATS_CAS = ["a_trier", "complement", "evaluation", "clos", "non_retenu", "fusionne"] as const;
export type EtatCas = (typeof ETATS_CAS)[number];
export const LIBELLES_ETAT_CAS: Record<EtatCas, string> = {
  a_trier: "À trier",
  complement: "Information demandée",
  evaluation: "À évaluer",
  clos: "Clos",
  non_retenu: "Non retenu",
  fusionne: "Fusionné",
};
export const NIVEAU_ETAT_CAS: Record<EtatCas, string> = {
  a_trier: "t-warn",
  complement: "t-cours",
  evaluation: "t-cours",
  clos: "t-fait",
  non_retenu: "t-neutre",
  fusionne: "t-neutre",
};
/** Ce que voit le déclarant (suivi public, portail) : rien de l'évaluation. */
export const ETAT_POUR_LE_DECLARANT: Record<EtatCas, string> = {
  a_trier: "Reçue : un pharmacien de l'agence va l'examiner.",
  complement: "L'agence a besoin d'informations complémentaires : elle vous contacte si vous avez laissé vos coordonnées.",
  evaluation: "En cours d'évaluation.",
  clos: "Examinée : votre déclaration a été prise en compte.",
  non_retenu: "Examinée : elle ne relève pas de la vigilance ou ne peut être exploitée en l'état.",
  fusionne: "Examinée : elle rejoint une déclaration déjà reçue sur le même cas.",
};
export const JALONS_CAS = ["Reçu", "Trié", "Évalué", "Clos"] as const;
export function jalonCas(e: EtatCas): number {
  return { a_trier: 0, complement: 1, non_retenu: 1, fusionne: 1, evaluation: 1, clos: 3 }[e];
}

// ─── Contenu d'une version ─────────────────────────────────────────────────

export const texte = (min: number, max: number) => z.string().trim().min(min, `${min} caractères au moins.`).max(max, `${max} caractères au plus.`);
export const vide = (v: unknown) => (v === "" || v === undefined ? null : v);
export const facultatif = (min: number, max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v ?? null), texte(min, max).nullable());
export const date = z.preprocess(vide, z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date attendue au format JJ/MM/AAAA.").nullable());
export const nombre = (min: number, max: number) =>
  z.preprocess((v) => (v === "" || v === undefined || v === null ? null : Number(v)), z.number().min(min).max(max).nullable());
export const choix = <T extends readonly [string, ...string[]]>(l: T, message: string) => z.preprocess(vide, z.enum(l, message).nullable());

export const schemaPatient = z.object({
  initiales: z.preprocess(vide, z.string().trim().regex(/^[A-Za-zÀ-ÿ.\- ]{1,10}$/, "Initiales : 10 lettres au plus.").nullable()).default(null),
  sexe: choix(SEXES, "Sexe : F ou M.").default(null),
  age: nombre(0, 150).default(null),
  unite_age: choix(UNITES_AGE, "Unité de l'âge inconnue.").default(null),
  naissance: date.default(null),
  poids_kg: nombre(0.2, 400).default(null),
  // Inconnue (null) reste inconnue : relire un contenu enregistré ne doit pas la changer en « non ».
  grossesse: z.preprocess((v) => (v === "" || v === undefined || v === null ? null : v === true || v === "oui"), z.boolean().nullable()).default(null),
  antecedents: facultatif(2, 2000).default(null),
});
export type Patient = z.infer<typeof schemaPatient>;

export const schemaProduit = z.object({
  role: z.enum(ROLES_PRODUIT, "Rôle du produit : suspect, concomitant ou interaction.").default("suspect"),
  nom: texte(2, 200),
  /** Autorisation du référentiel, quand le produit y est reconnu. */
  autorisation_id: z.preprocess(vide, z.uuid().nullable()).default(null),
  substance: facultatif(2, 300).default(null),
  lot: facultatif(1, 60).default(null),
  voie: facultatif(2, 80).default(null),
  posologie: facultatif(1, 200).default(null),
  debut: date.default(null),
  fin: date.default(null),
  indication: facultatif(2, 300).default(null),
  action: choix(ACTIONS_PRODUIT, "Mesure prise inconnue.").default(null),
  /** Vaccin : rang de la dose. */
  dose: nombre(1, 20).default(null),
});
export type Produit = z.infer<typeof schemaProduit>;

export const schemaEffet = z.object({
  description: texte(3, 2000),
  debut: date.default(null),
  fin: date.default(null),
  issue: z.enum(ISSUES, "Issue de l'effet inconnue.").default("inconnue"),
  criteres: z.array(z.enum(CRITERES_GRAVITE, "Critère de gravité inconnu.")).max(CRITERES_GRAVITE.length).default([]),
});
export type Effet = z.infer<typeof schemaEffet>;

export const schemaContenu = z.object({
  patient: schemaPatient,
  produits: z.array(schemaProduit).min(1, "Indiquez au moins un médicament.").max(20, "20 médicaments au plus."),
  effets: z.array(schemaEffet).min(1, "Décrivez au moins un effet.").max(20, "20 effets au plus."),
  recit: facultatif(3, 8000).default(null),
  /** Lieu de survenue, tel que le déclarant le dit (commune, établissement). */
  lieu: facultatif(2, 200).default(null),
});
export type Contenu = z.infer<typeof schemaContenu>;

/** Contrôles qui dépendent du jour : dates dans l'ordre, rien dans le futur, un produit suspect. */
export function controlerContenu(c: Contenu, jour: string): string | null {
  if (!c.produits.some((p) => p.role !== "concomitant")) return "Indiquez au moins un médicament suspect.";
  const dates: [string | null, string][] = [
    [c.patient.naissance, "La date de naissance"],
    ...c.produits.flatMap((p): [string | null, string][] => [
      [p.debut, `Le début du traitement par ${p.nom}`],
      [p.fin, `La fin du traitement par ${p.nom}`],
    ]),
    ...c.effets.flatMap((e, i): [string | null, string][] => [
      [e.debut, `Le début de l'effet ${i + 1}`],
      [e.fin, `La fin de l'effet ${i + 1}`],
    ]),
  ];
  for (const [d, quoi] of dates) if (d && d > jour) return `${quoi} ne peut pas être dans le futur.`;
  for (const p of c.produits) if (p.debut && p.fin && p.fin < p.debut) return `${p.nom} : le traitement finit avant de commencer.`;
  for (const [i, e] of c.effets.entries()) if (e.debut && e.fin && e.fin < e.debut) return `Effet ${i + 1} : il finit avant de commencer.`;
  if ((c.patient.age === null) !== (c.patient.unite_age === null)) return "Âge : indiquez la valeur et l'unité.";
  if (c.patient.grossesse && c.patient.sexe === "M") return "Grossesse indiquée pour un patient de sexe masculin.";
  return null;
}

/** Deux contenus disent-ils la même chose ? (l'ordre des clés d'un JSON relu n'est pas celui de l'écriture) */
export function memeContenu(a: Contenu, b: Contenu): boolean {
  const canonique = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(canonique) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).sort(([k], [l]) => (k < l ? -1 : 1)).map(([k, v]) => [k, canonique(v)])) : x;
  return JSON.stringify(canonique(a)) === JSON.stringify(canonique(b));
}

export const estGrave = (c: Pick<Contenu, "effets">) => c.effets.some((e) => e.criteres.length > 0);
export const criteresDe = (c: Pick<Contenu, "effets">): CritereGravite[] => CRITERES_GRAVITE.filter((k) => c.effets.some((e) => e.criteres.includes(k)));

/** Les quatre critères d'un cas valide (ICH E2D) : patient, déclarant, produit suspect, effet identifiables. */
export function criteresMinimaux(
  c: Contenu,
  d: { declarant: Declarant; canal: CanalCas; contact: boolean },
): { patient: boolean; declarant: boolean; produit: boolean; effet: boolean } {
  const p = c.patient;
  return {
    patient: Boolean(p.initiales || p.sexe || p.age !== null || p.naissance),
    // Joignable, ou de qualité connue par un canal identifié (professionnel, titulaire, saisie par l'agence).
    declarant: d.contact || d.canal !== "formulaire" || PROFESSIONNELS.includes(d.declarant),
    produit: c.produits.some((x) => x.role !== "concomitant" && x.nom.trim().length >= 2),
    effet: c.effets.some((e) => e.description.trim().length >= 3),
  };
}

/** « 34 ans », « 6 mois ». */
export function ageEnClair(p: Pick<Patient, "age" | "unite_age">): string | null {
  if (p.age === null || !p.unite_age) return null;
  const [un, plusieurs] = LIBELLES_UNITE_AGE[p.unite_age];
  return `${p.age} ${p.age >= 2 ? plusieurs : un}`;
}

/** Résumé d'une ligne : « Amoxicilline 500 mg · éruption cutanée ». */
export function resumeCas(c: Pick<Contenu, "produits" | "effets">): { produit: string; effet: string } {
  const suspects = c.produits.filter((p) => p.role !== "concomitant");
  const produit = (suspects[0] ?? c.produits[0])!.nom + (suspects.length > 1 ? ` (+${suspects.length - 1})` : "");
  const mots = c.effets[0]!.description.trim().split(/\s+/);
  const premier = mots.length > 8 ? `${mots.slice(0, 8).join(" ").replace(/[\s,;:.!?–-]+$/, "")}…` : mots.join(" ");
  return { produit, effet: premier + (c.effets.length > 1 ? ` (+${c.effets.length - 1})` : "") };
}

// ─── Doublons ──────────────────────────────────────────────────────────────

export function normaliser(t: string): string {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const ecartJours = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

/**
 * Deux déclarations décrivent-elles peut-être le même cas ? Même produit
 * suspect (même autorisation, ou même premier mot du nom), et au moins un
 * indice de plus : effets débutant à moins de `fenetre` jours d'écart, ou
 * même patient (sexe et âge, ou initiales). Rend les raisons, vide sinon.
 */
export function ressemblance(a: Contenu, b: Contenu, fenetre: number): string[] {
  const suspects = (c: Contenu) => c.produits.filter((p) => p.role !== "concomitant");
  const mot = (n: string) => normaliser(n).split(" ")[0] ?? "";
  const produit = suspects(a).some((p) =>
    suspects(b).some((q) => (p.autorisation_id && p.autorisation_id === q.autorisation_id) || (mot(p.nom).length >= 4 && mot(p.nom) === mot(q.nom))),
  );
  if (!produit) return [];
  const raisons = ["même produit suspect"];
  const debuts = (c: Contenu) => c.effets.map((e) => e.debut).filter((d): d is string => d !== null);
  if (debuts(a).some((x) => debuts(b).some((y) => ecartJours(x, y) <= fenetre))) raisons.push("effets à dates proches");
  const pa = a.patient;
  const pb = b.patient;
  if ((pa.initiales && pb.initiales && normaliser(pa.initiales) === normaliser(pb.initiales)) ||
      (pa.sexe && pa.sexe === pb.sexe && pa.age !== null && pa.age === pb.age && pa.unite_age === pb.unite_age)) {
    raisons.push("même patient");
  }
  return raisons.length > 1 ? raisons : [];
}

// ─── Saisies ───────────────────────────────────────────────────────────────

/**
 * Le formulaire public : quatre pas (qui déclare, le médicament, l'effet,
 * vous recontacter). Le champ `site_web`, caché, n'est rempli que par un robot.
 */
export const schemaDeclarationPublique = z.object({
  declarant: z.enum(DECLARANTS, "Dites qui vous êtes."),
  nature: z.enum(NATURES_CAS).default("effet_indesirable"),
  produit: texte(2, 200),
  lot: facultatif(1, 60).default(null),
  effet: texte(3, 2000),
  debut: date.default(null),
  criteres: z.array(z.enum(CRITERES_GRAVITE, "Critère de gravité inconnu.")).max(CRITERES_GRAVITE.length).default([]),
  sexe: choix(SEXES, "Sexe : F ou M.").default(null),
  age: nombre(0, 150).default(null),
  unite_age: choix(UNITES_AGE, "Unité de l'âge inconnue.").default(null),
  lieu: facultatif(2, 200).default(null),
  declarant_nom: facultatif(2, 200).default(null),
  declarant_contact: facultatif(3, 200).default(null),
  site_web: z.string().max(0, "Envoi refusé.").default(""),
});
export type DeclarationPublique = z.infer<typeof schemaDeclarationPublique>;

/** La première version d'une déclaration du formulaire public. */
export function contenuDeLaDeclaration(d: DeclarationPublique): Contenu {
  return schemaContenu.parse({
    patient: { sexe: d.sexe, age: d.age, unite_age: d.age === null ? null : (d.unite_age ?? "annee") },
    produits: [{ role: "suspect", nom: d.produit, lot: d.lot }],
    effets: [{ description: d.effet, debut: d.debut, criteres: d.criteres }],
    lieu: d.lieu,
  });
}

/** Une déclaration reçue par un autre canal, saisie par un agent. */
export const schemaSaisieAgent = z.object({
  canal: z.enum(CANAUX_SAISIE, "Choisissez le canal de réception."),
  declarant: z.enum(DECLARANTS, "Dites qui déclare."),
  nature: z.enum(NATURES_CAS, "Choisissez la nature du cas."),
  declarant_nom: facultatif(2, 200).default(null),
  declarant_contact: facultatif(3, 200).default(null),
  contenu: schemaContenu,
});
export type SaisieAgent = z.infer<typeof schemaSaisieAgent>;

/** Une déclaration du titulaire, depuis son portail. */
export const schemaDeclarationPortail = z.object({
  nature: z.enum(NATURES_CAS, "Choisissez la nature du cas."),
  contenu: schemaContenu,
});

/** Tri : le cas est valide (il part à l'évaluation), incomplet (information demandée), ou non retenu. */
export const schemaTri = z
  .object({
    decision: z.enum(["valide", "complement", "non_retenu"], "Dites ce que devient la déclaration."),
    nature: z.enum(NATURES_CAS, "Choisissez la nature du cas."),
    grave: z.preprocess((v) => (v === "" || v === undefined ? null : v === true || v === "oui"), z.boolean().nullable()).default(null),
    evaluateur: z.preprocess(vide, z.uuid().nullable()).default(null),
    motif: facultatif(3, 4000).default(null),
  })
  .superRefine((x, ctx) => {
    if (x.decision === "valide" && x.grave === null) ctx.addIssue({ code: "custom", path: ["grave"], message: "Dites si le cas est grave." });
    if (x.decision !== "valide" && !x.motif) {
      ctx.addIssue({
        code: "custom",
        path: ["motif"],
        message: x.decision === "complement" ? "Dites quelle information manque (3 caractères au moins)." : "Un cas non retenu se motive (3 caractères au moins).",
      });
    }
  });
export type Tri = z.infer<typeof schemaTri>;

export const schemaDemandeComplement = z.object({ motif: texte(3, 4000) });

export const schemaEvaluation = z.object({
  /** Numéro de la version lue par l'évaluateur (revérifié). */
  version: z.coerce.number().int().positive(),
  criteres: z.array(z.enum(CRITERES_GRAVITE, "Critère de gravité inconnu.")).max(CRITERES_GRAVITE.length).default([]),
  codage: z.array(z.object({ effet: z.number().int().min(0), terme: texte(2, 200), code: z.preprocess(vide, z.string().regex(/^\d{8}$/, "Code MedDRA : 8 chiffres.").nullable()).default(null) })),
  imputabilite: z.array(z.object({ produit: z.number().int().min(0), effet: z.number().int().min(0), categorie: z.string().min(1, "Choisissez l'imputabilité de chaque médicament suspect pour chaque effet.") })),
  avis: texte(3, 4000),
});
export type Evaluation = z.infer<typeof schemaEvaluation>;

/** Chaque effet codé, chaque couple produit suspect / effet imputé, dans les catégories des réglages. */
export function controlerEvaluation(e: Evaluation, c: Contenu, p: Pick<Parametre, "imputabilite">): string | null {
  for (const x of e.codage) if (x.effet >= c.effets.length) return "Codage : effet inconnu.";
  for (const [i] of c.effets.entries()) {
    if (e.codage.filter((x) => x.effet === i).length !== 1) return `Codez l'effet ${i + 1} (un terme).`;
  }
  const categories = new Set(p.imputabilite.categories.map((x) => x.code));
  for (const x of e.imputabilite) {
    if (x.produit >= c.produits.length || x.effet >= c.effets.length) return "Imputabilité : produit ou effet inconnu.";
    if (c.produits[x.produit]!.role === "concomitant") return "Imputabilité : un produit concomitant ne s'impute pas.";
    if (!categories.has(x.categorie)) return "Imputabilité : catégorie inconnue des réglages.";
  }
  for (const [pi, prod] of c.produits.entries()) {
    if (prod.role === "concomitant") continue;
    for (const [ei] of c.effets.entries()) {
      if (e.imputabilite.filter((x) => x.produit === pi && x.effet === ei).length !== 1) {
        return `Imputabilité : dites-la pour ${prod.nom} et l'effet ${ei + 1}.`;
      }
    }
  }
  return null;
}

// ─── Échéances ─────────────────────────────────────────────────────────────

const JOUR_MS = 86_400_000;
export const ajouterJours = (d: Date, j: number) => new Date(d.getTime() + j * JOUR_MS);

const duree = (ms: number) => {
  const h = Math.floor(Math.abs(ms) / 3_600_000);
  if (h >= 48) return `${Math.floor(h / 24)} j`;
  if (h >= 1) return `${h} h`;
  return `${Math.max(1, Math.round(Math.abs(ms) / 60_000))} min`;
};

/** L'échéance qui court, dite en clair, avec sa teinte. */
export function echeanceCas(
  x: { etat: EtatCas; trierAvant: Date; evaluerAvant: Date | null; complementAvant: string | null; grave: boolean | null },
  maintenant: Date,
  jour: string,
): { texte: string; niveau: string } | null {
  if (x.etat === "a_trier") {
    const reste = x.trierAvant.getTime() - maintenant.getTime();
    return reste < 0 ? { texte: `tri en retard de ${duree(reste)}`, niveau: "t-alerte" } : { texte: `à trier : reste ${duree(reste)}`, niveau: reste < JOUR_MS ? "t-warn" : "t-cours" };
  }
  if (x.etat === "evaluation" && x.evaluerAvant) {
    const reste = x.evaluerAvant.getTime() - maintenant.getTime();
    const quoi = x.grave ? "cas grave" : "évaluation";
    return reste < 0 ? { texte: `${quoi} : en retard de ${duree(reste)}`, niveau: "t-alerte" } : { texte: `${quoi} : reste ${duree(reste)}`, niveau: x.grave || reste < 2 * JOUR_MS ? "t-warn" : "t-cours" };
  }
  if (x.etat === "complement" && x.complementAvant) {
    return x.complementAvant < jour ? { texte: "réponse attendue : délai passé", niveau: "t-warn" } : { texte: "réponse attendue", niveau: "t-cours" };
  }
  return null;
}

/** Numéro lu dans une adresse (« 2026-0412 ») ou saisi (« VIG 2026-0412 »). */
export function numeroDeSaisie(s: string): string | null {
  const m = /^(?:VIG[\s-]*)?(\d{4})-(\d{4,})$/i.exec(s.trim());
  return m ? `VIG ${m[1]}-${m[2]}` : null;
}
export const slugCas = (numero: string) => numero.replace(/^VIG /, "");
