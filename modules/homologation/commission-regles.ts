import { z } from "zod";
import type { Avis, IssueAvis, Parametre, TypeDemande } from "@/modules/homologation/regles";

// Règles pures de la commission de l'homologation (lot 3, #53d) : instances,
// mandats, séances, avis, quorum, procès-verbal. Sans base : testées seules,
// lues par le module (commission.ts) et par les écrans.

// ── Instances et mandats ────────────────────────────────────────────────

export const QUALITES = ["president", "vice_president", "membre"] as const;
export type Qualite = (typeof QUALITES)[number];
/** Libellés neutres : la fonction, pas la personne. */
export const LIBELLES_QUALITE: Record<Qualite, string> = { president: "Présidence", vice_president: "Vice-présidence", membre: "Membre" };

const NOMS_MASCULINS = new Set(["comite", "conseil", "college", "groupe", "bureau", "jury", "observatoire", "organe", "haut"]);

/**
 * L'article devant le sigle d'une instance : « du CTVPS », « de la CNHPS »,
 * « de l'… » devant une voyelle. Le genre suit le premier mot de son nom
 * (comité, conseil… ; commission, cellule…). Sans nom : « de l'instance CTVPS ».
 */
export function articles(i: { sigle: string; libelle?: string | null }): { le: string; de: string; a: string } {
  if (!i.libelle) return { le: `l'instance ${i.sigle}`, de: `de l'instance ${i.sigle}`, a: `à l'instance ${i.sigle}` };
  if (/^[AEIOUY]/i.test(i.sigle)) return { le: `l'${i.sigle}`, de: `de l'${i.sigle}`, a: `à l'${i.sigle}` };
  const mot = (i.libelle.trim().split(/[\s'’-]/)[0] ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return NOMS_MASCULINS.has(mot)
    ? { le: `le ${i.sigle}`, de: `du ${i.sigle}`, a: `au ${i.sigle}` }
    : { le: `la ${i.sigle}`, de: `de la ${i.sigle}`, a: `à la ${i.sigle}` };
}

const jourIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date invalide.");
const heure = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure invalide (HH:MM).");
const texteFacultatif = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `${max} caractères au plus.`)
    .default("")
    .transform((x) => x || null);

export const schemaInstance = z.object({
  code: z.string().trim().regex(/^[a-z0-9][a-z0-9_]{1,40}$/, "Code : minuscules, chiffres et _ (2 à 41 caractères)."),
  libelle: z.string().trim().min(2, "Nommer l'instance.").max(160, "160 caractères au plus."),
  sigle: z.string().trim().regex(/^[A-Z][A-Za-z0-9-]{1,15}$/, "Sigle : une majuscule, puis lettres, chiffres ou tiret (16 caractères au plus)."),
  role_secretariat: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,40}$/, "Choisir le rôle du secrétariat."),
  quorum: z.coerce.number().int("Quorum : un nombre entier.").min(1, "Quorum : au moins un membre.").max(99, "Quorum : 99 au plus."),
  actif: z.boolean().default(true),
});
export type SaisieInstance = z.output<typeof schemaInstance>;

export const schemaMandat = z
  .object({
    compte_id: z.uuid("Choisir le compte du membre."),
    qualite: z.enum(QUALITES, "Choisir la qualité."),
    discipline: z.string().trim().min(2, "Indiquer la discipline ou l'institution représentée.").max(120, "120 caractères au plus."),
    debut: jourIso,
    fin: jourIso,
    acte: texteFacultatif(200),
  })
  .refine((m) => m.fin >= m.debut, { path: ["fin"], message: "La fin du mandat ne peut pas précéder son début." });
export type SaisieMandat = z.output<typeof schemaMandat>;

export const schemaFinMandat = z.object({
  fin: jourIso,
  motif: z.string().trim().min(3, "Motiver la fin anticipée du mandat.").max(500, "500 caractères au plus."),
});

export type MandatDates = { debut: string; fin: string };

/** Le mandat couvre-t-il ce jour ? */
export function mandatCouvre(m: MandatDates, jour: string): boolean {
  return m.debut <= jour && jour <= m.fin;
}

