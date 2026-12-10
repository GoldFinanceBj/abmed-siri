// Pilotage (lot 5, #5b ; TRA-05, INS-13, OF-12) : règles pures, sans base.
//
// Tout se mesure sur des trajets : un dossier (ou un cas, un signalement)
// et ses passages d'étape en étape. Les durées se comptent en jours ouvrés
// (calendrier du pays) ; le temps passé chez le demandeur (horloge arrêtée)
// est montré mais ne compte pas dans le délai de l'agence. Un passage est
// « dans les délais » s'il est sorti avant sa limite (l'échéance de
// l'étape, à la minute quand la règle est en heures) ; un dossier l'est si
// le délai de l'agence ne dépasse pas sa cible (délai global du circuit),
// ou, sans délai global, si chacune de ses étapes à délai a tenu le sien.

import { ajouterJours, joursOuvresEntre, type Feries } from "@/modules/circuits/jours-ouvres";

// ─── Données ─────────────────────────────────────────────────────────────

/** Qui tient le dossier pendant un passage : l'agence, une instance ou un expert, un signataire, le demandeur. */
export type Famille = "abm" | "ins" | "sig" | "dem";

export type Passage = {
  etape: string;
  libelle: string;
  famille: Famille;
  /** Direction ou service qui agit ; « Demandeur » quand l'horloge est arrêtée. */
  service: string;
  /** Agent qui a fait sortir l'étape (ou qui la tient) ; jamais montré à la tutelle. */
  agent: string | null;
  /** Jour d'entrée et de sortie (AAAA-MM-JJ, fuseau du pays). */
  entree: string;
  sortie: string | null;
  /** Échéance de l'étape (jour) et limite exacte (ms) : sortir après la limite, c'est la dépasser. */
  echeance: string | null;
  limite: number | null;
  sortieLe: number | null;
};

export type Trajet = {
  id: string;
  numero: string;
  /** Fiche à ouvrir côté agents (null : pas de fiche). */
  lien: string | null;
  fonction: string;
  procedure: string;
  procedureLibelle: string;
  objet: string;
  voie: string | null;
  /** Voie de confiance réglementaire (une voie qui exige une décision de référence, SR03.04). */
  confiance?: boolean;
  depot: string;
  /** Jour de clôture (issue normale ou abandon) ; null : en cours. */
  fin: string | null;
  issue: string | null;
  /** Délai global de l'agence, en jours ouvrés (null : pas de délai global). */
  cible: number | null;
  passages: Passage[];
};

/** Une issue défavorable (rejet, refus, irrecevabilité, abandon, retrait) : le reste est une issue favorable ou neutre. */
export const ISSUE_DEFAVORABLE = /rejet|refus|non retenu|irrecevable|abandon|retir/i;

export const FAMILLES: readonly (readonly [Famille, string])[] = [
  ["abm", "Agents de l'agence"],
  ["ins", "Instances, experts, partenaires"],
  ["sig", "Signature"],
  ["dem", "Demandeur (horloge arrêtée)"],
];

/** Libellé d'une famille, au nom de l'agence (« Agents de l'ABMed »). */
export function libelleFamille(k: Famille, agence: string): string {
  return k === "abm" ? `Agents de l'${agence}` : FAMILLES.find((x) => x[0] === k)![1];
}

/** Une procédure suivie : son circuit (ou sa source), ses étapes dans l'ordre. */
export type Procedure = {
  code: string;
  fonction: string;
  libelle: string;
  etapes: { code: string; libelle: string; famille: Famille }[];
};

/** Étapes d'une procédure : celles du circuit en vigueur, puis celles qu'on ne trouve que dans d'anciens dossiers. */
export function etapesDe(proc: Procedure | undefined, l: readonly Trajet[]): Procedure["etapes"] {
  const r = [...(proc?.etapes ?? [])];
  const vues = new Set(r.map((e) => e.code));
  for (const t of l)
    for (const p of t.passages)
      if (!vues.has(p.etape)) {
        vues.add(p.etape);
        r.push({ code: p.etape, libelle: p.libelle, famille: p.famille });
      }
  return r;
}

// ─── Durées ──────────────────────────────────────────────────────────────

/** Jours ouvrés d'un passage, jusqu'à sa sortie ou jusqu'à aujourd'hui. */
export function duree(p: Pick<Passage, "entree" | "sortie">, jour: string, feries: Feries): number {
  return Math.max(0, joursOuvresEntre(p.entree, p.sortie ?? jour, feries));
}

