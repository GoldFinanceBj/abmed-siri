import { z } from "zod";
import { pvIncomplet, TYPES_ALERTE, TYPES_MESURE, ROLES_PV } from "@/modules/inspection/mesures-regles";
import { GRAVITES, type Gravite } from "@/modules/inspection/regles";

// Règles du relevé de terrain (migration 0014), pures : partagées par le
// serveur et la tablette, testées seules. Ce que la tablette envoie est
// contrôlé ici ; la décision devant deux saisies concurrentes d'un même point
// aussi.

export const JALONS = ["ouverture", "visite", "retour", "huis_clos", "cloture"] as const;
export type Jalon = (typeof JALONS)[number];
export const LIBELLES_JALON: Record<Jalon, string> = {
  ouverture: "Ouverture",
  visite: "Visite",
  retour: "Retour du jour",
  huis_clos: "Huis clos",
  cloture: "Clôture",
};

export const STATUTS_CONSTAT = ["conforme", "ecart", "sans_objet"] as const;
export type StatutConstat = (typeof STATUTS_CONSTAT)[number];

/** Les cinq réponses proposées sur la tablette, dans l'ordre de la maquette. */
export const REPONSES = [
  { code: "conforme", libelle: "Conforme", statut: "conforme", gravite: null },
  { code: "mineur", libelle: "Écart mineur", statut: "ecart", gravite: "mineur" },
  { code: "majeur", libelle: "Écart majeur", statut: "ecart", gravite: "majeur" },
  { code: "critique", libelle: "Écart critique", statut: "ecart", gravite: "critique" },
  { code: "sans_objet", libelle: "Sans objet", statut: "sans_objet", gravite: null },
] as const satisfies readonly { code: string; libelle: string; statut: StatutConstat; gravite: Gravite | null }[];

export function libelleConstat(statut: StatutConstat, gravite: Gravite | null): string {
  return REPONSES.find((r) => r.statut === statut && r.gravite === gravite)?.libelle ?? statut;
}

/** Photos : JPEG réencodé par la tablette. Signature : PNG dessiné sur l'écran. */
export const TAILLE_MAX_PHOTO = 4 * 1024 * 1024;
export const TAILLE_MAX_SIGNATURE = 512 * 1024;
/** Côté le plus long d'une photo après réduction sur la tablette. */
export const COTE_PHOTO = 1600;

const commencePar = (o: Uint8Array, sig: number[]) => o.length >= sig.length && sig.every((b, i) => o[i] === b);
export const estJpeg = (o: Uint8Array) => commencePar(o, [0xff, 0xd8, 0xff]);
export const estPng = (o: Uint8Array) => commencePar(o, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "Identifiant invalide.");
const code = z.string().regex(/^[a-z0-9][a-z0-9_]{0,40}$/);
/** Heure de la tablette : on la garde telle quelle, à côté de l'heure de réception. */
const heure = z.iso.datetime({ offset: true });

export const schemaFichier = z.object({
  id: uuid,
  etablissement: uuid,
  nature: z.enum(["photo", "signature"]),
  point: code.nullable(),
  pris_le: heure,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type MetaFichier = z.infer<typeof schemaFichier>;

const constat = z
  .object({
    etablissement: uuid,
    point: code,
    /** Révision du serveur sur laquelle la saisie a été faite (0 : aucune). */
    base: z.number().int().min(0).max(100000),
    statut: z.enum(STATUTS_CONSTAT),
    gravite: z.enum(GRAVITES).nullable(),
    commentaire: z.string().max(4000).transform((t) => t.trim()),
    saisi_le: heure,
    /** Après un conflit : garder sa saisie, ou celle du serveur (la sienne reste dans l'historique). */
    resolution: z.enum(["mienne", "serveur"]).nullable().default(null),
  })
  .refine((c) => (c.statut === "ecart") === (c.gravite !== null), "Un écart a une gravité ; un autre constat n'en a pas.");

const jalon = z
  .object({
    etablissement: uuid,
    jalon: z.enum(JALONS),
    fait_le: heure,
    position: z
      .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), precision: z.number().min(0).max(100000) })
      .nullable()
      .default(null),
    position_refusee: z.boolean().default(false),
  })
  .refine((j) => j.jalon === "ouverture" || (j.position === null && !j.position_refusee), "Seule l'ouverture porte une position.")
  .refine((j) => !(j.position && j.position_refusee), "Position donnée et refusée à la fois.");

