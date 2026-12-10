import { z } from "zod";

// Réglages de l'homologation (Paramétrage → Homologation) : types de demande
// (AMM, renouvellement, variation, prix, autorisations temporaires) avec leurs
// pièces, champs, redevance, circuit, avis possibles et ce qu'ils délivrent ;
// voies d'instruction ; avis de l'instance et délais de réponse ; trois
// passages ; pénalités de renouvellement ; règle des prix ; alertes
// d'expiration ; sessions de dépôt. Un seul document JSON, versionné
// (parametre_homologation, migration 0024) : une demande garde la version sous
// laquelle elle a été déposée.
//
// Ce qui reste un arbitrage ouvert avec l'agence (avis possibles selon la
// procédure, délais d'une procédure à l'autre, voies et leurs délais,
// pénalités, critères de prix) se règle ici : rien n'est tranché dans le code.
// Pur : testé seul.

/** Ce que fait un type de demande, quel que soit son nom dans la procédure. */
export const FAMILLES = ["initiale", "renouvellement", "variation", "prix", "temporaire", "mesure"] as const;
export type Famille = (typeof FAMILLES)[number];
export const LIBELLES_FAMILLE: Record<Famille, string> = {
  initiale: "Première autorisation",
  renouvellement: "Renouvellement",
  variation: "Variation",
  prix: "Prix grossiste hors taxe",
  temporaire: "Autorisation temporaire",
  mesure: "Mesure sur une autorisation",
};
/** Familles qui partent d'une autorisation en vigueur (le dossier est prérempli depuis elle). */
export const FAMILLES_SUR_AUTORISATION: readonly Famille[] = ["renouvellement", "variation", "prix", "mesure"];

/**
 * Ce que décide un type de la famille « mesure » (HO-PC-0011, EX-RS-P11.2) :
 * suspendre (réversible : durée, levée), retirer, lever une suspension. Son
 * circuit dit s'il y a instruction, phase contradictoire ou avis (ARB-RS-05).
 */
export const NATURES_MESURE = ["suspension", "retrait", "levee"] as const;
export type NatureMesure = (typeof NATURES_MESURE)[number];
export const LIBELLES_MESURE: Record<NatureMesure, string> = {
  suspension: "Suspension",
  retrait: "Retrait",
  levee: "Levée de la suspension",
};
/** Statuts de l'autorisation auxquels chaque mesure s'applique. */
export const STATUTS_DE_LA_MESURE: Record<NatureMesure, readonly string[]> = {
  suspension: ["valide"],
  retrait: ["valide", "suspendue", "expiree"],
  levee: ["suspendue"],
};
/** Familles qui délivrent (ou renouvellent) une autorisation. */
export const FAMILLES_DELIVRANT: readonly Famille[] = ["initiale", "renouvellement", "temporaire"];

/** Sens d'un avis de l'instance pour la suite du dossier. */
export const ISSUES_AVIS = ["favorable", "reserve", "ajourne", "defavorable"] as const;
export type IssueAvis = (typeof ISSUES_AVIS)[number];
export const LIBELLES_ISSUE: Record<IssueAvis, string> = {
  favorable: "Favorable : l'autorisation est délivrée",
  reserve: "Avec réserve : le demandeur répond, puis décision",
  ajourne: "Ajourné : le demandeur complète, puis nouvel avis",
  defavorable: "Défavorable : la demande est rejetée",
};

export const UNITES_DUREE = ["heures", "jours_ouvres", "jours", "mois"] as const;
export type UniteDuree = (typeof UNITES_DUREE)[number];
export const LIBELLES_UNITE: Record<UniteDuree, string> = { heures: "heures", jours_ouvres: "jours ouvrés", jours: "jours", mois: "mois" };

export const NATURES_CHAMP = ["texte", "texte_long", "nombre", "date", "oui_non", "liste"] as const;
export type NatureChamp = (typeof NATURES_CHAMP)[number];
export const LIBELLES_NATURE: Record<NatureChamp, string> = {
  texte: "Texte court",
  texte_long: "Texte long",
  nombre: "Nombre",
  date: "Date",
  oui_non: "Oui ou non",
  liste: "Choix dans une liste",
};

