import { z } from "zod";
import type { EffetMesureSignal, Parametre } from "@/modules/vigilance/regles";

// Règles pures des signaux et de leurs mesures (migration 0032, VIG-07) :
// états, jalons, saisies, gestes permis selon l'état.

export const ETATS_SIGNAL = ["validation", "analyse", "surveillance", "avis", "mesure", "clos"] as const;
export type EtatSignal = (typeof ETATS_SIGNAL)[number];
export const LIBELLES_ETAT_SIGNAL: Record<EtatSignal, string> = {
  validation: "À valider",
  analyse: "En analyse",
  surveillance: "Sous surveillance",
  avis: "Soumis à une instance",
  mesure: "Mesures en cours",
  clos: "Clos",
};
export const TAG_ETAT_SIGNAL: Record<EtatSignal, string> = {
  validation: "t-warn",
  analyse: "t-cours",
  surveillance: "t-neutre",
  avis: "t-reserve",
  mesure: "t-alerte",
  clos: "t-fait",
};

/** Les jalons du signal, tels que la maquette les montre. */
export const JALONS_SIGNAL = ["Détection", "Validation", "Analyse", "Avis de l'instance", "Mesure", "Clôture"] as const;
export function jalonDuSignal(etat: EtatSignal): number {
  return { validation: 1, analyse: 2, surveillance: 2, avis: 3, mesure: 4, clos: 5 }[etat];
}

export const ORIGINES_SIGNAL = ["notifications", "rapport_periodique", "litterature", "autre_autorite", "etude", "autre"] as const;
export type OrigineSignal = (typeof ORIGINES_SIGNAL)[number];
export const LIBELLES_ORIGINE_SIGNAL: Record<OrigineSignal, string> = {
  notifications: "Cas reçus (notifications spontanées)",
  rapport_periodique: "Rapport périodique d'un titulaire (PSUR)",
  litterature: "Littérature scientifique",
  autre_autorite: "Autre autorité, OMS ou centre de pharmacovigilance",
  etude: "Étude ou essai clinique",
  autre: "Autre",
};

export const CONCLUSIONS_SIGNAL = ["confirme", "non_confirme"] as const;
export type ConclusionSignal = (typeof CONCLUSIONS_SIGNAL)[number];
export const LIBELLES_CONCLUSION_SIGNAL: Record<ConclusionSignal, string> = {
  confirme: "Signal confirmé",
  non_confirme: "Signal non confirmé",
};

// ─── Numéros ───────────────────────────────────────────────────────────────

export const numeroSignal = (annee: number, n: number) => `SIG ${annee}-${String(n).padStart(2, "0")}`;
export const slugSignal = (numero: string) => numero.replace(/^SIG /, "");
export function numeroSignalDeSaisie(s: string): string | null {
  const m = /^(?:SIG[\s-]*)?(\d{4})-(\d{2,})$/i.exec(s.trim());
  return m ? `SIG ${m[1]}-${m[2]}` : null;
}
export const lienSignal = (numero: string) => `/vigilance/signaux/${slugSignal(numero)}`;

// ─── Saisies ───────────────────────────────────────────────────────────────

const vide = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const texte = (min: number, max: number, nom: string) =>
  z.string({ error: `${nom} : à renseigner.` }).trim().min(min, `${nom} : ${min} caractères au moins.`).max(max, `${nom} : ${max} caractères au plus.`);
const facultatif = (min: number, max: number, nom: string) => z.preprocess(vide, texte(min, max, nom).nullable()).default(null);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date au format JJ/MM/AAAA.");

export const schemaOuverture = z.object({
  produit: z.uuid("Choisissez le produit au référentiel."),
  effet: texte(3, 300, "Effet"),
  titre: facultatif(3, 200, "Intitulé"),
  code_meddra: z.preprocess(vide, z.string().trim().regex(/^\d{8}$/, "Code MedDRA : huit chiffres.").nullable()).default(null),
  origine: z.enum(ORIGINES_SIGNAL, { error: "Dites d'où vient le signal." }),
  precision_origine: facultatif(3, 300, "Précision sur l'origine"),
  constat: facultatif(3, 8000, "Constat"),
  /** Numéros des cas qui fondent le signal. */
  cas: z.array(z.string().trim().min(1)).max(50, "50 cas au plus à l'ouverture.").default([]),
  pilote: z.preprocess(vide, z.uuid().nullable()).default(null),
});
export type Ouverture = z.infer<typeof schemaOuverture>;

