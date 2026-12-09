import { z } from "zod";

// Réglages de l'inspection (Paramétrage → Inspection) : grilles par catégorie
// d'établissement, règle de conclusion, arbre de gravité, délais des rapports,
// plan d'actions, barème du risque, préparation. Un seul document JSON,
// versionné (parametre_inspection, migration 0012) : une mission garde la
// version sous laquelle elle a été programmée.
//
// Tout ce qui reste un arbitrage ouvert avec l'agence (liste des conclusions,
// seuils, conclusion calculée ou motivée, délais selon la gravité ou le type
// d'inspection, arbre de gravité, écart non discuté) se règle ici : rien n'est
// tranché dans le code. Pur : testé seul.

export const GRAVITES = ["critique", "majeur", "mineur"] as const;
export type Gravite = (typeof GRAVITES)[number];
export const LIBELLES_GRAVITE: Record<Gravite, string> = { critique: "Critique", majeur: "Majeur", mineur: "Mineur" };
const RANG: Record<Gravite, number> = { critique: 3, majeur: 2, mineur: 1 };

export const NIVEAUX_RISQUE = ["faible", "moyen", "eleve"] as const;
export type NiveauRisque = (typeof NIVEAUX_RISQUE)[number];

export const DIFFUSIONS = ["publique", "restreinte", "non_diffusable"] as const;
export type Diffusion = (typeof DIFFUSIONS)[number];
export const LIBELLES_DIFFUSION: Record<Diffusion, string> = { publique: "Publique", restreinte: "Restreinte", non_diffusable: "Non diffusable" };

/** Ce qui suit une conclusion, une fois l'inspection close (IP-POS-0010). */
export const SUITES_CONCLUSION = ["certificat", "suivi", "decision", "aucune"] as const;
export type SuiteConclusion = (typeof SUITES_CONCLUSION)[number];
export const LIBELLES_SUITE_CONCLUSION: Record<SuiteConclusion, string> = {
  certificat: "Certificat de conformité",
  suivi: "Inspection de suivi",
  decision: "Décision du directeur général",
  aucune: "Aucune suite",
};

/** Familles des suites d'une décision : elles ne s'excluent pas entre elles, sauf incompatibilité réglée. */
export const FAMILLES_SUITE = ["administrative", "penale", "disciplinaire"] as const;
export type FamilleSuite = (typeof FAMILLES_SUITE)[number];
export const LIBELLES_FAMILLE_SUITE: Record<FamilleSuite, string> = { administrative: "Administratives", penale: "Pénales", disciplinaire: "Disciplinaires" };

export const DOCUMENTS_DELAI = ["preliminaire", "rapport", "cloture"] as const;
export type DocumentDelai = (typeof DOCUMENTS_DELAI)[number];
export const LIBELLES_DOCUMENT_DELAI: Record<DocumentDelai, string> = {
  preliminaire: "Rapport préliminaire",
  rapport: "Rapport d'inspection",
  cloture: "Clôture",
};

const code = z.string().regex(/^[a-z0-9][a-z0-9_]{0,40}$/, "Code : minuscules, chiffres et _ (41 caractères au plus).");
const texte = (min: number, max: number) => z.string().trim().min(min, `${min} caractères au moins.`).max(max, `${max} caractères au plus.`);
const entier = (min: number, max: number) => z.number().int().min(min).max(max);

const point = z.object({
  /** Identité du point d'une version à l'autre : les relevés y renvoient. */
  code,
  libelle: texte(2, 300),
  reference: z.string().trim().max(200).default(""),
  gravite: z.enum(GRAVITES),
});

const grille = z.object({
  /** Durée sur site au barème (agenda et charge des missions). */
  duree: z.object({ valeur: entier(1, 365), unite: z.enum(["heures", "jours"]) }),
  points: z.array(point).min(1, "Une grille a au moins un point de contrôle.").max(200),
  /** Documents demandés d'habitude sur site : proposés sur la tablette, qui en ajoute d'autres (EX-RI-E3.3). */
  documents: z
    .preprocess((v) => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x.trim() : x)).filter((x) => x !== "") : v), z.array(texte(2, 300)).max(40))
    .default([]),
});

