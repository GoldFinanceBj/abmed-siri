import { createHash } from "node:crypto";
import { z } from "zod";
import { aujourdhui } from "@/lib/format";
import {
  controlerContenu,
  CRITERES_GRAVITE,
  DECLARANTS,
  NATURES_CAS,
  schemaContenu,
  slugCas,
  type ActionProduit,
  type Contenu,
  type Declarant,
  type Issue,
  type NatureCas,
  type RoleProduit,
  type UniteAge,
} from "@/modules/vigilance/cas-regles";
import type { AccuseE2B, CodeAccuseLot, DateE2B, LotLu, ProduitE2B, RapportE2B } from "@/modules/vigilance/e2b-xml";

// Règles pures des échanges E2B(R3) (VIG-08) : d'un cas SIRI à un rapport
// E2B, et retour ; ce qui empêche un envoi ; l'accusé d'un lot reçu.
//
// Chaque élément d'un cas a sa rubrique E2B, sauf quatre que l'ICH ne prévoit
// pas : la nature du cas (MAPI, erreur médicamenteuse), la qualité exacte du
// déclarant (titulaire, autre), la grossesse et le lieu de survenue, et le
// rang de la dose d'un vaccin. Ils partent sur une ligne « SIRI : {…} » à la
// fin des commentaires de l'expéditeur (H.4), lisible par un pharmacien et
// relue à l'import : un cas envoyé puis relu revient à l'identique.
//
// Ce qu'un rapport reçu porte et qu'un cas ne peut pas porter (date
// partielle, plusieurs posologies, nom du patient) est dit dans les
// remarques de l'import ; le fichier reçu reste tel quel, avec son empreinte.

// ─── Correspondances avec les listes de l'ICH ──────────────────────────────

export const QUALIFICATIONS: Record<Exclude<Declarant, "titulaire">, string> = {
  medecin: "1",
  pharmacien: "2",
  autre_professionnel: "3",
  patient: "5",
  autre: "5",
};
const DECLARANT_DE_QUALIFICATION: Record<string, Declarant> = { "1": "medecin", "2": "pharmacien", "3": "autre_professionnel", "4": "autre", "5": "patient" };
export const LIBELLES_QUALIFICATION: Record<string, string> = {
  "1": "Médecin",
  "2": "Pharmacien",
  "3": "Autre professionnel de santé",
  "4": "Juriste",
  "5": "Patient ou autre non-professionnel",
};
export const ISSUES_E2B: Record<Issue, string> = { retabli: "1", en_cours: "2", non_retabli: "3", sequelles: "4", deces: "5", inconnue: "0" };
export const ROLES_E2B: Record<RoleProduit, string> = { suspect: "1", concomitant: "2", interaction: "3" };
export const ACTIONS_E2B: Record<ActionProduit, string> = { arret: "1", dose_reduite: "2", dose_augmentee: "3", inchangee: "4", inconnue: "0", sans_objet: "9" };
export const UNITES_E2B: Record<UniteAge, string> = { annee: "a", mois: "mo", semaine: "wk", jour: "d" };
const SEXES_E2B = { M: "1", F: "2" } as const;
export const TYPES_EXPEDITEUR: Record<string, string> = {
  "1": "Titulaire (industrie pharmaceutique)",
  "2": "Autorité de réglementation",
  "3": "Professionnel de santé",
  "4": "Centre régional de pharmacovigilance",
  "5": "Centre collaborateur de l'OMS",
  "6": "Autre",
  "7": "Patient ou consommateur",
};
export const LIBELLES_ACCUSE_LOT: Record<CodeAccuseLot, string> = { AA: "Accepté", AE: "Accepté avec des erreurs", AR: "Refusé" };