/** Cible d'une étape, en jours ouvrés (de l'entrée à l'échéance). */
export function cibleEtape(p: Pick<Passage, "entree" | "echeance">, feries: Feries): number | null {
  return p.echeance ? Math.max(0, joursOuvresEntre(p.entree, p.echeance, feries)) : null;
}

/** Sorti dans les délais (null : pas de délai, ou pas encore sorti). */
export function tenu(p: Passage): boolean | null {
  if (p.limite == null || p.sortieLe == null) return null;
  return p.sortieLe <= p.limite;
}

/** En attente et au-delà de sa limite, maintenant (jamais chez le demandeur : l'horloge y est arrêtée). */
export function enRetard(p: Passage, maintenant: number): boolean {
  return p.sortieLe == null && p.famille !== "dem" && p.limite != null && maintenant > p.limite;
}

export type Temps = Record<Famille, number> & { agence: number };

/** Temps passé par famille d'acteurs ; « agence » : tout sauf le demandeur. */
export function temps(t: Trajet, jour: string, feries: Feries): Temps {
  const r: Temps = { abm: 0, ins: 0, sig: 0, dem: 0, agence: 0 };
  for (const p of t.passages) {
    const d = duree(p, jour, feries);
    r[p.famille] += d;
    if (p.famille !== "dem") r.agence += d;
  }
  return r;
}

/** Le dossier clos a-t-il tenu son délai ? (null : ni délai global, ni étape à délai) */
export function dossierTenu(t: Trajet, jour: string, feries: Feries): boolean | null {
  if (t.cible != null) return temps(t, jour, feries).agence <= t.cible;
  const avec = t.passages.filter((p) => p.famille !== "dem" && p.limite != null && p.sortieLe != null);
  return avec.length ? avec.every((p) => tenu(p)) : null;
}

/** Dossier en cours déjà en retard : délai global dépassé, ou une étape en attente au-delà de sa limite. */
export function dossierEnRetard(t: Trajet, jour: string, maintenant: number, feries: Feries): boolean {
  if (t.fin) return false;
  if (t.cible != null && temps(t, jour, feries).agence > t.cible) return true;
  return t.passages.some((p) => enRetard(p, maintenant));
}

// ─── Périodes ────────────────────────────────────────────────────────────

const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
export const MOIS_COURTS = ["jan", "fév", "mar", "avr", "mai", "jun", "jul", "aoû", "sep", "oct", "nov", "déc"];

export type Periode = {
  code: string;
  libelle: string;
  /** Bornes : du (inclus) au (exclu), jours AAAA-MM-JJ. */
  du: string;
  au: string;
  prec: { du: string; au: string };
  /** « vs … » : la période de comparaison. */
  vs: string;
  /** Série par mois (sinon par semaine). */
  parMois: boolean;
};

const premierDuMois = (j: string) => `${j.slice(0, 7)}-01`;
function moisPlus(j: string, n: number): string {
  const [a, m] = [Number(j.slice(0, 4)), Number(j.slice(5, 7)) - 1 + n];
  const an = a + Math.floor(m / 12);
  const mo = ((m % 12) + 12) % 12;
  return `${an}-${String(mo + 1).padStart(2, "0")}-01`;
}
const libelleMois = (j: string) => `${MOIS[Number(j.slice(5, 7)) - 1]} ${j.slice(0, 4)}`;

/** Périodes proposées, à la date du jour. */
export function periodesProposees(jour: string): [code: string, libelle: string][] {
  const an = Number(jour.slice(0, 4));
  return [
    ["12m", "12 derniers mois"],
    [`annee:${an}`, `Année ${an}`],
    ["trimestre", "Ce trimestre"],
    ["30j", "30 derniers jours"],
    [`annee:${an - 1}`, `Année ${an - 1}`],
  ];
}