const signature = z
  .object({
    id: uuid,
    etablissement: uuid,
    /** Clôture de la visite (liste des écarts lue), ou procès-verbal d'une mesure conservatoire. */
    objet: z.enum(["cloture", "mesure"]),
    mesure: uuid.nullable().default(null),
    role: z.enum(ROLES_PV).nullable().default(null),
    nom: z.string().trim().min(2, "Nom du signataire : 2 caractères au moins.").max(200),
    qualite: z.string().trim().min(2, "Qualité du signataire : 2 caractères au moins.").max(200),
    refus: z.boolean(),
    motif_refus: z.string().trim().max(1000).nullable().default(null),
    fichier: uuid.nullable(),
    signee_le: heure,
  })
  .refine((s) => s.refus === (s.fichier === null), "Une signature a son image ; un refus n'en a pas.")
  .refine((s) => s.refus || !s.motif_refus, "Un motif de refus va avec un refus.")
  .refine((s) => (s.objet === "mesure") === (s.mesure !== null && s.role !== null), "Une signature de procès-verbal désigne sa mesure et son signataire.");

/** Alerte de risque immédiat donnée sur le terrain : elle part au premier réseau. */
const alerte = z.object({
  id: uuid,
  etablissement: uuid,
  type: z.enum(TYPES_ALERTE),
  description: z.string().trim().min(3, "Décrivez le risque : 3 caractères au moins.").max(2000),
  donnee_le: heure,
});

/** Mesure conservatoire prise sur le terrain ; son procès-verbal est signé sur la tablette. */
const mesure = z.object({
  id: uuid,
  etablissement: uuid,
  type: z.enum(TYPES_MESURE),
  objet: z.string().trim().min(3, "Produits, lots ou zones visés : 3 caractères au moins.").max(1000),
  scelles: z
    .string()
    .trim()
    .max(500)
    .transform((t) => t || null)
    .nullable()
    .default(null),
  opj: z.boolean(),
  prise_le: heure,
});

// ─── Présence et documents demandés (migration 0020) ───────────────────────

export const REUNIONS = ["ouverture", "cloture"] as const;
export type Reunion = (typeof REUNIONS)[number];

/** Le statut de chaque présent est explicite dès l'ouverture (EX-RI-E3.1). */
export const PARTIES_PRESENCE = ["etablissement", "inspection", "expert", "observateur"] as const;
export type PartiePresence = (typeof PARTIES_PRESENCE)[number];
export const LIBELLES_PARTIE: Record<PartiePresence, string> = {
  etablissement: "Établissement",
  inspection: "Équipe d'inspection",
  expert: "Expert",
  observateur: "Observateur",
};

export const ETATS_DOCUMENT_SITE = ["fourni", "non_fourni", "refuse"] as const;
export type EtatDocumentSite = (typeof ETATS_DOCUMENT_SITE)[number];
export const LIBELLES_ETAT_DOCUMENT: Record<EtatDocumentSite, string> = { fourni: "Fourni", non_fourni: "Non fourni", refuse: "Accès refusé" };
export const NIVEAU_ETAT_DOCUMENT: Record<EtatDocumentSite, "t-fait" | "t-warn" | "t-alerte"> = { fourni: "t-fait", non_fourni: "t-warn", refuse: "t-alerte" };

/** Un accès refusé ou une rétention se documente : c'est un écart en soi (EX-RI-E3.2). */
export function controlerEtatDocument(etat: EtatDocumentSite, observation: string | null): string | null {
  return etat === "refuse" && (observation ?? "").trim().length < 3 ? "Un accès refusé se documente : décrivez ce qui a été refusé et par qui (3 caractères au moins)." : null;
}

/** L'état courant d'un document : le dernier noté (l'ordre d'arrivée départage deux heures égales). */
export function etatCourant<T extends { note_le: string }>(etats: T[]): T | null {
  let r: T | null = null;
  for (const e of etats) if (!r || e.note_le >= r.note_le) r = e;
  return r;
}

const presence = z.object({
  id: uuid,
  etablissement: uuid,
  reunion: z.enum(REUNIONS),
  partie: z.enum(PARTIES_PRESENCE),
  nom: z.string().trim().min(2, "Nom d'un présent : 2 caractères au moins.").max(200),
  qualite: z.string().trim().min(2, "Qualité ou organisme d'un présent : 2 caractères au moins.").max(200),
  notee_le: heure,
});

const documentDemande = z.object({
  id: uuid,
  etablissement: uuid,
  intitule: z.string().trim().min(2, "Intitulé d'un document demandé : 2 caractères au moins.").max(300),
  demande_le: heure,
});

const etatDocument = z
  .object({
    id: uuid,
    document: uuid,
    etat: z.enum(ETATS_DOCUMENT_SITE),
    observation: z
      .string()
      .trim()
      .max(2000)
      .transform((t) => t || null)
      .nullable()
      .default(null),
    note_le: heure,
  })
  .superRefine((e, ctx) => {
    const m = controlerEtatDocument(e.etat, e.observation);
    if (m) ctx.addIssue({ code: "custom", message: m });
  });

