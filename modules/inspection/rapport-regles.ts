import { z } from "zod";
import { ajouterJours, ajouterJoursOuvres, type Feries } from "@/modules/circuits/jours-ouvres";
import {
  compter,
  conclusionCalculee,
  delaiDe,
  DOCUMENTS_DELAI,
  GRAVITES,
  graviteProposee,
  LIBELLES_GRAVITE,
  type Comptes,
  type Delai,
  type DocumentDelai,
  type Gravite,
  type Parametre,
} from "@/modules/inspection/regles";

// Règles du rapport d'inspection (migration 0015), pures : codes des écarts,
// conclusion, échéances des trois rapports, contrôle d'un écart et de la
// soumission. Partagées par le serveur et l'écran ; testées seules.

export const STATUTS_RAPPORT = ["redaction", "soumis", "relu", "approuve", "diffuse"] as const;
export type StatutRapport = (typeof STATUTS_RAPPORT)[number];
export const LIBELLES_STATUT_RAPPORT: Record<StatutRapport, string> = {
  redaction: "En rédaction",
  soumis: "Soumis",
  relu: "Relu",
  approuve: "Approuvé",
  diffuse: "Diffusé",
};

const LETTRE: Record<Gravite, string> = { critique: "C", majeur: "M", mineur: "m" };

/** Codes affichés (C1, M1, M2, m1…) : lettre de la gravité et rang dans cette gravité, dans l'ordre d'inscription. */
export function codesEcarts(l: readonly { id: string; numero: number; gravite: Gravite }[]): Map<string, string> {
  const rang: Record<Gravite, number> = { critique: 0, majeur: 0, mineur: 0 };
  const r = new Map<string, string>();
  for (const e of [...l].sort((a, b) => a.numero - b.numero)) r.set(e.id, `${LETTRE[e.gravite]}${++rang[e.gravite]}`);
  return r;
}

/** Ordre d'affichage : critiques, puis majeurs, puis mineurs ; dans l'ordre d'inscription. */
export function trierEcarts<T extends { numero: number; gravite: Gravite }>(l: readonly T[]): T[] {
  return [...l].sort((a, b) => GRAVITES.indexOf(a.gravite) - GRAVITES.indexOf(b.gravite) || a.numero - b.numero);
}

export function bilan(p: Pick<Parametre, "seuils" | "conclusion_defaut">, gravites: Iterable<Gravite>): { comptes: Comptes; calculee: string } {
  const comptes = compter(gravites);
  return { comptes, calculee: conclusionCalculee(p, comptes) };
}

/**
 * Texte opposable tiré de la référence d'un point de grille (« BPD 3.1 »,
 * « LOI, art. 40 ») : son premier mot doit être un code de la nomenclature
 * des textes de référence ; le reste fait l'article. Sinon, rien.
 */
export function referenceDePoint(reference: string, textes: Iterable<string>): { texte: string; article: string } | null {
  const m = /^\s*([A-Za-z0-9_.-]{1,40})\s*[,;:]?\s*(.*)$/s.exec(reference);
  if (!m) return null;
  const mot = m[1]!.toUpperCase();
  const texte = [...textes].find((t) => t.toUpperCase() === mot);
  return texte ? { texte, article: m[2]!.trim().slice(0, 200) } : null;
}

export type Echeance = { document: DocumentDelai; delai: Delai; le: string };

/**
 * Échéances du rapport préliminaire, du rapport et de la clôture, comptées
 * depuis la fin de l'inspection (AAAA-MM-JJ) : délai du type d'inspection,
 * selon qu'un écart critique a été relevé. Un délai en heures se compte en
 * jours ouvrés entamés (72 h : trois jours ouvrés).
 */
export function echeances(p: Pick<Parametre, "delais">, type: string, critique: boolean, fin: string, feries: Feries): Echeance[] {
  const r: Echeance[] = [];
  for (const document of DOCUMENTS_DELAI) {
    const delai = delaiDe(p, document, type, critique);
    if (!delai) continue;
    const le =
      delai.unite === "jours"
        ? ajouterJours(fin, delai.valeur)
        : ajouterJoursOuvres(fin, delai.unite === "heures" ? Math.ceil(delai.valeur / 24) : delai.valeur, feries);
    r.push({ document, delai, le });
  }
  return r;
}

const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date invalide.");

/** Saisie d'un écart (formulaire du rapport). */
export const schemaEcart = z.object({
  texte: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/, "Sans référence opposable, pas d'écart : choisissez le texte de référence."),
  article: z.string().trim().max(200, "Article : 200 caractères au plus.").default(""),
  constat: z.string().trim().min(3, "Décrivez le constat.").max(4000, "Constat : 4 000 caractères au plus."),
  reponses: z.array(z.string().regex(/^[a-z0-9][a-z0-9_]{0,40}$/)).max(100).default([]),
  gravite: z.enum(GRAVITES, { error: "Choisissez la gravité retenue." }),
  motif_gravite: z.string().trim().max(2000, "Motif : 2 000 caractères au plus.").default(""),
  discute: z.boolean().default(false),
  discute_le: jour.nullable().default(null),
  discute_avec: z.string().trim().max(200, "Interlocuteur : 200 caractères au plus.").default(""),
});
export type SaisieEcart = z.input<typeof schemaEcart>;

