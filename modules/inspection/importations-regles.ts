import { z } from "zod";
import { estDateIso } from "@/lib/format";

// Contrôle technique à l'importation (IP-POS-0002, étapes C3.1 à C3.6) :
// libellés, états, préavis, marges de péremption, priorité par le risque et
// contrôles des saisies. Pur : partagé avec les formulaires, testé seul.

export const CANAUX_IMPORT = ["portail", "courriel", "courrier", "sur_place"] as const;
export type CanalImport = (typeof CANAUX_IMPORT)[number];
export const LIBELLES_CANAL_IMPORT: Record<CanalImport, string> = {
  portail: "En ligne, par l'importateur",
  courriel: "Courriel",
  courrier: "Courrier",
  sur_place: "Déposée à l'agence",
};
/** Ce qu'un agent enregistre pour le compte d'un importateur. */
export const CANAUX_IMPORT_INTERNES = ["courriel", "courrier", "sur_place"] as const satisfies readonly CanalImport[];

export const POINTS_ENTREE = ["port", "aeroport", "frontiere"] as const;
export type PointEntree = (typeof POINTS_ENTREE)[number];
export const LIBELLES_POINT_ENTREE: Record<PointEntree, string> = { port: "Port", aeroport: "Aéroport", frontiere: "Frontière terrestre" };

/** Le motif d'importation fixe la marge exigée : un produit homologué, ou un produit à homologuer (échantillons, autorisation spéciale). */
export const MOTIFS_LOT = ["homologue", "a_homologuer"] as const;
export type MotifLot = (typeof MOTIFS_LOT)[number];
export const LIBELLES_MOTIF_LOT: Record<MotifLot, string> = { homologue: "Produit homologué (AMM)", a_homologuer: "Produit à homologuer" };

export const DECISIONS_IMPORT = ["mainlevee", "consignation", "refoulement"] as const;
export type DecisionImport = (typeof DECISIONS_IMPORT)[number];
export const LIBELLES_DECISION_IMPORT: Record<DecisionImport, string> = {
  mainlevee: "Mainlevée",
  consignation: "Consignation de lots, mainlevée du reste",
  refoulement: "Refoulement",
};
export const NIVEAU_DECISION_IMPORT: Record<DecisionImport, string> = { mainlevee: "t-fait", consignation: "t-warn", refoulement: "t-alerte" };

export const RISQUES_IMPORT = ["faible", "moyen", "eleve"] as const;
export type RisqueImport = (typeof RISQUES_IMPORT)[number];
/** Libellés accordés à « priorité ». */
export const LIBELLES_RISQUE_IMPORT: Record<RisqueImport, string> = { faible: "Faible", moyen: "Moyenne", eleve: "Élevée" };
export const NIVEAU_RISQUE_IMPORT: Record<RisqueImport, string> = { faible: "t-neutre", moyen: "t-warn", eleve: "t-alerte" };
const RANG_RISQUE: Record<RisqueImport, number> = { eleve: 0, moyen: 1, faible: 2 };

export type EtatImport = "a_programmer" | "programme" | "a_decider" | "decide";
export const LIBELLES_ETAT_IMPORT: Record<EtatImport, string> = {
  a_programmer: "À programmer",
  programme: "Contrôle programmé",
  a_decider: "Contrôlé, à décider",
  decide: "Décidé",
};
export const NIVEAU_ETAT_IMPORT: Record<EtatImport, string> = { a_programmer: "t-warn", programme: "t-cours", a_decider: "t-warn", decide: "t-fait" };
/** Ce que voit l'importateur : un état en clair, rien des notes de l'inspection. */
export const ETAT_POUR_L_IMPORTATEUR: Record<EtatImport, string> = {
  a_programmer: "Reçue : le contrôle va être programmé.",
  programme: "Contrôle programmé : un inspecteur viendra au lieu de contrôle indiqué.",
  a_decider: "Contrôle effectué : la décision va vous être notifiée.",
  decide: "Décision rendue.",
};
export const JALONS_IMPORT = ["Demande", "Programmé", "Contrôlé", "Décidé"] as const;

