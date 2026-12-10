import { z } from "zod";

// Réglages de la vigilance (migration 0030), versionnés comme ceux de
// l'inspection et de l'homologation. Les règles que les procédures de l'ABMed
// fixeront (VIG-10 : vigilance à cartographier au sprint 0) se règlent ici,
// sans code : délais, recherche des doublons, méthode d'imputabilité,
// classification des MAPI, instances saisies pour avis (0031), avis et
// mesures sur les signaux (0032), délais des rapports périodiques (0033),
// mesures, destinataires et délai d'accusé des alertes qualité (0034),
// identifiants des échanges E2B(R3) et version de MedDRA (0035).
// L'exemple suit les usages internationaux (ICH E2D, OMS-UMC) : hypothèses
// de travail, à relire avec l'agence.

const code = z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, "Code : lettres minuscules, chiffres et « _ », 40 au plus.");
const libelle = z.string().trim().min(2, "Libellé : 2 caractères au moins.").max(120, "Libellé : 120 caractères au plus.");
const jours = (min: number, max: number) => z.number().int("Nombre de jours entier.").min(min, `${min} jour(s) au moins.`).max(max, `${max} jours au plus.`);

const identifiantE2B = z.string().trim().regex(/^[A-Za-z0-9._-]{2,40}$/, "Identifiant E2B : lettres, chiffres, « . », « _ » ou « - », 40 au plus.");

/** Ce qu'emporte une mesure sur un signal : un suivi par l'agence, ou un dossier de l'homologation sur l'AMM. */
export const EFFETS_MESURE_SIGNAL = ["suivi", "suspension", "retrait"] as const;
export type EffetMesureSignal = (typeof EFFETS_MESURE_SIGNAL)[number];
export const LIBELLES_EFFET_MESURE: Record<EffetMesureSignal, string> = {
  suivi: "Mise en œuvre constatée par la vigilance",
  suspension: "Suspension de l'AMM (dossier de l'homologation)",
  retrait: "Retrait de l'AMM (dossier de l'homologation)",
};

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
  /** Instances que l'agence saisit pour avis sur un cas ou un signal (codes des instances, Administration → Instances). */
  comites: z.array(code).max(10, "Dix instances au plus.").default([]),
  /** Signaux et mesures (0032). */
  signaux: z
    .object({
      /** Instance dont l'avis précède toute mesure (une des instances saisies), ou aucune : l'agence décide seule. */
      avis_prealable: code.nullable(),
      /** Avis possibles d'une instance sur un signal. */
      avis: z.array(z.object({ code, libelle })).min(2, "Deux avis possibles sur un signal au moins.").max(8),
      /** Surveillance prolongée : prochain point proposé, en mois. */
      surveillance_mois: z.number().int("Nombre de mois entier.").min(1, "Un mois au moins.").max(24, "24 mois au plus."),
      /** Mesures que l'agence peut décider sur un signal ; suspension et retrait passent par l'homologation. */
      mesures: z
        .array(z.object({ code, libelle, effet: z.enum(EFFETS_MESURE_SIGNAL) }))
        .min(1, "Une mesure possible au moins.")
        .max(12, "Douze mesures au plus."),
    })
    .default(() => structuredClone(SIGNAUX_EXEMPLE)),
  /** Rapports périodiques de sécurité des titulaires (0033). */
  psur: z
    .object({
      /** Évaluation d'un rapport, à compter de sa réception (horloge arrêtée pendant les compléments). */
      evaluation_jours: jours(1, 365),
      /** Réponse du titulaire à une demande de compléments. */
      complement_jours: jours(1, 180),
      /** Échéance proposée à l'homologation quand elle transmet le dernier PSUR d'un renouvellement. */
      reponse_jours: jours(1, 180),
    })
    .default(() => ({ ...PSUR_EXEMPLE })),
  /** Alertes sur les produits de qualité inférieure ou falsifiés (0034). */
  alertes: z
    .object({
      /** Accusés de réception attendus dans ce délai après la diffusion ; dépassé, une relance part seule, une fois. */
      accuse_jours: jours(1, 30),
      /** Mesures qu'une alerte demande aux établissements et au public. */
      mesures: z.array(z.object({ code, libelle })).min(1, "Une mesure possible au moins.").max(12, "Douze mesures au plus."),
      /** Catégories d'établissements cochées d'office à la diffusion (codes de la nomenclature des catégories). */
      categories: z
        .array(z.string().trim().regex(/^[A-Za-z0-9_.-]{1,40}$/, "Catégorie : code de la nomenclature des catégories d'établissements."))
        .max(40),
      /** Partenaires proposés à la transmission (douanes, OMS…). */
      partenaires: z.array(z.string().trim().min(2, "Partenaire : 2 caractères au moins.").max(200)).max(20, "Vingt partenaires au plus."),
    })
    .default(() => structuredClone(ALERTES_EXEMPLE)),
  /** Échanges E2B(R3) avec VigiFlow (0035). */
  e2b: z
    .object({
      /** Identifiant de l'agence comme expéditeur (N.1.3, N.2.r.2) ; préfixe de ses rapports (C.1.1). */
      expediteur: identifiantE2B,
      /** Identifiant de la base nationale VigiFlow comme destinataire (N.1.4, N.2.r.3). */
      destinataire: identifiantE2B,
      /** Version de MedDRA du codage des effets (E.i.2.1a). */
      meddra: z.string().trim().regex(/^\d{1,2}\.\d$/, "Version de MedDRA : « 29.0 » par exemple."),
    })
    .default(() => ({ ...E2B_EXEMPLE })),
});
export type Parametre = z.infer<typeof schemaParametre>;

