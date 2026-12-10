import { z } from "zod";
import type { EffetApplique } from "@/modules/demarches/regles";
import { periodeDelivrance } from "@/modules/homologation/actes-regles";

// Décision favorable d'une démarche (lot 6, #6b) : ce que l'agent arrête en
// délivrant, effet par effet, prérempli depuis le formulaire du demandeur ;
// rapprochement des produits à importer avec les AMM du référentiel. Pur :
// testé seul. L'application au référentiel est dans decisions.ts.

const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date d'effet attendue (JJ/MM/AAAA).");
const texte = (min: number, max: number, quoi: string) =>
  z.string().trim().min(min, `${quoi} : ${min} caractères au moins.`).max(max, `${quoi} : ${max} caractères au plus.`);
const facultatif = (max: number, quoi: string) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), texte(2, max, quoi).nullable().default(null));
const conditions = facultatif(2000, "Conditions");

const SCHEMAS = {
  ouverture_etablissement: z.object({
    le: jour,
    nom: texte(2, 300, "Nom de l'établissement"),
    categorie: z.string().trim().min(1, "Choisir la catégorie."),
    adresse: texte(3, 300, "Adresse"),
    commune: texte(2, 100, "Commune"),
    departement: facultatif(100, "Département"),
    responsable: facultatif(200, "Pharmacien responsable"),
    conditions,
  }),
  transfert_etablissement: z.object({
    le: jour,
    adresse: texte(3, 300, "Nouvelle adresse"),
    commune: texte(2, 100, "Commune"),
    departement: facultatif(100, "Département"),
    conditions,
  }),
  fermeture_etablissement: z.object({
    le: jour,
    motif: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), texte(3, 2000, "Motif").nullable().default(null)),
  }),
  licence_responsable: z.object({
    le: jour,
    responsable: texte(2, 200, "Pharmacien responsable"),
    qualite: facultatif(200, "Qualité"),
    conditions,
  }),
  autorisation_importation: z.object({
    le: jour,
    retenues: z.array(z.string().uuid()).max(100).default([]),
    motif_ecart: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), texte(3, 1000, "Motif").nullable().default(null)),
    conditions,
  }),
} as const satisfies Record<EffetApplique, z.ZodType>;

export type DecisionArretee<E extends EffetApplique = EffetApplique> = z.infer<(typeof SCHEMAS)[E]>;
export type ValeursDecision = Record<string, string | string[]>;

/**
 * Contrôle de ce que l'agent arrête : forme, date d'effet pas dans le futur,
 * motif des lignes écartées (importation). `lignes` : identifiants des
 * produits déclarés de la démarche.
 */
export function controlerDecision<E extends EffetApplique>(
  effet: E,
  brut: Record<string, unknown>,
  aujourdhui: string,
  lignes: readonly string[] = [],
): { ok: true; decision: DecisionArretee<E> } | { ok: false; erreurs: Record<string, string> } {
  const r = SCHEMAS[effet].safeParse(brut);
  const erreurs: Record<string, string> = {};
  if (!r.success) {
    for (const i of r.error.issues) {
      const cle = String(i.path[0] ?? "le");
      erreurs[cle] ??= i.message;
    }
    return { ok: false, erreurs };
  }
  const d = r.data as DecisionArretee<E> & { le: string; retenues?: string[]; motif_ecart?: string | null };
  if (d.le > aujourdhui) erreurs.le = "La date d'effet ne peut pas être postérieure à aujourd'hui.";
  if (effet === "autorisation_importation") {
    const connues = new Set(lignes);
    const retenues = d.retenues ?? [];
    if (retenues.some((x) => !connues.has(x))) erreurs.retenues = "Un produit coché n'appartient pas à la démarche : rechargez la page.";
    else if (!retenues.length) erreurs.retenues = "Retenir au moins un produit : sinon, refuser la demande.";
    else if (retenues.length < connues.size && !d.motif_ecart) erreurs.motif_ecart = "Indiquer pourquoi des produits sont écartés.";
    else if (retenues.length === connues.size && d.motif_ecart) erreurs.motif_ecart = "Aucun produit n'est écarté : laisser le motif vide.";
  }
  return Object.keys(erreurs).length ? { ok: false, erreurs } : { ok: true, decision: d };
}