const code = z.string().regex(/^[a-z0-9][a-z0-9_]{0,40}$/, "Code : minuscules, chiffres et _ (41 caractères au plus).");
const codeCircuit = z.string().regex(/^[a-z0-9][a-z0-9_-]{1,60}$/, "Code de circuit invalide.");
const texte = (min: number, max: number) => z.string().trim().min(min, `${min} caractères au moins.`).max(max, `${max} caractères au plus.`);
const entier = (min: number, max: number) => z.number().int().min(min).max(max);
const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date attendue (AAAA-MM-JJ).");

const duree = z.object({ valeur: entier(1, 3650), unite: z.enum(UNITES_DUREE) });

const piece = z.object({
  /** Identité de la pièce d'une version à l'autre : l'examen de complétude y renvoie. */
  code,
  libelle: texte(2, 200),
  obligatoire: z.boolean().default(true),
  aide: z.string().trim().max(300).default(""),
});

/** Champ propre au type de demande, en plus de l'identification du produit (formulaire de dépôt, HOM-01). */
const champ = z.object({
  code,
  libelle: texte(2, 120),
  nature: z.enum(NATURES_CHAMP),
  /** Pour un choix : la liste des nomenclatures (Paramétrage → Nomenclatures). */
  liste: z.string().regex(/^[a-z_]{2,40}$/).nullable().default(null),
  obligatoire: z.boolean().default(false),
  aide: z.string().trim().max(300).default(""),
});

/** Pièce attendue et champ de formulaire : repris par les démarches des autres fonctions (modules/demarches/regles.ts). */
export const schemaPieceAttendue = piece;
export const schemaChamp = champ;

/** Ce que délivre une décision favorable (AMM, AC, EUA, ATU, RTU) et pour combien de temps (EX-RS-R08). */
const delivre = z.object({
  libelle: texte(2, 120),
  /** Sigle repris dans le numéro et le répertoire public (« AMM »). */
  sigle: z.string().trim().regex(/^[A-Z][A-Z0-9-]{1,11}$/, "Sigle : majuscules, chiffres et tiret (12 caractères au plus)."),
  validite_mois: entier(1, 240),
  renouvelable: z.boolean().default(true),
});

const typeDemande = z.object({
  code,
  libelle: texte(2, 120),
  famille: z.enum(FAMILLES),
  /** Circuit suivi par la demande (fonction homologation) ; nul : pas encore réglé, la demande ne peut être déposée. */
  circuit: codeCircuit.nullable().default(null),
  /** Déposable par le demandeur depuis son espace ; sinon, saisie par un agent (demande reçue hors plateforme). */
  en_ligne: z.boolean().default(true),
  /** Redevance, en francs CFA (0 : aucune). */
  redevance: entier(0, 1_000_000_000),
  pieces: z.array(piece).max(60).default([]),
  champs: z.array(champ).max(60).default([]),
  /** Des échantillons sont déposés sur rendez-vous, puis réceptionnés (EX-RS-E1.4). */
  echantillons: z.boolean().default(false),
  /** Dépôt possible seulement pendant une session de dépôt (HOM-02). */
  sessions: z.boolean().default(false),
  /** Avis que l'instance peut rendre sur ce type (ARB-RS-03 : deux, trois ou quatre selon la procédure). */
  avis: z.array(code).min(1, "Au moins un avis possible.").max(10),
  /** Délai laissé au demandeur pour compléter après l'examen de complétude (EX-RS-R01), horloge arrêtée. */
  regularisation: duree,
  delivre: delivre.nullable().default(null),
  /** Famille « mesure » : la mesure que décide ce type (suspension, retrait, levée). */
  mesure: z.enum(NATURES_MESURE).nullable().default(null),
});