const conclusion = z.object({
  code,
  libelle: texte(2, 80),
  /** Teinte de l'étiquette : favorable, avec réserve, défavorable. */
  niveau: z.enum(["fait", "warn", "crit"]),
  /** Suite de l'inspection close ; nulle : selon la teinte (favorable → certificat, avec réserve → suivi, défavorable → décision). */
  suite: z.enum(SUITES_CONCLUSION).nullable().default(null),
});

/** Un type de suite de la bibliothèque des décisions (avertissement, fermeture, transmission au procureur…). */
const typeSuite = z.object({
  code,
  libelle: texte(2, 120),
  famille: z.enum(FAMILLES_SUITE),
  /** Transmise à un acteur extérieur (procureur, ordre professionnel) ; vide : notifiée à l'établissement avec la décision. */
  destinataire: z.string().trim().max(200).default(""),
  /** La décision en fixe la durée (fermeture temporaire), en jours. */
  duree: z.boolean().default(false),
  /** La décision en fixe le montant (sanction financière), en francs CFA. */
  montant: z.boolean().default(false),
  /** Sa mise en œuvre se vérifie sur place, à l'échéance de contrôle. */
  verification: z.boolean().default(false),
  /** Échéance de contrôle de la mise en œuvre, en jours après la notification. */
  controle_jours: entier(1, 3650),
});

/** « <conclusion> dès <critiques> critique(s) ou <majeurs> majeur(s) ou <mineurs> mineur(s) ». */
const seuil = z.object({
  conclusion: code,
  critiques: entier(1, 999).nullable().default(null),
  majeurs: entier(1, 999).nullable().default(null),
  mineurs: entier(1, 999).nullable().default(null),
});

const statut = z.object({
  /** Vocabulaire de la procédure (« Niveau acceptable »…). */
  libelle: texte(2, 120),
  conclusion: code,
  suite: z.string().trim().max(200).default(""),
});

const question = z.object({ code, libelle: texte(5, 300), gravite: z.enum(GRAVITES).nullable().default(null) });

const arbre = z.object({
  /** Définition du « critique » retenue pour ce type d'inspection. */
  definition: z.string().trim().max(1000).default(""),
  etapes: z.array(z.object({ libelle: texte(2, 120), questions: z.array(question).min(1).max(10) })).min(1).max(10),
  /** Toutes ces questions à « oui » → cette gravité au moins. */
  combinaisons: z.array(z.object({ questions: z.array(code).min(2).max(10), gravite: z.enum(GRAVITES) })).max(20).default([]),
  /** Au moins n « oui » en tout → cette gravité au moins. */
  cumuls: z.array(z.object({ nombre: entier(1, 100), gravite: z.enum(GRAVITES) })).max(10).default([]),
});

const delai = z.object({ valeur: entier(1, 3650), unite: z.enum(["heures", "jours_ouvres", "jours"]) });

const regleDelai = z.object({
  document: z.enum(DOCUMENTS_DELAI),
  /** Type d'inspection (nomenclature type_inspection) ; nul : tous les autres types. */
  type: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/).nullable().default(null),
  critique: delai,
  autre: delai,
});

const etapePreparation = z.object({
  code,
  libelle: texte(2, 120),
  detail: z.string().trim().max(300).default(""),
  /** Le départ sur site est bloqué tant que ce point n'est pas fait. */
  bloquant: z.boolean().default(false),
});

const schemaSuites = z.object({ catalogue: z.array(typeSuite).max(30), incompatibles: z.array(z.tuple([code, code])).max(30).default([]) });

