import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import {
  peutApprouverRapport,
  peutConduireSuites,
  peutEvaluerPlan,
  peutSaisirReponsePlan,
  peutSignerCourrierInspection,
  peutVoirInspection,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import type { CodePays } from "@/lib/pays";
import { demanderDocument, modelesAbsents, valeursEtablissement } from "@/modules/documents/documents";
import type { Champ } from "@/modules/documents/gabarit";
import { avancerMission } from "@/modules/inspection/avancement";
import { ficheMission, type EtablissementMission, type FicheMission } from "@/modules/inspection/missions";
import { auteur, finInspection, inscrireEtapeRapport, type ContexteRapport } from "@/modules/inspection/rapport";
import { codesEcarts, trierEcarts } from "@/modules/inspection/rapport-regles";
import { GRAVITES, LIBELLES_GRAVITE, type Gravite, type Parametre } from "@/modules/inspection/regles";
import { presencesEtDocuments } from "@/modules/inspection/releve";
import { LIBELLES_ETAT_DOCUMENT, LIBELLES_PARTIE } from "@/modules/inspection/releve-regles";
import {
  CANAUX,
  controlerAvis,
  controlerProlongation,
  controlerReponse,
  delaisPlan,
  ecartsOuverts,
  echeanceApres,
  etatsEcarts,
  issueEvaluation,
  LIBELLES_AVIS,
  LIBELLES_COURRIER,
  MODELES_SUITES,
  suiviPropose,
  type Avis,
  type Canal,
  type NatureCourrier,
  type StatutPlan,
} from "@/modules/inspection/suites-regles";

// Suites d'un rapport approuvé (migration 0016) : lettre de transmission
// (et rapport joint) signée par le directeur général, envoi (le rapport est
// diffusé), accusé de réception, plan d'actions de l'établissement (saisi par
// l'inspection tant qu'il n'a pas de compte), évaluation écart par écart,
// relances, délai supplémentaire, complément, lettre de clôture, clôture et
// inspection de suivi. Les lettres viennent des modèles de documents
// (Paramétrage → Modèles) ; leurs PDF se produisent en tâche de fond.
//
// Les droits sont relus ici, à chaque geste (lib/autorisation.ts) : hors de
// ses droits, l'objet n'existe pas (Introuvable → 404).

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type ContexteSuites = ContexteRapport & { pays: CodePays; origine: string };

// ─── Lecture ───────────────────────────────────────────────────────────────

export type CourrierSuite = {
  id: string;
  nature: NatureCourrier;
  titre: string;
  document: { id: string; numero: string; etat: string };
  pieceJointe: { id: string; numero: string; etat: string } | null;
  signatureRequise: boolean;
  signee: { le: string; par: string } | null;
  envoi: { le: string; canal: Canal; par: string } | null;
  recu: { le: string; par: string } | null;
  creeLe: Date;
  creePar: string;
};

export type ActionSuite = {
  id: string;
  ecartId: string;
  reponse: number;
  cause: string;
  correction: string;
  action: string;
  responsable: string;
  echeance: string | null;
  preuve: string;
  avis: Avis | null;
  motifAvis: string | null;
  avisLe: Date | null;
  avisPar: string | null;
};

export type ReponseSuite = {
  id: string;
  numero: number;
  recueLe: string;
  canal: Canal;
  dansLeDelai: boolean;
  saisieLe: Date;
  saisiePar: string;
  evaluee: { le: Date; par: string; issue: "acceptee" | "complement" } | null;
  actions: ActionSuite[];
};

export type FicheSuites = {
  id: string;
  statut: StatutPlan;
  echeance: string | null;
  relances: number;
  prolongation: { jours: number; motif: string; le: Date; par: string } | null;
  evaluateur: { id: string; nom: string };
  motifSansPlan: string | null;
  issue: "plan_accepte" | "sans_plan_accepte" | null;
  suivi: boolean | null;
  suiviLe: string | null;
  cloture: { le: Date; par: string } | null;
  creeLe: Date;
  creePar: string;
  courriers: CourrierSuite[];
  reponses: ReponseSuite[];
};

const nomDe = (prenom: string | null, nom: string | null) => [prenom, nom].filter(Boolean).join(" ") || "—";

/** Le plan d'actions d'un rapport, ses lettres et les réponses de l'établissement (droits vérifiés par l'appelant). */
export async function ficheSuites(sql: Executeur, rapportId: string): Promise<FicheSuites | null> {
  const [p] = await sql<{
    id: string; statut: StatutPlan; echeance: string | null; relances: number; prolongation_jours: number | null; prolongation_motif: string | null;
    prolonge_le: Date | null; prolonge_nom: string | null; evaluateur_id: string; evaluateur_nom: string; motif_sans_plan: string | null;
    issue: FicheSuites["issue"]; suivi: boolean | null; suivi_le: string | null; cloture_le: Date | null; cloture_nom: string | null;
    cree_le: Date; cree_nom: string;
  }[]>`
    select p.id, p.statut, p.echeance, p.relances, p.prolongation_jours, p.prolongation_motif, p.prolonge_le,
           nullif(concat_ws(' ', x.prenom, x.nom), '') as prolonge_nom, p.evaluateur_id, concat_ws(' ', v.prenom, v.nom) as evaluateur_nom,
           p.motif_sans_plan, p.issue, p.suivi, p.suivi_le, p.cloture_le, nullif(concat_ws(' ', k.prenom, k.nom), '') as cloture_nom,
           p.cree_le, concat_ws(' ', c.prenom, c.nom) as cree_nom
    from plan_actions p
    join compte v on v.id = p.evaluateur_id join compte c on c.id = p.cree_par
    left join compte x on x.id = p.prolonge_par left join compte k on k.id = p.cloture_par
    where p.rapport_id = ${rapportId}`;
  if (!p) return null;
  const courriers = await sql<{
    id: string; nature: NatureCourrier; document_id: string; document_numero: string; document_etat: string; document_annule: boolean;
    pj_id: string | null; pj_numero: string | null; pj_etat: string | null; signature_requise: boolean;
    signee_le: string | null; signee_prenom: string | null; signee_nom: string | null;
    envoye_le: string | null; canal: Canal | null; envoye_prenom: string | null; envoye_nom: string | null;
    recu_le: string | null; recu_prenom: string | null; recu_nom: string | null; cree_le: Date; cree_prenom: string | null; cree_nom: string;
  }[]>`
    select l.id, l.nature, d.id as document_id, d.numero as document_numero, d.etat as document_etat, d.annule_le is not null as document_annule,
           j.id as pj_id, j.numero as pj_numero, j.etat as pj_etat, l.signature_requise,
           l.signee_le, s.prenom as signee_prenom, s.nom as signee_nom, l.envoye_le, l.canal, e.prenom as envoye_prenom, e.nom as envoye_nom,
           l.recu_le, r.prenom as recu_prenom, r.nom as recu_nom, l.cree_le, c.prenom as cree_prenom, c.nom as cree_nom
    from courrier_inspection l
    join document d on d.id = l.document_id left join document j on j.id = l.piece_jointe_id
    join compte c on c.id = l.cree_par left join compte s on s.id = l.signee_par
    left join compte e on e.id = l.envoye_par left join compte r on r.id = l.recu_note_par
    where l.plan_id = ${p.id} order by l.cree_le`;
  const reponses = await sql<{
    id: string; numero: number; recue_le: string; canal: Canal; dans_le_delai: boolean; saisie_le: Date; saisie_nom: string;
    evaluee_le: Date | null; evaluee_nom: string | null; issue: "acceptee" | "complement" | null;
  }[]>`
    select r.id, r.numero, r.recue_le, r.canal, r.dans_le_delai, r.saisie_le, concat_ws(' ', s.prenom, s.nom) as saisie_nom,
           r.evaluee_le, nullif(concat_ws(' ', e.prenom, e.nom), '') as evaluee_nom, r.issue
    from reponse_plan r join compte s on s.id = r.saisie_par left join compte e on e.id = r.evaluee_par
    where r.plan_id = ${p.id} order by r.numero`;
  const actions = await sql<(Omit<ActionSuite, "ecartId" | "motifAvis" | "avisLe" | "avisPar"> & {
    reponse_id: string; ecart_id: string; motif_avis: string | null; avis_le: Date | null; avis_nom: string | null;
  })[]>`
    select a.id, a.reponse_id, r.numero as reponse, a.ecart_id, a.cause, a.correction, a.action, a.responsable, a.echeance, a.preuve,
           a.avis, a.motif_avis, a.avis_le, nullif(concat_ws(' ', c.prenom, c.nom), '') as avis_nom
    from action_plan a join reponse_plan r on r.id = a.reponse_id left join compte c on c.id = a.avis_par
    where r.plan_id = ${p.id}`;
  return {
    id: p.id,
    statut: p.statut,
    echeance: p.echeance,
    relances: p.relances,
    prolongation: p.prolongation_jours
      ? { jours: p.prolongation_jours, motif: p.prolongation_motif!, le: p.prolonge_le!, par: p.prolonge_nom ?? "—" }
      : null,
    evaluateur: { id: p.evaluateur_id, nom: p.evaluateur_nom },
    motifSansPlan: p.motif_sans_plan,
    issue: p.issue,
    suivi: p.suivi,
    suiviLe: p.suivi_le,
    cloture: p.cloture_le ? { le: p.cloture_le, par: p.cloture_nom ?? "—" } : null,
    creeLe: p.cree_le,
    creePar: p.cree_nom,
    courriers: courriers.map((l) => ({
      id: l.id,
      nature: l.nature,
      titre: LIBELLES_COURRIER[l.nature],
      document: { id: l.document_id, numero: l.document_numero, etat: l.document_annule ? "annule" : l.document_etat },
      pieceJointe: l.pj_id ? { id: l.pj_id, numero: l.pj_numero!, etat: l.pj_etat! } : null,
      signatureRequise: l.signature_requise,
      signee: l.signee_le ? { le: l.signee_le, par: nomDe(l.signee_prenom, l.signee_nom) } : null,
      envoi: l.envoye_le ? { le: l.envoye_le, canal: l.canal!, par: nomDe(l.envoye_prenom, l.envoye_nom) } : null,
      recu: l.recu_le ? { le: l.recu_le, par: nomDe(l.recu_prenom, l.recu_nom) } : null,
      creeLe: l.cree_le,
      creePar: nomDe(l.cree_prenom, l.cree_nom),
    })),
    reponses: reponses.map((r) => ({
      id: r.id,
      numero: r.numero,
      recueLe: r.recue_le,
      canal: r.canal,
      dansLeDelai: r.dans_le_delai,
      saisieLe: r.saisie_le,
      saisiePar: r.saisie_nom,
      evaluee: r.evaluee_le ? { le: r.evaluee_le, par: r.evaluee_nom ?? "—", issue: r.issue! } : null,
      actions: actions
        .filter((a) => a.reponse_id === r.id)
        .map((a) => ({
          id: a.id,
          ecartId: a.ecart_id,
          reponse: a.reponse,
          cause: a.cause,
          correction: a.correction,
          action: a.action,
          responsable: a.responsable,
          echeance: a.echeance,
          preuve: a.preuve,
          avis: a.avis,
          motifAvis: a.motif_avis,
          avisLe: a.avis_le,
          avisPar: a.avis_nom,
        })),
    })),
  };
}

export type ResumeSuites = { statut: StatutPlan; echeance: string | null };

/** État des suites d'une mission, par établissement (fiche de la mission). */
export async function resumeSuites(sql: Executeur, missionId: string): Promise<Map<string, ResumeSuites>> {
  const l = await sql<(ResumeSuites & { etablissement_id: string })[]>`
    select r.etablissement_id, p.statut, p.echeance
    from plan_actions p join rapport_inspection r on r.id = p.rapport_id where r.mission_id = ${missionId}`;
  return new Map(l.map(({ etablissement_id, ...x }) => [etablissement_id, x]));
}

// ─── Valeurs des lettres ───────────────────────────────────────────────────

type EcartLu = { id: string; numero: number; gravite: Gravite; constat: string; texte: string; article: string };

async function ecartsDuRapport(tx: Executeur, rapportId: string): Promise<(EcartLu & { code: string })[]> {
  const l = await tx<EcartLu[]>`
    select e.id, e.numero, e.gravite, e.constat, coalesce(t.libelle, e.texte) as texte, e.article
    from ecart_inspection e left join nomenclature t on t.liste = 'texte_reference' and t.code = e.texte
    where e.rapport_id = ${rapportId}`;
  const codes = codesEcarts(l);
  return trierEcarts(l).map((e) => ({ ...e, code: codes.get(e.id)! }));
}

const un = (s: string) => s.replace(/\s+/g, " ").trim();

/** Valeurs de l'inspection, du rapport et de l'établissement, pour les modèles des lettres. */
export async function valeursSuites(
  tx: Tx,
  ctx: ContexteSuites,
  f: FicheMission,
  e: EtablissementMission,
  rapportId: string,
  ajouts: Partial<Record<Champ, string>>,
): Promise<Partial<Record<Champ, string>>> {
  const p = f.parametre.parametre;
  const [r] = await tx<{ conclusion: string; niveau_risque: string; observations: string; motivation: string; approuve_le: Date | null; approuve_nom: string | null }[]>`
    select r.conclusion, r.niveau_risque, r.observations, r.motivation, r.approuve_le, nullif(concat_ws(' ', a.prenom, a.nom), '') as approuve_nom
    from rapport_inspection r left join compte a on a.id = r.approuve_par where r.id = ${rapportId}`;
  const ecarts = await ecartsDuRapport(tx, rapportId);
  const compte = (g: Gravite) => ecarts.filter((x) => x.gravite === g).length;
  const fin = await finInspection(tx, f, e.id, ctx.fuseau);
  const d = delaisPlan(p.plan, e.categorie);
  const site = (await presencesEtDocuments(tx, f.id)).get(e.id) ?? { presences: [], documents: [] };
  const presents = (["ouverture", "cloture"] as const)
    .map((r) => [r, site.presences.filter((x) => x.reunion === r)] as const)
    .filter(([, l]) => l.length)
    .map(([r, l]) => `${r === "ouverture" ? "Ouverture" : "Clôture"} : ${l.map((x) => `${x.nom}, ${x.qualite} (${LIBELLES_PARTIE[x.partie].toLowerCase()})`).join(" ; ")}`);
  const principal = f.equipe[0]?.nom ?? "";
  return {
    ...(await valeursEtablissement(tx, e.id)),
    "inspection.reference": f.reference,
    "inspection.type": f.type_libelle,
    "inspection.dates": f.debut === f.fin ? `le ${formatDate(f.debut)}` : `du ${formatDate(f.debut)} au ${formatDate(f.fin)}`,
    "inspection.fin": formatDate(fin),
    "inspection.inspecteurs": f.equipe.map((x, i) => (i === 0 ? `${x.nom} (inspecteur principal)` : x.nom)).join(", "),
    "inspection.inspecteur_principal": principal,
    "rapport.conclusion": p.conclusions.find((c) => c.code === r!.conclusion)?.libelle ?? r!.conclusion,
    "rapport.suite": p.statuts.find((s) => s.conclusion === r!.conclusion)?.suite ?? "",
    "rapport.niveau_risque": p.risque.niveaux.find((n) => n.code === r!.niveau_risque)?.libelle ?? r!.niveau_risque,
    "rapport.observations": r!.observations,
    "rapport.motivation": r!.motivation,
    "rapport.ecarts": ecarts.length
      ? ecarts.map((x) => `${x.code} — ${LIBELLES_GRAVITE[x.gravite]} — ${un(x.constat)} (${x.texte}${x.article ? `, ${x.article}` : ""})`).join("\n")
      : "Aucun écart relevé.",
    "rapport.nombre_ecarts": GRAVITES.map((g) => `${compte(g)} ${LIBELLES_GRAVITE[g].toLowerCase()}${compte(g) > 1 ? "s" : ""}`).join(", "),
    "rapport.presents": presents.length ? presents.join("\n") : "Liste de présence non relevée sur la tablette.",
    "rapport.documents": site.documents.length
      ? site.documents
          .map((x) => `${un(x.intitule)} — ${x.etat ? LIBELLES_ETAT_DOCUMENT[x.etat.etat].toLowerCase() : "en attente"}${x.etat?.observation ? ` : ${un(x.etat.observation)}` : ""}`)
          .join("\n")
      : "Aucun document demandé sur site.",
    "rapport.approuve_le": r!.approuve_le ? formatDate(aujourdhui(r!.approuve_le, ctx.fuseau)) : "",
    "rapport.approuve_par": r!.approuve_nom ?? "",
    "plan.reponse_jours": String(d.reponse),
    "plan.complement_jours": String(d.complement),
    ...ajouts,
  };
}

// ─── Gestes ────────────────────────────────────────────────────────────────

const ids = (f: FicheMission) => f.equipe.map((x) => x.id);

type Charge = { f: FicheMission; p: Parametre; e: EtablissementMission; rapportId: string };

async function charger(ctx: ContexteSuites, reference: string, etablissementId: string): Promise<Charge> {
  if (!peutVoirInspection(ctx.compte)) throw new Introuvable();
  const f = await ficheMission(ctx.sql, reference);
  if (!f) throw new Introuvable();
  const e = f.etablissements.find((x) => x.id === etablissementId);
  if (!e) throw new Introuvable();
  const [r] = await ctx.sql<{ id: string }[]>`select id from rapport_inspection where mission_id = ${f.id} and etablissement_id = ${e.id}`;
  if (!r) throw new ErreurMetier("Le rapport de cet établissement n'est pas encore ouvert.");
  return { f, p: f.parametre.parametre, e, rapportId: r.id };
}

type PlanVerrouille = { id: string; statut: StatutPlan; echeance: string | null; relances: number; prolongation_jours: number | null; evaluateur_id: string; cloture_preparee: boolean };

async function verrouillerPlan(tx: Tx, rapportId: string, attendus: readonly StatutPlan[]): Promise<PlanVerrouille> {
  const [p] = await tx<PlanVerrouille[]>`
    select id, statut, echeance, relances, prolongation_jours, evaluateur_id,
           exists (select 1 from courrier_inspection l where l.plan_id = plan_actions.id and l.nature = 'cloture') as cloture_preparee
    from plan_actions where rapport_id = ${rapportId} for update`;
  if (!p) throw new ErreurMetier("La lettre de transmission n'est pas encore préparée : rechargez la page.");
  if (!attendus.includes(p.statut)) throw new ErreurMetier("Le plan d'actions a changé entre-temps : rechargez la page avant d'agir.");
  return p;
}

/** Le plan sans verrou, pour vérifier un droit qui dépend de l'évaluateur désigné. */
async function evaluateurDe(sql: Executeur, rapportId: string): Promise<string> {
  const [p] = await sql<{ evaluateur_id: string }[]>`select evaluateur_id from plan_actions where rapport_id = ${rapportId}`;
  if (!p) throw new ErreurMetier("La lettre de transmission n'est pas encore préparée : rechargez la page.");
  return p.evaluateur_id;
}

const trace = (ctx: ContexteSuites, rapportId: string, f: FicheMission, e: EtablissementMission, details: Record<string, unknown>): Evenement => ({
  action: "inspection",
  compteId: ctx.compte.id,
  adresseIp: ctx.adresseIp ?? null,
  entite: "rapport_inspection",
  entiteId: rapportId,
  details: { reference: f.reference, etablissement: e.nom, ...details },
});

export async function dossierDeMission(tx: Tx, missionId: string): Promise<string> {
  const [m] = await tx<{ dossier_id: string | null }[]>`select dossier_id from mission where id = ${missionId}`;
  if (!m?.dossier_id) throw new ErreurMetier("Cette mission n'a pas de dossier : elle n'est pas validée.");
  return m.dossier_id;
}

export async function exigerModeles(sql: Executeur, codes: string[]) {
  const absents = await modelesAbsents(sql, codes);
  if (absents.length) {
    throw new ErreurMetier(
      `Modèle de document manquant (${absents.join(", ")}) : publiez-le dans Paramétrage → Modèles de documents, fonction Inspection, puis recommencez.`,
    );
  }
}

const demande = (ctx: ContexteSuites, dossierId: string, modeleCode: string, complements: Partial<Record<Champ, string>>) => ({
  pays: ctx.pays,
  dossierId,
  modeleCode,
  compteId: ctx.compte.id,
  jour: ctx.jour,
  origine: ctx.origine,
  complements,
});

/** Documents demandés par un geste : leurs PDF sont à produire après la réponse. */
export type Produits = { documents: string[] };

/**
 * Prépare la lettre de transmission et le rapport joint (rapport approuvé) :
 * le plan d'actions s'ouvre, l'inspecteur principal en est l'évaluateur par défaut.
 */
export async function preparerTransmission(ctx: ContexteSuites, reference: string, etablissementId: string): Promise<Produits> {
  const { f, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutConduireSuites(ctx.compte, ids(f))) throw new Introuvable();
  await exigerModeles(ctx.sql, [MODELES_SUITES.rapport, MODELES_SUITES.transmission]);
  return ctx.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`plan:${rapportId}`}))`;
    const [r] = await tx<{ statut: string }[]>`select statut from rapport_inspection where id = ${rapportId} for update`;
    if (r!.statut !== "approuve") throw new ErreurMetier(r!.statut === "diffuse" ? "Le rapport est déjà transmis." : "Le rapport n'est pas encore approuvé.");
    const [deja] = await tx`select 1 from plan_actions where rapport_id = ${rapportId}`;
    if (deja) throw new ErreurMetier("La lettre de transmission est déjà préparée : rechargez la page.");
    const [plan] = await tx<{ id: string }[]>`
      insert into plan_actions (rapport_id, evaluateur_id, cree_par) values (${rapportId}, ${f.equipe[0]!.id}, ${ctx.compte.id}) returning id`;
    const dossierId = await dossierDeMission(tx, f.id);
    const v = await valeursSuites(tx, ctx, f, e, rapportId, {});
    const dr = await demanderDocument(tx, demande(ctx, dossierId, MODELES_SUITES.rapport, v));
    const dl = await demanderDocument(tx, demande(ctx, dossierId, MODELES_SUITES.transmission, v));
    await tx`
      insert into courrier_inspection (plan_id, nature, document_id, piece_jointe_id, signature_requise, cree_par, prepare_le)
      values (${plan!.id}, 'transmission', ${dl.id}, ${dr.id}, true, ${ctx.compte.id}, ${ctx.jour})`;
    await journaliser(tx, [dr.evenement, dl.evenement, trace(ctx, rapportId, f, e, { operation: "transmission_preparee", lettre: dl.numero, rapport: dr.numero })]);
    return { documents: [dr.id, dl.id] };
  });
}

const schemaJour = (quoi: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `Indiquez ${quoi}.`);

async function courrierDuPlan(tx: Tx, planId: string, courrierId: string) {
  if (!z.uuid().safeParse(courrierId).success) throw new Introuvable();
  const [l] = await tx<{ id: string; nature: NatureCourrier; signature_requise: boolean; signee_le: string | null; envoye_le: string | null; recu_le: string | null; prepare_le: string }[]>`
    select id, nature, signature_requise, signee_le, envoye_le, recu_le, prepare_le from courrier_inspection
    where id = ${courrierId} and plan_id = ${planId} for update`;
  if (!l) throw new ErreurMetier("Cette lettre n'est plus au dossier : rechargez la page.");
  return l;
}

/**
 * Le directeur général atteste avoir signé la lettre (signature manuscrite,
 * V1) : sa date, ni future ni antérieure à la lettre.
 */
export async function attesterSignature(ctx: ContexteSuites, reference: string, etablissementId: string, courrierId: string, brut: unknown): Promise<void> {
  const { f, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutSignerCourrierInspection(ctx.compte)) throw new Introuvable();
  const s = z.object({ le: schemaJour("la date de la signature") }).safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  if (s.data.le > ctx.jour) throw new ErreurMetier("La date de la signature ne peut pas être dans le futur.");
  await ctx.sql.begin(async (tx) => {
    const p = await verrouillerPlan(tx, rapportId, ["transmission", "attente", "evaluation", "complement", "accepte"]);
    const l = await courrierDuPlan(tx, p.id, courrierId);
    if (!l.signature_requise) throw new ErreurMetier("Cette lettre ne se signe pas.");
    if (l.signee_le) throw new ErreurMetier("La signature de cette lettre est déjà inscrite.");
    if (s.data.le < l.prepare_le) throw new ErreurMetier("La lettre ne peut pas être signée avant d'avoir été préparée.");
    await tx`update courrier_inspection set signee_le = ${s.data.le}, signee_par = ${ctx.compte.id} where id = ${l.id}`;
    await journaliser(tx, trace(ctx, rapportId, f, e, { operation: "courrier_signe", courrier: l.nature, le: s.data.le }));
  });
}

const schemaEnvoi = z.object({
  envoye_le: schemaJour("la date d'envoi"),
  canal: z.enum(CANAUX, { error: "Indiquez comment la lettre est partie." }),
  recu_le: schemaJour("la date de réception").nullable().default(null),
});

/**
 * Envoi de la lettre de transmission signée : le rapport est diffusé. La
 * réception peut s'inscrire dans le même geste (remise en main propre).
 */
export async function envoyerTransmission(ctx: ContexteSuites, reference: string, etablissementId: string, brut: unknown): Promise<void> {
  const { f, p: reglages, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutConduireSuites(ctx.compte, ids(f))) throw new Introuvable();
  const s = schemaEnvoi.safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  const x = s.data;
  if (x.envoye_le > ctx.jour || (x.recu_le && x.recu_le > ctx.jour)) throw new ErreurMetier("Une date ne peut pas être dans le futur.");
  if (x.recu_le && x.recu_le < x.envoye_le) throw new ErreurMetier("La lettre ne peut pas être reçue avant d'être envoyée.");
  await ctx.sql.begin(async (tx) => {
    const p = await verrouillerPlan(tx, rapportId, ["transmission"]);
    const [l] = await tx<{ id: string; signee_le: string | null; envoye_le: string | null }[]>`
      select id, signee_le, envoye_le from courrier_inspection where plan_id = ${p.id} and nature = 'transmission' for update`;
    if (!l!.signee_le) throw new ErreurMetier("La lettre attend la signature du directeur général.");
    if (l!.envoye_le) throw new ErreurMetier("L'envoi de la lettre est déjà inscrit.");
    if (x.envoye_le < l!.signee_le) throw new ErreurMetier("La lettre ne peut pas partir avant d'être signée.");
    await tx`update courrier_inspection set envoye_le = ${x.envoye_le}, canal = ${x.canal}, envoye_par = ${ctx.compte.id} where id = ${l!.id}`;
    await tx`update rapport_inspection set statut = 'diffuse' where id = ${rapportId}`;
    await inscrireEtapeRapport(tx, rapportId, "diffusion", ctx.compte.id);
    const evts: Evenement[] = [trace(ctx, rapportId, f, e, { operation: "rapport_diffuse", le: x.envoye_le, canal: x.canal })];
    if (x.recu_le) evts.push(await inscrireReception(tx, ctx, reglages, e, p.id, l!.id, x.recu_le, rapportId, f));
    await journaliser(tx, [...evts, ...(await avancerMission(tx, f.id, auteur(ctx)))]);
  });
}

async function inscrireReception(
  tx: Tx,
  ctx: ContexteSuites,
  p: Parametre,
  e: EtablissementMission,
  planId: string,
  courrierId: string,
  le: string,
  rapportId: string,
  f: FicheMission,
): Promise<Evenement> {
  const echeance = echeanceApres(le, delaisPlan(p.plan, e.categorie).reponse);
  await tx`update courrier_inspection set recu_le = ${le}, recu_note_par = ${ctx.compte.id} where id = ${courrierId}`;
  await tx`update plan_actions set statut = 'attente', echeance = ${echeance} where id = ${planId}`;
  return trace(ctx, rapportId, f, e, { operation: "accuse_reception", le, echeance });
}

/** Accusé de réception de la lettre de transmission : le délai de réponse court. */
export async function accuserReception(ctx: ContexteSuites, reference: string, etablissementId: string, brut: unknown): Promise<void> {
  const { f, p: reglages, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutConduireSuites(ctx.compte, ids(f))) throw new Introuvable();
  const s = z.object({ recu_le: schemaJour("la date de réception") }).safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  if (s.data.recu_le > ctx.jour) throw new ErreurMetier("La date de réception ne peut pas être dans le futur.");
  await ctx.sql.begin(async (tx) => {
    const p = await verrouillerPlan(tx, rapportId, ["transmission"]);
    const [l] = await tx<{ id: string; envoye_le: string | null }[]>`
      select id, envoye_le from courrier_inspection where plan_id = ${p.id} and nature = 'transmission' for update`;
    if (!l!.envoye_le) throw new ErreurMetier("Inscrivez d'abord l'envoi de la lettre.");
    if (s.data.recu_le < l!.envoye_le) throw new ErreurMetier("La lettre ne peut pas être reçue avant d'être envoyée.");
    await journaliser(tx, await inscrireReception(tx, ctx, reglages, e, p.id, l!.id, s.data.recu_le, rapportId, f));
  });
}

/** Désigner l'évaluateur du plan : un inspecteur de l'équipe. */
export async function designerEvaluateur(ctx: ContexteSuites, reference: string, etablissementId: string, compteId: string): Promise<void> {
  const { f, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutConduireSuites(ctx.compte, ids(f))) throw new Introuvable();
  if (!ids(f).includes(compteId)) throw new ErreurMetier("L'évaluateur est un inspecteur de l'équipe de la mission.");
  await ctx.sql.begin(async (tx) => {
    const p = await verrouillerPlan(tx, rapportId, ["transmission", "attente", "evaluation", "complement", "accepte"]);
    if (p.evaluateur_id === compteId) throw new ErreurMetier("Cet inspecteur est déjà l'évaluateur.");
    await tx`update plan_actions set evaluateur_id = ${compteId} where id = ${p.id}`;
    await journaliser(tx, trace(ctx, rapportId, f, e, { operation: "evaluateur_designe", avant: p.evaluateur_id, apres: compteId }));
  });
}

const enAttente = ["attente", "complement"] as const;

function pasDeCloture(p: PlanVerrouille) {
  if (p.cloture_preparee) throw new ErreurMetier("La lettre de clôture est préparée : le plan d'actions ne change plus.");
}

/** Délai supplémentaire demandé par l'établissement : une fois, plafonné, motivé. */
export async function accorderProlongation(ctx: ContexteSuites, reference: string, etablissementId: string, brut: unknown): Promise<string> {
  const { f, p: reglages, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutConduireSuites(ctx.compte, ids(f))) throw new Introuvable();
  const s = z.object({ jours: z.coerce.number(), motif: z.string().trim().max(2000, "Motif : 2 000 caractères au plus.") }).safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  return ctx.sql.begin(async (tx) => {
    const p = await verrouillerPlan(tx, rapportId, enAttente);
    pasDeCloture(p);
    const refus = controlerProlongation(reglages.plan, s.data.jours, s.data.motif, p.prolongation_jours !== null);
    if (refus) throw new ErreurMetier(refus);
    const echeance = echeanceApres(p.echeance!, s.data.jours);
    await tx`
      update plan_actions set prolongation_jours = ${s.data.jours}, prolongation_motif = ${s.data.motif}, prolonge_le = now(),
        prolonge_par = ${ctx.compte.id}, echeance = ${echeance}
      where id = ${p.id}`;
    await journaliser(tx, trace(ctx, rapportId, f, e, { operation: "prolongation", jours: s.data.jours, motif: s.data.motif, echeance: { avant: p.echeance, apres: echeance } }));
    return echeance;
  });
}

const schemaEnvoiSimple = z.object({
  envoye_le: schemaJour("la date d'envoi"),
  canal: z.enum(CANAUX, { error: "Indiquez comment la lettre est partie." }),
});

/** Relance d'un établissement en retard : lettre de relance envoyée, nouvelle échéance. */
export async function relancer(ctx: ContexteSuites, reference: string, etablissementId: string, brut: unknown): Promise<Produits> {
  const { f, p: reglages, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutConduireSuites(ctx.compte, ids(f))) throw new Introuvable();
  const s = schemaEnvoiSimple.safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  if (s.data.envoye_le > ctx.jour) throw new ErreurMetier("La date d'envoi ne peut pas être dans le futur.");
  await exigerModeles(ctx.sql, [MODELES_SUITES.relance]);
  return ctx.sql.begin(async (tx) => {
    const p = await verrouillerPlan(tx, rapportId, enAttente);
    pasDeCloture(p);
    if (ctx.jour <= p.echeance!) throw new ErreurMetier(`L'échéance du ${formatDate(p.echeance)} n'est pas dépassée : la relance attendra.`);
    if (s.data.envoye_le <= p.echeance!) throw new ErreurMetier("Une relance part après l'échéance.");
    const echeance = echeanceApres(s.data.envoye_le, reglages.plan.relance_jours);
    await tx`update plan_actions set relances = relances + 1, echeance = ${echeance} where id = ${p.id}`;
    const dossierId = await dossierDeMission(tx, f.id);
    const v = await valeursSuites(tx, ctx, f, e, rapportId, { "plan.echeance": formatDate(echeance), "plan.relances": String(p.relances + 1) });
    const d = await demanderDocument(tx, demande(ctx, dossierId, MODELES_SUITES.relance, v));
    await tx`
      insert into courrier_inspection (plan_id, nature, document_id, signature_requise, envoye_le, canal, envoye_par, cree_par, prepare_le)
      values (${p.id}, 'relance', ${d.id}, false, ${s.data.envoye_le}, ${s.data.canal}, ${ctx.compte.id}, ${ctx.compte.id}, ${ctx.jour})`;
    await journaliser(tx, [d.evenement, trace(ctx, rapportId, f, e, { operation: "relance", lettre: d.numero, le: s.data.envoye_le, canal: s.data.canal, echeance })]);
    return { documents: [d.id] };
  });
}

async function ecartsEtActions(tx: Executeur, rapportId: string, planId: string) {
  const ecarts = await ecartsDuRapport(tx, rapportId);
  const actions = await tx<{ id: string; ecart_id: string; reponse: number; avis: Avis | null; echeance: string | null }[]>`
    select a.id, a.ecart_id, r.numero as reponse, a.avis, a.echeance
    from action_plan a join reponse_plan r on r.id = a.reponse_id where r.plan_id = ${planId}`;
  return { ecarts, actions };
}

/**
 * Réponse de l'établissement, reçue hors plateforme et saisie par
 * l'inspection : numérotée, dans le délai ou non, des actions par écart
 * encore ouvert. Le plan passe à l'évaluation.
 */
export async function saisirReponse(ctx: ContexteSuites, reference: string, etablissementId: string, brut: unknown): Promise<number> {
  const { f, p: reglages, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutSaisirReponsePlan(ctx.compte, ids(f), await evaluateurDe(ctx.sql, rapportId))) throw new Introuvable();
  return ctx.sql.begin(async (tx) => {
    const p = await verrouillerPlan(tx, rapportId, enAttente);
    pasDeCloture(p);
    const { ecarts, actions } = await ecartsEtActions(tx, rapportId, p.id);
    const etats = etatsEcarts(reglages.plan, ecarts, actions.map((a) => ({ ecartId: a.ecart_id, reponse: a.reponse, avis: a.avis })));
    const ouverts = new Set(ecartsOuverts(etats));
    // Un mineur dispensé peut aussi recevoir une correction.
    const admis = new Map(ecarts.filter((x) => ouverts.has(x.id) || etats.get(x.id) === "sans_action").map((x) => [x.id, { code: x.code, gravite: x.gravite }]));
    const [dernier] = await tx<{ le: string }[]>`
      select greatest(max(recu_le), max(envoye_le)) as le from courrier_inspection where plan_id = ${p.id} and nature in ('transmission', 'relance', 'complement')`;
    const c = controlerReponse(reglages.plan, brut, { jour: ctx.jour, recuDepuis: dernier!.le, ouverts: admis });
    if (!c.ok) throw new ErreurMetier(c.erreur);
    const [n] = await tx<{ n: number }[]>`select coalesce(max(numero), 0)::int + 1 as n from reponse_plan where plan_id = ${p.id}`;
    const [r] = await tx<{ id: string }[]>`
      insert into reponse_plan (plan_id, numero, recue_le, canal, dans_le_delai, saisie_par)
      values (${p.id}, ${n!.n}, ${c.recue_le}, ${c.canal}, ${c.recue_le <= p.echeance!}, ${ctx.compte.id}) returning id`;
    for (const a of c.actions) {
      await tx`
        insert into action_plan (reponse_id, ecart_id, cause, correction, action, responsable, echeance, preuve)
        values (${r!.id}, ${a.ecart}, ${a.cause}, ${a.correction}, ${a.action}, ${a.responsable}, ${a.echeance}, ${a.preuve})`;
    }
    await tx`update plan_actions set statut = 'evaluation' where id = ${p.id}`;
    await journaliser(tx, [
      trace(ctx, rapportId, f, e, {
        operation: "reponse_recue",
        reponse: n!.n,
        recue_le: c.recue_le,
        canal: c.canal,
        dans_le_delai: c.recue_le <= p.echeance!,
        actions: c.actions.length,
      }),
      ...(await avancerMission(tx, f.id, auteur(ctx))),
    ]);
    return n!.n;
  });
}

async function reponseEnCours(tx: Tx, planId: string) {
  const [r] = await tx<{ id: string; numero: number }[]>`
    select id, numero from reponse_plan where plan_id = ${planId} and evaluee_le is null order by numero desc limit 1 for update`;
  if (!r) throw new ErreurMetier("Aucune réponse n'attend d'évaluation : rechargez la page.");
  return r;
}

/** Avis de l'évaluateur sur une action de la réponse en cours (modifiable jusqu'à la fin de l'évaluation). */
export async function donnerAvis(ctx: ContexteSuites, reference: string, etablissementId: string, actionId: string, brut: unknown): Promise<void> {
  const { f, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutEvaluerPlan(ctx.compte, await evaluateurDe(ctx.sql, rapportId))) throw new Introuvable();
  if (!z.uuid().safeParse(actionId).success) throw new Introuvable();
  const c = controlerAvis(brut);
  if (!c.ok) throw new ErreurMetier(c.erreur);
  await ctx.sql.begin(async (tx) => {
    const p = await verrouillerPlan(tx, rapportId, ["evaluation"]);
    if (p.evaluateur_id !== ctx.compte.id) throw new Introuvable();
    const r = await reponseEnCours(tx, p.id);
    const [a] = await tx<{ id: string; ecart_id: string; avis: Avis | null }[]>`
      select id, ecart_id, avis from action_plan where id = ${actionId} and reponse_id = ${r.id} for update`;
    if (!a) throw new ErreurMetier("Cette action n'est pas dans la réponse à évaluer : rechargez la page.");
    await tx`update action_plan set avis = ${c.avis}, motif_avis = ${c.motif}, avis_le = now(), avis_par = ${ctx.compte.id} where id = ${a.id}`;
    await journaliser(tx, trace(ctx, rapportId, f, e, { operation: "avis_action", action: a.id, ecart: a.ecart_id, reponse: r.numero, avis: { avant: a.avis, apres: c.avis }, motif: c.motif }));
  });
}

/**
 * Fin de l'évaluation d'une réponse : chaque action a son avis. Plan accepté
 * si plus aucun écart n'attend ; sinon, demande d'information complémentaire
 * envoyée (date et canal), nouvelle échéance.
 */
export async function terminerEvaluation(ctx: ContexteSuites, reference: string, etablissementId: string, brut: unknown): Promise<{ issue: "acceptee" | "complement" } & Produits> {
  const { f, p: reglages, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutEvaluerPlan(ctx.compte, await evaluateurDe(ctx.sql, rapportId))) throw new Introuvable();
  return ctx.sql.begin(async (tx) => {
    const p = await verrouillerPlan(tx, rapportId, ["evaluation"]);
    if (p.evaluateur_id !== ctx.compte.id) throw new Introuvable();
    const r = await reponseEnCours(tx, p.id);
    const { ecarts, actions } = await ecartsEtActions(tx, rapportId, p.id);
    const code = new Map(ecarts.map((x) => [x.id, x.code]));
    const sans = actions.filter((a) => a.reponse === r.numero && !a.avis).map((a) => code.get(a.ecart_id)!);
    if (sans.length) throw new ErreurMetier(`Donnez votre avis sur chaque action : ${sans.join(", ")} ${sans.length > 1 ? "attendent" : "attend"} le vôtre.`);
    const etats = etatsEcarts(reglages.plan, ecarts, actions.map((a) => ({ ecartId: a.ecart_id, reponse: a.reponse, avis: a.avis })));
    const issue = issueEvaluation(etats);
    await tx`update reponse_plan set evaluee_le = now(), evaluee_par = ${ctx.compte.id}, issue = ${issue} where id = ${r.id}`;
    if (issue === "acceptee") {
      await tx`update plan_actions set statut = 'accepte', echeance = null where id = ${p.id}`;
      await journaliser(tx, [trace(ctx, rapportId, f, e, { operation: "evaluation_terminee", reponse: r.numero, issue }), ...(await avancerMission(tx, f.id, auteur(ctx)))]);
      return { issue, documents: [] };
    }
    const s = schemaEnvoiSimple.safeParse(brut);
    if (!s.success) throw new ErreurMetier("Des écarts restent à compléter : indiquez la date d'envoi et le canal de la demande d'information complémentaire.");
    if (s.data.envoye_le > ctx.jour) throw new ErreurMetier("La date d'envoi ne peut pas être dans le futur.");
    await exigerModeles(tx, [MODELES_SUITES.complement]);
    const echeance = echeanceApres(s.data.envoye_le, delaisPlan(reglages.plan, e.categorie).complement);
    await tx`update plan_actions set statut = 'complement', echeance = ${echeance} where id = ${p.id}`;
    const derniere = new Map<string, { avis: Avis | null; motif: string | null }>();
    const motifs = await tx<{ ecart_id: string; avis: Avis | null; motif_avis: string | null; numero: number }[]>`
      select a.ecart_id, a.avis, a.motif_avis, r.numero from action_plan a join reponse_plan r on r.id = a.reponse_id
      where r.plan_id = ${p.id} order by r.numero`;
    for (const m of motifs) derniere.set(m.ecart_id, { avis: m.avis, motif: m.motif_avis });
    const aCompleter = ecarts
      .filter((x) => ecartsOuverts(etats).includes(x.id))
      .map((x) => {
        const d = derniere.get(x.id);
        return d?.avis ? `${x.code} — ${LIBELLES_AVIS[d.avis]} : ${un(d.motif ?? "")}` : `${x.code} — Sans réponse : proposer une action.`;
      })
      .join("\n");
    const dossierId = await dossierDeMission(tx, f.id);
    const v = await valeursSuites(tx, ctx, f, e, rapportId, { "plan.echeance": formatDate(echeance), "plan.ecarts_a_completer": aCompleter });
    const d = await demanderDocument(tx, demande(ctx, dossierId, MODELES_SUITES.complement, v));
    await tx`
      insert into courrier_inspection (plan_id, nature, document_id, signature_requise, envoye_le, canal, envoye_par, cree_par, prepare_le)
      values (${p.id}, 'complement', ${d.id}, false, ${s.data.envoye_le}, ${s.data.canal}, ${ctx.compte.id}, ${ctx.compte.id}, ${ctx.jour})`;
    await journaliser(tx, [
      d.evenement,
      trace(ctx, rapportId, f, e, { operation: "evaluation_terminee", reponse: r.numero, issue, lettre: d.numero, le: s.data.envoye_le, canal: s.data.canal, echeance }),
      ...(await avancerMission(tx, f.id, auteur(ctx))),
    ]);
    return { issue, documents: [d.id] };
  });
}

/** Actions validées (les plus récentes par écart), pour la lettre de clôture et le suivi. */
function actionsRetenues(ecarts: { id: string; code: string }[], actions: { ecart_id: string; reponse: number; avis: Avis | null; action: string; responsable: string; echeance: string | null; correction: string }[]) {
  return ecarts.flatMap((x) => {
    const a = actions.filter((y) => y.ecart_id === x.id && y.avis === "validee").sort((u, v) => v.reponse - u.reponse)[0];
    return a ? [{ code: x.code, ...a }] : [];
  });
}

/**
 * Prépare la lettre de clôture (à signer par le directeur général) : plan
 * accepté ; ou, sur décision motivée du directeur de l'inspection, sans plan
 * accepté (pas de réponse, actions insuffisantes). Le plan ne change plus.
 */
export async function preparerCloture(ctx: ContexteSuites, reference: string, etablissementId: string, brut: unknown): Promise<Produits> {
  const { f, p: reglages, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutConduireSuites(ctx.compte, ids(f))) throw new Introuvable();
  const s = z.object({ motif: z.string().trim().max(2000, "Motif : 2 000 caractères au plus.").default("") }).safeParse(brut ?? {});
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  await exigerModeles(ctx.sql, [MODELES_SUITES.cloture]);
  return ctx.sql.begin(async (tx) => {
    const p = await verrouillerPlan(tx, rapportId, ["attente", "evaluation", "complement", "accepte"]);
    pasDeCloture(p);
    let motif: string | null = null;
    if (p.statut !== "accepte") {
      if (!peutApprouverRapport(ctx.compte)) throw new ErreurMetier("Le plan d'actions n'est pas accepté : seul le directeur de l'inspection peut clore sans plan accepté.");
      if (s.data.motif.length < 3) throw new ErreurMetier("Le plan d'actions n'est pas accepté : motivez la clôture (pas de réponse, actions insuffisantes…).");
      motif = s.data.motif;
      await tx`update plan_actions set motif_sans_plan = ${motif} where id = ${p.id}`;
    }
    const { ecarts } = await ecartsEtActions(tx, rapportId, p.id);
    const actions = await tx<{ ecart_id: string; reponse: number; avis: Avis | null; action: string; responsable: string; echeance: string | null; correction: string }[]>`
      select a.ecart_id, r.numero as reponse, a.avis, a.action, a.responsable, a.echeance, a.correction
      from action_plan a join reponse_plan r on r.id = a.reponse_id where r.plan_id = ${p.id}`;
    const retenues = actionsRetenues(ecarts, actions);
    const fin = await finInspection(tx, f, e.id, ctx.fuseau);
    const suivi = suiviPropose(reglages.plan, fin, retenues.map((a) => a.echeance));
    const dossierId = await dossierDeMission(tx, f.id);
    const v = await valeursSuites(tx, ctx, f, e, rapportId, {
      "plan.actions": retenues.length
        ? retenues
            .map((a) => (a.action ? `${a.code} — ${un(a.action)} (responsable : ${a.responsable} ; échéance : ${formatDate(a.echeance)})` : `${a.code} — ${un(a.correction)}`))
            .join("\n")
        : "Aucune action validée.",
      "plan.suivi": suivi.requis ? `Une inspection de suivi est prévue à compter du ${formatDate(suivi.le)}.` : "",
      "plan.relances": String(p.relances),
    });
    const d = await demanderDocument(tx, demande(ctx, dossierId, MODELES_SUITES.cloture, v));
    await tx`
      insert into courrier_inspection (plan_id, nature, document_id, signature_requise, cree_par, prepare_le)
      values (${p.id}, 'cloture', ${d.id}, true, ${ctx.compte.id}, ${ctx.jour})`;
    await journaliser(tx, [d.evenement, trace(ctx, rapportId, f, e, { operation: "cloture_preparee", lettre: d.numero, sans_plan_accepte: motif !== null, motif, suivi: suivi.requis })]);
    return { documents: [d.id] };
  });
}

/** Ce que la clôture proposera (inspection de suivi), pour l'écran. */
export async function suiviDuPlan(sql: Executeur, f: FicheMission, etablissementId: string, rapportId: string, fuseau: string): Promise<{ requis: boolean; le: string }> {
  const [p] = await sql<{ id: string }[]>`select id from plan_actions where rapport_id = ${rapportId}`;
  const fin = await finInspection(sql, f, etablissementId, fuseau);
  if (!p) return suiviPropose(f.parametre.parametre.plan, fin, []);
  const { ecarts } = await ecartsEtActions(sql, rapportId, p.id);
  const actions = await sql<{ ecart_id: string; reponse: number; avis: Avis | null; action: string; responsable: string; echeance: string | null; correction: string }[]>`
    select a.ecart_id, r.numero as reponse, a.avis, a.action, a.responsable, a.echeance, a.correction
    from action_plan a join reponse_plan r on r.id = a.reponse_id where r.plan_id = ${p.id}`;
  return suiviPropose(f.parametre.parametre.plan, fin, actionsRetenues(ecarts, actions).map((a) => a.echeance));
}

const schemaCloture = z.object({
  envoye_le: schemaJour("la date d'envoi de la lettre de clôture"),
  canal: z.enum(CANAUX, { error: "Indiquez comment la lettre est partie." }),
  suivi: z.boolean().default(false),
  suivi_le: schemaJour("la date de l'inspection de suivi").nullable().default(null),
});

/**
 * Clôture : la lettre signée est envoyée à l'établissement. Une inspection de
 * suivi est retenue quand une action validée dépasse le seuil des réglages
 * (elle peut l'être aussi sans cela) ; sa date est celle à partir de laquelle
 * la programmer.
 */
export async function cloturerInspection(ctx: ContexteSuites, reference: string, etablissementId: string, brut: unknown): Promise<void> {
  const { f, e, rapportId } = await charger(ctx, reference, etablissementId);
  if (!peutConduireSuites(ctx.compte, ids(f))) throw new Introuvable();
  const s = schemaCloture.safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  const x = s.data;
  if (x.envoye_le > ctx.jour) throw new ErreurMetier("La date d'envoi ne peut pas être dans le futur.");
  const propose = await suiviDuPlan(ctx.sql, f, e.id, rapportId, ctx.fuseau);
  if (propose.requis && !x.suivi) throw new ErreurMetier(`Une action validée a son échéance au-delà du ${formatDate(propose.le)} : une inspection de suivi est requise.`);
  if (x.suivi && !x.suivi_le) throw new ErreurMetier("Indiquez à partir de quand programmer l'inspection de suivi.");
  if (x.suivi && x.suivi_le! < ctx.jour) throw new ErreurMetier("L'inspection de suivi ne peut pas être prévue dans le passé.");
  await ctx.sql.begin(async (tx) => {
    const p = await verrouillerPlan(tx, rapportId, ["attente", "evaluation", "complement", "accepte"]);
    const [l] = await tx<{ id: string; signee_le: string | null; envoye_le: string | null }[]>`
      select id, signee_le, envoye_le from courrier_inspection where plan_id = ${p.id} and nature = 'cloture' for update`;
    if (!l) throw new ErreurMetier("Préparez d'abord la lettre de clôture.");
    if (!l.signee_le) throw new ErreurMetier("La lettre de clôture attend la signature du directeur général.");
    if (x.envoye_le < l.signee_le) throw new ErreurMetier("La lettre ne peut pas partir avant d'être signée.");
    const issue = p.statut === "accepte" ? "plan_accepte" : "sans_plan_accepte";
    await tx`update courrier_inspection set envoye_le = ${x.envoye_le}, canal = ${x.canal}, envoye_par = ${ctx.compte.id} where id = ${l.id}`;
    await tx`
      update plan_actions set statut = 'cloture', issue = ${issue}, suivi = ${x.suivi}, suivi_le = ${x.suivi ? x.suivi_le : null},
        echeance = null, cloture_le = now(), cloture_par = ${ctx.compte.id}
      where id = ${p.id}`;
    await journaliser(tx, [
      trace(ctx, rapportId, f, e, { operation: "inspection_close", issue, le: x.envoye_le, canal: x.canal, suivi: x.suivi, suivi_le: x.suivi ? x.suivi_le : null }),
      ...(await avancerMission(tx, f.id, auteur(ctx))),
    ]);
  });
}
