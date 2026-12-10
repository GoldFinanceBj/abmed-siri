import { z } from "zod";
import type { Feries } from "@/modules/circuits/jours-ouvres";
import { estOuvre } from "@/modules/circuits/jours-ouvres";
import { cleOrganisation, normaliser } from "@/modules/reprise/regles";

// Support et usages (lot 5, #5d ; TEC-16, OF-11, STR-01, STR-04, EXP-02,
// EXP-03, OF-14, DON-02) : règles pures, sans base, testées seules.
//
//  - engagements de service : délais de prise en charge et de résolution par
//    priorité, comptés en heures ouvrées (plage horaire du pays, jours ouvrés
//    hors fériés) ;
//  - satisfaction : score SUS (System Usability Scale, 0 à 100) ;
//  - mesure d'audience : un chemin ramené à son gabarit, sans identifiant ;
//  - adoption : part des dossiers tenus dans SIRI, saisie unique.

// ── Engagements de service ───────────────────────────────────────────────

export const PRIORITES = ["bloquant", "majeur", "mineur"] as const;
export type Priorite = (typeof PRIORITES)[number];

export const LIBELLES_PRIORITE: Record<Priorite, string> = { bloquant: "Bloquant", majeur: "Majeur", mineur: "Mineur" };
/** Ce que la personne qui écrit choisit : l'effet sur son travail, pas un jargon de support. */
export const IMPACTS: Record<Priorite, string> = {
  bloquant: "Je ne peux plus faire mon travail",
  majeur: "Je contourne, mais c'est gênant",
  mineur: "Un détail, une question ou une suggestion",
};

const delai = z.object({ valeur: z.number().int().min(1).max(999), unite: z.enum(["heures", "jours"]) });
export type Delai = z.infer<typeof delai>;
const heure = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure attendue au format HH:MM.");

export const schemaReglageSupport = z
  .object({
    horaires: z.object({ debut: heure, fin: heure }),
    priseEnCharge: z.object({ bloquant: delai, majeur: delai, mineur: delai.nullable() }),
    resolution: z.object({ bloquant: delai.nullable(), majeur: delai.nullable(), mineur: delai.nullable() }),
    /** Fin de la garantie (OF-14) : les délais de résolution n'engagent que jusque-là ; null : sans terme. */
    garantieJusquAu: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  })
  .refine((r) => minutesDe(r.horaires.fin) - minutesDe(r.horaires.debut) >= 60, {
    message: "La journée ouvrée dure au moins une heure : vérifiez les horaires.",
    path: ["horaires"],
  });
export type ReglageSupport = z.infer<typeof schemaReglageSupport>;

/** EXP-03 (prise en charge : 4 h ouvrées, 2 jours ouvrés) et OF-14 (garantie d'avril 2027 : 1 et 5 jours ouvrés). */
export const REGLAGE_SUPPORT_DEFAUT: ReglageSupport = {
  horaires: { debut: "08:00", fin: "17:00" },
  priseEnCharge: { bloquant: { valeur: 4, unite: "heures" }, majeur: { valeur: 2, unite: "jours" }, mineur: { valeur: 5, unite: "jours" } },
  resolution: { bloquant: { valeur: 1, unite: "jours" }, majeur: { valeur: 5, unite: "jours" }, mineur: null },
  garantieJusquAu: "2027-04-30",
};

export function minutesDe(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

/** Minutes ouvrées d'une journée (9 h par défaut). */
export const minutesParJour = (r: ReglageSupport) => minutesDe(r.horaires.fin) - minutesDe(r.horaires.debut);

/** Un délai en minutes ouvrées : un jour ouvré vaut une journée de la plage horaire. */
export function minutesDuDelai(d: Delai, r: ReglageSupport): number {
  return d.unite === "heures" ? d.valeur * 60 : d.valeur * minutesParJour(r);
}

export function libelleDelai(d: Delai | null): string {
  if (!d) return "sans engagement";
  return d.unite === "heures" ? `${d.valeur} h ouvrée${d.valeur > 1 ? "s" : ""}` : `${d.valeur} j ouvré${d.valeur > 1 ? "s" : ""}`;
}

// ── Heure locale du pays ─────────────────────────────────────────────────

type Locale = { jour: string; minute: number };

function decalage(d: Date, fuseau: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: fuseau, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  ) as Record<string, string>;
  const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((local - Math.floor(d.getTime() / 1000) * 1000) / 60000);
}

