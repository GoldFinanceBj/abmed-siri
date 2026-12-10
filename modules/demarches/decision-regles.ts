import { z } from "zod";
import type { EffetApplique } from "@/modules/demarches/regles";
import { numeroEssai } from "@/modules/demarches/essais-regles";
import { periodeDelivrance } from "@/modules/homologation/actes-regles";

// Décision favorable d'une démarche (lot 6, #6b LI ; #6d CT, #6e LR, #6f NRS) : ce que l'agent arrête en
// délivrant, effet par effet, prérempli depuis le formulaire du demandeur ;
// rapprochement des produits à importer avec les AMM du référentiel. Pur :
// testé seul. L'application au référentiel est dans decisions.ts.

const jour = z.string({ message: "Date d'effet attendue (JJ/MM/AAAA)." }).regex(/^\d{4}-\d{2}-\d{2}$/, "Date d'effet attendue (JJ/MM/AAAA).");
const texte = (min: number, max: number, quoi: string) =>
  z.string({ message: `${quoi} : à renseigner.` }).trim().min(min, `${quoi} : ${min} caractères au moins.`).max(max, `${quoi} : ${max} caractères au plus.`);
const facultatif = (max: number, quoi: string) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), texte(2, max, quoi).nullable().default(null));
const conditions = facultatif(2000, "Conditions");
const vide = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const date = (quoi: string) => z.string({ message: `${quoi} : date attendue (JJ/MM/AAAA).` }).regex(/^\d{4}-\d{2}-\d{2}$/, `${quoi} : date attendue (JJ/MM/AAAA).`);
const dateFacultative = (quoi: string) => z.preprocess(vide, date(quoi).nullable().default(null));
const entier = (min: number, max: number, quoi: string) =>
  z.coerce.number({ message: `${quoi} : un nombre entier.` }).int(`${quoi} : un nombre entier.`).min(min, `${quoi} : ${min} au moins.`).max(max, `${quoi} : ${max} au plus.`);
const entierFacultatif = (min: number, max: number, quoi: string) => z.preprocess(vide, entier(min, max, quoi).nullable().default(null));
const choixEssai = z.string({ message: "Choisir l'essai dans la liste." }).uuid("Choisir l'essai dans la liste.");

/** Phases d'un essai clinique (registre). */
export const PHASES_ESSAI = ["I", "I-II", "II", "II-III", "III", "IV"] as const;
export type PhaseEssai = (typeof PHASES_ESSAI)[number];

/** Natures des textes du répertoire. */
export const NATURES_TEXTE = {
  loi: "Loi",
  ordonnance: "Ordonnance",
  decret: "Décret",
  arrete: "Arrêté",
  decision: "Décision",
  circulaire: "Circulaire",
  directive: "Directive",
  ligne_directrice: "Ligne directrice",
  procedure: "Procédure",
  manuel_qualite: "Manuel qualité",
  plan_strategique: "Plan stratégique",
  autre: "Autre texte",
} as const;
export type NatureTexte = keyof typeof NATURES_TEXTE;
const CODES_NATURES = Object.keys(NATURES_TEXTE) as [NatureTexte, ...NatureTexte[]];
export const DIFFUSIONS_TEXTE = { publique: "Publique : au répertoire public", interne: "Interne : agents de l'agence" } as const;
/** Fonctions qu'un texte peut viser. */
export const DOMAINES_TEXTE = ["nrs", "rs", "li", "vl", "mc", "ri", "lt", "ct", "lr"] as const;

