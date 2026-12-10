import { z } from "zod";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";

// Alertes sur les produits de qualité inférieure ou falsifiés (0034, VIG-06,
// SUR-02). Pur : libellés, numéros, lots, saisies, gestes permis, bilan des
// accusés.

export const NATURES_ALERTE = ["falsifie", "qualite_inferieure", "non_autorise"] as const;
export type NatureAlerte = (typeof NATURES_ALERTE)[number];
/** Typologie de l'OMS (produits de qualité inférieure et falsifiés). */
export const LIBELLES_NATURE_ALERTE: Record<NatureAlerte, string> = {
  falsifie: "Produit falsifié",
  qualite_inferieure: "Produit de qualité inférieure",
  non_autorise: "Produit non autorisé",
};

export const ETATS_ALERTE = ["brouillon", "diffusee", "levee", "abandonnee"] as const;
export type EtatAlerte = (typeof ETATS_ALERTE)[number];
export const LIBELLES_ETAT_ALERTE: Record<EtatAlerte, string> = {
  brouillon: "Brouillon",
  diffusee: "Diffusée",
  levee: "Levée",
  abandonnee: "Abandonnée",
};
export const TAG_ETAT_ALERTE: Record<EtatAlerte, string> = { brouillon: "t-neutre", diffusee: "t-alerte", levee: "t-fait", abandonnee: "t-neutre" };

export const ORIGINES_ALERTE = ["signal", "cas", "signalement", "surveillance", "autre_autorite", "autre"] as const;
export type OrigineAlerte = (typeof ORIGINES_ALERTE)[number];
export const LIBELLES_ORIGINE_ALERTE: Record<OrigineAlerte, string> = {
  signal: "Un signal de vigilance",
  cas: "Un cas de vigilance",
  signalement: "Un signalement reçu par l'inspection",
  surveillance: "La surveillance du marché (prélèvement, analyse)",
  autre_autorite: "Une autre autorité (OMS, autorité régionale…)",
  autre: "Autre",
};

export const CANAUX_ALERTE = ["plateforme", "courriel", "courrier", "telephone", "visite", "autre"] as const;
export type CanalAlerte = (typeof CANAUX_ALERTE)[number];
export const LIBELLES_CANAL_ALERTE: Record<CanalAlerte, string> = {
  plateforme: "SIRI (portail)",
  courriel: "Courriel",
  courrier: "Courrier",
  telephone: "Téléphone",
  visite: "Visite sur place",
  autre: "Autre",
};
/** Hors plateforme : ce que l'agence inscrit à la main. */
export const CANAUX_HORS_PLATEFORME = CANAUX_ALERTE.filter((c) => c !== "plateforme") as Exclude<CanalAlerte, "plateforme">[];

export const DETENTIONS = ["aucun", "quarantaine", "retourne"] as const;
export type Detention = (typeof DETENTIONS)[number];
export const LIBELLES_DETENTION: Record<Detention, string> = {
  aucun: "Aucun de ces lots en stock",
  quarantaine: "Lots détenus, mis en quarantaine",
  retourne: "Lots détenus, retournés au fournisseur",
};

// ─── Numéros et liens ──────────────────────────────────────────────────────

export const numeroAlerte = (annee: number, n: number) => `AL ${annee}-${String(n).padStart(2, "0")}`;
export const slugAlerte = (numero: string) => numero.replace(/^AL /, "");
export function numeroAlerteDeSaisie(s: string): string | null {
  const m = /^(?:AL[\s-]*)?(\d{4})-(\d{2,})$/i.exec(s.trim());
  return m ? `AL ${m[1]}-${m[2]}` : null;
}
export const lienAlerte = (numero: string) => `/vigilance/alertes/${slugAlerte(numero)}`;
export const lienAlertePortail = (numero: string) => `/mon-espace/alertes/${slugAlerte(numero)}`;
export const lienAlertePublique = (numero: string) => `/alertes/${slugAlerte(numero)}`;

/** Accusés attendus avant : diffusion + délai des réglages (jours calendaires). */
export const accusesAvant = (jour: string, jours: number) => ajouterJours(jour, jours);

// ─── Lots ──────────────────────────────────────────────────────────────────

const LOT = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,39}$/;
export const LOTS_MAX = 100;