const chaine = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/**
 * Valeurs proposées à l'agent : celles du formulaire du demandeur, sous les
 * codes usuels des champs (nom, categorie, adresse, commune, departement,
 * responsable ou pharmacien, inscription), à corriger au besoin.
 */
export function valeursProposees(
  effet: EffetApplique,
  formulaire: Record<string, unknown>,
  aujourdhui: string,
  lignes: readonly { id: string; conforme: boolean }[] = [],
): ValeursDecision {
  const f = (c: string) => chaine(formulaire[c]);
  switch (effet) {
    case "ouverture_etablissement":
      return { le: aujourdhui, nom: f("nom"), categorie: f("categorie"), adresse: f("adresse"), commune: f("commune"), departement: f("departement"), responsable: f("responsable") || f("pharmacien") };
    case "transfert_etablissement":
      return { le: aujourdhui, adresse: f("adresse"), commune: f("commune"), departement: f("departement") };
    case "fermeture_etablissement":
      return { le: f("date") && f("date") <= aujourdhui ? f("date") : aujourdhui, motif: f("motif") };
    case "licence_responsable": {
      const n = f("inscription");
      return { le: aujourdhui, responsable: f("pharmacien") || f("responsable"), qualite: n ? `Pharmacien, inscrit à l'Ordre sous le n° ${n}` : "" };
    }
    case "autorisation_importation":
      return { le: aujourdhui, retenues: lignes.filter((l) => l.conforme).map((l) => l.id) };
  }
}

/** Terme d'une autorisation délivrée le `le` pour `mois` mois (veille de la date anniversaire), ou null sans terme. */
export function terme(le: string, mois: number | null): string | null {
  return mois === null ? null : periodeDelivrance(le, mois).au;
}

// ── Produits à importer ─────────────────────────────────────────────────

export const schemaLigne = z.object({
  designation: texte(2, 300, "Produit"),
  amm: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), texte(2, 60, "Numéro d'AMM").nullable().default(null)),
  quantite: texte(1, 120, "Quantité"),
});
export type LigneDeclaree = z.infer<typeof schemaLigne>;

export type EtatAmm = "valide" | "suspendue" | "retiree" | "expiree" | "refusee" | "inconnue" | "sans_amm";
export const LIBELLES_AMM: Record<EtatAmm, string> = {
  valide: "AMM en vigueur",
  suspendue: "AMM suspendue",
  retiree: "AMM retirée",
  expiree: "AMM expirée",
  refusee: "AMM refusée",
  inconnue: "AMM inconnue du référentiel",
  sans_amm: "Sans AMM : produit à homologuer, ou dérogation à motiver",
};

/** Rapprochement d'une ligne avec l'AMM qu'elle déclare, au jour dit. Seule une AMM en vigueur est conforme. */
export function etatLigne(
  l: { amm_numero: string | null },
  amm: { statut: string; expire_le: string | null } | null,
  aujourdhui: string,
): { etat: EtatAmm; libelle: string; conforme: boolean } {
  let etat: EtatAmm;
  if (!l.amm_numero) etat = "sans_amm";
  else if (!amm) etat = "inconnue";
  else if (amm.statut === "valide" && amm.expire_le !== null && amm.expire_le < aujourdhui) etat = "expiree";
  else etat = (["valide", "suspendue", "retiree", "expiree", "refusee"].includes(amm.statut) ? amm.statut : "inconnue") as EtatAmm;
  return { etat, libelle: LIBELLES_AMM[etat], conforme: etat === "valide" };
}