/** Bibliothèque de départ (IP-POS-0010) : chaque agence l'adapte dans ses réglages. */
export const SUITES_DEFAUT: { catalogue: z.input<typeof typeSuite>[]; incompatibles: [string, string][] } = {
  catalogue: [
    { code: "avertissement", libelle: "Avertissement", famille: "administrative", controle_jours: 30 },
    { code: "fermeture_temporaire", libelle: "Fermeture temporaire", famille: "administrative", duree: true, verification: true, controle_jours: 15 },
    { code: "fermeture_definitive", libelle: "Fermeture définitive", famille: "administrative", verification: true, controle_jours: 15 },
    { code: "retrait_autorisation", libelle: "Retrait de l'autorisation", famille: "administrative", verification: true, controle_jours: 15 },
    { code: "sanction_financiere", libelle: "Sanction financière", famille: "administrative", montant: true, controle_jours: 60 },
    { code: "transmission_procureur", libelle: "Transmission au procureur de la République", famille: "penale", destinataire: "Procureur de la République", controle_jours: 90 },
    { code: "saisine_ordre", libelle: "Saisine de l'Ordre des pharmaciens", famille: "disciplinaire", destinataire: "Ordre des pharmaciens", controle_jours: 90 },
  ],
  incompatibles: [["sanction_financiere", "transmission_procureur"]],
};

export const schemaParametre = z.object({
  /** Clés : codes de la nomenclature categorie_etablissement. */
  grilles: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/), grille),
  conclusions: z.array(conclusion).min(2, "Deux conclusions au moins.").max(10),
  /** Dans l'ordre : la première qui s'applique l'emporte ; sinon, la conclusion par défaut. */
  seuils: z.array(seuil).max(10),
  conclusion_defaut: code,
  /** « calculee » : la conclusion calculée est retenue, l'inspecteur la motive ; « motivee » : il la choisit, motif obligatoire si elle diffère. */
  mode: z.enum(["calculee", "motivee"]),
  statuts: z.array(statut).min(1).max(12),
  arbre,
  /** Un écart non discuté avec l'établissement : refusé dès l'inscription, ou seulement à la soumission du rapport. */
  non_discute: z.enum(["inscription", "soumission"]),
  delais: z.array(regleDelai).max(60),
  plan: z.object({
    reponse_jours: entier(1, 365),
    complement_jours: entier(1, 365),
    relance_jours: entier(1, 365),
    prolongation_max_jours: entier(0, 365),
    /** Action dont l'échéance dépasse ce nombre de mois après la visite : inspection de suivi. */
    suivi_au_dela_mois: entier(1, 60),
    /** Les écarts mineurs se corrigent sans action à proposer. */
    mineurs_sans_action: z.boolean(),
    /** Évaluation d'une réponse, en jours calendaires à compter de sa réception. */
    evaluation_jours: entier(1, 365).default(10),
    /** Délais propres à une catégorie d'établissement (bonnes pratiques de fabrication : 30 jours…). */
    categories: z
      .array(z.object({ categorie: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/), reponse_jours: entier(1, 365), complement_jours: entier(1, 365) }))
      .max(20)
      .default([]),
  }),
  risque: z.object({
    niveaux: z
      .array(z.object({ code: z.enum(NIVEAUX_RISQUE), libelle: texte(2, 40), note: z.number().min(0).max(100), periodicite_mois: entier(1, 120) }))
      .length(3),
    /** Points ajoutés à la note par écart critique, par écart majeur de la dernière inspection. */
    poids_critique: z.number().min(0).max(100),
    poids_majeur: z.number().min(0).max(100),
    /** Un établissement sans inspection depuis ce nombre de mois est proposé à la programmation. */
    sans_inspection_mois: entier(1, 120),
  }),
  preparation: z.array(etapePreparation).max(20),
  equipe: z.object({ min: entier(1, 10), max: entier(1, 20), bloquant: z.boolean() }),
  /** Types d'inspection qui partent sans validation du directeur quand le programme de l'année est signé. */
  types_sans_validation: z.array(z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/)).max(20).default(["ROUTINE"]),
  photos_max: entier(1, 50),
  alerte: z.object({ evaluation_heures: entier(1, 240), information_dg_heures: entier(1, 480) }),
  mesure_decision_jours: entier(1, 365),
  /** Signalements (IP-POS-0001) : recevabilité dite sous n heures ; résultats transmis sous n heures après la cotation. */
  signalement: z.object({ recevabilite_heures: entier(1, 240), transmission_heures: entier(1, 720) }).default({ recevabilite_heures: 24, transmission_heures: 72 }),
  /**
   * Contrôle technique à l'importation (IP-POS-0002) : préavis exigé avant l'arrivée déclarée,
   * marge de péremption (six mois ; deux tiers de la durée de vie pour un produit à homologuer),
   * nombre d'inspecteurs (un seul admis, par dérogation à l'équipe d'une mission).
   */
  importation: z
    .object({
      preavis_heures: entier(1, 720),
      marge_mois: entier(0, 60),
      fraction_numerateur: entier(1, 9),
      fraction_denominateur: entier(1, 10),
      inspecteurs_min: entier(1, 3),
      inspecteurs_max: entier(1, 3),
    })
    .refine((x) => x.fraction_numerateur <= x.fraction_denominateur, "La fraction de la durée de vie ne peut pas dépasser 1.")
    .refine((x) => x.inspecteurs_min <= x.inspecteurs_max, "Le nombre minimal d'inspecteurs dépasse le nombre maximal.")
    .default({ preavis_heures: 72, marge_mois: 6, fraction_numerateur: 2, fraction_denominateur: 3, inspecteurs_min: 1, inspecteurs_max: 3 }),
  certificat_validite_mois: entier(1, 120),
  /** Bibliothèque des suites d'une décision et suites qui ne se cumulent pas (sanction financière et poursuites pénales…). */
  suites: schemaSuites.prefault(() => structuredClone(SUITES_DEFAUT)),
  /** Circuit du rapport soumis : relecture par le chef de service (ou l'antenne) avant l'approbation du directeur de l'inspection ; diffusion proposée. */
  rapport: z.object({ relecture: z.boolean(), diffusion: z.enum(DIFFUSIONS) }).default({ relecture: true, diffusion: "restreinte" }),
  /** Circuit des missions d'inspection (fonction « ri »). */
  circuit: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,60}$/).nullable(),
});