/** Les numéros de lot d'une saisie libre (virgules, points-virgules ou retours à la ligne), sans doublon. */
export function lotsDeSaisie(s: string): { lots: string[]; refuses: string[] } {
  const brut = s
    .split(/[,;\n]+/)
    .map((x) => x.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const lots: string[] = [];
  const refuses: string[] = [];
  for (const x of brut) {
    if (!LOT.test(x)) refuses.push(x);
    else if (!lots.some((y) => y.toUpperCase() === x.toUpperCase())) lots.push(x);
  }
  return { lots, refuses };
}

// ─── Saisies ───────────────────────────────────────────────────────────────

const vide = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const texte = (min: number, max: number, nom: string) =>
  z.string({ error: `${nom} : à renseigner.` }).trim().min(min, `${nom} : ${min} caractères au moins.`).max(max, `${nom} : ${max} caractères au plus.`);
const facultatif = (min: number, max: number, nom: string) => z.preprocess(vide, texte(min, max, nom).nullable()).default(null);
const date = (nom: string) => z.string({ error: `${nom} : à renseigner.` }).regex(/^\d{4}-\d{2}-\d{2}$/, `${nom} : date au format JJ/MM/AAAA.`);
const liste = (v: unknown) => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v]);

const lots = z.preprocess(
  (v) => (typeof v === "string" ? v : ""),
  z.string().transform((s, ctx) => {
    const r = lotsDeSaisie(s);
    if (r.refuses.length) {
      ctx.addIssue({ code: "custom", message: `Numéro de lot illisible : « ${r.refuses[0]!.slice(0, 40)} » (lettres, chiffres, espace, « . _ / - », 40 caractères au plus).` });
      return z.NEVER;
    }
    if (r.lots.length > LOTS_MAX) {
      ctx.addIssue({ code: "custom", message: `${LOTS_MAX} lots au plus par alerte : regroupez-les ou émettez une seconde alerte.` });
      return z.NEVER;
    }
    return r.lots;
  }),
);

/** Rédaction (ou reprise) du brouillon : ce que verra le public, la mesure, l'origine. */
export const schemaRedaction = z
  .object({
    nature: z.enum(NATURES_ALERTE, { error: "Dites s'il s'agit d'un produit falsifié, de qualité inférieure ou non autorisé." }),
    titre: texte(3, 200, "Titre"),
    designation: texte(2, 300, "Produit tel qu'il circule"),
    produit: z.preprocess(vide, z.uuid("Produit du référentiel : choisissez-le dans la liste.").nullable()).default(null),
    lots,
    fabricant: facultatif(2, 300, "Fabricant déclaré"),
    description: texte(3, 4000, "Ce qui est constaté"),
    conseil: texte(3, 2000, "Conduite à tenir"),
    note_interne: facultatif(3, 4000, "Note interne"),
    mesure: z.string({ error: "Choisissez la mesure demandée." }).regex(/^[a-z][a-z0-9_]{0,39}$/, "Choisissez la mesure demandée."),
    origine: z.enum(ORIGINES_ALERTE, { error: "Dites d'où vient l'alerte." }),
    signal: z.preprocess(vide, z.string().trim().max(40).nullable()).default(null),
    cas: z.preprocess(vide, z.string().trim().max(40).nullable()).default(null),
    precision: facultatif(3, 300, "Précision sur l'origine"),
  })
  .refine((v) => v.origine !== "signal" || v.signal !== null, { message: "Indiquez le numéro du signal (SIG AAAA-NN).", path: ["signal"] })
  .refine((v) => v.origine !== "cas" || v.cas !== null, { message: "Indiquez le numéro du cas.", path: ["cas"] });
export type Redaction = z.infer<typeof schemaRedaction>;

/** Diffusion : au public ou non, aux catégories d'établissements choisies ; un canal au moins. */
export const schemaDiffusion = z
  .object({
    publique: z.preprocess((v) => v === "on" || v === "oui" || v === true, z.boolean()),
    categories: z.preprocess(liste, z.array(z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/)).max(40)),
    departements: z.preprocess(liste, z.array(z.string().trim().min(1).max(80)).max(40)),
  })
  .refine((v) => v.publique || v.categories.length > 0, {
    message: "Une alerte se diffuse au public, à des établissements, ou aux deux : cochez au moins un destinataire.",
    path: ["categories"],
  });
export type Diffusion = z.infer<typeof schemaDiffusion>;

/** Transmission à un partenaire (douanes, OMS…) : par quel canal, quel jour. */
export const schemaTransmission = z.object({
  partenaire: texte(2, 200, "Partenaire"),
  canal: z.enum(CANAUX_HORS_PLATEFORME, { error: "Dites comment l'alerte a été transmise." }),
  transmis_le: date("Transmise le"),
});