const voie = z.object({
  code,
  libelle: texte(2, 80),
  /** Exige une décision de référence (autorité de la liste de reconnaissance, OF-07, EX-RS-E8.3). */
  reference: z.boolean().default(false),
  /** Rang de priorité à l'affectation (1 : la plus prioritaire). */
  priorite: entier(1, 9),
  /** Délai de l'évaluation technique sur cette voie (EX-RS-R03). */
  evaluation: duree,
  aide: z.string().trim().max(300).default(""),
});

const avis = z.object({
  code,
  libelle: texte(2, 80),
  /** Teinte de l'étiquette. */
  niveau: z.enum(["fait", "warn", "crit"]),
  issue: z.enum(ISSUES_AVIS),
  /** Motif exigé, repris au procès-verbal et dans la notification (EX-RS-E2.9). */
  motif: z.boolean().default(true),
  /** Délai de réponse du demandeur, horloge arrêtée (réserve 3 mois, ajourné 6 mois) ; nul : pas de réponse attendue. */
  reponse: duree.nullable().default(null),
});

const natureVariation = z.object({
  code: z.string().regex(/^[A-Za-z0-9_.-]{1,20}$/, "Code : lettres, chiffres, point, tiret (20 caractères au plus)."),
  libelle: texte(2, 120),
  /** Majeure : évaluée et soumise à l'instance ; mineure : approuvée par le service, rapportée à la session suivante (EX-RS-P4.3). */
  majeure: z.boolean(),
});

const session = z.object({ libelle: texte(2, 80), du: jour, au: jour });

/** Point d'une liste de l'instruction : critère, contrôle, section du rapport. */
const point = z.object({ code, libelle: texte(2, 200), aide: z.string().trim().max(300).default("") });

const instruction = z.object({
  /** Critères de l'évaluation administrative, chacun conforme ou non (EX-RS-E1.5). */
  criteres: z.array(point).min(1, "Au moins un critère de l'évaluation administrative.").max(30),
  /** Contrôles des échantillons à leur réception (EX-RS-E1.4). */
  controles_echantillons: z.array(point).min(1, "Au moins un contrôle des échantillons.").max(20),
  /** Sections du rapport d'un expert, chacune appréciée (EX-RS-E1.11). */
  sections_rapport: z.array(point).min(1, "Au moins une section du rapport d'expert.").max(12),
  /** Délai de réponse aux questions de l'évaluation administrative, horloge arrêtée. */
  reponse_administrative: duree,
  /** Experts désignés au plus sur un dossier. */
  experts_max: entier(1, 5),
});

const pt = (code: string, libelle: string, aide = "") => ({ code, libelle, aide });

/** Points de l'instruction repris de la maquette validée ; à relire avec l'agence. */
export const INSTRUCTION_PAR_DEFAUT: z.infer<typeof instruction> = {
  criteres: [
    pt("qualite_demandeur", "Qualité du demandeur et du titulaire"),
    pt("bpf", "Certificat BPF du site"),
    pt("rcp_notice", "RCP et notice au format national"),
    pt("etiquetage", "Conditionnement et étiquetage"),
  ],
  controles_echantillons: [
    pt("trois_lots", "Trois lots distincts"),
    pt("unites", "Vingt unités par lot"),
    pt("peremption", "Péremption à plus de 12 mois"),
    pt("etiquetage", "Étiquetage conforme au dossier"),
  ],
  sections_rapport: [
    pt("qualite", "Qualité (module 3)"),
    pt("non_clinique", "Sécurité non clinique"),
    pt("clinique", "Efficacité clinique ou bioéquivalence"),
    pt("information", "Information produit (RCP, notice)"),
  ],
  reponse_administrative: { valeur: 90, unite: "jours" },
  experts_max: 3,
};