export type Parametre = z.infer<typeof schemaParametre>;
export type TypeSuite = Parametre["suites"]["catalogue"][number];

/** La bibliothèque de départ, complète (réglages d'exemple, premier brouillon). */
export function suitesParDefaut(): Parametre["suites"] {
  return schemaSuites.parse(structuredClone(SUITES_DEFAUT));
}
export type Grille = Parametre["grilles"][string];
export type PointGrille = Grille["points"][number];
export type Conclusion = Parametre["conclusions"][number];
export type Arbre = Parametre["arbre"];
export type Delai = z.infer<typeof delai>;

/** Contrôle complet : forme, puis cohérence (codes uniques, renvois connus). Rend la liste des erreurs (vide : valide). */
export function controlerParametre(brut: unknown): { ok: true; parametre: Parametre } | { ok: false; erreurs: string[] } {
  const r = schemaParametre.safeParse(brut);
  if (!r.success) return { ok: false, erreurs: r.error.issues.map((i) => `${i.path.join(".") || "réglages"} : ${i.message}`) };
  const p = r.data;
  const erreurs: string[] = [];
  const doublons = (l: string[]) => [...new Set(l.filter((x, i) => l.indexOf(x) !== i))];

  const conclusions = new Set(p.conclusions.map((c) => c.code));
  for (const c of doublons(p.conclusions.map((c) => c.code))) erreurs.push(`Conclusion « ${c} » en double.`);
  for (const c of doublons(p.conclusions.map((c) => c.libelle.toLowerCase()))) erreurs.push(`Deux conclusions s'appellent « ${c} ».`);
  if (!conclusions.has(p.conclusion_defaut)) erreurs.push(`Conclusion par défaut « ${p.conclusion_defaut} » inconnue.`);
  p.seuils.forEach((s, i) => {
    if (!conclusions.has(s.conclusion)) erreurs.push(`Seuil ${i + 1} : conclusion « ${s.conclusion} » inconnue.`);
    if (s.critiques === null && s.majeurs === null && s.mineurs === null) erreurs.push(`Seuil ${i + 1} : indiquer au moins un nombre d'écarts.`);
  });
  p.statuts.forEach((s, i) => {
    if (!conclusions.has(s.conclusion)) erreurs.push(`Statut ${i + 1} (« ${s.libelle} ») : conclusion « ${s.conclusion} » inconnue.`);
  });

  const questions = p.arbre.etapes.flatMap((e) => e.questions.map((q) => q.code));
  for (const q of doublons(questions)) erreurs.push(`Question « ${q} » de l'arbre en double.`);
  p.arbre.combinaisons.forEach((c, i) => {
    for (const q of c.questions) if (!questions.includes(q)) erreurs.push(`Combinaison ${i + 1} : question « ${q} » inconnue.`);
  });

  for (const [categorie, g] of Object.entries(p.grilles)) {
    for (const c of doublons(g.points.map((x) => x.code))) erreurs.push(`Grille ${categorie} : point « ${c} » en double.`);
  }

  for (const d of DOCUMENTS_DELAI) {
    if (!p.delais.some((x) => x.document === d && x.type === null)) {
      erreurs.push(`Délais : indiquer le délai du « ${LIBELLES_DOCUMENT_DELAI[d]} » pour tous les types d'inspection.`);
    }
  }
  for (const c of doublons(p.delais.map((x) => `${x.document}/${x.type ?? "*"}`))) erreurs.push(`Délais : « ${c} » réglé deux fois.`);

  const types = new Set(p.suites.catalogue.map((x) => x.code));
  for (const c of doublons(p.suites.catalogue.map((x) => x.code))) erreurs.push(`Suites : « ${c} » en double.`);
  p.suites.incompatibles.forEach(([a, b], i) => {
    if (a === b) erreurs.push(`Incompatibilité ${i + 1} : choisir deux suites différentes.`);
    for (const x of [a, b]) if (!types.has(x)) erreurs.push(`Incompatibilité ${i + 1} : suite « ${x} » inconnue.`);
  });
  if (p.conclusions.some((c) => suiteDe(c) === "decision") && !p.suites.catalogue.length) {
    erreurs.push("Une conclusion appelle une décision du directeur général : la bibliothèque des suites ne peut pas être vide.");
  }

  for (const c of doublons(p.plan.categories.map((x) => x.categorie))) erreurs.push(`Plan d'actions : catégorie « ${c} » réglée deux fois.`);
  if (doublons(p.risque.niveaux.map((n) => n.code)).length) erreurs.push("Risque : chaque niveau (faible, moyen, élevé) une seule fois.");
  for (const c of doublons(p.preparation.map((x) => x.code))) erreurs.push(`Préparation : point « ${c} » en double.`);
  if (p.equipe.min > p.equipe.max) erreurs.push("Équipe : le minimum dépasse le maximum.");

  return erreurs.length ? { ok: false, erreurs } : { ok: true, parametre: p };
}