export type EtatMandat = "a_venir" | "en_cours" | "termine";
export function etatMandat(m: MandatDates, jour: string): EtatMandat {
  return jour < m.debut ? "a_venir" : jour > m.fin ? "termine" : "en_cours";
}
export const LIBELLES_ETAT_MANDAT: Record<EtatMandat, string> = { a_venir: "À venir", en_cours: "En cours", termine: "Terminé" };

// ── Séances ─────────────────────────────────────────────────────────────

export const FORMES = ["sur_place", "en_ligne", "hybride"] as const;
export type Forme = (typeof FORMES)[number];
export const LIBELLES_FORME: Record<Forme, string> = { sur_place: "Sur place", en_ligne: "En ligne", hybride: "Hybride" };

export const schemaSeance = z.object({
  libelle: z.string().trim().min(2, "Nommer la séance (« Session 4 de 2026 »).").max(120, "120 caractères au plus."),
  date: jourIso,
  debut: heure,
  fin: heure,
  forme: z.enum(FORMES, "Choisir la forme de la séance."),
  salle: texteFacultatif(120),
  adresse: texteFacultatif(200),
  visio: texteFacultatif(300),
  informations: texteFacultatif(1000),
  extraordinaire: z.boolean().default(false),
});
export type SaisieSeance = z.output<typeof schemaSeance>;

/** Contrôle d'une séance à créer ou à modifier avant son ouverture : rend les erreurs par champ. */
export function controlerSeance(brut: unknown, jour: string): { ok: true; seance: SaisieSeance } | { ok: false; erreurs: Record<string, string> } {
  const r = schemaSeance.safeParse(brut);
  if (!r.success) {
    const erreurs: Record<string, string> = {};
    for (const i of r.error.issues) erreurs[String(i.path[0] ?? "_")] ??= i.message;
    return { ok: false, erreurs };
  }
  const s = r.data;
  const erreurs: Record<string, string> = {};
  if (s.date < jour) erreurs.date = "Une séance ne se tient pas dans le passé.";
  if (s.fin <= s.debut) erreurs.fin = "La fin doit suivre le début.";
  if (s.forme !== "en_ligne") {
    if (!s.salle || s.salle.length < 2) erreurs.salle = "Indiquer la salle.";
    if (!s.adresse || s.adresse.length < 2) erreurs.adresse = "Indiquer l'adresse.";
  }
  if (s.forme !== "sur_place" && !(s.visio && /^https:\/\/\S{3,300}$/.test(s.visio))) erreurs.visio = "Indiquer le lien de visioconférence (https://…).";
  if (Object.keys(erreurs).length) return { ok: false, erreurs };
  return {
    ok: true,
    seance: { ...s, salle: s.forme === "en_ligne" ? null : s.salle, adresse: s.forme === "en_ligne" ? null : s.adresse, visio: s.forme === "sur_place" ? null : s.visio },
  };
}

export type JalonsSeance = {
  convoqueeLe: string | null;
  ouverteLe: string | null;
  closeLe: string | null;
  annuleeLe: string | null;
};

export type StatutSeance = "preparation" | "convoquee" | "ouverte" | "close" | "annulee";
export function statutSeance(s: JalonsSeance): StatutSeance {
  if (s.annuleeLe) return "annulee";
  if (s.closeLe) return "close";
  if (s.ouverteLe) return "ouverte";
  if (s.convoqueeLe) return "convoquee";
  return "preparation";
}
export const LIBELLES_STATUT_SEANCE: Record<StatutSeance, string> = {
  preparation: "En préparation",
  convoquee: "Convoquée",
  ouverte: "En séance",
  close: "Close",
  annulee: "Annulée",
};
export const NIVEAU_STATUT_SEANCE: Record<StatutSeance, "fait" | "cours" | "warn" | "neutre"> = {
  preparation: "cours",
  convoquee: "fait",
  ouverte: "warn",
  close: "fait",
  annulee: "neutre",
};