export const schemaParametre = z.object({
  types: z.array(typeDemande).min(1, "Au moins un type de demande.").max(30),
  voies: z.array(voie).min(1, "Au moins une voie d'instruction.").max(10),
  avis: z.array(avis).min(1, "Au moins un avis.").max(10),
  natures_variation: z.array(natureVariation).max(20).default([]),
  /** Rejet définitif au n-ième passage avec des insuffisances persistantes (EX-RS-R02). */
  passages_max: entier(1, 9).default(3),
  /** Silence de l'agence au-delà duquel le demandeur peut exercer un recours (EX-RS-R09) ; nul : pas de recours suivi. */
  recours: duree.nullable().default(null),
  /** Pénalités de retard de renouvellement, calculées depuis l'expiration (EX-RS-E3.3). */
  penalites: z.object({
    par_mois: entier(0, 100_000_000),
    plafond: entier(0, 1_000_000_000).nullable().default(null),
    paiement: duree,
  }),
  /** Règle des prix (EX-RS-R07, E7.8) : critères pré-calculés pour la commission tarifaire. */
  prix: z.object({
    hausse_max_pct: z.number().min(0).max(1000),
    anciennete_min_ans: entier(0, 50),
  }),
  /** Alertes d'expiration des autorisations, en jours avant l'échéance (TRA-04, HOM-08). */
  alertes_expiration: z.array(entier(1, 730)).max(6).default([]),
  sessions_depot: z.array(session).max(24).default([]),
  /** Instruction : critères, contrôles des échantillons, rapport d'expert (lot 3, #53c). */
  instruction: instruction.default(INSTRUCTION_PAR_DEFAUT),
});

export type Parametre = z.infer<typeof schemaParametre>;
export type TypeDemande = Parametre["types"][number];
export type Voie = Parametre["voies"][number];
export type Avis = Parametre["avis"][number];
export type Duree = z.infer<typeof duree>;