export type EcartControle = {
  texte: string;
  article: string;
  constat: string;
  reponses: string[];
  proposee_par: "arbre" | "releve";
  gravite_proposee: Gravite;
  gravite: Gravite;
  motif_gravite: string | null;
  discute_le: string | null;
  discute_avec: string | null;
};

/**
 * Contrôle d'un écart : texte opposable connu, réponses de l'arbre connues,
 * gravité proposée (par l'arbre dès qu'on y a répondu, sinon celle du
 * terrain pour un écart venu du relevé, sinon par l'arbre), motif si la
 * gravité retenue en diffère, trace de la discussion avec l'établissement.
 */
export function controlerEcart(
  p: Pick<Parametre, "arbre" | "non_discute">,
  brut: unknown,
  o: { textes: ReadonlySet<string>; jour: string; graviteTerrain: Gravite | null },
): { ok: true; ecart: EcartControle } | { ok: false; erreur: string } {
  const r = schemaEcart.safeParse(brut);
  if (!r.success) return { ok: false, erreur: r.error.issues[0]?.message ?? "Saisie incomplète." };
  const s = r.data;
  if (!o.textes.has(s.texte)) return { ok: false, erreur: "Ce texte de référence est inconnu ou retiré (Paramétrage → Nomenclatures)." };
  const questions = new Set(p.arbre.etapes.flatMap((e) => e.questions.map((q) => q.code)));
  if (s.reponses.some((q) => !questions.has(q))) return { ok: false, erreur: "L'arbre de gravité a changé : rechargez la page." };
  const reponses = [...new Set(s.reponses)];
  const parArbre = reponses.length > 0 || o.graviteTerrain === null;
  const proposee = parArbre ? graviteProposee(p.arbre, reponses) : o.graviteTerrain!;
  const motif = s.motif_gravite || null;
  if (s.gravite !== proposee && (!motif || motif.length < 3)) {
    return { ok: false, erreur: `La gravité retenue diffère de la gravité proposée (${LIBELLES_GRAVITE[proposee].toLowerCase()}) : dites pourquoi (facteur aggravant ou atténuant).` };
  }
  let discute_le: string | null = null;
  let discute_avec: string | null = null;
  if (s.discute) {
    if (!s.discute_le) return { ok: false, erreur: "Indiquez quand l'écart a été discuté avec l'établissement." };
    if (s.discute_le > o.jour) return { ok: false, erreur: "La date de la discussion ne peut pas être dans le futur." };
    if (s.discute_avec.length < 2) return { ok: false, erreur: "Indiquez avec qui l'écart a été discuté (nom et qualité)." };
    discute_le = s.discute_le;
    discute_avec = s.discute_avec;
  } else if (p.non_discute === "inscription") {
    return { ok: false, erreur: "Un écart non discuté avec l'établissement ne peut pas figurer au rapport : discutez-le d'abord, puis inscrivez-le." };
  }
  return {
    ok: true,
    ecart: {
      texte: s.texte,
      article: s.article,
      constat: s.constat,
      reponses,
      proposee_par: parArbre ? "arbre" : "releve",
      gravite_proposee: proposee,
      gravite: s.gravite,
      motif_gravite: s.gravite === proposee ? null : motif,
      discute_le,
      discute_avec,
    },
  };
}

/** La conclusion retenue : la calculée en mode « calculée » ; celle choisie par l'inspecteur en mode « motivée ». */
export function conclusionRetenue(p: Pick<Parametre, "mode" | "conclusions">, choisie: string | null, calculee: string): string {
  if (p.mode === "calculee" || !choisie || !p.conclusions.some((c) => c.code === choisie)) return calculee;
  return choisie;
}

/** La motivation est exigée en mode « calculée », et en mode « motivée » quand la conclusion diffère de la calculée. */
export function motivationExigee(p: Pick<Parametre, "mode">, retenue: string, calculee: string): boolean {
  return p.mode === "calculee" || retenue !== calculee;
}

/** Ce qui empêche de soumettre le rapport : une phrase par manque (vide : il peut partir). */
export function blocagesSoumission(
  p: Pick<Parametre, "mode" | "conclusions" | "seuils" | "conclusion_defaut">,
  r: { niveau_risque: string | null; conclusion: string | null; motivation: string },
  ecarts: readonly { id: string; numero: number; gravite: Gravite; discute_le: string | null }[],
): string[] {
  const l: string[] = [];
  const codes = codesEcarts(ecarts);
  const non = trierEcarts(ecarts).filter((e) => !e.discute_le).map((e) => codes.get(e.id)!);
  if (non.length) {
    l.push(`${non.join(", ")} ${non.length > 1 ? "n'ont pas été discutés" : "n'a pas été discuté"} avec l'établissement : un manquement non discuté ne peut figurer au rapport.`);
  }
  if (!r.niveau_risque) l.push("Choisissez le niveau de risque établi au huis clos.");
  const { calculee } = bilan(p, ecarts.map((e) => e.gravite));
  const retenue = conclusionRetenue(p, r.conclusion, calculee);
  if (motivationExigee(p, retenue, calculee) && r.motivation.trim().length < 3) {
    l.push(p.mode === "calculee" ? "Motivez la conclusion." : "La conclusion retenue diffère de la conclusion calculée : motivez-la.");
  }
  return l;
}
