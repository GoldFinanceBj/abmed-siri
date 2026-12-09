// Règles de la programmation des missions d'inspection : référence, trimestre,
// validation, équipe, préparation, établissements à programmer. Pur : testé
// sans base ; les réglages viennent de la version en vigueur (regles.ts).

import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import { formatDate } from "@/lib/format";
import { ajouterMois, noteRisque, reinspectionDue, type NiveauRisque, type Parametre } from "@/modules/inspection/regles";

export const FORMATS = ["sur_site", "distance", "documentaire"] as const;
export type Format = (typeof FORMATS)[number];
export const LIBELLES_FORMAT: Record<Format, string> = {
  sur_site: "Sur site",
  distance: "À distance",
  documentaire: "Documentaire",
};

export type StatutMission = "a_valider" | "a_revoir" | "validee" | "annulee";
export const LIBELLES_STATUT_MISSION: Record<StatutMission, string> = {
  a_valider: "À valider",
  a_revoir: "À revoir",
  validee: "Validée",
  annulee: "Annulée",
};

export type StatutProgramme = "brouillon" | "soumis" | "vise" | "valide" | "remplace";
export const LIBELLES_STATUT_PROGRAMME: Record<StatutProgramme, string> = {
  brouillon: "Projet",
  soumis: "Soumis au directeur de l'inspection",
  vise: "Visé, à la signature du directeur général",
  valide: "Signé par le directeur général",
  remplace: "Remplacé par une version suivante",
};

/** Trimestre (1 à 4) d'un jour AAAA-MM-JJ. */
export function trimestreDe(jour: string): 1 | 2 | 3 | 4 {
  return (Math.floor((Number(jour.slice(5, 7)) - 1) / 3) + 1) as 1 | 2 | 3 | 4;
}

/** « MIS 2027-T1-04 » : année et trimestre du début, numéro d'ordre du trimestre. */
export function referenceMission(annee: number, trimestre: number, n: number): string {
  return `MIS ${annee}-T${trimestre}-${String(n).padStart(2, "0")}`;
}

/** Partie de la référence qui sert d'adresse : « 2027-T1-04 ». */
export function slugMission(reference: string): string {
  return reference.replace(/^MIS /, "");
}

export function referenceDeSlug(slug: string): string | null {
  return /^[0-9]{4}-T[1-4]-[0-9]{2,}$/.test(slug) ? `MIS ${slug}` : null;
}

/**
 * La mission attend-elle la validation du directeur ? Oui si on la lui
 * soumet, si son type n'est pas parmi les types dispensés, ou si le
 * programme de l'année n'est pas signé.
 */
export function validationRequise(p: Pick<Parametre, "types_sans_validation">, type: string, programmeSigne: boolean, soumettre: boolean): boolean {
  return soumettre || !programmeSigne || !p.types_sans_validation.includes(type);
}

/** Équipe hors des bornes des réglages : message, bloquant ou non. */
export function controlerEquipe(p: Pick<Parametre, "equipe">, n: number): { message: string; bloquant: boolean } | null {
  const { min, max, bloquant } = p.equipe;
  if (n >= min && n <= max) return null;
  const borne = min === max ? `${min}` : `${min} à ${max}`;
  return {
    message: `${n === 1 ? "Un seul inspecteur" : `${n} inspecteurs`} : la règle en demande ${borne}.`,
    bloquant,
  };
}

/** Deux périodes (bornes comprises) se recouvrent-elles ? */
export function chevauche(a: { debut: string; fin: string }, b: { debut: string; fin: string }): boolean {
  return a.debut <= b.fin && b.debut <= a.fin;
}

export type PointPreparation = { code: string; libelle: string; detail: string; bloquant: boolean; fait: boolean; faitLe: Date | null; faitPar: string | null };

/**
 * État de la préparation : les points des réglages, faits ou non. Le point
 * « format », s'il existe, est fait dès que le format est choisi. Prête quand
 * tous les points bloquants sont faits.
 */
