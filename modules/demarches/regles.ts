import { z } from "zod";
import type { Definition } from "@/modules/circuits/definition";
import { schemaChamp, schemaPieceAttendue } from "@/modules/homologation/regles";

// Démarches des six autres fonctions GBT (lot 6 ; FON-01, PAR-09) : licences
// et autorisations (LI), surveillance du marché (MC), laboratoire (LT), essais
// cliniques (CT), libération de lots (LR), système réglementaire (NRS). Chaque
// type de démarche se règle sans code : sa fonction, son circuit, s'il se
// dépose en ligne, sur quoi il porte, son formulaire, ses pièces attendues et
// ce que produit sa décision (effet, appliqué par le module de la fonction).
// Le cœur est celui des autres fonctions : dossier, circuit, pièces,
// documents. Pur : testé seul.

export const FONCTIONS_DEMARCHES = ["li", "mc", "lt", "ct", "lr", "nrs"] as const;
export type FonctionDemarche = (typeof FONCTIONS_DEMARCHES)[number];

export function estFonctionDemarche(f: string): f is FonctionDemarche {
  return (FONCTIONS_DEMARCHES as readonly string[]).includes(f);
}

/** L'écran de chaque fonction (menu « Autres fonctions », /fonctions/<slug>) et le préfixe de ses droits. */
type IconeFonction = "etab" | "cible" | "echantillons" | "essai" | "boite" | "instance";

export const ECRANS: Record<
  FonctionDemarche,
  { slug: string; titre: string; court: string; icone: IconeFonction; droits: string; intro: string }
> = {
  li: {
    slug: "licences",
    titre: "Licences et autorisations",
    court: "Licences",
    icone: "etab",
    droits: "licences",
    intro: "Ouverture, transfert et fermeture d'établissements ; licences des pharmaciens responsables ; autorisations d'importation et visas.",
  },
  mc: {
    slug: "marche",
    titre: "Surveillance du marché",
    court: "Marché",
    icone: "cible",
    droits: "marche",
    intro: "Campagnes de prélèvement, analyses, plaintes qualité, retraits et rappels de lots.",
  },
  lt: {
    slug: "laboratoire",
    titre: "Laboratoire",
    court: "Laboratoire",
    icone: "echantillons",
    droits: "laboratoire",
    intro: "Échantillons reçus des autres fonctions, plan d'analyse, résultats et certificats, rattachés au dossier d'origine.",
  },
  ct: {
    slug: "essais",
    titre: "Essais cliniques",
    court: "Essais",
    icone: "essai",
    droits: "essais",
    intro: "Autorisations, modifications substantielles, autorisation en urgence, registre des essais, rapport final.",
  },
  lr: {
    slug: "lots",
    titre: "Libération de lots",
    court: "Lots",
    icone: "boite",
    droits: "liberation",
    intro: "Vaccins : revue des protocoles résumés de production et de contrôle, analyse si requise, certificat de libération.",
  },
  nrs: {
    slug: "systeme",
    titre: "Système réglementaire",
    court: "Textes",
    icone: "instance",
    droits: "systeme",
    intro: "Textes réglementaires, décisions publiées, plan stratégique, documents qualité et réclamations.",
  },
};

export function fonctionDuSlug(slug: string): FonctionDemarche | null {
  return FONCTIONS_DEMARCHES.find((f) => ECRANS[f].slug === slug) ?? null;
}

/**
 * Ce que produit la décision favorable d'un type de démarche. L'effet est
 * appliqué par le module de la fonction, depuis le dossier ; nul : la
 * démarche se clôt sans rien inscrire ailleurs (avis, réponse, information).
 */
