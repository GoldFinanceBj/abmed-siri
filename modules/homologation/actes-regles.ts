import { z } from "zod";
import { formatDate } from "@/lib/format";
import { ajouterJours, ajouterMois } from "@/modules/circuits/jours-ouvres";
import { montantEnClair, type Famille, type NatureMesure, type Parametre, type TypeDemande } from "@/modules/homologation/regles";

// Règles pures des actes de l'homologation (lot 3, #53e) : ce qu'une demande
// appelle comme acte, le numéro d'une autorisation délivrée, la période de
// validité ouverte par la signature, ce qu'une saisie doit contenir. Sans
// base : testées seules, lues par le module et par les écrans.

export const NATURES_ACTE = ["delivrance", "renouvellement", "variation", "prix", "suspension", "retrait", "levee"] as const;
export type NatureActe = (typeof NATURES_ACTE)[number];

export const LIBELLES_NATURE_ACTE: Record<NatureActe, string> = {
  delivrance: "Décision de délivrance",
  renouvellement: "Décision de renouvellement",
  variation: "Décision d'approbation de la variation",
  prix: "Décision de prix",
  suspension: "Décision de suspension",
  retrait: "Décision de retrait",
  levee: "Levée de la suspension",
};

/** Modèle de document de chaque acte (Paramétrage → Modèles de documents, fonction Homologation). */
export const MODELES_ACTES: Record<NatureActe, string> = {
  delivrance: "decision_amm",
  renouvellement: "decision_renouvellement",
  variation: "decision_variation",
  prix: "decision_prix",
  suspension: "decision_suspension",
  retrait: "decision_retrait",
  levee: "decision_levee",
};

export const STATUTS_ACTE = ["prepare", "signe", "publie", "retire"] as const;
export type StatutActe = (typeof STATUTS_ACTE)[number];
export const LIBELLES_STATUT_ACTE: Record<StatutActe, string> = {
  prepare: "Au parapheur",
  signe: "Signé",
  publie: "Notifié et publié",
  retire: "Retiré",
};
export const NIVEAU_STATUT_ACTE: Record<StatutActe, "cours" | "fait" | "neutre"> = { prepare: "cours", signe: "cours", publie: "fait", retire: "neutre" };

/** L'acte qu'appelle une demande accordée, selon la famille de son type (et, pour une mesure, la mesure qu'il décide). */
export function natureDeLaDemande(f: Famille, mesure: NatureMesure | null = null): NatureActe {
  if (f === "renouvellement") return "renouvellement";
  if (f === "variation") return "variation";
  if (f === "prix") return "prix";
  if (f === "mesure") {
    if (!mesure) throw new Error("Type de mesure sans mesure décidée : les réglages sont incohérents.");
    return mesure;
  }
  return "delivrance";
}

/** Les mesures sur une autorisation. */
export const NATURES_DE_MESURE: readonly NatureActe[] = ["suspension", "retrait", "levee"];

/** Durée d'une suspension dans l'acte : « 6 mois », « 1 an », ou jusqu'à sa levée. */
export function dureeSuspensionEnClair(mois: number | null): string {
  return mois === null ? "jusqu'à sa levée" : validiteEnClair(mois);
}

/** « BJ-AMM-2026-0007 » : pays, sigle de ce que délivre le type, année de préparation, rang. */
export function numeroAutorisation(pays: string, sigle: string, annee: number, rang: number): string {
  return `${pays.toUpperCase()}-${sigle}-${annee}-${String(rang).padStart(4, "0")}`;
}

/** « 5 ans », « 1 an », « 18 mois ». */
export function validiteEnClair(mois: number): string {
  if (mois % 12 === 0) return mois === 12 ? "1 an" : `${mois / 12} ans`;
  return `${mois} mois`;
}

/** Une autorisation délivrée vaut, à compter de la signature, la validité des réglages (veille de la date anniversaire comprise). */
export function periodeDelivrance(signeLe: string, mois: number): { du: string; au: string } {
  return { du: signeLe, au: ajouterJours(ajouterMois(signeLe, mois), -1) };
}

/**
 * Renouvellement : la nouvelle période suit la précédente sans interruption
 * quand l'acte est signé avant l'échéance ; après l'échéance, elle part de la
 * signature (hypothèse de travail, à relire avec l'agence).
 */
export function periodeRenouvellement(signeLe: string, expirationPrecedente: string | null, mois: number): { du: string; au: string } {
  const du = expirationPrecedente && signeLe <= expirationPrecedente ? ajouterJours(expirationPrecedente, 1) : signeLe;
  return { du, au: ajouterJours(ajouterMois(du, mois), -1) };
}

/** Fin d'une suspension à durée fixée (nulle : jusqu'à levée) : la veille de la date anniversaire. */
export function finSuspension(signeLe: string, dureeMois: number | null): string | null {
  return dureeMois === null ? null : ajouterJours(ajouterMois(signeLe, dureeMois), -1);
}

/** Ce que délivre un type de demande accordée : ses réglages, ou ceux de l'autorisation renouvelée. */
export function ceQueDelivre(t: Pick<TypeDemande, "delivre" | "famille" | "libelle">): { libelle: string; sigle: string; validite_mois: number } | null {
  if (!t.delivre) return null;
  return { libelle: t.delivre.libelle, sigle: t.delivre.sigle, validite_mois: t.delivre.validite_mois };
}

// ── Saisies ─────────────────────────────────────────────────────────────

const jourIso = (quoi: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `Indiquez ${quoi}.`);
const observations = z.string().trim().max(4000, "Observations : 4 000 caractères au plus.").default("");

const videANul = (v: unknown) => (v === "" || v === undefined || v === null ? null : typeof v === "string" ? Number(v) : v);