/** Lit une période (« 12m », « annee:2026 », « trimestre », « trimestre:2026-3 », « 30j », « mois:2026-11 ») ; inconnue : 12 derniers mois. */
export function periode(code: string | undefined, jour: string): Periode {
  const demain = ajouterJours(jour, 1);
  const an = Number(jour.slice(0, 4));
  const m = /^annee:(\d{4})$/.exec(code ?? "");
  if (m && Number(m[1]) >= 2000 && Number(m[1]) <= an) {
    const a = Number(m[1]);
    return { code: code!, libelle: `Année ${a}`, du: `${a}-01-01`, au: `${a + 1}-01-01`, prec: { du: `${a - 1}-01-01`, au: `${a}-01-01` }, vs: String(a - 1), parMois: true };
  }
  const mo = /^mois:(\d{4})-(\d{2})$/.exec(code ?? "");
  if (mo && Number(mo[2]) >= 1 && Number(mo[2]) <= 12 && `${mo[1]}-${mo[2]}-01` <= jour) {
    const du = `${mo[1]}-${mo[2]}-01`;
    return { code: code!, libelle: libelleMois(du).replace(/^./, (c) => c.toUpperCase()), du, au: moisPlus(du, 1), prec: { du: moisPlus(du, -1), au: du }, vs: libelleMois(moisPlus(du, -1)), parMois: false };
  }
  const tr = /^trimestre:(\d{4})-([1-4])$/.exec(code ?? "");
  if (tr && Number(tr[1]) >= 2000) {
    const du = `${tr[1]}-${String((Number(tr[2]) - 1) * 3 + 1).padStart(2, "0")}-01`;
    if (du <= jour) {
      const prec = moisPlus(du, -3);
      const t = (j: string) => `T${Math.floor((Number(j.slice(5, 7)) - 1) / 3) + 1} ${j.slice(0, 4)}`;
      return { code: code!, libelle: t(du), du, au: moisPlus(du, 3), prec: { du: prec, au: du }, vs: t(prec), parMois: true };
    }
  }
  if (code === "trimestre") {
    const t = Math.floor((Number(jour.slice(5, 7)) - 1) / 3);
    const du = `${an}-${String(t * 3 + 1).padStart(2, "0")}-01`;
    return { code, libelle: `T${t + 1} ${an}`, du, au: moisPlus(du, 3), prec: { du: moisPlus(du, -3), au: du }, vs: "le trimestre précédent", parMois: false };
  }
  if (code === "30j") {
    const du = ajouterJours(demain, -30);
    return { code, libelle: "30 derniers jours", du, au: demain, prec: { du: ajouterJours(du, -30), au: du }, vs: "les 30 jours précédents", parMois: false };
  }
  const du = moisPlus(premierDuMois(jour), -11);
  return { code: "12m", libelle: "12 derniers mois", du, au: demain, prec: { du: moisPlus(du, -12), au: du }, vs: "les 12 mois précédents", parMois: true };
}

/** Période d'un rapport par défaut : le dernier mois (mensuel) ou le dernier trimestre (trimestriel) terminé. */
export function periodeParDefaut(nature: "mensuel" | "trimestriel", jour: string): string {
  const [a, m] = [Number(jour.slice(0, 4)), Number(jour.slice(5, 7))];
  if (nature === "mensuel") return m === 1 ? `mois:${a - 1}-12` : `mois:${a}-${String(m - 1).padStart(2, "0")}`;
  const t = Math.floor((m - 1) / 3) + 1;
  return t === 1 ? `trimestre:${a - 1}-4` : `trimestre:${a}-${t - 1}`;
}

const dans = (j: string | null, du: string, au: string) => !!j && j >= du && j < au;

// ─── Filtres ─────────────────────────────────────────────────────────────

export type Filtres = {
  per: string;
  fn: string;
  pr: string;
  et: string;
  voie: string;
  svc: string;
  ag: string;
};

export const FILTRES_VIDES: Filtres = { per: "12m", fn: "", pr: "", et: "", voie: "", svc: "", ag: "" };

/** Filtres lus dans l'adresse ; un agent n'est jamais retenu pour la tutelle. */
export function lireFiltres(p: Record<string, string | string[] | undefined>, tutelle = false): Filtres {
  const v = (k: string) => {
    const x = p[k];
    const s = (Array.isArray(x) ? x[0] : x) ?? "";
    return s.length <= 200 ? s : "";
  };
  const f: Filtres = { per: v("per") || "12m", fn: v("fn"), pr: v("pr"), et: v("et"), voie: v("voie"), svc: v("svc"), ag: tutelle ? "" : v("ag") };
  if (!f.fn) f.pr = "";
  if (!f.pr) f.et = "";
  return f;
}

/** Les filtres portent-ils sur des passages (étape, service, agent) plutôt que sur des dossiers ? */
export const parEtape = (f: Filtres) => f.et !== "" || f.svc !== "" || f.ag !== "";

export function choisir(l: readonly Trajet[], f: Filtres): Trajet[] {
  return l.filter((t) => (!f.fn || t.fonction === f.fn) && (!f.pr || t.procedure === f.pr) && (!f.voie || t.voie === f.voie));
}