export const EFFETS = {
  ouverture_etablissement: { fonction: "li", libelle: "Ouverture d'un établissement : inscrit au référentiel, autorisation délivrée" },
  transfert_etablissement: { fonction: "li", libelle: "Transfert d'un établissement : nouvelle adresse, autorisation renouvelée" },
  fermeture_etablissement: { fonction: "li", libelle: "Fermeture d'un établissement : établissement fermé, autorisation retirée" },
  licence_responsable: { fonction: "li", libelle: "Licence du pharmacien responsable d'un établissement" },
  autorisation_importation: { fonction: "li", libelle: "Autorisation d'importation : lignes de produits contrôlées au regard des AMM" },
  campagne_prelevement: { fonction: "mc", libelle: "Campagne de prélèvement : prélèvements, analyses, conclusions" },
  plainte_qualite: { fonction: "mc", libelle: "Plainte qualité : investigation, analyse si requise, mesure" },
  analyse: { fonction: "lt", libelle: "Analyse demandée au laboratoire : résultat et certificat d'analyse" },
  autorisation_essai: { fonction: "ct", libelle: "Autorisation d'essai clinique : inscrit au registre des essais" },
  modification_essai: { fonction: "ct", libelle: "Modification substantielle d'un essai autorisé" },
  essai_urgence: { fonction: "ct", libelle: "Autorisation d'essai en urgence : inscrit au registre des essais" },
  rapport_final_essai: { fonction: "ct", libelle: "Rapport final d'un essai : essai terminé, puis archivé" },
  liberation_lot: { fonction: "lr", libelle: "Libération d'un lot : certificat de libération" },
  texte_reglementaire: { fonction: "nrs", libelle: "Texte réglementaire ou décision : publié au répertoire des textes" },
  reclamation: { fonction: "nrs", libelle: "Réclamation : instruite et close par une réponse" },
} as const satisfies Record<string, { fonction: FonctionDemarche; libelle: string }>;
export type Effet = keyof typeof EFFETS;
export const CODES_EFFETS = Object.keys(EFFETS) as [Effet, ...Effet[]];

/**
 * Effets que SIRI applique par la décision (« Délivrer »,
 * modules/demarches/decisions.ts) : référentiel des établissements et des
 * autorisations (LI), registre des essais (CT), lots libérés (LR),
 * répertoire des textes (NRS). Les autres suivent les gestes de leur
 * fonction (prélèvements, analyses) ou se closent par la réponse (motif de
 * la suite : réclamation). Le circuit d'un type qui porte l'un d'eux doit
 * avoir une suite qui suit le déclencheur « decision_accordee ».
 */
export const EFFETS_APPLIQUES = [
  "ouverture_etablissement",
  "transfert_etablissement",
  "fermeture_etablissement",
  "licence_responsable",
  "autorisation_importation",
  "autorisation_essai",
  "essai_urgence",
  "modification_essai",
  "rapport_final_essai",
  "liberation_lot",
  "texte_reglementaire",
] as const satisfies readonly Effet[];
export type EffetApplique = (typeof EFFETS_APPLIQUES)[number];
export function effetApplique(e: Effet | null): e is EffetApplique {
  return e !== null && (EFFETS_APPLIQUES as readonly string[]).includes(e);
}

/** Nature de l'autorisation qu'un effet délivre (autorisation.type), et ce qu'elle est par défaut. */
export type NatureAutorisation = "licence" | "agrement" | "autorisation_importation";
export type Acte = { libelle: string; sigle: string; validite_mois: number | null };
export const DELIVRE_PAR_EFFET: Partial<Record<Effet, { nature: NatureAutorisation } & Acte>> = {
  ouverture_etablissement: { nature: "licence", libelle: "Licence d'exploitation", sigle: "LE", validite_mois: null },
  transfert_etablissement: { nature: "licence", libelle: "Licence d'exploitation", sigle: "LE", validite_mois: null },
  licence_responsable: { nature: "agrement", libelle: "Agrément du pharmacien responsable", sigle: "AGR", validite_mois: null },
  autorisation_importation: { nature: "autorisation_importation", libelle: "Autorisation d'importation", sigle: "AI", validite_mois: 6 },
};

export function effetsDe(f: FonctionDemarche): Effet[] {
  return CODES_EFFETS.filter((e) => EFFETS[e].fonction === f);
}

/** Partie sur laquelle porte une démarche : jamais, au choix, ou toujours. */
export const PRESENCES = ["aucune", "facultative", "requise"] as const;
export type Presence = (typeof PRESENCES)[number];
export const LIBELLES_PRESENCE: Record<Presence, string> = { aucune: "Sans objet", facultative: "Facultatif", requise: "Obligatoire" };

const code = z.string().regex(/^[a-z0-9][a-z0-9_]{0,40}$/, "Code : minuscules, chiffres et _ (41 caractères au plus).");
const codeCircuit = z.string().regex(/^[a-z0-9][a-z0-9_-]{1,60}$/, "Code de circuit invalide.");
const texte = (min: number, max: number) => z.string().trim().min(min, `${min} caractères au moins.`).max(max, `${max} caractères au plus.`);