/** Avis sur un signal et mesures usuelles (bonnes pratiques de pharmacovigilance, module IX) : hypothèses de travail. */
export const SIGNAUX_EXEMPLE = {
  avis_prealable: null as string | null,
  avis: [
    { code: "confirme", libelle: "Signal confirmé : une mesure s'impose" },
    { code: "surveillance", libelle: "Signal à surveiller" },
    { code: "non_confirme", libelle: "Signal non confirmé" },
  ],
  surveillance_mois: 6,
  mesures: [
    { code: "information", libelle: "Modification du RCP et de la notice", effet: "suivi" as EffetMesureSignal },
    { code: "lettre_professionnels", libelle: "Lettre aux professionnels de santé", effet: "suivi" as EffetMesureSignal },
    { code: "restriction", libelle: "Restriction d'utilisation", effet: "suivi" as EffetMesureSignal },
    { code: "suspension", libelle: "Suspension de l'AMM", effet: "suspension" as EffetMesureSignal },
    { code: "retrait", libelle: "Retrait de l'AMM", effet: "retrait" as EffetMesureSignal },
  ],
};

/** Alertes qualité : hypothèses de travail (accusé sous 48 heures, mesures usuelles, partenaires du dispositif mondial de l'OMS). */
export const ALERTES_EXEMPLE = {
  accuse_jours: 2,
  mesures: [
    { code: "retrait_rappel", libelle: "Retrait et rappel des lots" },
    { code: "quarantaine", libelle: "Mise en quarantaine des lots" },
    { code: "information", libelle: "Information des professionnels et du public" },
  ],
  categories: ["OFFICINE", "GROSSISTE", "DEPOT", "ETABLISSEMENT_SANTE"],
  partenaires: ["Douanes", "OMS (système mondial de surveillance, GSMS)", "Ordre des pharmaciens"],
};

/** Échanges E2B : identifiants à convenir avec l'OMS-UMC à l'ouverture de l'accès à VigiFlow (hypothèses de travail). */
export const E2B_EXEMPLE = { expediteur: "BJ-ABMED", destinataire: "VIGIFLOW-BJ", meddra: "29.0" };

/** Délais des PSUR : hypothèses de travail (aucun délai n'est fixé par les procédures reçues). */
export const PSUR_EXEMPLE = { evaluation_jours: 60, complement_jours: 30, reponse_jours: 15 };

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
  signaux: structuredClone(SIGNAUX_EXEMPLE),
  psur: { ...PSUR_EXEMPLE },
  alertes: structuredClone(ALERTES_EXEMPLE),
  e2b: { ...E2B_EXEMPLE },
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
  for (const c of doublons(p.signaux.avis.map((x) => x.code))) erreurs.push(`Signaux : avis « ${c} » en double.`);
  for (const c of doublons(p.signaux.avis.map((x) => x.libelle.toLowerCase()))) erreurs.push(`Signaux : deux avis s'appellent « ${c} ».`);
  for (const c of doublons(p.signaux.mesures.map((x) => x.code))) erreurs.push(`Signaux : mesure « ${c} » en double.`);
  for (const c of doublons(p.signaux.mesures.map((x) => x.libelle.toLowerCase()))) erreurs.push(`Signaux : deux mesures s'appellent « ${c} ».`);
  for (const c of doublons(p.alertes.mesures.map((x) => x.code))) erreurs.push(`Alertes : mesure « ${c} » en double.`);
  for (const c of doublons(p.alertes.mesures.map((x) => x.libelle.toLowerCase()))) erreurs.push(`Alertes : deux mesures s'appellent « ${c} ».`);
  for (const c of doublons(p.alertes.categories)) erreurs.push(`Alertes : catégorie « ${c} » en double.`);
  for (const c of doublons(p.alertes.partenaires.map((x) => x.toLowerCase()))) erreurs.push(`Alertes : partenaire « ${c} » en double.`);
  if (p.e2b.expediteur.toLowerCase() === p.e2b.destinataire.toLowerCase()) erreurs.push("Échanges E2B : l'expéditeur et le destinataire sont deux identifiants différents.");
  if (p.signaux.avis_prealable && !p.comites.includes(p.signaux.avis_prealable)) {
    erreurs.push(`Signaux : l'instance consultée avant toute mesure (« ${p.signaux.avis_prealable} ») doit figurer parmi les instances saisies.`);
  }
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
    ["signaux", "Signaux et mesures"],
    ["psur", "Rapports périodiques (PSUR)"],
    ["alertes", "Alertes qualité"],
    ["e2b", "Échanges E2B"],
  ];
  return rubriques.filter(([k]) => j(avant[k]) !== j(apres[k])).map(([, l]) => l);
}