type PassageDe = Passage & { t: Trajet };

function garde(p: Passage, f: Filtres, sauf?: "svc" | "ag"): boolean {
  return (f.et === "" || p.etape === f.et) && (sauf === "svc" || !f.svc || p.service === f.svc) && (sauf === "ag" || !f.ag || p.agent === f.ag);
}

export function passages(l: readonly Trajet[], f: Filtres, sauf?: "svc" | "ag"): PassageDe[] {
  const r: PassageDe[] = [];
  for (const t of l) for (const p of t.passages) if (garde(p, f, sauf)) r.push({ ...p, t });
  return r;
}

// ─── Mesures ─────────────────────────────────────────────────────────────

const moyenne = (l: readonly number[]) => (l.length ? l.reduce((a, x) => a + x, 0) / l.length : 0);
const part = <T>(l: readonly T[], ok: (x: T) => boolean) => (l.length ? Math.round((100 * l.filter(ok).length) / l.length) : null);

export type Contexte = { jour: string; maintenant: number; feries: Feries };

export type Mesure = {
  /** d : dossiers ; p : passages à une étape. */
  unite: "d" | "p";
  entres: number;
  entresP: number;
  sortis: number;
  sortisP: number;
  /** Part sortie dans les délais (null : rien de mesurable). */
  delais: number | null;
  delaisP: number | null;
  cours: number;
  retard: number;
  /** Délai moyen (de l'agence, ou à l'étape), en jours ouvrés. */
  moyen: number;
  moyenP: number;
  cible: number | null;
  /** Temps moyen par famille d'acteurs, sur ce qui est sorti. */
  familles: Record<Famille, number>;
};

export function mesurer(l: readonly Trajet[], f: Filtres, per: Periode, c: Contexte): Mesure {
  const { jour, maintenant, feries } = c;
  if (parEtape(f)) {
    const ps = passages(l, f);
    const sor = ps.filter((p) => dans(p.sortie, per.du, per.au));
    const prec = ps.filter((p) => dans(p.sortie, per.prec.du, per.prec.au));
    const att = ps.filter((p) => !p.sortie);
    const avecT = sor.filter((p) => p.limite != null);
    const cibles = avecT.map((p) => cibleEtape(p, feries)).filter((x): x is number => x != null);
    const fam = Object.fromEntries(FAMILLES.map(([k]) => [k, moyenne(sor.map((p) => (p.famille === k ? duree(p, jour, feries) : 0)))])) as Record<Famille, number>;
    return {
      unite: "p",
      entres: ps.filter((p) => dans(p.entree, per.du, per.au)).length,
      entresP: ps.filter((p) => dans(p.entree, per.prec.du, per.prec.au)).length,
      sortis: sor.length,
      sortisP: prec.length,
      delais: part(avecT, (p) => tenu(p) === true),
      delaisP: part(prec.filter((p) => p.limite != null), (p) => tenu(p) === true),
      cours: att.length,
      retard: att.filter((p) => enRetard(p, maintenant)).length,
      moyen: Math.round(moyenne(sor.map((p) => duree(p, jour, feries)))),
      moyenP: Math.round(moyenne(prec.map((p) => duree(p, jour, feries)))),
      cible: cibles.length ? Math.round(moyenne(cibles)) : null,
      familles: fam,
    };
  }
  const clos = l.filter((t) => dans(t.fin, per.du, per.au));
  const closP = l.filter((t) => dans(t.fin, per.prec.du, per.prec.au));
  const cours = l.filter((t) => !t.fin);
  const tps = new Map(l.map((t) => [t.id, temps(t, jour, feries)]));
  const tenus = (x: readonly Trajet[]) => x.map((t) => dossierTenu(t, jour, feries)).filter((v): v is boolean => v != null);
  const cibles = clos.map((t) => t.cible).filter((x): x is number => x != null);
  return {
    unite: "d",
    entres: l.filter((t) => dans(t.depot, per.du, per.au)).length,
    entresP: l.filter((t) => dans(t.depot, per.prec.du, per.prec.au)).length,
    sortis: clos.length,
    sortisP: closP.length,
    delais: part(tenus(clos), (v) => v),
    delaisP: part(tenus(closP), (v) => v),
    cours: cours.length,
    retard: cours.filter((t) => dossierEnRetard(t, jour, maintenant, feries)).length,
    moyen: Math.round(moyenne(clos.map((t) => tps.get(t.id)!.agence))),
    moyenP: Math.round(moyenne(closP.map((t) => tps.get(t.id)!.agence))),
    cible: cibles.length ? Math.round(moyenne(cibles)) : null,
    familles: Object.fromEntries(FAMILLES.map(([k]) => [k, moyenne(clos.map((t) => tps.get(t.id)![k]))])) as Record<Famille, number>,
  };
}