const typeDemarche = z.object({
  code,
  libelle: texte(2, 120),
  fonction: z.enum(FONCTIONS_DEMARCHES),
  /** Circuit suivi (de la même fonction) ; nul : pas encore réglé, aucune démarche ne s'ouvre. */
  circuit: codeCircuit.nullable().default(null),
  /** Déposable par l'usager depuis son espace ; sinon, ouverte à l'agence (reçue hors plateforme, ou d'office). */
  en_ligne: z.boolean().default(false),
  /** Organisation demanderesse (titulaire, importateur, promoteur, fabricant…). */
  organisation: z.enum(PRESENCES).default("requise"),
  /** Établissement visé (déjà inscrit au référentiel). */
  etablissement: z.enum(PRESENCES).default("aucune"),
  /** Produit visé (déjà inscrit au référentiel). */
  produit: z.enum(PRESENCES).default("aucune"),
  pieces: z.array(schemaPieceAttendue).max(60).default([]),
  champs: z.array(schemaChamp).max(60).default([]),
  effet: z.enum(CODES_EFFETS).nullable().default(null),
  /**
   * Ce que délivre la décision, quand l'effet délivre une autorisation
   * (licence, agrément, autorisation d'importation) : libellé, sigle repris
   * dans le numéro, validité (nulle : sans terme). Nul : la valeur par défaut de l'effet.
   */
  acte: z
    .object({
      libelle: texte(2, 120),
      sigle: z.string().trim().regex(/^[A-Z][A-Z0-9-]{1,11}$/, "Sigle : majuscules, chiffres et tiret (12 caractères au plus)."),
      validite_mois: z.number().int().min(1, "Validité : 1 mois au moins.").max(240, "Validité : 240 mois au plus.").nullable().default(null),
    })
    .nullable()
    .default(null),
  /** Ce que l'usager doit savoir avant de commencer (portail). */
  aide: z.string().trim().max(600).default(""),
});
export type TypeDemarche = z.infer<typeof typeDemarche>;

export const schemaParametre = z.object({
  types: z.array(typeDemarche).max(150).default([]),
});
export type Parametre = z.infer<typeof schemaParametre>;

const doublons = (l: readonly string[]) => [...new Set(l.filter((x, i) => l.indexOf(x) !== i))];

/** Contrôle d'un réglage : forme, puis cohérence interne (les renvois vers la base sont vérifiés à part). */
export function controlerParametre(brut: unknown): { ok: true; parametre: Parametre; erreurs: [] } | { ok: false; erreurs: string[] } {
  const r = schemaParametre.safeParse(brut);
  if (!r.success) {
    return { ok: false, erreurs: r.error.issues.slice(0, 20).map((i) => `${i.path.join(".") || "réglages"} : ${i.message}`) };
  }
  const p = r.data;
  const erreurs: string[] = [];
  for (const c of doublons(p.types.map((t) => t.code))) erreurs.push(`Type « ${c} » en double.`);
  for (const t of p.types) {
    const quoi = `Type « ${t.libelle} »`;
    if (t.effet && EFFETS[t.effet].fonction !== t.fonction) erreurs.push(`${quoi} : l'effet choisi n'est pas un effet de cette fonction.`);
    if (t.acte && !(t.effet && DELIVRE_PAR_EFFET[t.effet])) erreurs.push(`${quoi} : l'effet choisi ne délivre pas d'autorisation, le libellé de l'acte est sans objet.`);
    for (const c of doublons(t.champs.map((x) => x.code))) erreurs.push(`${quoi} : champ « ${c} » en double.`);
    for (const c of doublons(t.pieces.map((x) => x.code))) erreurs.push(`${quoi} : pièce « ${c} » en double.`);
    for (const c of doublons(t.pieces.map((x) => x.libelle))) erreurs.push(`${quoi} : deux pièces portent l'intitulé « ${c} ».`);
    for (const c of t.champs) {
      if ((c.nature === "liste") !== (c.liste !== null)) erreurs.push(`${quoi}, champ « ${c.libelle} » : une liste se choisit pour un choix, et pour lui seul.`);
    }
    for (const [partie, exige] of Object.entries(partiesExigees(t.effet))) {
      const v = t[partie as Partie];
      if (exige && v !== "requise") erreurs.push(`${quoi} : l'effet choisi exige ${LIBELLES_PARTIE[partie as Partie]} (obligatoire).`);
    }
  }
  return erreurs.length ? { ok: false, erreurs } : { ok: true, parametre: p, erreurs: [] };
}

export type Partie = "organisation" | "etablissement" | "produit";
export const LIBELLES_PARTIE: Record<Partie, string> = { organisation: "l'organisation demanderesse", etablissement: "l'établissement visé", produit: "le produit visé" };