export const schemaConstat = z.object({ constat: texte(3, 8000, "Constat") });
export const schemaValidation = z.object({ constat: facultatif(3, 8000, "Constat") });
export const schemaMotif = z.object({ motif: texte(3, 500, "Motif") });
export const schemaSurveillance = z.object({ revoir_le: date, motif: texte(3, 2000, "Motif") });
export const schemaCloture = z.object({
  conclusion: z.enum(CONCLUSIONS_SIGNAL, { error: "Dites si le signal est confirmé." }),
  motif: texte(3, 2000, "Motif de la clôture"),
});
export const schemaSaisineSignal = z.object({
  instance: z.string().trim().min(1, "Choisissez l'instance."),
  question: texte(3, 2000, "Question posée"),
});
export const schemaMesure = z.object({
  type: z.string().trim().min(1, "Choisissez la mesure."),
  autorisation: z.preprocess(vide, z.uuid().nullable()).default(null),
  description: texte(3, 2000, "Description de la mesure"),
  echeance: z.preprocess(vide, date.nullable()).default(null),
});
export const schemaBilan = z.object({ bilan: texte(3, 2000, "Ce qui a été constaté") });
export const schemaRattachement = z.object({ cas: z.string().trim().min(1, "Indiquez le numéro du cas.") });

/** Titre proposé quand l'agent n'en donne pas : « Produit · effet ». */
export function titreDuSignal(produit: string, effet: string, titre: string | null): string {
  return (titre ?? `${produit} · ${effet}`).slice(0, 200);
}

/** Date du prochain point de surveillance proposé (jour + N mois). */
export function prochainPoint(jour: string, mois: number): string {
  const [a, m, j] = jour.split("-").map(Number) as [number, number, number];
  const d = new Date(Date.UTC(a, m - 1 + mois, 1));
  const dernier = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(j, dernier));
  return d.toISOString().slice(0, 10);
}

// ─── Gestes permis ─────────────────────────────────────────────────────────

export type Situation = {
  etat: EtatSignal;
  /** Une saisine attend l'avis d'une instance. */
  saisineOuverte: boolean;
  /** Une instance a rendu son avis sur le signal (l'instance consultée avant toute mesure, si les réglages en désignent une). */
  avisObtenu: boolean;
  avisRequis: string | null;
  /** Mesures décidées encore à mettre en œuvre. */
  mesuresOuvertes: number;
  instancesSaisissables: number;
};

export type Gestes = {
  valider: boolean;
  constat: boolean;
  surveiller: boolean;
  reprendre: boolean;
  saisir: boolean;
  retirerSaisine: boolean;
  decider: boolean;
  /** Pourquoi aucune mesure ne peut encore être décidée (affiché au pilote). */
  deciderEmpeche: string | null;
  clore: boolean;
  /** Conclusions possibles à la clôture. */
  conclusions: ConclusionSignal[];
  cloreEmpeche: string | null;
  rattacher: boolean;
};

/** Ce que le pilote peut faire du signal, selon son état. */
export function gestesDuSignal(s: Situation): Gestes {
  const ouvert = s.etat !== "clos";
  const avisRendu = s.etat === "avis" && !s.saisineOuverte;
  const peutMesure = s.etat === "analyse" || avisRendu || s.etat === "mesure";
  const deciderEmpeche = !peutMesure
    ? null
    : s.avisRequis && !s.avisObtenu
      ? `Les réglages demandent l'avis ${s.avisRequis} avant toute mesure : soumettez-lui d'abord le signal.`
      : null;
  const cloreEmpeche =
    s.etat === "avis" && s.saisineOuverte
      ? "Le signal attend l'avis d'une instance : retirez d'abord la saisine."
      : s.etat === "mesure" && s.mesuresOuvertes
        ? "Des mesures restent à mettre en œuvre : constatez-les ou annulez-les d'abord."
        : null;
  return {
    valider: s.etat === "validation",
    constat: ouvert,
    surveiller: s.etat === "analyse" || avisRendu,
    reprendre: s.etat === "surveillance" || avisRendu,
    saisir: s.etat === "analyse" && s.instancesSaisissables > 0,
    retirerSaisine: s.etat === "avis" && s.saisineOuverte,
    decider: peutMesure && !deciderEmpeche,
    deciderEmpeche,
    clore: ouvert && !cloreEmpeche,
    conclusions: s.etat === "validation" ? ["non_confirme"] : s.etat === "mesure" ? ["confirme"] : ["confirme", "non_confirme"],
    cloreEmpeche,
    rattacher: ouvert,
  };
}

/** Statuts de l'AMM qui montrent une suspension ou un retrait en place. */
export function mesureEnPlace(effet: EffetMesureSignal, statutAmm: string | null): boolean {
  if (effet === "suivi") return true;
  if (effet === "suspension") return statutAmm === "suspendue" || statutAmm === "retiree";
  return statutAmm === "retiree";
}

/** Le type de mesure choisi, dans les réglages du signal. */
export function typeDeMesure(p: Pick<Parametre, "signaux">, code: string) {
  return p.signaux.mesures.find((m) => m.code === code) ?? null;
}