/** Écart d'une mesure à la période précédente : en % (en points pour une part). */
export function ecart(a: number | null, b: number | null, points = false): number | null {
  if (a == null || b == null) return null;
  if (points) return a - b;
  if (!b) return null;
  return Math.round(((a - b) / b) * 100);
}

// ─── Série : reçus et clos par mois (ou par semaine) ─────────────────────

export type Barreau = { du: string; au: string; libelle: string; annee: number | null; cle: string | null; entres: number; sortis: number };

export function serie(l: readonly Trajet[], f: Filtres, per: Periode): Barreau[] {
  const b: Barreau[] = [];
  if (per.parMois) {
    for (let t = premierDuMois(per.du); t < per.au; t = moisPlus(t, 1)) {
      const premier = b.length === 0;
      b.push({ du: t < per.du ? per.du : t, au: moisPlus(t, 1) < per.au ? moisPlus(t, 1) : per.au, libelle: MOIS_COURTS[Number(t.slice(5, 7)) - 1]!, annee: t.slice(5, 7) === "01" || premier ? Number(t.slice(0, 4)) : null, cle: `mois:${t.slice(0, 7)}`, entres: 0, sortis: 0 });
    }
  } else {
    for (let t = per.du; t < per.au; ) {
      const js = new Date(`${t}T00:00:00Z`).getUTCDay();
      const lundi = ajouterJours(t, 7 - ((js + 6) % 7));
      b.push({ du: t, au: lundi < per.au ? lundi : per.au, libelle: `${Number(t.slice(8, 10))} ${MOIS_COURTS[Number(t.slice(5, 7)) - 1]}`, annee: null, cle: null, entres: 0, sortis: 0 });
      t = lundi;
    }
  }
  const bornes: [string, string | null][] = parEtape(f) ? passages(l, f).map((p) => [p.entree, p.sortie]) : l.map((t) => [t.depot, t.fin]);
  for (const x of b) {
    x.entres = bornes.filter(([e]) => dans(e, x.du, x.au)).length;
    x.sortis = bornes.filter(([, s]) => dans(s, x.du, x.au)).length;
  }
  return b;
}

// ─── Par service, par personne ───────────────────────────────────────────

export type Groupe = { cle: string; sortis: number; temps: number; delais: number | null; attente: number; retard: number };

/**
 * Regroupe les passages par service ou par personne. Par personne : les
 * agents de l'agence et les experts ou membres d'instance nommés ; ni le
 * demandeur (horloge arrêtée), ni la signature (lue par service).
 */
export function grouper(l: readonly Trajet[], f: Filtres, cle: "svc" | "ag", per: Periode, c: Contexte): Groupe[] {
  const g = new Map<string, PassageDe[]>();
  for (const p of passages(l, f, cle)) {
    const k = cle === "ag" ? p.agent : p.service;
    if (!k || (cle === "ag" && (p.famille === "dem" || p.famille === "sig"))) continue;
    g.set(k, [...(g.get(k) ?? []), p]);
  }
  return [...g.entries()]
    .map(([k, ps]) => {
      const sor = ps.filter((p) => dans(p.sortie, per.du, per.au));
      const avecT = sor.filter((p) => p.limite != null);
      return {
        cle: k,
        sortis: sor.length,
        temps: sor.reduce((a, p) => a + duree(p, c.jour, c.feries), 0),
        delais: part(avecT, (p) => tenu(p) === true),
        attente: ps.filter((p) => !p.sortie).length,
        retard: ps.filter((p) => enRetard(p, c.maintenant)).length,
      };
    })
    .filter((x) => x.sortis || x.attente)
    .sort((a, b) => b.sortis - a.sortis || b.attente - a.attente || a.cle.localeCompare(b.cle, "fr"));
}

// ─── En retard maintenant ────────────────────────────────────────────────

export type Retard = { trajet: Trajet; passage: Passage | null; jours: number; surLeTotal: boolean };

/**
 * Ce qui est en retard aujourd'hui, le plus en retard d'abord : l'étape en
 * attente au-delà de son échéance (jours ouvrés de dépassement), sinon le
 * dossier dont le délai de l'agence dépasse déjà la cible.
 */