/** Contrôle complet : forme, puis cohérence (codes uniques, renvois connus). Rend la liste des erreurs (vide : valide). */
export function controlerParametre(brut: unknown): { ok: true; parametre: Parametre } | { ok: false; erreurs: string[] } {
  const r = schemaParametre.safeParse(brut);
  if (!r.success) return { ok: false, erreurs: r.error.issues.map((i) => `${i.path.join(".") || "réglages"} : ${i.message}`) };
  const p = r.data;
  const erreurs: string[] = [];
  const doublons = (l: string[]) => [...new Set(l.filter((x, i) => l.indexOf(x) !== i))];

  for (const c of doublons(p.types.map((t) => t.code))) erreurs.push(`Type de demande « ${c} » en double.`);
  for (const c of doublons(p.types.map((t) => t.libelle.toLowerCase()))) erreurs.push(`Deux types de demande s'appellent « ${c} ».`);
  for (const c of doublons(p.voies.map((v) => v.code))) erreurs.push(`Voie « ${c} » en double.`);
  for (const c of doublons(p.avis.map((a) => a.code))) erreurs.push(`Avis « ${c} » en double.`);
  for (const c of doublons(p.natures_variation.map((n) => n.code))) erreurs.push(`Nature de variation « ${c} » en double.`);

  const avisConnus = new Set(p.avis.map((a) => a.code));
  for (const a of p.avis) {
    if (a.issue === "favorable" && a.reponse) erreurs.push(`Avis « ${a.libelle} » : un avis favorable n'attend pas de réponse du demandeur.`);
    if ((a.issue === "reserve" || a.issue === "ajourne") && !a.reponse) {
      erreurs.push(`Avis « ${a.libelle} » : indiquer le délai de réponse du demandeur.`);
    }
    if (a.issue !== "favorable" && !a.motif) erreurs.push(`Avis « ${a.libelle} » : seul un avis favorable peut se passer de motif.`);
  }
  for (const t of p.types) {
    const quoi = `Type « ${t.libelle} »`;
    for (const c of doublons(t.pieces.map((x) => x.code))) erreurs.push(`${quoi} : pièce « ${c} » en double.`);
    for (const c of doublons(t.champs.map((x) => x.code))) erreurs.push(`${quoi} : champ « ${c} » en double.`);
    for (const c of doublons(t.avis)) erreurs.push(`${quoi} : avis « ${c} » cité deux fois.`);
    for (const a of t.avis) if (!avisConnus.has(a)) erreurs.push(`${quoi} : avis « ${a} » inconnu.`);
    if (!t.avis.some((a) => p.avis.find((x) => x.code === a)?.issue === "favorable")) {
      erreurs.push(`${quoi} : au moins un avis favorable possible.`);
    }
    for (const c of t.champs) {
      if ((c.nature === "liste") !== (c.liste !== null)) erreurs.push(`${quoi}, champ « ${c.libelle} » : une liste se choisit pour un choix, et pour lui seul.`);
    }
    const delivrant = FAMILLES_DELIVRANT.includes(t.famille);
    if (delivrant && !t.delivre) erreurs.push(`${quoi} : indiquer l'autorisation délivrée et sa validité.`);
    if (!delivrant && t.delivre) erreurs.push(`${quoi} : une ${LIBELLES_FAMILLE[t.famille].toLowerCase()} ne délivre pas d'autorisation.`);
    if (t.famille === "variation" && !p.natures_variation.length) erreurs.push(`${quoi} : indiquer les natures de variation (mineure, majeure).`);
    if (t.famille === "mesure" && !t.mesure) erreurs.push(`${quoi} : indiquer la mesure décidée (suspension, retrait, levée).`);
    if (t.famille !== "mesure" && t.mesure) erreurs.push(`${quoi} : seule une mesure sur une autorisation suspend, retire ou lève.`);
  }
  if (p.penalites.plafond !== null && p.penalites.plafond < p.penalites.par_mois) {
    erreurs.push("Pénalités : le plafond est inférieur à la pénalité d'un mois.");
  }
  for (const c of doublons(p.alertes_expiration.map(String))) erreurs.push(`Alertes d'expiration : ${c} jours cité deux fois.`);
  for (const c of doublons(p.instruction.criteres.map((x) => x.code))) erreurs.push(`Critère administratif « ${c} » en double.`);
  for (const c of doublons(p.instruction.controles_echantillons.map((x) => x.code))) erreurs.push(`Contrôle des échantillons « ${c} » en double.`);
  for (const c of doublons(p.instruction.sections_rapport.map((x) => x.code))) erreurs.push(`Section du rapport « ${c} » en double.`);
  const sessions = [...p.sessions_depot].sort((a, b) => a.du.localeCompare(b.du));
  sessions.forEach((s, i) => {
    if (s.au < s.du) erreurs.push(`Session « ${s.libelle} » : elle finit avant de commencer.`);
    const suivante = sessions[i + 1];
    if (suivante && suivante.du <= s.au) erreurs.push(`Sessions « ${s.libelle} » et « ${suivante.libelle} » : elles se chevauchent.`);
  });

  return erreurs.length ? { ok: false, erreurs } : { ok: true, parametre: { ...p, alertes_expiration: [...p.alertes_expiration].sort((a, b) => b - a) } };
}

/** « 10 jours ouvrés », « 3 mois ». */
export function dureeEnClair(d: Duree): string {
  return `${d.valeur} ${d.valeur > 1 || d.unite === "mois" ? LIBELLES_UNITE[d.unite] : LIBELLES_UNITE[d.unite].replace(/s\b/g, "")}`;
}

/** « 1 000 000 FCFA ». */
export function montantEnClair(n: number): string {
  return `${n.toLocaleString("fr-FR").replace(/ | /g, " ")} FCFA`;
}

/** Session de dépôt ouverte ce jour (AAAA-MM-JJ), ou la prochaine. */
export function sessionDe(p: Pick<Parametre, "sessions_depot">, jourCourant: string): { ouverte: Parametre["sessions_depot"][number] | null; prochaine: Parametre["sessions_depot"][number] | null } {
  const l = [...p.sessions_depot].sort((a, b) => a.du.localeCompare(b.du));
  return {
    ouverte: l.find((s) => s.du <= jourCourant && jourCourant <= s.au) ?? null,
    prochaine: l.find((s) => s.du > jourCourant) ?? null,
  };
}