const detention = z.preprocess(vide, z.enum(DETENTIONS, { error: "Dites si l'établissement détient ces lots." }).nullable()).default(null);
const quantite = z.preprocess(
  (v) => (vide(v) === null || v === undefined ? null : typeof v === "string" ? Number(v) : v),
  z.number({ error: "Quantité : un nombre entier d'unités." }).int("Quantité : un nombre entier d'unités.").min(0).max(100_000_000).nullable(),
).default(null);
const coherente = (v: { detention: Detention | null; quantite: number | null }) => v.quantite === null || v.detention === "quarantaine" || v.detention === "retourne";
const MESSAGE_QUANTITE = { message: "La quantité ne se donne que pour des lots détenus (quarantaine ou retour).", path: ["quantite"] };

/** Accusé de réception au portail : la détention des lots est demandée (vérification du retrait). */
export const schemaAccusePortail = z
  .object({
    etablissement: z.uuid("Choisissez l'établissement."),
    detention: z.enum(DETENTIONS, { error: "Dites si vous détenez ces lots." }),
    quantite,
    observation: facultatif(3, 1000, "Observation"),
  })
  .refine(coherente, MESSAGE_QUANTITE);

/** Accusé reçu hors plateforme, inscrit par l'agence : date et canal obligatoires. */
export const schemaAccuseHorsPlateforme = z
  .object({
    destinataire: z.uuid("Choisissez le destinataire."),
    recu_le: date("Reçu le"),
    canal: z.enum(CANAUX_HORS_PLATEFORME, { error: "Dites comment l'accusé est arrivé." }),
    detention,
    quantite,
    observation: facultatif(3, 1000, "Observation"),
  })
  .refine(coherente, MESSAGE_QUANTITE);

export const schemaComplement = z.object({ texte: texte(3, 4000, "Complément") });
export const schemaLevee = z.object({ motif: texte(3, 2000, "Motif de la levée") });
export const schemaAbandon = z.object({ motif: texte(3, 500, "Motif de l'abandon") });
export const schemaRelance = z.object({ message: facultatif(3, 500, "Message") });

// ─── Gestes permis ─────────────────────────────────────────────────────────

export type SituationAlerte = {
  etat: EtatAlerte;
  /** Le compte tient le droit de rédiger (vigilance.alertes ou .diffuser). */
  rediger: boolean;
  /** Le compte tient le droit de diffuser. */
  diffuser: boolean;
  /** Destinataires sans accusé. */
  enAttente: number;
};

export type GestesAlerte = {
  modifier: boolean;
  abandonner: boolean;
  diffuser: boolean;
  transmettre: boolean;
  accuser: boolean;
  relancer: boolean;
  completer: boolean;
  lever: boolean;
};

export function gestesDeLAlerte(s: SituationAlerte): GestesAlerte {
  const brouillon = s.etat === "brouillon";
  const diffusee = s.etat === "diffusee";
  return {
    modifier: brouillon && s.rediger,
    abandonner: brouillon && s.rediger,
    diffuser: brouillon && s.diffuser,
    transmettre: diffusee && s.rediger,
    accuser: diffusee && s.rediger && s.enAttente > 0,
    relancer: diffusee && s.rediger && s.enAttente > 0,
    completer: diffusee && s.diffuser,
    lever: diffusee && s.diffuser,
  };
}

// ─── Bilan des accusés ─────────────────────────────────────────────────────

export type BilanAccuses = {
  destinataires: number;
  accuses: number;
  /** Part des destinataires qui ont accusé réception, en pour cent arrondi. */
  taux: number;
  /** Lots détenus (quarantaine ou retour) déclarés dans les accusés. */
  detenteurs: number;
  /** Unités déclarées en quarantaine ou retournées. */
  unites: number;
  /** Établissements sans compte au portail et sans accusé : à joindre hors plateforme. */
  aJoindre: number;
};

export function bilanAccuses(
  l: { etablissement: boolean; comptesPrevenus: number; accuse: boolean; detention: Detention | null; quantite: number | null }[],
): BilanAccuses {
  const accuses = l.filter((x) => x.accuse);
  return {
    destinataires: l.length,
    accuses: accuses.length,
    taux: l.length ? Math.round((accuses.length / l.length) * 100) : 0,
    detenteurs: accuses.filter((x) => x.detention === "quarantaine" || x.detention === "retourne").length,
    unites: accuses.reduce((n, x) => n + (x.quantite ?? 0), 0),
    aJoindre: l.filter((x) => x.etablissement && x.comptesPrevenus === 0 && !x.accuse).length,
  };
}