export function retards(l: readonly Trajet[], f: Filtres, c: Contexte): Retard[] {
  const r: Retard[] = [];
  if (parEtape(f)) {
    for (const p of passages(l, f)) {
      if (enRetard(p, c.maintenant)) r.push({ trajet: p.t, passage: p, jours: Math.max(1, joursOuvresEntre(p.echeance!, c.jour, c.feries)), surLeTotal: false });
    }
  } else {
    for (const t of l) {
      if (t.fin) continue;
      const p = t.passages.find((x) => enRetard(x, c.maintenant));
      if (p) r.push({ trajet: t, passage: p, jours: Math.max(1, joursOuvresEntre(p.echeance!, c.jour, c.feries)), surLeTotal: false });
      else if (dossierEnRetard(t, c.jour, c.maintenant, c.feries)) {
        r.push({ trajet: t, passage: t.passages.find((x) => !x.sortie) ?? null, jours: temps(t, c.jour, c.feries).agence - t.cible!, surLeTotal: true });
      }
    }
  }
  return r.sort((a, b) => b.jours - a.jours || a.trajet.numero.localeCompare(b.trajet.numero));
}

// ─── Sources sans circuit : cas de vigilance, signalements ───────────────

export type GesteCas = { nature: string; le: number; jour: string; par: string | null; details: Record<string, unknown> };

/**
 * Les passages d'un cas de vigilance, rejoués depuis ses gestes : tri, puis
 * évaluation ; une demande de complément arrête l'horloge (chez le
 * déclarant) jusqu'à la réponse ; une réouverture relance l'évaluation.
 */
export function passagesCas(
  cas: { recu: number; recuJour: string; trierAvant: number; trierAvantJour: string; evaluerAvant: number | null; evaluerAvantJour: string | null },
  gestes: readonly GesteCas[],
  nom: (compte: string | null) => { agent: string | null; service: string },
  demandeur = "Déclarant (horloge arrêtée)",
): Passage[] {
  const r: Passage[] = [];
  const limites = {
    tri: { echeance: cas.trierAvantJour, limite: cas.trierAvant },
    evaluation: { echeance: cas.evaluerAvantJour, limite: cas.evaluerAvant },
  };
  let phase: "tri" | "evaluation" | null = "tri";
  let ouvert: Passage | null = { etape: "tri", libelle: "Tri", famille: "abm", ...nom(null), entree: cas.recuJour, sortie: null, sortieLe: null, ...limites.tri };
  const fermer = (g: GesteCas) => {
    if (!ouvert) return;
    ouvert.sortie = g.jour;
    ouvert.sortieLe = g.le;
    if (ouvert.famille !== "dem") Object.assign(ouvert, nom(g.par));
    r.push(ouvert);
    ouvert = null;
  };
  const ouvrir = (etape: "tri" | "evaluation" | "complement", g: GesteCas) => {
    const lib = { tri: "Tri", evaluation: "Évaluation", complement: "Complément d'information" }[etape];
    ouvert =
      etape === "complement"
        ? { etape, libelle: lib, famille: "dem", agent: null, service: demandeur, entree: g.jour, sortie: null, sortieLe: null, echeance: null, limite: null }
        : { etape, libelle: lib, famille: "abm", ...nom(null), entree: g.jour, sortie: null, sortieLe: null, ...limites[etape] };
  };
  for (const g of [...gestes].sort((a, b) => a.le - b.le)) {
    switch (g.nature) {
      case "designation":
        if (ouvert && ouvert.famille !== "dem" && phase === "evaluation" && typeof g.details.evaluateur === "string") Object.assign(ouvert, nom(g.details.evaluateur));
        break;
      case "complement_demande":
        fermer(g);
        ouvrir("complement", g);
        break;
      case "complement_recu":
        if (ouvert?.etape === "complement") {
          fermer(g);
          if (phase) ouvrir(phase, g);
        }
        break;
      case "tri":
        fermer(g);
        if (g.details.decision === "valide") {
          phase = "evaluation";
          ouvrir("evaluation", g);
        } else phase = null;
        break;
      case "fusion":
        if (typeof g.details.principal === "string") {
          fermer(g);
          phase = null;
        }
        break;
      case "cloture":
        fermer(g);
        phase = null;
        break;
      case "reouverture":
        if (!ouvert) {
          phase = "evaluation";
          ouvrir("evaluation", g);
        }
        break;
    }
  }
  if (ouvert) r.push(ouvert);
  return r;
}