/**
 * Préparation de l'acte d'une demande accordée : observations (motivation,
 * pour une mesure) ; la nature d'une variation ; le prix retenu ; la durée
 * d'une suspension (vide : jusqu'à sa levée).
 */
export const schemaPreparation = z.object({
  observations,
  nature_variation: z.string().regex(/^[A-Za-z0-9_.-]{1,20}$/).nullable().default(null),
  prix: z.coerce.number({ error: "Prix : un nombre entier de francs CFA." }).int("Prix : un nombre entier de francs CFA.").positive("Prix : un montant positif.").max(1_000_000_000).nullable().default(null),
  duree_mois: z.preprocess(
    videANul,
    z
      .number({ error: "Durée : un nombre entier de mois." })
      .int("Durée : un nombre entier de mois.")
      .min(1, "Durée : un mois au moins.")
      .max(120, "Durée : 120 mois au plus.")
      .nullable()
      .default(null),
  ),
});
export type SaisiePreparation = z.infer<typeof schemaPreparation>;

/** Contrôle la préparation selon la nature de l'acte (variation : nature connue des réglages ; prix : montant). */
export function controlerPreparation(
  nature: NatureActe,
  p: Pick<Parametre, "natures_variation">,
  brut: unknown,
  deja: { nature_variation: string | null; prix_demande: number | null },
): { ok: true; saisie: SaisiePreparation } | { ok: false; erreur: string } {
  const r = schemaPreparation.safeParse(brut);
  if (!r.success) return { ok: false, erreur: r.error.issues[0]!.message };
  const s = { ...r.data };
  if (nature === "variation") {
    s.nature_variation = deja.nature_variation ?? s.nature_variation;
    if (!s.nature_variation) return { ok: false, erreur: "Indiquez la nature de la variation retenue." };
    if (!p.natures_variation.some((n) => n.code === s.nature_variation)) return { ok: false, erreur: "Nature de variation inconnue des réglages : rechargez la page." };
  } else s.nature_variation = null;
  if (nature === "prix") {
    s.prix ??= deja.prix_demande;
    if (!s.prix) return { ok: false, erreur: "Indiquez le prix grossiste hors taxe retenu." };
  } else s.prix = null;
  if (nature !== "suspension") s.duree_mois = null;
  if ((nature === "suspension" || nature === "retrait") && s.observations.length < 3) {
    return { ok: false, erreur: `Indiquez la motivation ${nature === "suspension" ? "de la suspension" : "du retrait"} : elle figure dans l'acte.` };
  }
  return { ok: true, saisie: s };
}

export const schemaSignature = z.object({ le: jourIso("la date de signature") });
export const schemaPublication = z.object({ le: jourIso("la date de notification au titulaire") });
export const schemaRetraitActe = z.object({ motif: z.string().trim().min(3, "Indiquez pourquoi l'acte retourne au rédacteur.").max(2000) });

// ── Histoire d'une autorisation ─────────────────────────────────────────

export const NATURES_VIE = ["delivrance", "renouvellement", "variation", "prix", "suspension", "retrait", "levee", "fin_suspension", "expiration", "saisie"] as const;
export type NatureVie = (typeof NATURES_VIE)[number];

export const LIBELLES_NATURE_VIE: Record<NatureVie, string> = {
  delivrance: "Délivrance",
  renouvellement: "Renouvellement",
  variation: "Variation",
  prix: "Prix",
  suspension: "Suspension",
  retrait: "Retrait",
  levee: "Levée de la suspension",
  fin_suspension: "Fin de la suspension",
  expiration: "Expiration",
  saisie: "Statut saisi au référentiel",
};

const STATUTS_EN_CLAIR: Record<string, string> = { valide: "en vigueur", suspendue: "suspendue", retiree: "retirée", expiree: "expirée", refusee: "refusée" };
const jj = (d: unknown) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d) ? formatDate(d) : null);
const montant = (n: unknown) => (typeof n === "number" ? montantEnClair(n) : null);
const texte = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : null);

/** Ce qu'une ligne de l'histoire d'une autorisation dit en clair, d'après les détails inscrits par l'acte ou la saisie. */
export function resumeVie(nature: NatureVie, d: Record<string, unknown>): string {
  switch (nature) {
    case "delivrance":
      return jj(d.au) ? `Délivrée, valable du ${jj(d.du)} au ${jj(d.au)}` : "Délivrée";
    case "renouvellement":
      return `Renouvelée jusqu'au ${jj(d.au) ?? "—"}${jj(d.precedente) ? ` (échéance précédente : ${jj(d.precedente)})` : ""}`;
    case "variation": {
      const quoi = [texte(d.libelle), texte(d.objet)].filter(Boolean).join(" — ");
      return quoi ? `Variation approuvée : ${quoi}` : "Variation approuvée";
    }
    case "prix":
      return `Prix grossiste hors taxe : ${montant(d.montant) ?? "—"}${montant(d.precedent) ? ` (précédent : ${montant(d.precedent)})` : ""}`;
    case "suspension":
      return jj(d.jusquau) ? `Suspendue jusqu'au ${jj(d.jusquau)}` : "Suspendue jusqu'à sa levée";
    case "retrait":
      return "Retirée";
    case "levee":
      return "Suspension levée";
    case "fin_suspension":
      return "Fin de la suspension à son terme";
    case "expiration":
      return jj(d.echeance) ? `Arrivée à échéance le ${jj(d.echeance)}` : "Arrivée à échéance";
    case "saisie": {
      const avant = STATUTS_EN_CLAIR[String(d.avant)] ?? String(d.avant ?? "—");
      const apres = STATUTS_EN_CLAIR[String(d.apres)] ?? String(d.apres ?? "—");
      return `Statut changé au référentiel : ${avant} → ${apres}`;
    }
  }
}