export function etatImport(x: { programme_le: unknown; controle_le: unknown; decide_le: unknown }): EtatImport {
  if (x.decide_le) return "decide";
  if (x.controle_le) return "a_decider";
  if (x.programme_le) return "programme";
  return "a_programmer";
}
export function jalonImport(e: EtatImport): number {
  return { a_programmer: 1, programme: 2, a_decider: 3, decide: 4 }[e];
}

// ─── Réglages ──────────────────────────────────────────────────────────────

export const IMPORTATION_DEFAUT = {
  /** Préavis exigé de l'importateur, en heures avant l'arrivée déclarée. */
  preavis_heures: 72,
  /** Durée de validité restante exigée à l'arrivée d'un produit homologué, en mois. */
  marge_mois: 6,
  /** Fraction de la durée de vie exigée pour un produit à homologuer (deux tiers). */
  fraction_numerateur: 2,
  fraction_denominateur: 3,
  /** Le contrôle à l'importation peut être fait par un seul inspecteur (dérogation à l'équipe de deux ou trois). */
  inspecteurs_min: 1,
  inspecteurs_max: 3,
};
export type ReglageImport = typeof IMPORTATION_DEFAUT;

// ─── Dates et heures ───────────────────────────────────────────────────────

const HEURE_MS = 3_600_000;

/** Décalage (ms) du fuseau à un instant donné. */
function decalage(instant: number, fuseau: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: fuseau, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(instant))
      .map((x) => [x.type, x.value]),
  );
  return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!) - Math.floor(instant / 60_000) * 60_000;
}

/** « 2026-12-10 » et « 08:30 », heure du pays → instant. */
export function instantLocal(jour: string, heure: string, fuseau: string): Date {
  const [a, m, j] = jour.split("-").map(Number);
  const [h, mi] = heure.split(":").map(Number);
  const naif = Date.UTC(a!, m! - 1, j!, h!, mi!);
  return new Date(naif - decalage(naif - decalage(naif, fuseau), fuseau));
}

/** Préavis donné par l'importateur : heures pleines entre le dépôt et l'arrivée déclarée (négatif si l'arrivée est passée). */
export function preavisHeures(deposeLe: Date, arrivee: Date): number {
  const ms = arrivee.getTime() - deposeLe.getTime();
  return ms >= 0 ? Math.floor(ms / HEURE_MS) : -Math.ceil(-ms / HEURE_MS);
}

/** Dernier jour du mois « 2027-06 » → « 2027-06-30 » (une péremption se lit à la fin de son mois). */
export function finDeMois(mois: string): string {
  const [a, m] = mois.split("-").map(Number);
  return new Date(Date.UTC(a!, m!, 0)).toISOString().slice(0, 10);
}

/** Mois entiers de `de` à `a` (dates AAAA-MM-JJ), arrondis par défaut ; négatif si `a` précède `de`. */
export function moisEntiers(de: string, a: string): number {
  const [y1, m1, d1] = de.split("-").map(Number);
  const [y2, m2, d2] = a.split("-").map(Number);
  // Arrondi par défaut : un mois commencé ne compte pas (lecture prudente de la marge).
  return (y2! - y1!) * 12 + (m2! - m1!) - (d2! < d1! ? 1 : 0);
}

export type Marge = { reste: number; min: number; ok: boolean; regle: string };

/**
 * Marge de péremption d'un lot à l'arrivée (C3.5) : six mois de validité au
 * moins pour un produit homologué, deux tiers de sa durée de vie pour un
 * produit à homologuer (réglages). Un contrôle arithmétique : le système le
 * fait, l'inspecteur n'a pas à le refaire.
 */
export function margeLot(l: { peremption: string; motif: MotifLot; duree_vie_mois: number | null }, arrivee: string, r: ReglageImport): Marge {
  const reste = moisEntiers(arrivee, finDeMois(l.peremption.slice(0, 7)));
  if (l.motif === "a_homologuer" && l.duree_vie_mois) {
    const min = Math.ceil((l.duree_vie_mois * r.fraction_numerateur) / r.fraction_denominateur);
    return { reste, min, ok: reste >= min, regle: `${r.fraction_numerateur}/${r.fraction_denominateur} de ${l.duree_vie_mois} mois` };
  }
  return { reste, min: r.marge_mois, ok: reste >= r.marge_mois, regle: "règle générale" };
}

/** « 06/2027 » */
export const moisLisible = (peremption: string) => `${peremption.slice(5, 7)}/${peremption.slice(0, 4)}`;

