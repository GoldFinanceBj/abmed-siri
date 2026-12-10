import { z } from "zod";
import type { Definition } from "@/modules/circuits/definition";
import { FAMILLES_SUR_AUTORISATION, sessionDe, STATUTS_DE_LA_MESURE, type Famille, type Parametre, type TypeDemande } from "@/modules/homologation/regles";

// Dépôt d'une demande d'homologation : ce que le demandeur déclare
// (identification du produit, champs du formulaire propres au type), ce qui
// manque encore pour déposer (pièces obligatoires, champs obligatoires,
// paiement), et les rapprochements qui évitent un doublon (une AMM ou une
// demande existe déjà pour ce produit). Pur : testé seul.

const texte = (min: number, max: number) => z.string().trim().min(min, `Au moins ${min} caractères.`).max(max, `${max} caractères au plus.`);

export const schemaSubstance = z.object({
  dci: texte(2, 200),
  dosage: z.number().positive("Dosage : un nombre positif.").max(1_000_000_000).nullable().default(null),
  unite: z.string().trim().max(30).default(""),
});

/** Identification du produit, toujours demandée pour une première autorisation (le reste se lit dans l'autorisation visée). */
export const schemaProduitDeclare = z.object({
  nom: texte(2, 300),
  forme: texte(2, 120),
  voie: z.string().trim().max(120).default(""),
  substances: z.array(schemaSubstance).min(1, "Au moins une substance active.").max(20),
  presentations: z.array(texte(2, 200)).max(20).default([]),
  code_atc: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^([A-Z]([0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?)?)?$/, "Code ATC : de A à A10BA02.")
    .default(""),
  fabricant: z.object({
    raison_sociale: texte(2, 300),
    pays: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Pays : code à deux lettres (FR, IN, BJ…)."),
    site: z.string().trim().max(300).default(""),
  }),
});
export type ProduitDeclare = z.infer<typeof schemaProduitDeclare>;
export type ValeursFormulaire = Record<string, string | number | boolean | null>;

/** Déclencheur qui fait franchir l'étape initiale du circuit au dépôt (modules/circuits/declencheurs.ts). */
export const DECLENCHEUR_DEPOT = "demande_deposee";

/** Le circuit d'un type se prête-t-il au dépôt : publié, de l'homologation, l'étape initiale au demandeur et franchie au dépôt ? */
export function circuitPretAuDepot(def: Definition, fonction: string): string | null {
  if (fonction !== "rs") return "son circuit n'est pas un circuit de l'homologation";
  const initiale = def.etapes.find((e) => e.code === def.initiale);
  if (initiale?.acteur !== "demandeur") return "l'étape initiale de son circuit n'est pas à la main du demandeur";
  if (!def.transitions.some((t) => t.de === def.initiale && t.declencheur === DECLENCHEUR_DEPOT)) {
    return "aucune suite de l'étape initiale ne suit le déclencheur « Demande déposée »";
  }
  return null;
}

/** Le type porte-t-il sur une autorisation existante (renouvellement, variation, prix, mesure) ? */
export function surAutorisation(f: Famille): boolean {
  return FAMILLES_SUR_AUTORISATION.includes(f);
}

/** Statuts de l'autorisation visée auxquels s'applique un type qui porte sur une autorisation. */
export function statutsVises(t: Pick<TypeDemande, "famille" | "mesure">): readonly string[] {
  if (t.famille === "mesure") return t.mesure ? STATUTS_DE_LA_MESURE[t.mesure] : [];
  return t.famille === "renouvellement" ? ["valide", "expiree"] : ["valide"];
}

/** Contrôle l'identification déclarée ; rend les erreurs par champ (chemin pointé). */
export function controlerProduit(brut: unknown): { ok: true; produit: ProduitDeclare } | { ok: false; erreurs: Record<string, string> } {
  const r = schemaProduitDeclare.safeParse(brut);
  if (r.success) return { ok: true, produit: r.data };
  const erreurs: Record<string, string> = {};
  for (const i of r.error.issues) {
    const k = i.path.join(".") || "produit";
    erreurs[k] ??= i.message;
  }
  return { ok: false, erreurs };
}

/**
 * Contrôle des champs propres au type. `listes` : codes actifs de chaque liste
 * citée. `complet` : exiger les champs obligatoires (au dépôt ; pas au brouillon).
 * Rend les valeurs normalisées (champs inconnus écartés) et les erreurs par code.
 */