/** Les parties sans lesquelles un effet ne peut s'appliquer. */
export function partiesExigees(e: Effet | null): Partial<Record<Partie, true>> {
  switch (e) {
    case "transfert_etablissement":
    case "fermeture_etablissement":
    case "licence_responsable":
      return { etablissement: true };
    case "ouverture_etablissement":
    case "autorisation_importation":
    case "autorisation_essai":
    case "essai_urgence":
    case "modification_essai":
    case "rapport_final_essai":
      return { organisation: true };
    case "liberation_lot":
      return { organisation: true, produit: true };
    default:
      return {};
  }
}

/** Rubriques modifiées d'une version à l'autre (journal de la publication). */
export function rubriquesModifiees(avant: Parametre | null, apres: Parametre): string[] {
  if (!avant) return ["types"];
  const r: string[] = [];
  const parCode = new Map(avant.types.map((t) => [t.code, JSON.stringify(t)]));
  for (const t of apres.types) {
    if (!parCode.has(t.code)) r.push(`ajout : ${t.code}`);
    else if (parCode.get(t.code) !== JSON.stringify(t)) r.push(`modification : ${t.code}`);
    parCode.delete(t.code);
  }
  for (const c of parCode.keys()) r.push(`retrait : ${c}`);
  return r;
}

/** Déclencheur qui fait franchir l'étape initiale au dépôt (modules/circuits/declencheurs.ts). */
export const DECLENCHEUR_DEPOT = "demarche_deposee";
/** Déclencheur de la décision favorable appliquée au référentiel (« Délivrer »). */
export const DECLENCHEUR_DECISION = "decision_accordee";

/** Ce que délivre la décision d'un type : ses réglages, sinon la valeur par défaut de l'effet ; null : rien. */
export function acteDuType(t: Pick<TypeDemarche, "effet" | "acte">): ({ nature: NatureAutorisation } & Acte) | null {
  const d = t.effet ? DELIVRE_PAR_EFFET[t.effet] : undefined;
  if (!d) return null;
  return t.acte ? { nature: d.nature, ...t.acte } : d;
}

/**
 * Comment s'ouvre une démarche selon son circuit : « depot » quand l'étape
 * initiale est au demandeur (elle se prépare puis se dépose) ; « office »
 * quand elle est à l'agence (l'agent l'ouvre et elle part aussitôt).
 */
export function modeOuverture(def: Definition): "depot" | "office" {
  return def.etapes.find((e) => e.code === def.initiale)?.acteur === "demandeur" ? "depot" : "office";
}

/** Le circuit d'un type se prête-t-il à ses démarches ? Rend la raison du refus, ou null. */
export function circuitPret(def: Definition, fonction: string, t: Pick<TypeDemarche, "fonction" | "en_ligne" | "effet">): string | null {
  if (fonction !== t.fonction) return "son circuit n'est pas un circuit de cette fonction";
  if (effetApplique(t.effet) && !def.transitions.some((x) => x.declencheur === DECLENCHEUR_DECISION)) {
    return "aucune suite de son circuit ne suit le déclencheur « Décision accordée » : la décision ne s'appliquerait pas";
  }
  if (modeOuverture(def) === "office") {
    return t.en_ligne ? "l'étape initiale de son circuit n'est pas à la main du demandeur, il ne se dépose pas en ligne" : null;
  }
  if (!def.transitions.some((x) => x.de === def.initiale && x.declencheur === DECLENCHEUR_DEPOT)) {
    return "aucune suite de l'étape initiale ne suit le déclencheur « Démarche déposée »";
  }
  return null;
}

/** Objet du dossier : « Autorisation d'importation — Medica Golfe ». */
export function objetDeLaDemarche(t: Pick<TypeDemarche, "libelle">, precision: string | null): string {
  const p = precision?.trim();
  return (p ? `${t.libelle} — ${p}` : t.libelle).slice(0, 500);
}

/** Ce qui manque pour déposer ; vide : la démarche peut partir. */
export function manquesAuDepot(e: {
  erreursFormulaire: Record<string, string>;
  pieces: readonly { libelle: string; obligatoire: boolean; deposee: boolean; infectee: boolean }[];
  /** Produits déclarés (autorisation d'importation) ; null : sans objet. */
  lignes?: number | null;
}): string[] {
  const m = Object.values(e.erreursFormulaire);
  if (e.lignes === 0) m.push("Déclarer au moins un produit à importer.");
  for (const p of e.pieces) {
    if (p.obligatoire && !p.deposee) m.push(p.infectee ? `« ${p.libelle} » : le fichier a été refusé par l'antivirus, en déposer un autre.` : `Joindre « ${p.libelle} ».`);
  }
  return m;
}