/** La suite d'une conclusion : celle des réglages, sinon d'après sa teinte. */
export function suiteDe(c: Pick<Conclusion, "niveau" | "suite">): SuiteConclusion {
  return c.suite ?? (c.niveau === "fait" ? "certificat" : c.niveau === "warn" ? "suivi" : "decision");
}

export type Comptes = { critiques: number; majeurs: number; mineurs: number };

export function compter(gravites: Iterable<Gravite>): Comptes {
  const c = { critiques: 0, majeurs: 0, mineurs: 0 };
  for (const g of gravites) {
    if (g === "critique") c.critiques++;
    else if (g === "majeur") c.majeurs++;
    else c.mineurs++;
  }
  return c;
}

/** La conclusion que donnent les écarts : premier seuil atteint, sinon la conclusion par défaut. */
export function conclusionCalculee(p: Pick<Parametre, "seuils" | "conclusion_defaut">, c: Comptes): string {
  for (const s of p.seuils) {
    if ((s.critiques !== null && c.critiques >= s.critiques) || (s.majeurs !== null && c.majeurs >= s.majeurs) || (s.mineurs !== null && c.mineurs >= s.mineurs)) {
      return s.conclusion;
    }
  }
  return p.conclusion_defaut;
}

/** « Non conforme dès 1 critique ou 6 majeurs » : la règle lue en clair. */
export function enClair(p: Pick<Parametre, "seuils" | "conclusion_defaut" | "conclusions">): string[] {
  const nom = (code: string) => p.conclusions.find((c) => c.code === code)?.libelle ?? code;
  const l = p.seuils.map((s) => {
    const parts = [
      s.critiques !== null ? `${s.critiques} critique${s.critiques > 1 ? "s" : ""}` : null,
      s.majeurs !== null ? `${s.majeurs} majeur${s.majeurs > 1 ? "s" : ""}` : null,
      s.mineurs !== null ? `${s.mineurs} mineur${s.mineurs > 1 ? "s" : ""}` : null,
    ].filter(Boolean);
    return `${nom(s.conclusion)} dès ${parts.join(" ou ")}`;
  });
  return [...l, `${nom(p.conclusion_defaut)} sinon`];
}