/** Avancement d'une séance, dans l'ordre de la maquette : ordre du jour, convocations, séance, procès-verbal. */
export function avancementSeance(s: JalonsSeance, points: number): { libelle: string; fait: boolean }[] {
  return [
    { libelle: "Ordre du jour", fait: points > 0 },
    { libelle: "Convocations", fait: s.convoqueeLe !== null },
    { libelle: "Séance", fait: s.ouverteLe !== null },
    { libelle: "Procès-verbal", fait: s.closeLe !== null },
  ];
}

/** Ce qui manque pour convoquer : des dossiers inscrits, le quorum parmi les convoqués, une date à venir. */
export function manqueAvantConvocation(c: { points: number; convoques: number; quorum: number; date: string; jour: string }): string | null {
  if (c.date < c.jour) return "La date de la séance est passée : la reporter ou l'annuler.";
  if (c.points === 0) return "Inscrire au moins un dossier à l'ordre du jour.";
  if (c.convoques < c.quorum) return `Convoquer au moins ${c.quorum} membres (quorum) ; ${c.convoques} le sont.`;
  return null;
}

// ── Quorum ──────────────────────────────────────────────────────────────

/** Membres présents qui peuvent prendre part à l'avis sur un dossier : sans lien d'intérêts déclaré. */
export function votantsDuPoint(presents: readonly string[], conflits: ReadonlyMap<string, ReadonlySet<string>>, dossierId: string): string[] {
  return presents.filter((m) => !conflits.get(m)?.has(dossierId));
}

export function quorumAtteint(n: number, quorum: number): boolean {
  return n >= quorum;
}

// ── Avis ────────────────────────────────────────────────────────────────

/** Les avis que l'instance peut rendre sur une demande : ceux de son type, dans l'ordre des réglages. */
export function avisPossibles(p: Pick<Parametre, "avis">, t: Pick<TypeDemande, "avis">): Avis[] {
  const permis = new Set(t.avis);
  return p.avis.filter((a) => permis.has(a.code));
}

export const schemaAvis = z.object({
  avis: z.string().regex(/^[a-z0-9][a-z0-9_]{0,40}$/, "Choisir l'avis."),
  motif: z.string().trim().max(4000, "Motif : 4 000 caractères au plus.").default(""),
});

/** Un avis parmi ceux du type ; motivé si les réglages l'exigent (EX-RS-E2.9). */
export function controlerAvis(possibles: readonly Avis[], brut: unknown): { ok: true; avis: Avis; motif: string | null } | { ok: false; erreur: string } {
  const r = schemaAvis.safeParse(brut);
  if (!r.success) return { ok: false, erreur: r.error.issues[0]?.message ?? "Choisir l'avis." };
  const avis = possibles.find((a) => a.code === r.data.avis);
  if (!avis) return { ok: false, erreur: "Cet avis n'est pas possible sur ce type de demande." };
  if (avis.motif && r.data.motif.length < 3) return { ok: false, erreur: "Motiver cet avis : le motif est repris au procès-verbal et dans la notification au demandeur." };
  return { ok: true, avis, motif: r.data.motif || null };
}

export const DECLENCHEURS_AVIS: Record<IssueAvis, string> = {
  favorable: "avis_favorable",
  reserve: "avis_reserve",
  ajourne: "avis_ajourne",
  defavorable: "avis_defavorable",
};

/** Les issues qui attendent une réponse du demandeur (réserve à lever, compléments). */
export function issueAttendReponse(i: IssueAvis): boolean {
  return i === "reserve" || i === "ajourne";
}

export type Decompte = { code: string; libelle: string; n: number }[];

/** Votes des membres par avis, dans l'ordre des avis possibles ; l'avis majoritaire s'il est seul en tête. */
export function decompteVotes(possibles: readonly Pick<Avis, "code" | "libelle">[], votes: readonly { avis: string }[]): { decompte: Decompte; majoritaire: string | null } {
  const decompte = possibles.map((a) => ({ code: a.code, libelle: a.libelle, n: votes.filter((v) => v.avis === a.code).length }));
  const max = Math.max(0, ...decompte.map((d) => d.n));
  const tete = decompte.filter((d) => d.n === max && max > 0);
  return { decompte, majoritaire: tete.length === 1 ? tete[0]!.code : null };
}