/** L'état d'un message en clair : l'accusé de VigiFlow pour un envoi, celui de SIRI pour un lot reçu. */
export function etatMessage(m: { sens: "envoi" | "reception"; accuse: CodeAccuseLot | null }): { libelle: string; tag: string } {
  if (m.sens === "envoi") {
    if (!m.accuse) return { libelle: "Accusé attendu", tag: "t-warn" };
    if (m.accuse === "AA") return { libelle: "Accepté par VigiFlow", tag: "t-fait" };
    return { libelle: m.accuse === "AE" ? "Accepté avec erreurs" : "Refusé par VigiFlow", tag: "t-alerte" };
  }
  return m.accuse === "AA" ? { libelle: "Importé", tag: "t-fait" } : { libelle: "Importé avec refus", tag: "t-alerte" };
}
const inverse = <T extends string>(m: Record<T, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [v, k])) as Record<string, T>;
const ISSUE_DE = inverse(ISSUES_E2B);
const ROLE_DE = inverse(ROLES_E2B);
const ACTION_DE = inverse(ACTIONS_E2B);
const UNITE_DE = inverse(UNITES_E2B);

// ─── Dates ─────────────────────────────────────────────────────────────────

/** « 2026-11-04 » → « 20261104 ». */
export const versE2B = (d: string | null): DateE2B | null => (d ? d.replaceAll("-", "") : null);
/** Une date E2B complète (au jour près) → « AAAA-MM-JJ » ; une date partielle (année, mois) n'en donne pas. */
export function dateDeE2B(t: DateE2B): { date: string | null; partielle: boolean } {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(t);
  if (m) {
    const d = `${m[1]}-${m[2]}-${m[3]}`;
    return Number.isNaN(Date.parse(d)) ? { date: null, partielle: false } : { date: d, partielle: false };
  }
  return { date: null, partielle: /^\d{4}(\d{2})?$/.test(t) };
}
/** « 20261104 » → « 04/11/2026 », « 202611 » → « 11/2026 ». */
export function dateE2BEnClair(t: DateE2B | null): string {
  if (!t) return "—";
  const m = /^(\d{4})(\d{2})?(\d{2})?/.exec(t);
  if (!m) return t;
  return [m[3], m[2], m[1]].filter(Boolean).join("/");
}

