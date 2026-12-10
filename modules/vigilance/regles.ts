import { z } from "zod";

// Réglages de la vigilance (migration 0030), versionnés comme ceux de
// l'inspection et de l'homologation. Les règles que les procédures de l'ABMed
// fixeront (VIG-10 : vigilance à cartographier au sprint 0) se règlent ici,
// sans code : délais, recherche des doublons, méthode d'imputabilité,
// classification des MAPI, instances saisies pour avis (0031).
// L'exemple suit les usages internationaux (ICH E2D, OMS-UMC) : hypothèses
// de travail, à relire avec l'agence.

const code = z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, "Code : lettres minuscules, chiffres et « _ », 40 au plus.");
const libelle = z.string().trim().min(2, "Libellé : 2 caractères au moins.").max(120, "Libellé : 120 caractères au plus.");
const jours = (min: number, max: number) => z.number().int("Nombre de jours entier.").min(min, `${min} jour(s) au moins.`).max(max, `${max} jours au plus.`);

export const schemaParametre = z.object({
  delais: z.object({
    /** Tri d'une déclaration reçue (validité, doublons), en jours calendaires. */
    tri_jours: jours(1, 30),
    /** Évaluation d'un cas valide, à compter du tri : cas grave, cas non grave. */
    evaluation_grave_jours: jours(1, 90),
    evaluation_non_grave_jours: jours(1, 365),
    /** Réponse attendue à une demande d'information. */
    complement_jours: jours(1, 180),
    /** Rapport d'une investigation de MAPI, à compter de son ouverture. */
    investigation_jours: jours(1, 90).default(7),
  }),
  doublons: z.object({
    /** Deux déclarations du même produit suspect dont les effets débutent à moins de N jours d'écart sont rapprochées. */
    fenetre_jours: jours(0, 365),
  }),
  imputabilite: z.object({
    methode: z.string().trim().min(2).max(80),
    categories: z.array(z.object({ code, libelle })).min(2, "Deux catégories d'imputabilité au moins.").max(12),
  }),
  /** Classification de la causalité d'une MAPI, arrêtée par l'instance saisie. */
  mapi: z
    .object({
      methode: z.string().trim().min(2).max(80),
      categories: z.array(z.object({ code, libelle })).min(2, "Deux catégories de classification des MAPI au moins.").max(16),
    })
    .default(() => structuredClone(MAPI_EXEMPLE)),
  /** Instances que l'agence saisit pour avis sur un cas (codes des instances, Administration → Instances). */
  comites: z.array(code).max(10, "Dix instances au plus.").default([]),
});
export type Parametre = z.infer<typeof schemaParametre>;

/** Classification de la causalité des MAPI de l'OMS (manuel révisé, 2018) : hypothèse de travail. */
export const MAPI_EXEMPLE = {
  methode: "OMS 2018 (MAPI)",
  categories: [
    { code: "a1", libelle: "A1 · Réaction liée au produit vaccinal" },
    { code: "a2", libelle: "A2 · Réaction liée à un défaut de qualité du vaccin" },
    { code: "a3", libelle: "A3 · Réaction liée à une erreur de vaccination" },
    { code: "a4", libelle: "A4 · Réaction liée au stress de la vaccination" },
    { code: "b1", libelle: "B1 · Indéterminée : lien temporel compatible, preuves insuffisantes" },
    { code: "b2", libelle: "B2 · Indéterminée : éléments contradictoires" },
    { code: "c", libelle: "C · Coïncidence : sans lien avec la vaccination" },
    { code: "d", libelle: "D · Non classable : informations insuffisantes" },
  ],
};

/** Délais usuels et catégories de causalité de l'OMS-UMC (hypothèses de travail). */
export const PARAMETRE_EXEMPLE: Parametre = {
  delais: { tri_jours: 2, evaluation_grave_jours: 7, evaluation_non_grave_jours: 30, complement_jours: 15, investigation_jours: 7 },
  doublons: { fenetre_jours: 30 },
  imputabilite: {
    methode: "OMS-UMC",
    categories: [
      { code: "certaine", libelle: "Certaine" },
      { code: "probable", libelle: "Probable" },
      { code: "possible", libelle: "Possible" },
      { code: "improbable", libelle: "Improbable" },
      { code: "conditionnelle", libelle: "Conditionnelle / non classée" },
      { code: "inclassable", libelle: "Inclassable" },
    ],
  },
  mapi: structuredClone(MAPI_EXEMPLE),
  comites: [],
};

export function controlerParametre(brut: unknown): { ok: true; parametre: Parametre } | { ok: false; erreurs: string[] } {
  const r = schemaParametre.safeParse(brut);
  if (!r.success) return { ok: false, erreurs: r.error.issues.map((i) => `${i.path.join(".") || "réglages"} : ${i.message}`) };
  const p = r.data;
  const erreurs: string[] = [];
  const doublons = (l: string[]) => [...new Set(l.filter((x, i) => l.indexOf(x) !== i))];
  for (const c of doublons(p.imputabilite.categories.map((x) => x.code))) erreurs.push(`Imputabilité : catégorie « ${c} » en double.`);
  for (const c of doublons(p.imputabilite.categories.map((x) => x.libelle.toLowerCase()))) erreurs.push(`Imputabilité : deux catégories s'appellent « ${c} ».`);
  for (const c of doublons(p.mapi.categories.map((x) => x.code))) erreurs.push(`MAPI : catégorie « ${c} » en double.`);
  for (const c of doublons(p.mapi.categories.map((x) => x.libelle.toLowerCase()))) erreurs.push(`MAPI : deux catégories s'appellent « ${c} ».`);
  for (const c of doublons(p.comites)) erreurs.push(`Instances : « ${c} » en double.`);
  if (p.delais.evaluation_grave_jours > p.delais.evaluation_non_grave_jours) {
    erreurs.push("Délais : un cas grave ne peut pas attendre son évaluation plus longtemps qu'un cas non grave.");
  }
  return erreurs.length ? { ok: false, erreurs } : { ok: true, parametre: p };
}

/** Ce qui change entre deux versions (journal, écran de publication). */
export function rubriquesModifiees(avant: Parametre | null, apres: Parametre): string[] {
  if (!avant) return ["Première version"];
  const j = (x: unknown) => JSON.stringify(x);
  const rubriques: [keyof Parametre, string][] = [
    ["delais", "Délais"],
    ["doublons", "Doublons"],
    ["imputabilite", "Imputabilité"],
    ["mapi", "Classification des MAPI"],
    ["comites", "Instances saisies"],
  ];
  return rubriques.filter(([k]) => j(avant[k]) !== j(apres[k])).map(([, l]) => l);
}