/** Motif repris dans le circuit du dossier : l'avis, l'instance et la séance, puis le motif. */
export function motifDuCircuit(a: { libelle: string }, sigle: string, date: string, motif: string | null): string {
  const [y, m, d] = date.split("-");
  const s = `${a.libelle} (${sigle}, séance du ${d}/${m}/${y})${motif ? ` : ${motif}` : ""}`;
  return s.length > 1900 ? `${s.slice(0, 1897)}…` : s;
}

// ── Déclaration d'intérêts et votes ─────────────────────────────────────

export const schemaDeclarationSeance = z.object({
  conflits: z.array(z.uuid()).max(500).default([]),
  precisions: z.string().trim().max(2000, "Précisions : 2 000 caractères au plus.").default(""),
});

/**
 * Déclaration à signer ou à étendre : elle vaut pour les dossiers inscrits
 * à cet instant ; ce qui est déjà déclaré ne se retire pas.
 */
export function etendreDeclaration(
  inscrits: readonly string[],
  deja: { pointsVus: readonly string[]; conflits: readonly string[] } | null,
  brut: unknown,
): { ok: true; pointsVus: string[]; conflits: string[]; nouveaux: number } | { ok: false; erreur: string } {
  const r = schemaDeclarationSeance.safeParse(brut);
  if (!r.success) return { ok: false, erreur: r.error.issues[0]?.message ?? "Déclaration incomplète." };
  const inscritsSet = new Set(inscrits);
  for (const x of r.data.conflits) if (!inscritsSet.has(x)) return { ok: false, erreur: "Un dossier coché n'est pas à l'ordre du jour : rechargez la page." };
  const pointsVus = [...new Set([...(deja?.pointsVus ?? []), ...inscrits])];
  const conflits = [...new Set([...(deja?.conflits ?? []), ...r.data.conflits])];
  const nouveaux = pointsVus.length - (deja?.pointsVus.length ?? 0);
  if (deja && nouveaux === 0 && conflits.length === deja.conflits.length) return { ok: false, erreur: "Votre déclaration couvre déjà tout l'ordre du jour." };
  return { ok: true, pointsVus, conflits, nouveaux };
}

export const schemaVotes = z.object({
  votes: z.record(z.uuid(), schemaAvis).default({}),
});

// ── Réponse du demandeur ────────────────────────────────────────────────

export const schemaReponseAvis = z.object({
  reponse: z.string().trim().min(3, "Répondre à l'avis (quelques mots suffisent si les pièces disent tout).").max(8000, "Réponse : 8 000 caractères au plus."),
});

// ── Procès-verbal ───────────────────────────────────────────────────────

export type PresenceVue = { nom: string; qualite: string; discipline: string; present: boolean | null };
export type PointPV = {
  rang: number;
  numero: string;
  objet: string;
  demandeur: string | null;
  rapporteur: string | null;
  /** Membres qui n'ont pas pris part : lien d'intérêts déclaré. */
  deports: string[];
  votes: Decompte;
  avis: string | null;
  issue: IssueAvis | null;
  motif: string | null;
  /** Point retiré ou reporté, et pourquoi. */
  retrait: string | null;
};
/** Un cas de vigilance examiné (migration 0031) : la classification arrêtée par l'instance. */
export type CasPV = {
  rang: number;
  numero: string;
  nature: string;
  produit: string;
  effet: string;
  question: string;
  rapporteur: string | null;
  deports: string[];
  classification: string | null;
  conclusion: string | null;
  recommandation: string | null;
  retrait: string | null;
};
export type ContenuPV = {
  instance: { sigle: string; libelle: string; quorum: number };
  seance: { libelle: string; date: string; debut: string; fin: string; forme: Forme; lieu: string | null; extraordinaire: boolean };
  membres: PresenceVue[];
  invites: { nom: string; qualite: string; present: boolean | null }[];
  points: PointPV[];
  /** Absent des séances sans cas de vigilance. */
  cas?: CasPV[];
  close: { le: string; par: string } | null;
};

/** Texte canonique du procès-verbal, dont l'empreinte SHA-256 est gardée à la clôture. */
export function texteCanonique(pv: ContenuPV): string {
  return JSON.stringify(pv, (_k, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}