/** Un identifiant stable (au format UUID) pour un effet ou un médicament d'un rapport. */
export function idStable(graine: string): string {
  const h = createHash("sha256").update(graine).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// ─── La ligne SIRI des commentaires (H.4) ──────────────────────────────────

const PREFIXE = "SIRI : ";
const schemaComplementSiri = z
  .object({
    nature: z.enum(NATURES_CAS).optional(),
    declarant: z.enum(DECLARANTS).optional(),
    grossesse: z.boolean().optional(),
    lieu: z.string().optional(),
    /** Rang de la dose d'un vaccin, par rang du médicament (1, 2…). */
    doses: z.record(z.string().regex(/^[1-9]\d?$/), z.number().int()).optional(),
  })
  .strict();
export type ComplementSiri = z.infer<typeof schemaComplementSiri>;

export function ecrireCommentaire(avis: string | null, c: ComplementSiri): string | null {
  const ligne = Object.keys(c).length ? `${PREFIXE}${JSON.stringify(c)}` : null;
  if (!ligne) return avis;
  return avis ? `${avis}\n\n${ligne}` : ligne;
}

export function lireCommentaire(t: string | null): { avis: string | null; complement: ComplementSiri; illisible: boolean } {
  if (!t) return { avis: t, complement: {}, illisible: false };
  const i = t.lastIndexOf("\n");
  const derniere = t.slice(i + 1);
  if (!derniere.startsWith(PREFIXE)) return { avis: t, complement: {}, illisible: false };
  let brut: unknown;
  try {
    brut = JSON.parse(derniere.slice(PREFIXE.length));
  } catch {
    return { avis: t, complement: {}, illisible: true };
  }
  const r = schemaComplementSiri.safeParse(brut);
  if (!r.success) return { avis: t, complement: {}, illisible: true };
  const avant = i < 0 ? "" : t.slice(0, i).replace(/\n$/, "");
  return { avis: avant || null, complement: r.data, illisible: false };
}

// ─── D'un cas à un rapport ─────────────────────────────────────────────────

export type Emetteur = {
  /** Identifiant de l'agence (N.1.3), préfixe de ses rapports (C.1.1). */
  expediteur: string;
  /** Base nationale VigiFlow (N.1.4). */
  destinataire: string;
  /** Version de MedDRA du codage (E.i.2.1a). */
  meddra: string;
  /** Pays de l'instance (ISO 3166, majuscules) et nom de l'agence (C.3.2). */
  pays: string;
  organisation: string;
  fuseau: string;
};

export type EvaluationAEnvoyer = {
  codage: { effet: number; terme: string; code: string | null }[];
  imputabilite: { produit: number; effet: number; categorie: string }[];
  methode: string;
  avis: string;
};

export type CasAEnvoyer = {
  numero: string;
  recuLe: Date;
  declarant: Declarant;
  nature: NatureCas;
  /** Numéro mondial reçu avec le cas (C.1.8.1), s'il est arrivé par un échange. */
  mondial: string | null;
  version: { numero: number; recuLe: Date; contenu: Contenu };
  /** La dernière évaluation de cette version, s'il y en a une. */
  evaluation: EvaluationAEnvoyer | null;
};

export const identifiantRapport = (expediteur: string, numero: string) => `${expediteur}-${slugCas(numero)}`;

/** Ce qui empêche d'envoyer un cas ; vide s'il peut partir. */
export function controlerEnvoi(c: CasAEnvoyer): string[] {
  const ct = c.version.contenu;
  if (!c.evaluation) return [`Évaluez la version ${c.version.numero} du cas avant de l'envoyer.`];
  const e = c.evaluation;
  const erreurs: string[] = [];
  const longueur = (t: string | null, max: number, quoi: string, rubrique: string) => {
    if (t && t.length > max) erreurs.push(`${quoi} : ${t.length} caractères, ${max} au plus en E2B (${rubrique}).`);
  };
  for (const [i, x] of ct.effets.entries()) {
    const k = e.codage.find((y) => y.effet === i);
    if (!k?.code || !/^\d{8}$/.test(k.code)) erreurs.push(`Effet ${i + 1} : code MedDRA manquant (E.i.2.1b) ; complétez l'évaluation.`);
    longueur(x.description, 250, `Effet ${i + 1}`, "E.i.1.1a ; ajoutez une information qui le résume, le récit garde le détail");
    longueur(k?.terme ?? null, 250, `Terme de l'effet ${i + 1}`, "E.i.1.2");
  }
  for (const p of ct.produits) {
    longueur(p.substance, 250, `${p.nom}, substance`, "G.k.2.3.r.1");
    longueur(p.lot, 35, `${p.nom}, lot`, "G.k.4.r.7");
    longueur(p.voie, 60, `${p.nom}, voie`, "G.k.4.r.10.1");
    longueur(p.indication, 250, `${p.nom}, indication`, "G.k.7.r.1");
  }
  longueur(ct.patient.antecedents, 10000, "Antécédents", "D.7.2");
  longueur(ct.recit, 100000, "Récit", "H.1");
  return erreurs;
}

/** Le rapport E2B d'un cas évalué (controlerEnvoi vide). */
export function rapportDuCas(
  c: CasAEnvoyer & { evaluation: EvaluationAEnvoyer },
  e: Emetteur,
  o: { message: string; creation: DateE2B; autorisations: ReadonlyMap<string, { numero: string; titulaire: string | null }>; categories: ReadonlyMap<string, string> },
): RapportE2B {
  const ct = c.version.contenu;
  const identifiant = identifiantRapport(e.expediteur, c.numero);
  const graine = `${identifiant}/v${c.version.numero}`;
  const effets = ct.effets.map((x, i) => {
    const k = c.evaluation.codage.find((y) => y.effet === i);
    return {
      id: idStable(`${graine}/effet/${i}`),
      texte: x.description,
      langue: "fra",
      traduction: k?.terme ?? null,
      version: e.meddra,
      meddra: k?.code ?? null,
      debut: versE2B(x.debut),
      fin: versE2B(x.fin),
      gravite: CRITERES_GRAVITE.filter((g) => x.criteres.includes(g)),
      issue: ISSUES_E2B[x.issue],
      pays: e.pays,
    };
  });
  const doses: Record<string, number> = {};
  const produits = ct.produits.map((p, k): ProduitE2B => {
    if (p.dose !== null) doses[String(k + 1)] = p.dose;
    const a = p.autorisation_id ? o.autorisations.get(p.autorisation_id) : undefined;
    const posee = p.posologie !== null || p.debut !== null || p.fin !== null || p.voie !== null || p.lot !== null;
    return {
      id: idStable(`${graine}/produit/${k}`),
      role: ROLES_E2B[p.role],
      nom: p.nom,
      substances: p.substance ? [p.substance] : [],
      autorisation: a?.numero ?? null,
      paysAutorisation: a ? e.pays : null,
      titulaire: a?.titulaire ?? null,
      posologies: posee ? [{ texte: p.posologie, debut: versE2B(p.debut), fin: versE2B(p.fin), voie: p.voie, lot: p.lot }] : [],
      indications: p.indication ? [p.indication] : [],
      action: p.action ? ACTIONS_E2B[p.action] : null,
    };
  });
  const complement: ComplementSiri = {
    ...(c.nature !== "effet_indesirable" ? { nature: c.nature } : {}),
    ...(c.declarant === "titulaire" || c.declarant === "autre" ? { declarant: c.declarant } : {}),
    ...(ct.patient.grossesse !== null ? { grossesse: ct.patient.grossesse } : {}),
    ...(ct.lieu !== null ? { lieu: ct.lieu } : {}),
    ...(Object.keys(doses).length ? { doses } : {}),
  };
  const pt = ct.patient;
  return {
    message: o.message,
    identifiant,
    mondial: c.mondial ?? identifiant,
    creation: o.creation,
    typeRapport: "1",
    premiereReception: versE2B(aujourdhui(c.recuLe, e.fuseau)),
    derniereInformation: versE2B(aujourdhui(c.version.recuLe, e.fuseau)),
    modification: null,
    source: { qualification: c.declarant === "titulaire" ? null : QUALIFICATIONS[c.declarant], pays: e.pays },
    expediteur: { type: "2", organisation: e.organisation },
    patient: {
      nom: pt.initiales,
      sexe: pt.sexe ? SEXES_E2B[pt.sexe] : null,
      naissance: versE2B(pt.naissance),
      age: pt.age !== null && pt.unite_age ? { valeur: String(pt.age), unite: UNITES_E2B[pt.unite_age] } : null,
      poids: pt.poids_kg === null ? null : String(pt.poids_kg),
      antecedents: pt.antecedents,
    },
    effets,
    produits,
    imputabilite: c.evaluation.imputabilite.map((x) => ({
      produit: produits[x.produit]!.id,
      effet: effets[x.effet]!.id,
      source: e.organisation,
      methode: c.evaluation.methode,
      resultat: o.categories.get(x.categorie) ?? x.categorie,
    })),
    recit: ct.recit,
    commentaire: ecrireCommentaire(c.evaluation.avis, complement),
  };
}

// ─── D'un rapport reçu à un cas ────────────────────────────────────────────

export type CasRecu = {
  contenu: Contenu;
  declarant: Declarant;
  nature: NatureCas;
  /** Le codage reçu, effet par effet (affiché à l'évaluateur, jamais inscrit comme une évaluation). */
  codage: { effet: number; terme: string | null; code: string | null }[];
  /** Commentaires de l'expéditeur (H.4), hors ligne SIRI. */
  commentaire: string | null;
  remarques: string[];
};

function libelleChemin(p: PropertyKey[]): string {
  const [a, b, c] = p;
  if (a === "produits" && typeof b === "number") return `Médicament ${b + 1}${c ? ` (${String(c)})` : ""}`;
  if (a === "effets" && typeof b === "number") return `Effet ${b + 1}${c ? ` (${String(c)})` : ""}`;
  if (a === "patient") return `Patient${b ? ` (${String(b)})` : ""}`;
  return { produits: "Médicaments", effets: "Effets", recit: "Récit", lieu: "Lieu" }[String(a)] ?? String(a ?? "Rapport");
}

/** Un rapport reçu, en cas SIRI : le contenu, ou la raison pour laquelle il ne tient pas dans un cas. */
export function casDuRapport(
  r: RapportE2B,
  o: { jour: string; pays: string; autorisations: ReadonlyMap<string, string> },
): { ok: true; cas: CasRecu } | { ok: false; erreur: string } {
  const remarques: string[] = [];
  const { avis, complement, illisible } = lireCommentaire(r.commentaire);
  if (illisible) remarques.push("H.4 : la ligne « SIRI : … » ne se lit pas ; elle reste dans les commentaires.");
  const date = (t: DateE2B | null, rubrique: string) => {
    if (t === null) return null;
    const d = dateDeE2B(t);
    if (!d.date) remarques.push(`${rubrique} : ${d.partielle ? `date partielle (${dateE2BEnClair(t)})` : `date « ${t} » illisible`}, non reprise dans le cas.`);
    return d.date;
  };
  const pt = r.patient;
  let initiales: string | null = null;
  if (pt.nom) {
    if (/^[A-Za-zÀ-ÿ.\- ]{1,10}$/.test(pt.nom.trim())) initiales = pt.nom.trim();
    else remarques.push("D.1 : le nom du patient n'est pas repris ; seules des initiales (10 lettres au plus) le sont.");
  }
  let age: number | null = null;
  let unite: UniteAge | null = null;
  if (pt.age) {
    const v = Number(pt.age.valeur);
    if (Number.isFinite(v) && UNITE_DE[pt.age.unite]) {
      age = v;
      unite = UNITE_DE[pt.age.unite]!;
    } else remarques.push(`D.2.2 : âge « ${pt.age.valeur} ${pt.age.unite} » non repris (unités admises : années, mois, semaines, jours).`);
  }
  let poids: number | null = null;
  if (pt.poids !== null) {
    const v = Number(pt.poids);
    if (Number.isFinite(v)) poids = v;
    else remarques.push(`D.3 : poids « ${pt.poids} » illisible, non repris.`);
  }
  const produits = r.produits.map((p, k) => {
    let role = p.role ? ROLE_DE[p.role] : undefined;
    if (!role) {
      remarques.push(`Médicament ${k + 1} (G.k.1) : ${p.role === "4" ? "médicament non administré" : "rôle absent"}, lu comme suspect.`);
      role = "suspect";
    }
    let autorisation: string | null = null;
    if (p.autorisation && (p.paysAutorisation === null || p.paysAutorisation === o.pays)) {
      autorisation = o.autorisations.get(p.autorisation) ?? null;
      if (!autorisation) remarques.push(`Médicament ${k + 1} (G.k.3.1) : autorisation « ${p.autorisation} » inconnue du référentiel ; le médicament n'y est pas rattaché.`);
    }
    if (p.posologies.length > 1) remarques.push(`Médicament ${k + 1} (G.k.4.r) : ${p.posologies.length} posologies ; la première est reprise, toutes restent dans le fichier.`);
    const x = p.posologies[0];
    return {
      role,
      nom: p.nom ?? "",
      autorisation_id: autorisation,
      substance: p.substances.length ? p.substances.join(" + ") : null,
      lot: x?.lot ?? null,
      voie: x?.voie ?? null,
      posologie: x?.texte ?? null,
      debut: date(x?.debut ?? null, `Médicament ${k + 1} (G.k.4.r.4)`),
      fin: date(x?.fin ?? null, `Médicament ${k + 1} (G.k.4.r.5)`),
      indication: p.indications.length ? p.indications.join(" ; ") : null,
      action: p.action ? (ACTION_DE[p.action] ?? null) : null,
      dose: complement.doses?.[String(k + 1)] ?? null,
    };
  });
  const effets = r.effets.map((e, i) => ({
    description: e.texte ?? e.traduction ?? "",
    debut: date(e.debut, `Effet ${i + 1} (E.i.4)`),
    fin: date(e.fin, `Effet ${i + 1} (E.i.5)`),
    issue: (e.issue ? ISSUE_DE[e.issue] : undefined) ?? "inconnue",
    criteres: e.gravite,
  }));
  const brut = {
    patient: {
      initiales,
      sexe: pt.sexe === "1" ? "M" : pt.sexe === "2" ? "F" : null,
      age,
      unite_age: unite,
      naissance: date(pt.naissance, "D.2.1"),
      poids_kg: poids,
      grossesse: complement.grossesse ?? null,
      antecedents: pt.antecedents,
    },
    produits,
    effets,
    recit: r.recit,
    lieu: complement.lieu ?? null,
  };
  const v = schemaContenu.safeParse(brut);
  if (!v.success) {
    const i = v.error.issues[0]!;
    return { ok: false, erreur: `${libelleChemin(i.path)} : ${i.message}` };
  }
  const erreur = controlerContenu(v.data, o.jour);
  if (erreur) return { ok: false, erreur };
  const qualification = r.source?.qualification ?? null;
  const declarant: Declarant =
    complement.declarant ?? (qualification ? (DECLARANT_DE_QUALIFICATION[qualification] ?? "autre") : r.expediteur.type === "1" ? "titulaire" : "autre");
  return {
    ok: true,
    cas: {
      contenu: v.data,
      declarant,
      nature: complement.nature ?? "effet_indesirable",
      codage: r.effets.map((e, i) => ({ effet: i, terme: e.traduction, code: e.meddra })),
      commentaire: avis,
      remarques,
    },
  };
}

// ─── Accusés ───────────────────────────────────────────────────────────────

export type ResultatImport = { message: string | null; identifiant: string | null; local: string | null; accepte: boolean; erreur: string | null };

/** L'accusé d'un lot reçu : AA si chaque rapport est accepté, AE sinon. */
export function accuseDuLot(lot: LotLu, resultats: ResultatImport[], o: { lot: string; creation: DateE2B; expediteur: string }): AccuseE2B {
  const refuses = resultats.filter((x) => !x.accepte).length;
  return {
    lot: o.lot,
    cible: lot.lot,
    creation: o.creation,
    expediteur: o.expediteur,
    destinataire: lot.expediteur,
    code: refuses ? "AE" : "AA",
    detail: refuses ? `${refuses} rapport${refuses > 1 ? "s" : ""} sur ${resultats.length} non accepté${refuses > 1 ? "s" : ""}.` : null,
    rapports: resultats.map((x, i) => ({
      message: x.message ?? `${lot.lot}-${i + 1}`,
      identifiant: x.identifiant,
      local: x.local,
      code: x.accepte ? "CA" : "CR",
      erreur: x.accepte ? null : x.erreur,
    })),
  };
}

/** « E2B 2026-0001 » ; l'adresse de la fiche et le nom du fichier en dérivent. */
export const numeroMessage = (annee: number, n: number) => `E2B ${annee}-${String(n).padStart(4, "0")}`;
export const slugMessage = (numero: string) => numero.replace(/^E2B /, "");
export function numeroMessageDeSaisie(s: string): string | null {
  const m = /^(?:E2B[\s-]*)?(\d{4})-(\d{4,})$/i.exec(s.trim());
  return m ? `E2B ${m[1]}-${m[2]}` : null;
}