/** Gravité proposée par l'arbre, d'après les questions auxquelles on a répondu « oui ». */
export function graviteProposee(a: Arbre, oui: Iterable<string>): Gravite {
  const o = new Set(oui);
  let g: Gravite = "mineur";
  const monter = (x: Gravite) => {
    if (RANG[x] > RANG[g]) g = x;
  };
  for (const e of a.etapes) for (const q of e.questions) if (q.gravite && o.has(q.code)) monter(q.gravite);
  for (const c of a.combinaisons) if (c.questions.every((q) => o.has(q))) monter(c.gravite);
  const n = a.etapes.reduce((s, e) => s + e.questions.filter((q) => o.has(q.code)).length, 0);
  for (const c of a.cumuls) if (n >= c.nombre) monter(c.gravite);
  return g;
}

/** Le délai d'un document : règle du type d'inspection s'il y en a une, sinon la règle commune. */
export function delaiDe(p: Pick<Parametre, "delais">, document: DocumentDelai, type: string | null, critique: boolean): Delai | null {
  const r = p.delais.find((x) => x.document === document && x.type !== null && x.type === type) ?? p.delais.find((x) => x.document === document && x.type === null);
  return r ? (critique ? r.critique : r.autre) : null;
}

export function delaiEnClair(d: Delai): string {
  if (d.unite === "heures") return `${d.valeur} h`;
  const s = d.valeur > 1 ? "s" : "";
  return d.unite === "jours_ouvres" ? `${d.valeur} jour${s} ouvré${s}` : `${d.valeur} jour${s}`;
}

export type FacteurRisque = { libelle: string; points: number };

const arrondi = (x: number) => Math.round(x * 10) / 10;

/**
 * Note de risque relatif d'un établissement (IP-POS-0001), calculée et jamais
 * saisie : la note du niveau établi par la dernière inspection, plus les poids
 * de ses écarts critiques et majeurs. Rend aussi le détail du calcul, facteur
 * par facteur ; un poids nul dans les réglages ne donne pas de facteur.
 */
export function facteursRisque(
  p: Pick<Parametre, "risque">,
  niveau: NiveauRisque,
  dernier?: Pick<Comptes, "critiques" | "majeurs"> | null,
): { note: number; facteurs: FacteurRisque[] } {
  const n = p.risque.niveaux.find((x) => x.code === niveau)!;
  const facteurs: FacteurRisque[] = [{ libelle: `Niveau de risque ${n.libelle.toLowerCase()}`, points: n.note }];
  const ecarts = (k: number, un: string, plusieurs: string, poids: number) => {
    if (k > 0 && poids > 0) facteurs.push({ libelle: `${k} ${k > 1 ? plusieurs : un} × ${String(poids).replace(".", ",")}`, points: arrondi(k * poids) });
  };
  if (dernier) {
    ecarts(dernier.critiques, "écart critique", "écarts critiques", p.risque.poids_critique);
    ecarts(dernier.majeurs, "écart majeur", "écarts majeurs", p.risque.poids_majeur);
  }
  return { note: arrondi(facteurs.reduce((s, f) => s + f.points, 0)), facteurs };
}

