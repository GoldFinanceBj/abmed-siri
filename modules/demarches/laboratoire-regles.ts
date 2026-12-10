import { z } from "zod";

// Prélèvements du marché et analyses au laboratoire (lot 6, #6c ; MC, LT).
// Une campagne de prélèvement porte ses prélèvements ; chacun se confie au
// laboratoire par une demande d'analyse ouverte d'office, qui s'exécute à
// l'agence ou se confie à un laboratoire partenaire. Le résultat s'inscrit
// une fois, puis l'agent du laboratoire le valide et le rend au dossier
// d'origine. Pur : testé seul. Les gestes sont dans laboratoire.ts.

const date = (quoi: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${quoi} : date attendue (JJ/MM/AAAA).`);
const vide = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const texte = (min: number, max: number, quoi: string) =>
  z.string().trim().min(min, `${quoi} : ${min} caractères au moins.`).max(max, `${quoi} : ${max} caractères au plus.`);
const facultatif = (min: number, max: number, quoi: string) => z.preprocess(vide, texte(min, max, quoi).nullable().default(null));
const entier = (quoi: string, max: number) =>
  z.coerce.number({ message: `${quoi} : un nombre entier.` }).int(`${quoi} : un nombre entier.`).min(1, `${quoi} : au moins 1.`).max(max, `${quoi} : ${max} au plus.`);

export const schemaPrelevement = z.object({
  designation: texte(2, 300, "Produit prélevé"),
  amm_numero: facultatif(2, 60, "Numéro d'AMM"),
  lot: texte(1, 60, "Numéro de lot"),
  peremption: z.preprocess(vide, date("Péremption").nullable().default(null)),
  etablissement_id: z.preprocess(vide, z.string().uuid("Choisir l'établissement dans la liste.").nullable().default(null)),
  lieu: facultatif(2, 300, "Lieu du prélèvement"),
  departement: facultatif(2, 80, "Département"),
  quantite: entier("Unités prélevées", 1000),
  preleve_le: date("Date du prélèvement"),
  scelle: facultatif(1, 60, "Numéro de scellé"),
  observation: z.preprocess(vide, z.string().trim().max(2000, "Observation : 2 000 caractères au plus.").nullable().default(null)),
});
export type PrelevementSaisi = z.infer<typeof schemaPrelevement>;

type Controle<T> = { ok: true; valeurs: T } | { ok: false; erreur: string };
const premiere = (e: z.ZodError) => e.issues[0]?.message ?? "Formulaire incomplet.";

/** Un prélèvement : forme, lieu (établissement ou lieu décrit), dates ni futures ni incohérentes. */
export function controlerPrelevement(brut: Record<string, unknown>, jour: string): Controle<PrelevementSaisi> {
  const r = schemaPrelevement.safeParse(brut);
  if (!r.success) return { ok: false, erreur: premiere(r.error) };
  const v = r.data;
  if (!v.etablissement_id && !v.lieu) return { ok: false, erreur: "Indiquer où le prélèvement a été fait : un établissement, ou le lieu (marché, dépôt…)." };
  if (v.preleve_le > jour) return { ok: false, erreur: "La date du prélèvement ne peut pas être dans le futur." };
  if (v.peremption && v.peremption < "2000-01-01") return { ok: false, erreur: "Date de péremption invalide." };
  return { ok: true, valeurs: v };
}

/** Le code d'un prélèvement dans sa campagne : P-01, P-02… */
export function codePrelevement(rang: number): string {
  return `P-${String(rang).padStart(2, "0")}`;
}

export const ESSAIS_PAR_DEFAUT = "Identification et dosage du principe actif ; aspect et conformité de l'étiquetage.";

export const schemaEssais = z.object({ essais: texte(3, 2000, "Essais demandés") });

export const schemaConfier = z.object({
  laboratoire_id: z.string().uuid("Choisir le laboratoire partenaire."),
  reponse_attendue: date("Réponse attendue"),
});

/** Confier une analyse : la réponse s'attend au plus tôt le jour même. */
export function controlerConfier(brut: Record<string, unknown>, jour: string): Controle<z.infer<typeof schemaConfier>> {
  const r = schemaConfier.safeParse(brut);
  if (!r.success) return { ok: false, erreur: premiere(r.error) };
  if (r.data.reponse_attendue < jour) return { ok: false, erreur: "La réponse attendue ne peut pas être dans le passé." };
  return { ok: true, valeurs: r.data };
}

export const RESULTATS = ["conforme", "non_conforme", "impossible"] as const;
export type Resultat = (typeof RESULTATS)[number];
export const LIBELLES_RESULTAT: Record<Resultat, string> = {
  conforme: "Conforme",
  non_conforme: "Non conforme",
  impossible: "Analyse impossible",
};
export const TON_RESULTAT: Record<Resultat, "ok" | "crit" | "warn"> = { conforme: "ok", non_conforme: "crit", impossible: "warn" };

export const schemaResultat = z.object({
  resultat: z.enum(RESULTATS, { message: "Choisir le résultat." }),
  conclusion: texte(3, 4000, "Conclusion"),
});

/**
 * Inscrire un résultat. Un laboratoire partenaire joint son certificat
 * d'analyse avant de répondre conforme ou non conforme (pas pour une analyse
 * impossible) ; le laboratoire de l'agence produit le sien à l'étape du
 * certificat.
 */
export function controlerResultat(
  brut: Record<string, unknown>,
  o: { partenaire: boolean; certificatJoint: boolean },
): Controle<z.infer<typeof schemaResultat>> {
  const r = schemaResultat.safeParse(brut);
  if (!r.success) return { ok: false, erreur: premiere(r.error) };
  if (o.partenaire && r.data.resultat !== "impossible" && !o.certificatJoint) {
    return { ok: false, erreur: "Joindre le certificat d'analyse avant de répondre." };
  }
  return { ok: true, valeurs: r.data };
}

export const schemaEmplacement = z.object({ emplacement: texte(2, 120, "Emplacement") });

/** Où en est une analyse, pour l'écran et l'échantillothèque. */
export type EtatAnalyse = "a_faire" | "confiee" | "a_valider" | "rendue" | "impossible";
export const LIBELLES_ETAT_ANALYSE: Record<EtatAnalyse, string> = {
  a_faire: "À analyser",
  confiee: "Chez le laboratoire partenaire",
  a_valider: "Résultat à valider",
  rendue: "Résultat rendu",
  impossible: "Analyse impossible",
};

export function etatAnalyse(a: { laboratoire_id: string | null; resultat: Resultat | null; rendu_le: unknown }): EtatAnalyse {
  if (a.resultat === "impossible") return "impossible";
  if (a.rendu_le) return "rendue";
  if (a.resultat) return "a_valider";
  return a.laboratoire_id ? "confiee" : "a_faire";
}

/** La réponse d'un laboratoire partenaire est en retard (au jour du pays). */
export function reponseEnRetard(a: { reponse_attendue: string | null; resultat: Resultat | null }, jour: string): boolean {
  return !!a.reponse_attendue && !a.resultat && a.reponse_attendue < jour;
}

/**
 * Peut-on clore les prélèvements d'une campagne ? Au moins un prélèvement
 * inscrit, chacun confié au laboratoire. Renvoie la raison sinon.
 */
export function prelevementsTermines(p: readonly { retire: boolean; confie: boolean }[]): string | null {
  const actifs = p.filter((x) => !x.retire);
  if (!actifs.length) return "Inscrire au moins un prélèvement.";
  const reste = actifs.filter((x) => !x.confie).length;
  if (reste) return reste === 1 ? "Un prélèvement n'est pas encore confié au laboratoire." : `${reste} prélèvements ne sont pas encore confiés au laboratoire.`;
  return null;
}

/** Chaque prélèvement de la campagne a son résultat rendu (ou son analyse déclarée impossible). */
export function analysesRendues(p: readonly { retire: boolean; etat: EtatAnalyse | null }[]): boolean {
  const actifs = p.filter((x) => !x.retire);
  return actifs.length > 0 && actifs.every((x) => x.etat === "rendue" || x.etat === "impossible");
}

/** La fiche d'une analyse au portail du laboratoire partenaire. */
export function lienAnalysePortail(numero: string): string {
  return `/mon-espace/analyses/${numero}`;
}