export const schemaSynchronisation = z
  .object({
    jalons: z.array(jalon).max(500).default([]),
    constats: z.array(constat).max(5000).default([]),
    signatures: z.array(signature).max(200).default([]),
    alertes: z.array(alerte).max(50).default([]),
    mesures: z.array(mesure).max(50).default([]),
    presences: z.array(presence).max(500).default([]),
    documents: z.array(documentDemande).max(200).default([]),
    etats_documents: z.array(etatDocument).max(1000).default([]),
  })
  // Une mesure part avec son procès-verbal complet, dans le même envoi.
  .superRefine((s, ctx) => {
    for (const m of s.mesures) {
      const pv = s.signatures.filter((g) => g.objet === "mesure" && g.mesure === m.id);
      const manque = pvIncomplet(m.opj, pv.map((g) => ({ role: g.role!, refus: g.refus })));
      if (manque) ctx.addIssue({ code: "custom", message: manque });
      if (pv.some((g) => g.etablissement !== m.etablissement)) ctx.addIssue({ code: "custom", message: "Un procès-verbal se signe dans l'établissement de sa mesure." });
    }
    for (const g of s.signatures) {
      if (g.objet === "mesure" && !s.mesures.some((m) => m.id === g.mesure)) ctx.addIssue({ code: "custom", message: "Une signature de procès-verbal part avec sa mesure." });
    }
  });
export type Synchronisation = z.output<typeof schemaSynchronisation>;
export type SaisieConstat = Synchronisation["constats"][number];

export type ContenuConstat = { statut: StatutConstat; gravite: Gravite | null; commentaire: string };
export type Courant = ContenuConstat & { revision: number };

export const memeContenu = (a: ContenuConstat, b: ContenuConstat) =>
  a.statut === b.statut && a.gravite === b.gravite && (a.commentaire ?? "").trim() === (b.commentaire ?? "").trim();

export type Decision =
  /** Nouvelle révision retenue. */
  | { quoi: "enregistrer"; revision: number }
  /** Rien à écrire : le serveur a déjà ce contenu. */
  | { quoi: "identique"; revision: number }
  /** La saisie est gardée dans l'historique, écartée au profit de celle du serveur. */
  | { quoi: "ecarter"; revision: number }
  /** Deux saisies concurrentes : à trancher sur la tablette. */
  | { quoi: "conflit"; revision: number };

/**
 * Une saisie faite sur la révision `base`, devant la révision courante du
 * serveur. Même base : elle devient la révision suivante. Base dépassée
 * (un autre inspecteur a synchronisé entre-temps) : conflit, sauf contenu
 * identique ; l'inspecteur tranche, et renvoie sa saisie sur la révision
 * qu'il a vue (« garder la mienne ») ou l'écarte (« garder celle du
 * serveur »). Une base plus récente que le serveur est refusée.
 */
export function decider(saisie: ContenuConstat & { base: number; resolution: "mienne" | "serveur" | null }, courant: Courant | null): Decision | { quoi: "refus"; message: string } {
  const r = courant?.revision ?? 0;
  if (saisie.base > r) return { quoi: "refus", message: "La tablette annonce une version que SIRI n'a pas : préchargez la mission de nouveau." };
  if (courant && memeContenu(saisie, courant)) return { quoi: "identique", revision: r };
  if (saisie.resolution === "serveur") {
    // On n'écarte que ce qu'on a vu : sinon, une saisie plus récente est arrivée.
    return saisie.base === r ? { quoi: "ecarter", revision: r } : { quoi: "conflit", revision: r };
  }
  if (saisie.base === r) return { quoi: "enregistrer", revision: r + 1 };
  return { quoi: "conflit", revision: r };
}

/** Statut d'un produit vérifié hors connexion (INS-05), d'après sa dernière AMM. */
export type StatutProduit = "homologue" | "suspendu" | "retire" | "expire" | "non_autorise";
export const LIBELLES_STATUT_PRODUIT: Record<StatutProduit, string> = {
  homologue: "Homologué",
  suspendu: "AMM suspendue",
  retire: "AMM retirée",
  expire: "AMM expirée : renouvellement à vérifier",
  non_autorise: "Non autorisé",
};
export const NIVEAU_STATUT_PRODUIT: Record<StatutProduit, "fait" | "warn" | "crit"> = {
  homologue: "fait",
  suspendu: "crit",
  retire: "crit",
  expire: "warn",
  non_autorise: "crit",
};

export function statutProduit(amm: { statut: string; expire_le: string | null } | null, jour: string): StatutProduit {
  if (!amm) return "non_autorise";
  if (amm.statut === "suspendue") return "suspendu";
  if (amm.statut === "retiree" || amm.statut === "refusee") return "retire";
  if (amm.statut === "expiree" || (amm.expire_le !== null && amm.expire_le < jour)) return "expire";
  return "homologue";
}

/** Recherche tolérante (casse, accents) dans le nom et les substances. */
export function normaliser(t: string): string {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}