// ─── Priorité par le risque (C3.3) ─────────────────────────────────────────

export type FacteursRisque = {
  preavisRespecte: boolean;
  chaineFroid: boolean;
  lotsAHomologuer: number;
  lotsHorsMarge: number;
  /** Consignations ou refoulements de cet importateur sur les douze derniers mois. */
  antecedents: number;
};

/**
 * Priorité proposée, pour programmer par le risque et non par l'ordre
 * d'arrivée : chaque facteur compte, ses raisons sont dites en clair. La
 * direction de l'inspection la confirme ou la change en programmant.
 */
export function risqueImport(f: FacteursRisque): { niveau: RisqueImport; raisons: string[] } {
  const raisons: string[] = [];
  let points = 0;
  if (f.antecedents > 0) {
    points += 2;
    raisons.push(`${f.antecedents} consignation${f.antecedents > 1 ? "s ou refoulements" : " ou refoulement"} sur douze mois`);
  }
  if (f.lotsHorsMarge > 0) {
    points += 2;
    raisons.push(`${f.lotsHorsMarge} lot${f.lotsHorsMarge > 1 ? "s" : ""} sous la marge de péremption`);
  }
  if (f.chaineFroid) {
    points += 1;
    raisons.push("produits sous chaîne du froid");
  }
  if (f.lotsAHomologuer > 0) {
    points += 1;
    raisons.push("produits à homologuer");
  }
  if (!f.preavisRespecte) {
    points += 1;
    raisons.push("préavis non respecté");
  }
  return { niveau: points >= 3 ? "eleve" : points >= 1 ? "moyen" : "faible", raisons };
}

/** Ordre de traitement : à faire d'abord, puis la priorité, puis l'arrivée la plus proche. */
export function comparerImports(
  a: { etat: EtatImport; priorite: RisqueImport; arrivee: Date },
  b: { etat: EtatImport; priorite: RisqueImport; arrivee: Date },
): number {
  const fait = (x: { etat: EtatImport }) => (x.etat === "decide" ? 1 : 0);
  return fait(a) - fait(b) || RANG_RISQUE[a.priorite] - RANG_RISQUE[b.priorite] || a.arrivee.getTime() - b.arrivee.getTime();
}

/** Décision que le contrôle appelle : mainlevée si tout est conforme, consignation des lots non conformes sinon. */
export function decisionProposee(c: { documentaire: boolean; physique: boolean; lotsNonConformes: number; lots: number }): DecisionImport {
  if (!c.documentaire || c.lotsNonConformes >= c.lots) return "refoulement";
  if (c.lotsNonConformes > 0 || !c.physique) return "consignation";
  return "mainlevee";
}

// ─── Saisies ───────────────────────────────────────────────────────────────

const texte = (min: number, max: number) => z.string().trim().min(min, `${min} caractères au moins.`).max(max, `${max} caractères au plus.`);
const facultatif = (min: number, max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), texte(min, max).nullable().default(null));
const uuid = (message: string) => z.preprocess((v) => (v === "" ? null : v), z.uuid(message).nullable().default(null));

export const LOTS_MAX = 60;

export const schemaLot = z
  .object({
    produit: texte(2, 300),
    produit_id: uuid("Produit inconnu du référentiel."),
    lot: z.string().trim().min(1, "Indiquez le numéro de lot.").max(60, "60 caractères au plus pour un numéro de lot."),
    peremption: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Indiquez le mois de péremption (MM/AAAA)."),
    motif: z.enum(MOTIFS_LOT, "Dites si le produit est homologué ou à homologuer."),
    duree_vie_mois: z.preprocess(
      (v) => (v === "" || v === null || v === undefined ? null : Number(v)),
      z.number().int("Durée de vie en mois entiers.").min(1, "Durée de vie : 1 mois au moins.").max(120, "Durée de vie : 120 mois au plus.").nullable().default(null),
    ),
    quantite: texte(1, 120),
  })
  .superRefine((x, ctx) => {
    if (x.motif === "a_homologuer" && !x.duree_vie_mois) {
      ctx.addIssue({
        code: "custom",
        path: ["duree_vie_mois"],
        message: `Lot ${x.lot} : indiquez la durée de vie du produit à homologuer (la marge exigée en dépend).`,
      });
    }
  });