export function controlerFormulaire(
  t: Pick<TypeDemande, "champs">,
  brut: Record<string, unknown>,
  listes: ReadonlyMap<string, ReadonlySet<string>>,
  complet: boolean,
): { valeurs: ValeursFormulaire; erreurs: Record<string, string> } {
  const valeurs: ValeursFormulaire = {};
  const erreurs: Record<string, string> = {};
  for (const c of t.champs) {
    const v = brut[c.code];
    const vide = v === undefined || v === null || (typeof v === "string" && v.trim() === "");
    if (vide) {
      if (c.nature === "oui_non") valeurs[c.code] = false;
      else {
        valeurs[c.code] = null;
        if (complet && c.obligatoire) erreurs[c.code] = `« ${c.libelle} » est obligatoire.`;
      }
      continue;
    }
    switch (c.nature) {
      case "texte":
      case "texte_long": {
        const s = String(v).trim();
        const max = c.nature === "texte" ? 300 : 4000;
        if (s.length > max) erreurs[c.code] = `« ${c.libelle} » : ${max} caractères au plus.`;
        else valeurs[c.code] = s;
        break;
      }
      case "nombre": {
        const n = typeof v === "number" ? v : Number(String(v).replace(/\s/g, "").replace(",", "."));
        if (!Number.isFinite(n)) erreurs[c.code] = `« ${c.libelle} » : un nombre.`;
        else valeurs[c.code] = n;
        break;
      }
      case "date": {
        const s = String(v).trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) erreurs[c.code] = `« ${c.libelle} » : une date.`;
        else valeurs[c.code] = s;
        break;
      }
      case "oui_non":
        valeurs[c.code] = v === true || v === "true" || v === "oui" || v === "on";
        break;
      case "liste": {
        const s = String(v).trim();
        if (!c.liste || !listes.get(c.liste)?.has(s)) erreurs[c.code] = `« ${c.libelle} » : choisir dans la liste.`;
        else valeurs[c.code] = s;
        break;
      }
    }
  }
  return { valeurs, erreurs };
}

/** Pièce attendue rapprochée des pièces du dossier : par l'intitulé, que la version des réglages fige. */
export type EtatPiece = { code: string; libelle: string; obligatoire: boolean; aide: string; deposee: boolean; infectee: boolean };

export function piecesAttendues(
  t: Pick<TypeDemande, "pieces">,
  deposees: readonly { libelle: string; saine_ou_en_attente: boolean; infectee: boolean }[],
): EtatPiece[] {
  return t.pieces.map((p) => {
    const l = deposees.filter((d) => d.libelle === p.libelle);
    return {
      code: p.code,
      libelle: p.libelle,
      obligatoire: p.obligatoire,
      aide: p.aide,
      deposee: l.some((d) => d.saine_ou_en_attente),
      infectee: l.length > 0 && l.every((d) => d.infectee),
    };
  });
}

/** Ce qui manque encore pour déposer ; vide : la demande peut partir. */
export function manquesAuDepot(e: {
  type: Pick<TypeDemande, "champs" | "sessions">;
  parametre: Pick<Parametre, "sessions_depot">;
  jour: string;
  pieces: readonly EtatPiece[];
  erreursFormulaire: Record<string, string>;
  produitValide: boolean;
}): string[] {
  const m: string[] = [];
  if (!e.produitValide) m.push("Compléter l'identification du produit.");
  for (const x of Object.values(e.erreursFormulaire)) m.push(x);
  for (const p of e.pieces) {
    if (p.obligatoire && !p.deposee) m.push(p.infectee ? `« ${p.libelle} » : le fichier a été refusé par l'antivirus, en déposer un autre.` : `Joindre « ${p.libelle} ».`);
  }
  if (e.type.sessions) {
    const s = sessionDe(e.parametre, e.jour);
    if (!s.ouverte) {
      m.push(
        s.prochaine
          ? `Ce type de demande se dépose pendant une session : la prochaine (${s.prochaine.libelle}) ouvre le ${s.prochaine.du.split("-").reverse().join("/")}.`
          : "Ce type de demande se dépose pendant une session, et aucune n'est annoncée.",
      );
    }
  }
  return m;
}

/** Objet du dossier, lu dans les listes : « Autorisation de mise sur le marché — Amlodipine 5 mg, comprimé ». */
export function objetDeLaDemande(t: Pick<TypeDemande, "libelle">, produit: { nom: string; forme?: string | null }): string {
  const p = [produit.nom.trim(), produit.forme?.trim()].filter(Boolean).join(", ");
  return `${t.libelle} — ${p}`.slice(0, 500);
}

/** Nom ramené à sa forme de comparaison : sans accents, sans ponctuation, espaces simples. */
export function normaliserNom(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Clé de composition : DCI normalisées et dosages, triées (« amlodipine 5 mg »). */
export function cleComposition(substances: readonly { dci: string; dosage: number | null; unite: string }[]): string {
  return substances
    .map((s) => `${normaliserNom(s.dci)} ${s.dosage ?? ""} ${normaliserNom(s.unite)}`.replace(/\s+/g, " ").trim())
    .sort()
    .join(" + ");
}

/** Un produit déjà connu ou demandé ressemble-t-il à celui-ci ? Même nom, ou même composition et même forme. */
export function ressemble(
  a: { nom: string; forme: string; substances: readonly { dci: string; dosage: number | null; unite: string }[] },
  b: { nom: string; forme: string | null; substances: readonly { dci: string; dosage: number | null; unite: string }[] },
): boolean {
  if (normaliserNom(a.nom) === normaliserNom(b.nom)) return true;
  if (!b.substances.length) return false;
  return cleComposition(a.substances) === cleComposition(b.substances) && normaliserNom(a.forme) === normaliserNom(b.forme ?? "");
}

/** Référence de paiement : numéro du dossier, objet, essai (RS-2027-00042-R1). */
export function referencePaiement(numero: string, objet: "redevance" | "penalite", essai: number): string {
  return `${numero}-${objet === "redevance" ? "R" : "P"}${essai}`;
}