/** Pénalité de retard de renouvellement : mois commencés depuis l'expiration, au barème, plafonnée. */
export function penaliteDe(p: Pick<Parametre, "penalites">, expiration: string, depot: string): { mois: number; montant: number } {
  if (depot <= expiration) return { mois: 0, montant: 0 };
  const [a1, m1, j1] = expiration.split("-").map(Number) as [number, number, number];
  const [a2, m2, j2] = depot.split("-").map(Number) as [number, number, number];
  let mois = (a2 - a1) * 12 + (m2 - m1);
  if (j2 > j1) mois += 1;
  mois = Math.max(1, mois);
  const brut = mois * p.penalites.par_mois;
  return { mois, montant: p.penalites.plafond === null ? brut : Math.min(brut, p.penalites.plafond) };
}

/** Critères de la règle des prix (EX-RS-E7.8), pré-calculés pour la commission tarifaire. */
export function criteresPrix(
  p: Pick<Parametre, "prix">,
  c: { actuel: number; demande: number; enregistre_le: string; jour: string },
): { variation_pct: number; baisse: boolean; hausse_dans_le_plafond: boolean; anciennete_ans: number; anciennete_suffisante: boolean } {
  const variation = c.actuel > 0 ? ((c.demande - c.actuel) / c.actuel) * 100 : 0;
  const [a1, m1, j1] = c.enregistre_le.split("-").map(Number) as [number, number, number];
  const [a2, m2, j2] = c.jour.split("-").map(Number) as [number, number, number];
  let ans = a2 - a1;
  if (m2 < m1 || (m2 === m1 && j2 < j1)) ans -= 1;
  const arrondi = Math.round(variation * 10) / 10;
  return {
    variation_pct: arrondi,
    baisse: c.demande <= c.actuel,
    hausse_dans_le_plafond: c.demande <= c.actuel || variation <= p.prix.hausse_max_pct,
    anciennete_ans: Math.max(0, ans),
    anciennete_suffisante: ans >= p.prix.anciennete_min_ans,
  };
}

/** Code d'un nouvel élément tiré de son libellé, distinct de ceux déjà pris. */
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
      .replace(/_+$/, "") || "element";
  const debut = /^[a-z0-9]/.test(base) ? base : `e_${base}`;
  if (!deja.has(debut)) return debut;
  for (let i = 2; ; i++) if (!deja.has(`${debut}_${i}`)) return `${debut}_${i}`;
}

/** Ce qui change entre deux versions, rubrique par rubrique (journal, écran de publication). */
export function rubriquesModifiees(avant: Parametre | null, apres: Parametre): string[] {
  if (!avant) return ["Première version"];
  const j = (x: unknown) => JSON.stringify(x);
  const l: string[] = [];
  const codes = new Set([...avant.types.map((t) => t.code), ...apres.types.map((t) => t.code)]);
  for (const c of [...codes].sort()) {
    const a = avant.types.find((t) => t.code === c);
    const b = apres.types.find((t) => t.code === c);
    if (!a) l.push(`Type « ${b!.libelle} » ajouté`);
    else if (!b) l.push(`Type « ${a.libelle} » retiré`);
    else if (j(a) !== j(b)) l.push(`Type « ${b.libelle} »`);
  }
  if (j(avant.types.map((t) => t.code)) !== j(apres.types.map((t) => t.code)) && codes.size === avant.types.length && codes.size === apres.types.length) {
    l.push("Ordre des types");
  }
  const rubriques: [keyof Parametre, string][] = [
    ["voies", "Voies d'instruction"],
    ["avis", "Avis de l'instance"],
    ["natures_variation", "Natures de variation"],
    ["passages_max", "Passages"],
    ["recours", "Recours"],
    ["penalites", "Pénalités"],
    ["prix", "Règle des prix"],
    ["alertes_expiration", "Alertes d'expiration"],
    ["sessions_depot", "Sessions de dépôt"],
    ["instruction", "Instruction"],
  ];
  for (const [k, lib] of rubriques) if (j(avant[k]) !== j(apres[k])) l.push(lib);
  return l;
}