export function etatPreparation(
  p: Pick<Parametre, "preparation">,
  faits: ReadonlyMap<string, { le: Date; par: string | null }>,
  format: Format | null,
): { points: PointPreparation[]; faits: number; total: number; prete: boolean; manquants: string[] } {
  const points = p.preparation.map((x) => {
    const f = faits.get(x.code);
    const fait = x.code === "format" ? format !== null : Boolean(f);
    return { ...x, fait, faitLe: f?.le ?? null, faitPar: f?.par ?? null };
  });
  const manquants = points.filter((x) => x.bloquant && !x.fait).map((x) => x.libelle);
  return { points, faits: points.filter((x) => x.fait).length, total: points.length, prete: manquants.length === 0, manquants };
}

export type EtablissementCandidat = {
  id: string;
  nom: string;
  categorie: string;
  niveau: NiveauRisque | null;
  /** Fin de la dernière mission validée passée (AAAA-MM-JJ). */
  derniere: string | null;
  /** Une mission non annulée, à venir ou en cours, le vise déjà. */
  aVenir: boolean;
  /** Inspection de suivi décidée, à programmer à partir de cette date (AAAA-MM-JJ). */
  suivi?: string | null;
  /** Contrôle sur place d'une décision, dû à cette date (AAAA-MM-JJ). */
  controle?: string | null;
  /** Écarts critiques et majeurs du dernier rapport approuvé ; nul : aucun rapport approuvé. */
  ecarts?: { critiques: number; majeurs: number } | null;
};

export type AProgrammer = EtablissementCandidat & { note: number | null; due: string | null; raison: string };

/**
 * Établissements à programmer : ceux qui ont une grille, sans mission à venir,
 * attendus par une inspection de suivi décidée ou le contrôle sur place d'une
 * décision (en tête, par date), jamais inspectés ou pas depuis le nombre de
 * mois des réglages, ou dont la réinspection est due ; puis par note de
 * risque décroissante et ancienneté.
 */
export function aProgrammer(p: Pick<Parametre, "grilles" | "risque">, l: EtablissementCandidat[], jour: string): AProgrammer[] {
  const seuil = ajouterMois(jour, -p.risque.sans_inspection_mois);
  const suite = (e: EtablissementCandidat) => [e.suivi, e.controle].filter((x): x is string => Boolean(x)).sort()[0] ?? "9999-12-31";
  return l
    .filter((e) => !e.aVenir && p.grilles[e.categorie])
    .map((e) => {
      const due = e.niveau && e.derniere ? reinspectionDue(p, e.niveau, e.derniere) : null;
      const raison = e.suivi && e.suivi === suite(e)
        ? `Inspection de suivi décidée, à partir du ${formatDate(e.suivi)}`
        : e.controle
          ? `Contrôle sur place d'une décision, dû le ${formatDate(e.controle)}`
          : !e.derniere
        ? "Jamais inspecté dans SIRI"
        : due && due <= jour
          ? `Réinspection due le ${formatDate(due)}`
          : e.derniere <= seuil
            ? `Pas d'inspection depuis plus de ${p.risque.sans_inspection_mois} mois`
            : "";
      return { ...e, note: e.niveau ? noteRisque(p, e.niveau, e.ecarts) : null, due, raison };
    })
    .filter((e) => e.raison)
    .sort((a, b) => suite(a).localeCompare(suite(b)) || (b.note ?? -1) - (a.note ?? -1) || (a.derniere ?? "").localeCompare(b.derniere ?? "") || a.nom.localeCompare(b.nom, "fr"));
}

/** Jours (AAAA-MM-JJ) d'un mois, complétés pour commencer un lundi et finir un dimanche. */
export function grilleDuMois(annee: number, mois: number): string[] {
  const premier = `${annee}-${String(mois).padStart(2, "0")}-01`;
  const dernierJour = new Date(Date.UTC(annee, mois, 0)).getUTCDate();
  const dernier = `${annee}-${String(mois).padStart(2, "0")}-${String(dernierJour).padStart(2, "0")}`;
  const lundi = (j: string) => (new Date(`${j}T00:00:00Z`).getUTCDay() + 6) % 7;
  let j = ajouterJours(premier, -lundi(premier));
  const fin = ajouterJours(dernier, 6 - lundi(dernier));
  const jours: string[] = [];
  while (j <= fin) {
    jours.push(j);
    j = ajouterJours(j, 1);
  }
  return jours;
}