const essai = {
  titre: texte(5, 500, "Titre de l'essai"),
  titre_public: facultatif(300, "Titre en langage courant"),
  phase: z.enum(PHASES_ESSAI, { message: "Choisir la phase." }),
  produit: texte(2, 300, "Produit expérimental"),
  pathologie: facultatif(300, "Pathologie ou indication"),
  participants: entier(1, 1_000_000, "Participants prévus"),
  sites: texte(2, 2000, "Sites de l'essai"),
  investigateur: facultatif(200, "Investigateur principal"),
  conditions,
};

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
  autorisation_essai: z.object({ le: jour, ...essai, fin_prevue: dateFacultative("Fin prévue") }),
  essai_urgence: z.object({ le: jour, ...essai, fin_prevue: date("Terme de l'autorisation") }),
  modification_essai: z.object({
    le: jour,
    essai: choixEssai,
    objet: texte(3, 2000, "Modification autorisée"),
    sites: facultatif(2000, "Sites de l'essai"),
    participants: entierFacultatif(1, 1_000_000, "Participants prévus"),
    fin_prevue: dateFacultative("Fin prévue"),
  }),
  rapport_final_essai: z.object({
    le: jour,
    essai: choixEssai,
    termine_le: date("Fin de l'essai"),
    resultats: texte(3, 4000, "Résumé des résultats"),
  }),
  liberation_lot: z.object({
    le: jour,
    lot: texte(1, 60, "Numéro de lot"),
    fabrique_le: dateFacultative("Date de fabrication"),
    perime_le: date("Date de péremption"),
    doses: entierFacultatif(1, 100_000_000, "Nombre de doses"),
    conditions,
  }),
  texte_reglementaire: z.object({
    le: jour,
    nature: z.enum(CODES_NATURES, { message: "Choisir la nature du texte." }),
    reference: texte(2, 120, "Référence"),
    titre: texte(5, 500, "Intitulé"),
    resume: z.preprocess(vide, texte(3, 4000, "Résumé").nullable().default(null)),
    domaine: z.preprocess(vide, z.enum(DOMAINES_TEXTE, { message: "Fonction visée inconnue." }).nullable().default(null)),
    signe_le: date("Date de signature"),
    diffusion: z.enum(["publique", "interne"], { message: "Choisir la diffusion." }),
    abroge: z.preprocess(vide, z.string().uuid("Choisir le texte abrogé dans la liste.").nullable().default(null)),
  }),
} as const satisfies Record<EffetApplique, z.ZodType>;

export type DecisionArretee<E extends EffetApplique = EffetApplique> = z.infer<(typeof SCHEMAS)[E]>;
export type ValeursDecision = Record<string, string | string[]>;

/** Ce que la base connaît, pour contrôler les choix de l'agent : produits déclarés, essais du promoteur, textes en vigueur. */
export type Connus = { lignes?: readonly string[]; essais?: readonly string[]; textes?: readonly string[] };

/**
 * Contrôle de ce que l'agent arrête : forme, date d'effet pas dans le futur,
 * cohérence des dates, choix parmi ce que la base connaît (produits déclarés
 * de la démarche, essais du promoteur, textes en vigueur), motif des lignes
 * écartées (importation).
 */
export function controlerDecision<E extends EffetApplique>(
  effet: E,
  brut: Record<string, unknown>,
  aujourdhui: string,
  connus: Connus = {},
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
  const d = r.data as DecisionArretee<E> & Record<string, unknown> & { le: string };
  if (d.le > aujourdhui) erreurs.le = "La date d'effet ne peut pas être postérieure à aujourd'hui.";
  const avant = (cle: string, borne: string, message: string) => {
    const v = d[cle];
    if (typeof v === "string" && v > borne) erreurs[cle] ??= message;
  };
  switch (effet) {
    case "autorisation_importation": {
      const connues = new Set(connus.lignes ?? []);
      const retenues = (d.retenues as string[] | undefined) ?? [];
      if (retenues.some((x) => !connues.has(x))) erreurs.retenues = "Un produit coché n'appartient pas à la démarche : rechargez la page.";
      else if (!retenues.length) erreurs.retenues = "Retenir au moins un produit : sinon, refuser la demande.";
      else if (retenues.length < connues.size && !d.motif_ecart) erreurs.motif_ecart = "Indiquer pourquoi des produits sont écartés.";
      else if (retenues.length === connues.size && d.motif_ecart) erreurs.motif_ecart = "Aucun produit n'est écarté : laisser le motif vide.";
      break;
    }
    case "autorisation_essai":
    case "essai_urgence":
      if (typeof d.fin_prevue === "string" && d.fin_prevue < d.le) erreurs.fin_prevue = "La fin prévue ne peut pas précéder l'autorisation.";
      break;
    case "modification_essai":
      if (!(connus.essais ?? []).includes(d.essai as string)) erreurs.essai = "Cet essai n'est pas un essai en cours du promoteur : rechargez la page.";
      if (typeof d.fin_prevue === "string" && d.fin_prevue < d.le) erreurs.fin_prevue = "La fin prévue ne peut pas précéder la modification.";
      break;
    case "rapport_final_essai":
      if (!(connus.essais ?? []).includes(d.essai as string)) erreurs.essai = "Cet essai n'est pas un essai en cours du promoteur : rechargez la page.";
      avant("termine_le", d.le, "La fin de l'essai ne peut pas suivre l'acceptation du rapport.");
      break;
    case "liberation_lot":
      avant("fabrique_le", d.le, "La fabrication ne peut pas suivre la libération.");
      if (typeof d.perime_le === "string" && d.perime_le <= d.le) erreurs.perime_le = "Ce lot est périmé à la date de libération : il ne se libère pas.";
      break;
    case "texte_reglementaire":
      avant("signe_le", d.le, "La signature ne peut pas suivre la publication.");
      if (d.abroge && !(connus.textes ?? []).includes(d.abroge as string)) erreurs.abroge = "Le texte abrogé n'est plus en vigueur : rechargez la page.";
      break;
  }
  return Object.keys(erreurs).length ? { ok: false, erreurs } : { ok: true, decision: d };
}