/** Note de risque d'un établissement : note du niveau, plus les poids des écarts de sa dernière inspection. */
export function noteRisque(p: Pick<Parametre, "risque">, niveau: NiveauRisque, dernier?: Pick<Comptes, "critiques" | "majeurs"> | null): number {
  return facteursRisque(p, niveau, dernier).note;
}

/** Date (AAAA-MM-JJ) de la réinspection due : dernière inspection plus la périodicité du niveau. */
export function reinspectionDue(p: Pick<Parametre, "risque">, niveau: NiveauRisque, derniere: string): string {
  const mois = p.risque.niveaux.find((x) => x.code === niveau)!.periodicite_mois;
  return ajouterMois(derniere, mois);
}

export function ajouterMois(jour: string, mois: number): string {
  const [a, m, j] = jour.split("-").map(Number) as [number, number, number];
  const total = a * 12 + (m - 1) + mois;
  const an = Math.floor(total / 12);
  const mo = total % 12;
  const fin = new Date(Date.UTC(an, mo + 1, 0)).getUTCDate();
  return `${an}-${String(mo + 1).padStart(2, "0")}-${String(Math.min(j, fin)).padStart(2, "0")}`;
}

/** Code d'un nouveau point tiré de son libellé, distinct de ceux déjà pris. */
export function codeDeLibelle(libelle: string, pris: Iterable<string>): string {
  const deja = new Set(pris);
  const base =
    libelle
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32)
      .replace(/_+$/, "") || "point";
  const debut = /^[a-z0-9]/.test(base) ? base : `p_${base}`;
  if (!deja.has(debut)) return debut;
  for (let i = 2; ; i++) if (!deja.has(`${debut}_${i}`)) return `${debut}_${i}`;
}

/** Ce qui change entre deux versions, rubrique par rubrique (journal, écran de publication). */
export function rubriquesModifiees(avant: Parametre | null, apres: Parametre): string[] {
  if (!avant) return ["Première version"];
  const j = (x: unknown) => JSON.stringify(x);
  const l: string[] = [];
  const categories = new Set([...Object.keys(avant.grilles), ...Object.keys(apres.grilles)]);
  for (const c of [...categories].sort()) {
    const a = avant.grilles[c];
    const b = apres.grilles[c];
    if (!a) l.push(`Grille ${c} ajoutée`);
    else if (!b) l.push(`Grille ${c} retirée`);
    else if (j(a) !== j(b)) l.push(`Grille ${c}`);
  }
  const rubriques: [keyof Parametre, string][] = [
    ["conclusions", "Conclusions"],
    ["seuils", "Seuils"],
    ["conclusion_defaut", "Conclusion par défaut"],
    ["mode", "Mode de conclusion"],
    ["statuts", "Statuts et suites"],
    ["arbre", "Arbre de gravité"],
    ["non_discute", "Écart non discuté"],
    ["delais", "Délais des rapports"],
    ["plan", "Plan d'actions"],
    ["risque", "Risque et périodicité"],
    ["preparation", "Préparation"],
    ["equipe", "Équipe"],
    ["types_sans_validation", "Validation des missions"],
    ["photos_max", "Photos"],
    ["alerte", "Alertes"],
    ["mesure_decision_jours", "Mesures conservatoires"],
    ["signalement", "Signalements"],
    ["importation", "Contrôle à l'importation"],
    ["certificat_validite_mois", "Certificat de conformité"],
    ["suites", "Décisions et suites"],
    ["rapport", "Circuit du rapport"],
    ["circuit", "Circuit des missions"],
  ];
  for (const [k, lib] of rubriques) if (j(avant[k]) !== j(apres[k])) l.push(lib);
  return l;
}