export type LotSaisi = z.infer<typeof schemaLot>;

const commun = {
  etablissement: z.uuid("Choisissez l'établissement importateur."),
  autorisation_numero: facultatif(2, 60),
  provenance: texte(2, 100),
  point_entree: z.enum(POINTS_ENTREE, "Choisissez le point d'entrée."),
  lieu_controle: texte(3, 300),
  arrivee_jour: z.string().refine(estDateIso, "Indiquez la date d'arrivée prévue."),
  arrivee_heure: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Indiquez l'heure d'arrivée prévue (HH:MM)."),
  chaine_froid: z.preprocess((v) => v === "on" || v === true || v === "oui", z.boolean()),
  temperature: facultatif(2, 60),
  observations: facultatif(3, 2000),
  lots: z.array(schemaLot).min(1, "Déclarez au moins un lot.").max(LOTS_MAX, `${LOTS_MAX} lots au plus par demande : faites-en une autre pour le reste.`),
};

function controlesCommuns(x: { chaine_froid: boolean; temperature: string | null; lots: LotSaisi[] }, ctx: z.RefinementCtx) {
  if (x.chaine_froid && !x.temperature) {
    ctx.addIssue({ code: "custom", path: ["temperature"], message: "Produits sous chaîne du froid : indiquez la température exigée (par exemple 2 à 8 °C)." });
  }
  const vus = new Set<string>();
  for (const l of x.lots) {
    const cle = `${l.produit.toLowerCase()}|${l.lot.toLowerCase()}`;
    if (vus.has(cle)) ctx.addIssue({ code: "custom", path: ["lots"], message: `Le lot ${l.lot} de ${l.produit} est déclaré deux fois.` });
    vus.add(cle);
  }
}

/** La demande de l'importateur, déposée en ligne depuis son espace (C3.1). */
export const schemaDemandeImport = z.object(commun).superRefine(controlesCommuns);
export type DemandeImport = z.infer<typeof schemaDemandeImport>;

/** Une demande reçue par courriel, courrier ou à l'agence, saisie par un agent (C3.2). */
export const schemaDemandeImportInterne = z.object({ ...commun, canal: z.enum(CANAUX_IMPORT_INTERNES, "Choisissez le canal de réception.") }).superRefine(controlesCommuns);
export type DemandeImportInterne = z.infer<typeof schemaDemandeImportInterne>;

export const schemaProgrammation = z.object({
  priorite: z.enum(RISQUES_IMPORT, "Fixez la priorité : faible, moyenne ou élevée."),
  inspecteurs: z.array(z.uuid()).min(1, "Désignez l'inspecteur qui contrôle.").max(3, "Trois inspecteurs au plus."),
  controle_prevu: z.string().refine(estDateIso, "Indiquez la date prévue du contrôle."),
});

export const schemaControle = z.object({
  documentaire: z.enum(["conforme", "non_conforme"], "Dites si le contrôle documentaire est conforme."),
  physique: z.enum(["conforme", "non_conforme"], "Dites si le contrôle physique est conforme."),
  lots_non_conformes: z.array(z.uuid()).default([]),
  constats: texte(3, 4000),
});

export const schemaDecisionImport = z
  .object({
    decision: z.enum(DECISIONS_IMPORT, "Choisissez la décision."),
    motif: facultatif(3, 2000),
  })
  .superRefine((x, ctx) => {
    if (x.decision !== "mainlevee" && !x.motif) {
      ctx.addIssue({ code: "custom", path: ["motif"], message: "Une consignation ou un refoulement se motive : dites pourquoi (3 caractères au moins)." });
    }
  });

/** Lots envoyés par le formulaire : un champ caché en JSON. */
export function lireLots(brut: unknown): unknown[] {
  if (typeof brut !== "string" || !brut.trim()) return [];
  try {
    const v: unknown = JSON.parse(brut);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Numéro lu dans une adresse (« 2026-0042 ») ou saisi (« IMP 2026-0042 »). */
export function numeroImportDeSaisie(s: string): string | null {
  const m = /^(?:IMP[\s-]*)?(\d{4})-(\d{4,})$/i.exec(s.trim());
  return m ? `IMP ${m[1]}-${m[2]}` : null;
}
export const slugImport = (numero: string) => numero.replace(/^IMP /, "");