const chaine = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const sansAccents = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** « Phase II », « 2 », « II/III » → la phase du registre ; vide si elle ne se lit pas. */
export function phaseDe(saisie: string): PhaseEssai | "" {
  const romains: Record<string, string> = { "1": "I", "2": "II", "3": "III", "4": "IV" };
  const t = saisie.toUpperCase().replace(/PHASE/g, "").replace(/\s+/g, "").replace(/[/–—]/g, "-").replace(/[1-4]/g, (x) => romains[x]!);
  return (PHASES_ESSAI as readonly string[]).includes(t) ? (t as PhaseEssai) : "";
}

/** « Arrêté », « arrete ministériel » → la nature du répertoire ; vide si elle ne se lit pas. */
export function natureDe(saisie: string): NatureTexte | "" {
  const t = sansAccents(saisie.trim());
  if (!t) return "";
  const trouve = CODES_NATURES.find((c) => t === c || t.startsWith(sansAccents(NATURES_TEXTE[c])) || t.replace(/\s+/g, "_").startsWith(c));
  return trouve ?? "";
}

export type ContexteProposition = {
  /** Produits déclarés (importation) et leur conformité. */
  lignes?: readonly { id: string; conforme: boolean }[];
  /** Essais en cours du promoteur. */
  essais?: readonly { id: string; numero: string }[];
  /** Ce que l'ouverture de la démarche a précisé (intitulé d'un texte). */
  precision?: string | null;
};

/**
 * Valeurs proposées à l'agent : celles du formulaire du demandeur, sous les
 * codes usuels des champs (nom, categorie, adresse, commune, departement,
 * responsable ou pharmacien, inscription ; titre, phase, participants,
 * sites, essai, fin ; lot, fabrication, peremption, doses ; nature,
 * reference, resume), à corriger au besoin.
 */
export function valeursProposees(
  effet: EffetApplique,
  formulaire: Record<string, unknown>,
  aujourdhui: string,
  ctx: ContexteProposition = {},
): ValeursDecision {
  const f = (c: string) => chaine(formulaire[c]);
  const jusquA = (v: string) => (v && v <= aujourdhui ? v : "");
  const essaiNomme = () => {
    const n = numeroEssai(f("essai"));
    return (n && ctx.essais?.find((e) => e.numero === n)?.id) || (ctx.essais?.length === 1 ? ctx.essais[0]!.id : "");
  };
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
      return { le: aujourdhui, retenues: (ctx.lignes ?? []).filter((l) => l.conforme).map((l) => l.id) };
    case "autorisation_essai":
    case "essai_urgence":
      return {
        le: aujourdhui,
        titre: f("titre"),
        titre_public: f("titre_public"),
        phase: phaseDe(f("phase")),
        produit: f("produit"),
        pathologie: f("pathologie") || f("indication"),
        participants: f("participants"),
        sites: f("sites"),
        investigateur: f("investigateur"),
        fin_prevue: f("fin_prevue") || f("fin"),
      };
    case "modification_essai":
      return { le: aujourdhui, essai: essaiNomme(), objet: f("modification"), sites: "", participants: "", fin_prevue: "" };
    case "rapport_final_essai":
      return { le: aujourdhui, essai: essaiNomme(), termine_le: jusquA(f("fin")), resultats: f("resultats") };
    case "liberation_lot":
      return { le: aujourdhui, lot: f("lot"), fabrique_le: jusquA(f("fabrication")), perime_le: f("peremption"), doses: f("doses") };
    case "texte_reglementaire":
      return {
        le: aujourdhui,
        nature: natureDe(f("nature")),
        reference: f("reference"),
        titre: f("titre") || chaine(ctx.precision),
        resume: f("resume"),
        domaine: "",
        signe_le: jusquA(f("signe_le")),
        diffusion: "publique",
        abroge: "",
      };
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