function versLocale(d: Date, fuseau: string): Locale {
  const l = new Date(d.getTime() + decalage(d, fuseau) * 60000);
  return { jour: l.toISOString().slice(0, 10), minute: l.getUTCHours() * 60 + l.getUTCMinutes() + l.getUTCSeconds() / 60 };
}

function depuisLocale(jour: string, minute: number, fuseau: string): Date {
  const naif = new Date(`${jour}T00:00:00Z`).getTime() + minute * 60000;
  const approx = new Date(naif - decalage(new Date(naif), fuseau) * 60000);
  return new Date(naif - decalage(approx, fuseau) * 60000);
}

const lendemain = (j: string) => {
  const d = new Date(`${j}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** L'instant où s'achèvent n minutes ouvrées commencées à `debut` (hors plage : à l'ouverture suivante). */
export function ajouterMinutesOuvrees(debut: Date, minutes: number, r: ReglageSupport, feries: Feries, fuseau: string): Date {
  const ouverture = minutesDe(r.horaires.debut);
  const fermeture = minutesDe(r.horaires.fin);
  let { jour, minute } = versLocale(debut, fuseau);
  let reste = Math.max(0, minutes);
  for (let garde = 0; garde < 20000; garde++) {
    if (!estOuvre(jour, feries) || minute >= fermeture) {
      jour = lendemain(jour);
      minute = ouverture;
      continue;
    }
    if (minute < ouverture) minute = ouverture;
    const dispo = fermeture - minute;
    if (reste <= dispo) return depuisLocale(jour, minute + reste, fuseau);
    reste -= dispo;
    jour = lendemain(jour);
    minute = ouverture;
  }
  throw new Error("Délai hors calendrier.");
}

/** Minutes ouvrées écoulées de a à b (0 si b précède a). */
export function minutesOuvreesEntre(a: Date, b: Date, r: ReglageSupport, feries: Feries, fuseau: string): number {
  if (b <= a) return 0;
  const ouverture = minutesDe(r.horaires.debut);
  const fermeture = minutesDe(r.horaires.fin);
  const da = versLocale(a, fuseau);
  const db = versLocale(b, fuseau);
  let total = 0;
  let jour = da.jour;
  for (let garde = 0; garde < 20000 && jour <= db.jour; garde++, jour = lendemain(jour)) {
    if (!estOuvre(jour, feries)) continue;
    const de = Math.max(ouverture, jour === da.jour ? da.minute : 0);
    const a2 = Math.min(fermeture, jour === db.jour ? db.minute : 24 * 60);
    if (a2 > de) total += a2 - de;
  }
  return Math.round(total);
}

/** Les échéances d'une demande enregistrée à `cree`, pour sa priorité. */
export function echeances(cree: Date, p: Priorite, r: ReglageSupport, feries: Feries, fuseau: string): { prise: Date | null; resolution: Date | null } {
  const prise = r.priseEnCharge[p];
  const resolution = r.resolution[p];
  const jour = versLocale(cree, fuseau).jour;
  const sousGarantie = !r.garantieJusquAu || jour <= r.garantieJusquAu;
  return {
    prise: prise ? ajouterMinutesOuvrees(cree, minutesDuDelai(prise, r), r, feries, fuseau) : null,
    resolution: resolution && sousGarantie ? ajouterMinutesOuvrees(cree, minutesDuDelai(resolution, r), r, feries, fuseau) : null,
  };
}

/** « 45 min », « 1 h 10 », « 2 j 3 h » (jours ouvrés de la plage horaire). */
export function dureeOuvree(minutes: number, r: ReglageSupport): string {
  const m = Math.max(0, Math.round(minutes));
  const parJour = minutesParJour(r);
  if (m < 1) return "moins d'une minute";
  if (m < 60) return `${m} min`;
  if (m < parJour) {
    const h = Math.floor(m / 60);
    const reste = m % 60;
    return reste ? `${h} h ${String(reste).padStart(2, "0")}` : `${h} h`;
  }
  const j = Math.floor(m / parJour);
  const h = Math.floor((m % parJour) / 60);
  return h ? `${j} j ${h} h` : `${j} j`;
}

export type Statut = "nouvelle" | "en_cours" | "resolue";
export const LIBELLES_STATUT: Record<Statut, string> = { nouvelle: "Nouvelle", en_cours: "En cours", resolue: "Résolue" };

export type Suivi = { texte: string; niveau: "fait" | "warn" | "crit" | "neutre" | "cours" };

/**
 * Où en est une demande au regard de ses engagements : prise en charge
 * d'abord, puis résolution ; « dépassé » se lit en rouge.
 */
export function suiviDemande(
  d: { statut: Statut; cree_le: Date; pris_le: Date | null; resolue_le: Date | null; echeance_prise: Date | null; echeance_resolution: Date | null },
  maintenant: Date,
  r: ReglageSupport,
  feries: Feries,
  fuseau: string,
): Suivi {
  const duree = (a: Date, b: Date) => dureeOuvree(minutesOuvreesEntre(a, b, r, feries, fuseau), r);
  if (d.statut === "resolue" && d.resolue_le) {
    const tard = d.echeance_resolution && d.resolue_le > d.echeance_resolution;
    return { texte: `Résolue en ${duree(d.cree_le, d.resolue_le)}${tard ? ", après l'échéance" : ""}`, niveau: tard ? "warn" : "fait" };
  }
  const echeance = d.statut === "nouvelle" ? d.echeance_prise : d.echeance_resolution;
  const quoi = d.statut === "nouvelle" ? "prise en charge" : "résolution";
  if (!echeance) return { texte: d.statut === "nouvelle" ? "Nouvelle" : `En cours depuis ${duree(d.pris_le ?? d.cree_le, maintenant)}`, niveau: d.statut === "nouvelle" ? "neutre" : "cours" };
  if (maintenant > echeance) return { texte: `${quoi[0]!.toUpperCase()}${quoi.slice(1)} en retard de ${duree(echeance, maintenant)}`, niveau: "crit" };
  return { texte: `${d.statut === "nouvelle" ? "Nouvelle" : "En cours"} · reste ${duree(maintenant, echeance)}`, niveau: d.statut === "nouvelle" ? "neutre" : "warn" };
}

// ── Satisfaction (SUS) ────────────────────────────────────────────────────

/** Les dix affirmations du SUS, en français, « SIRI » pour « ce système ». Impaires : positives ; paires : négatives. */
export const AFFIRMATIONS_SUS = [
  "J'aimerais utiliser SIRI souvent.",
  "SIRI est inutilement compliqué.",
  "SIRI est facile à utiliser.",
  "J'aurais besoin de l'aide d'une personne du support pour utiliser SIRI.",
  "Les différentes parties de SIRI s'enchaînent bien.",
  "Il y a trop d'incohérences dans SIRI.",
  "La plupart des gens apprendraient à utiliser SIRI très vite.",
  "SIRI est très lourd à utiliser.",
  "J'ai été en confiance en utilisant SIRI.",
  "J'ai dû apprendre beaucoup de choses avant de pouvoir utiliser SIRI.",
] as const;

export const ECHELLE_SUS = ["Pas du tout d'accord", "Plutôt pas d'accord", "Ni l'un ni l'autre", "Plutôt d'accord", "Tout à fait d'accord"] as const;

/** Cible de l'offre (OF-11) ; 68 est la moyenne usuelle du SUS. */
export const CIBLE_SUS = 70;
/** En dessous, ni score ni répartition ne s'affichent : quelques réponses désigneraient leurs auteurs. */
export const SEUIL_ANONYMAT_SUS = 5;

/** Score SUS de dix notes de 1 à 5 : ((Σ impaires − 1) + (Σ 5 − paires)) × 2,5. */
export function scoreSus(notes: readonly number[]): number {
  if (notes.length !== 10 || notes.some((n) => !Number.isInteger(n) || n < 1 || n > 5)) {
    throw new Error("Dix notes de 1 à 5 attendues.");
  }
  const brut = notes.reduce((s, n, i) => s + (i % 2 === 0 ? n - 1 : 5 - n), 0);
  return brut * 2.5;
}

/** Tranche de 10 points (0 à 9) ; 100 tombe dans la dernière. */
export const trancheSus = (score: number) => Math.min(9, Math.floor(score / 10));

/** Appréciation usuelle d'un score SUS (échelle adjectivale de Bangor). */
export function appreciationSus(score: number): string {
  if (score >= 85) return "excellent";
  if (score >= 72) return "bon";
  if (score >= 52) return "correct";
  if (score >= 39) return "médiocre";
  return "mauvais";
}

// ── Mesure d'audience ─────────────────────────────────────────────────────

export type EspaceAudience = "agents" | "usagers" | "public";

/** Premiers segments connus ; tout autre chemin est ignoré (rien n'est compté). */
const SECTIONS = new Set([
  "aujourdhui", "dossiers", "inspection", "parametrage", "parapheur", "pilotage", "recherche", "referentiels", "seances", "vigilance",
  "administration", "support", "notifications", "terrain", "mon-espace", "medicaments", "etablissements", "alertes", "signaler",
  "declarer", "verifier", "connexion",
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Le gabarit d'un chemin : identifiants et numéros remplacés (« :id »,
 * « :n »), quatre niveaux au plus, sans requête ni ancre. null : chemin
 * inconnu, non compté.
 */
export function gabarit(chemin: string): string | null {
  if (typeof chemin !== "string" || !chemin.startsWith("/") || chemin.length > 300) return null;
  const segments = chemin.split(/[?#]/)[0]!.split("/").filter(Boolean).slice(0, 4);
  if (!segments.length || !SECTIONS.has(segments[0]!)) return null;
  const g = segments.map((s, i) => {
    if (i === 0) return s;
    if (UUID.test(s)) return ":id";
    if (/\d/.test(s) || /%/.test(s)) return ":n";
    return /^[a-z][a-z-]{0,39}$/.test(s) ? s : ":n";
  });
  return `/${g.join("/")}`.slice(0, 120);
}

const NOMS_SECTIONS: Record<string, string> = {
  aujourdhui: "Mes tâches", dossiers: "Dossiers", inspection: "Inspection", parametrage: "Paramétrage", parapheur: "Parapheur",
  pilotage: "Pilotage", recherche: "Recherche", referentiels: "Référentiels", seances: "Séances", vigilance: "Vigilance",
  administration: "Administration", support: "Aide et support", notifications: "Notifications", terrain: "Relevé de terrain",
  "mon-espace": "Mon espace", medicaments: "Médicaments autorisés", etablissements: "Établissements agréés", alertes: "Alertes qualité",
  signaler: "Signalement", declarer: "Déclaration de vigilance", verifier: "Vérification d'un document", connexion: "Connexion",
};

/** « /inspection/missions/:n » → « Inspection › missions › une fiche ». */
export function libelleGabarit(g: string): string {
  const [s, ...reste] = g.split("/").filter(Boolean);
  return [NOMS_SECTIONS[s!] ?? s, ...reste.map((x) => (x === ":id" || x === ":n" ? "une fiche" : x.replace(/-/g, " ")))].join(" › ");
}

/** Au-delà, un chargement est lent (cible de performance : moins de 2 s pour 95 % des écrans). */
export const SEUIL_LENT_MS = 2000;

export function lireMesure(corps: unknown): { chemin: string; duree: number | null } | null {
  if (!corps || typeof corps !== "object") return null;
  const { chemin, duree } = corps as { chemin?: unknown; duree?: unknown };
  if (typeof chemin !== "string") return null;
  const d = typeof duree === "number" && Number.isFinite(duree) && duree >= 0 && duree < 600000 ? Math.round(duree) : null;
  return { chemin, duree: d };
}

// ── Adoption ─────────────────────────────────────────────────────────────

/** Fonctions en service dont SIRI compte les dossiers (les autres viendront avec leur lot). */
export const FONCTIONS_ADOPTION = ["rs", "ri", "vl"] as const;
export type FonctionAdoption = (typeof FONCTIONS_ADOPTION)[number];
export const LIBELLES_ADOPTION: Record<FonctionAdoption, { fonction: string; unite: string }> = {
  rs: { fonction: "Homologation", unite: "demandes déposées" },
  ri: { fonction: "Inspection", unite: "établissements à inspecter" },
  vl: { fonction: "Vigilance", unite: "cas reçus" },
};

export type LigneAdoption = { mois: string; siri: number; horsSiri: number | null };

/**
 * Part tenue dans SIRI pour un mois : hors SIRI déclaré, ou nul une fois le
 * papier arrêté ; sans déclaration avant la fin du papier, la part est
 * inconnue (null).
 */
export function partDansSiri(l: LigneAdoption, finPapier: string | null): number | null {
  // Le papier est arrêté pour un mois qui commence après la date de fin.
  const hors = l.horsSiri ?? (finPapier !== null && l.mois > finPapier ? 0 : null);
  if (hors === null) return null;
  const total = l.siri + hors;
  return total ? l.siri / total : null;
}

/** Premier jour du mois de j, et du mois précédent. */
export const moisDe = (j: string) => `${j.slice(0, 7)}-01`;
export function moisPrecedent(mois: string, n = 1): string {
  const [a, m] = mois.split("-").map(Number) as [number, number];
  const t = a * 12 + (m - 1) - n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}-01`;
}

// ── Saisie unique ───────────────────────────────────────────────────────

export type Fiche = { id: string; libelle: string; cle: string };
export type GroupeDoublons = { cle: string; fiches: Fiche[] };

/** Fiches regroupées par clé comparable ; seuls les groupes de deux fiches ou plus sont rendus. */
export function doublonsProbables(fiches: Fiche[]): GroupeDoublons[] {
  const m = new Map<string, Fiche[]>();
  for (const f of fiches) if (f.cle) m.set(f.cle, [...(m.get(f.cle) ?? []), f]);
  return [...m].filter(([, l]) => l.length > 1).map(([cle, l]) => ({ cle, fiches: l })).sort((a, b) => b.fiches.length - a.fiches.length || a.cle.localeCompare(b.cle));
}

/** Part des fiches saisies une seule fois : chaque fiche en trop d'un groupe compte comme une double saisie. */
export function partSaisieUnique(total: number, groupes: GroupeDoublons[]): number | null {
  if (!total) return null;
  const enTrop = groupes.reduce((s, g) => s + g.fiches.length - 1, 0);
  return (total - enTrop) / total;
}

export const cleOrga = (raison: string) => cleOrganisation(raison);
export const cleEtablissement = (nom: string, commune: string | null) => `${normaliser(nom)}|${normaliser(commune ?? "")}`;
export const cleProduit = (nom: string, titulaire: string | null, forme: string | null) => `${normaliser(nom)}|${titulaire ?? ""}|${normaliser(forme ?? "")}`;
