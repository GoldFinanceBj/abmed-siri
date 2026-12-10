import "server-only";
import type postgres from "postgres";
import {
  accesParDesignation,
  peutAgirPourDemandeur,
  peutAgirSurEtape,
  peutEvaluerDossier,
  peutLireDossier,
  type Compte,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import type { CodePays } from "@/lib/pays";
import { etapeDe, planifier } from "@/modules/circuits/definition";
import { feriesDuPays } from "@/modules/circuits/corbeille";
import { ajouterJoursOuvres, finDuree } from "@/modules/circuits/jours-ouvres";
import { comptesDuRole, fixerEcheanceTx, franchirTx } from "@/modules/circuits/moteur";
import { chargerFiche, ouverteDe, representantsDuDossier, type Fiche } from "@/modules/dossiers/fiche";
import {
  controlerExamen,
  controlerRapport,
  controlerReception,
  criteresExamines,
  declencheurSansEchantillons,
  gesteDeLEtape,
  gesteDuDemandeur,
  LIBELLES_GESTE,
  passageCourant,
  piecesExaminees,
  piecesSansNouvelleVersion,
  resumeQuestions,
  schemaAffectation,
  schemaDeclaration,
  schemaRendezVous,
  schemaReponse,
  verdictsDuBrouillon,
  type ConclusionExamen,
  type ConclusionExpert,
  type Controle,
  type DecisionReference,
  type Geste,
  type NatureExamen,
  type PointExamen,
  type Question,
  type Section,
  type Verdict,
} from "@/modules/homologation/instruction-regles";
import { parametreVersion } from "@/modules/homologation/parametrage";
import type { Parametre, TypeDemande } from "@/modules/homologation/regles";

// Instruction d'une demande d'homologation (lot 3, #53c). Chaque geste se
// fait à l'étape du circuit dont une suite suit son déclencheur
// (instruction-regles.ts, gesteDeLEtape) et fait franchir cette suite :
// examen de complétude, réponse du demandeur, rendez-vous et réception des
// échantillons, évaluation administrative (voie retenue), affectation aux
// experts, rapports des experts. Un type sans échantillons passe les étapes
// des échantillons de lui-même. Les questions arrêtent l'horloge jusqu'à
// l'échéance de la réponse ; au dernier passage permis, des insuffisances
// persistantes rejettent la demande.

export type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type ContexteInstruction = {
  sql: Sql;
  compte: Compte;
  jour: string;
  adresseIp?: string | null;
  /** Pays et adresse publique : une suite du circuit peut produire des documents. */
  pays?: CodePays;
  origine?: string;
};

export type Option = { code: string; libelle: string };

export type ExamenLu = {
  id: string;
  nature: NatureExamen;
  passage: number;
  verdicts: Verdict[];
  conclusion: ConclusionExamen | null;
  questions: Question[];
  echeance: string | null;
  voie: string | null;
  reference: DecisionReference | null;
  jour: string | null;
  par: string | null;
  reponse: string | null;
  jourReponse: string | null;
  reponduPar: string | null;
};

export type EchantillonLu = {
  id: string;
  rendezVous: string;
  lots: string;
  jourPris: string;
  prisPar: string;
  recuLe: string | null;
  controles: Controle[] | null;
  conforme: boolean | null;
  emplacement: string | null;
  observation: string | null;
  recuPar: string | null;
};

export type ExpertiseLue = {
  id: string;
  expertId: string;
  expert: string;
  jour: string;
  echeance: string;
  designePar: string;
  declareLe: Date | null;
  lien: boolean | null;
  declaration: string | null;
  sections: Section[];
  conclusion: ConclusionExpert | null;
  synthese: string | null;
  transmisLe: Date | null;
  jourTransmission: string | null;
  retireLe: Date | null;
  motifRetrait: string | null;
};

export type Candidat = { id: string; nom: string; charge: number; liens: number };

export type EtatInstruction = {
  fiche: Fiche;
  numero: string;
  canal: "portail" | "hors_plateforme";
  type: TypeDemande;
  parametre: Parametre;
  deposee: boolean;
  /** Geste attendu à l'étape ouverte, et si le compte peut le faire. */
  geste: Geste | null;
  peutAgir: boolean;
  passage: number;
  passagesMax: number;
  /** Examens conclus, du plus ancien au plus récent (le demandeur ne voit que ceux à questions). */
  examens: ExamenLu[];
  /** Examen en cours (brouillon) de la nature du geste : à l'agent qui peut le faire. */
  brouillon: ExamenLu | null;
  /** Points à examiner pour le geste en cours (complétude, évaluation administrative). */
  points: PointExamen[];
  /** Dernière série de questions sans réponse. */
  questionsOuvertes: ExamenLu | null;
  /** Pièces à compléter qui attendent encore une nouvelle version (réponse). */
  piecesAttendues: string[];
  echantillons: EchantillonLu[];
  /** Voie retenue à l'évaluation administrative. */
  voie: { code: string; libelle: string; reference: DecisionReference | null } | null;
  /** Agents : toutes les désignations ; un expert : la sienne ; le demandeur : aucune. */
  expertises: ExpertiseLue[];
  maExpertise: ExpertiseLue | null;
  candidats: Candidat[];
  autorites: Option[];
  motifs: Option[];
};

export type LigneHomologation = {
  parametre_id: string; type_code: string; canal: "portail" | "hors_plateforme"; depose_le: string | null;
  organisation_id: string | null; demandeur_id: string | null;
};

export async function ligneDemande(sql: Executeur, dossierId: string): Promise<LigneHomologation | null> {
  const [h] = await sql<LigneHomologation[]>`
    select h.parametre_id, h.type_code, h.canal, h.depose_le, d.organisation_id, d.demandeur_id
    from demande_homologation h join dossier d on d.id = h.dossier_id
    where h.dossier_id = ${dossierId}`;
  return h ?? null;
}

export async function reglagesDe(sql: Executeur, h: LigneHomologation): Promise<{ parametre: Parametre; type: TypeDemande }> {
  const r = await parametreVersion(sql, h.parametre_id);
  if (!r) throw new Error("Demande d'homologation sans version de réglages lisible.");
  const type = r.parametre.types.find((x) => x.code === h.type_code);
  if (!type) throw new Error(`Type ${h.type_code} absent de la version ${r.numero} des réglages.`);
  return { parametre: r.parametre, type };
}

/** Dernière version de chaque pièce partagée avec le demandeur, par intitulé. */
async function versionsDesPieces(sql: Executeur, dossierId: string): Promise<Map<string, number>> {
  const l = await sql<{ libelle: string; version: number }[]>`
    select p.libelle, max(v.numero)::int as version
    from piece p join piece_version v on v.piece_id = p.id
    where p.objet_type = 'dossier' and p.objet_id = ${dossierId} and p.retiree_le is null and p.visibilite = 'dossier'
    group by p.libelle`;
  return new Map(l.map((x) => [x.libelle, x.version]));
}

export const nom = (prenom: string | null, n: string | null) => (n ? [prenom, n].filter(Boolean).join(" ") : null);

async function examensDe(sql: Executeur, dossierId: string): Promise<ExamenLu[]> {
  const l = await sql<{
    id: string; nature: NatureExamen; passage: number; verdicts: Verdict[]; conclusion: ConclusionExamen | null; questions: Question[] | null;
    echeance: string | null; voie: string | null; reference: DecisionReference | null; jour: string | null;
    par_prenom: string | null; par_nom: string | null; reponse: string | null; jour_reponse: string | null;
    rep_prenom: string | null; rep_nom: string | null;
  }[]>`
    select x.id, x.nature, x.passage, x.verdicts, x.conclusion, x.questions, x.echeance, x.voie, x.reference, x.jour,
           p.prenom as par_prenom, p.nom as par_nom, x.reponse, x.jour_reponse, r.prenom as rep_prenom, r.nom as rep_nom
    from examen_homologation x
    left join compte p on p.id = x.conclu_par
    left join compte r on r.id = x.repondu_par
    where x.dossier_id = ${dossierId}
    order by x.conclu_le nulls last, x.cree_le`;
  return l.map((x) => ({
    id: x.id,
    nature: x.nature,
    passage: x.passage,
    verdicts: x.verdicts,
    conclusion: x.conclusion,
    questions: x.questions ?? [],
    echeance: x.echeance,
    voie: x.voie,
    reference: x.reference,
    jour: x.jour,
    par: nom(x.par_prenom, x.par_nom),
    reponse: x.reponse,
    jourReponse: x.jour_reponse,
    reponduPar: nom(x.rep_prenom, x.rep_nom),
  }));
}

async function echantillonsDe(sql: Executeur, dossierId: string): Promise<EchantillonLu[]> {
  const l = await sql<{
    id: string; rendez_vous: string; lots: string; jour_pris: string; pris_prenom: string | null; pris_nom: string;
    recu_le: string | null; controles: Controle[] | null; conforme: boolean | null; emplacement: string | null; observation: string | null;
    recu_prenom: string | null; recu_nom: string | null;
  }[]>`
    select e.id, e.rendez_vous, e.lots, e.jour_pris, p.prenom as pris_prenom, p.nom as pris_nom,
           e.recu_le, e.controles, e.conforme, e.emplacement, e.observation, r.prenom as recu_prenom, r.nom as recu_nom
    from echantillon_homologation e
    join compte p on p.id = e.pris_par
    left join compte r on r.id = e.recu_par
    where e.dossier_id = ${dossierId}
    order by e.pris_le`;
  return l.map((x) => ({
    id: x.id,
    rendezVous: x.rendez_vous,
    lots: x.lots,
    jourPris: x.jour_pris,
    prisPar: nom(x.pris_prenom, x.pris_nom)!,
    recuLe: x.recu_le,
    controles: x.controles,
    conforme: x.conforme,
    emplacement: x.emplacement,
    observation: x.observation,
    recuPar: nom(x.recu_prenom, x.recu_nom),
  }));
}

export async function expertisesDe(sql: Executeur, dossierId: string): Promise<ExpertiseLue[]> {
  const l = await sql<{
    id: string; expert_id: string; ex_prenom: string | null; ex_nom: string; jour: string; echeance: string;
    de_prenom: string | null; de_nom: string; declare_le: Date | null; lien_interets: boolean | null; declaration: string | null;
    sections: Section[]; conclusion: ConclusionExpert | null; synthese: string | null; transmis_le: Date | null;
    jour_transmission: string | null; retire_le: Date | null; motif_retrait: string | null;
  }[]>`
    select x.id, x.expert_id, e.prenom as ex_prenom, e.nom as ex_nom, x.jour, x.echeance, d.prenom as de_prenom, d.nom as de_nom,
           x.declare_le, x.lien_interets, x.declaration, x.sections, x.conclusion, x.synthese, x.transmis_le, x.jour_transmission,
           x.retire_le, x.motif_retrait
    from expertise_homologation x
    join compte e on e.id = x.expert_id
    join compte d on d.id = x.designe_par
    where x.dossier_id = ${dossierId}
    order by x.designe_le`;
  return l.map((x) => ({
    id: x.id,
    expertId: x.expert_id,
    expert: nom(x.ex_prenom, x.ex_nom)!,
    jour: x.jour,
    echeance: x.echeance,
    designePar: nom(x.de_prenom, x.de_nom)!,
    declareLe: x.declare_le,
    lien: x.lien_interets,
    declaration: x.declaration,
    sections: x.sections,
    conclusion: x.conclusion,
    synthese: x.synthese,
    transmisLe: x.transmis_le,
    jourTransmission: x.jour_transmission,
    retireLe: x.retire_le,
    motifRetrait: x.motif_retrait,
  }));
}

/** Expertise encore à faire : ni récusée, ni retirée, ni transmise. */
const enCours = (x: Pick<ExpertiseLue, "lien" | "retireLe" | "transmisLe">) => x.lien !== true && x.retireLe === null && x.transmisLe === null;
/** Expertise qui compte : ni récusée, ni retirée. */
const active = (x: Pick<ExpertiseLue, "lien" | "retireLe">) => x.lien !== true && x.retireLe === null;

async function nomenclature(sql: Executeur, liste: string): Promise<Option[]> {
  return sql<Option[]>`select code, libelle from nomenclature where liste = ${liste} and actif order by ordre, libelle`;
}

/** Rôle de l'étape où mène l'affectation (les experts éligibles le tiennent). */
function roleDesExperts(f: Fiche): string | null {
  const t = f.definition.transitions.find((x) => x.de === f.etapeCode && x.declencheur === "experts_affectes");
  return t ? etapeDe(f.definition, t.vers).role ?? null : null;
}

async function candidatsDe(sql: Executeur, f: Fiche, organisationId: string | null, jour: string, deja: ReadonlySet<string>): Promise<Candidat[]> {
  const role = roleDesExperts(f);
  if (!role) return [];
  const ids = (await comptesDuRole(sql, role, jour)).filter((x) => !deja.has(x));
  if (!ids.length) return [];
  const l = await sql<{ id: string; prenom: string | null; nom: string; charge: number; liens: number }[]>`
    select c.id, c.prenom, c.nom,
      (select count(*)::int from expertise_homologation x
        where x.expert_id = c.id and x.retire_le is null and x.lien_interets is not true and x.transmis_le is null) as charge,
      (select count(*)::int from expertise_homologation x join dossier d on d.id = x.dossier_id
        where x.expert_id = c.id and x.lien_interets and d.organisation_id = ${organisationId}::uuid) as liens
    from compte c where c.id in ${sql(ids)} and c.actif
    order by liens, charge, c.nom`;
  return l.map((x) => ({ id: x.id, nom: nom(x.prenom, x.nom)!, charge: x.charge, liens: x.liens }));
}

/** L'instruction d'une demande, telle que le compte peut la voir ; Introuvable sinon. */
export async function etatInstruction(sql: Sql, c: Compte, numero: string, jour: string): Promise<EtatInstruction> {
  const f = await chargerFiche(sql, numero);
  if (!f || f.fonction !== "rs" || !peutLireDossier(c, f.portee)) throw new Introuvable();
  const h = await ligneDemande(sql, f.id);
  if (!h) throw new Introuvable();
  const { parametre, type } = await reglagesDe(sql, h);
  const [examens, echantillons, expertises, versions, autorites, motifs] = await Promise.all([
    examensDe(sql, f.id),
    echantillonsDe(sql, f.id),
    expertisesDe(sql, f.id),
    versionsDesPieces(sql, f.id),
    nomenclature(sql, "autorite_reference"),
    nomenclature(sql, "motif_complement"),
  ]);
  const agent = c.espace === "agents";
  const conclus = examens.filter((x) => x.conclusion !== null);
  const series = conclus.filter((x) => x.conclusion === "questions").length;
  const geste = f.ouverte && h.depose_le ? gesteDeLEtape(f.definition, f.etapeCode) : null;
  const maExpertise = agent ? expertises.find((x) => x.expertId === c.id && active(x)) ?? null : null;
  let peutAgir = false;
  if (geste && f.ouverte) {
    if (gesteDuDemandeur(geste)) peutAgir = peutAgirPourDemandeur(c, f.portee, h.canal);
    else if (geste === "evaluation") peutAgir = !!maExpertise && enCours(maExpertise) && peutEvaluerDossier(c, f.portee);
    else peutAgir = agent && peutAgirSurEtape(c, f.portee, f.ouverte.etape, ouverteDe(f.ouverte.ligne));
  }
  const nature: NatureExamen | null = geste === "completude" || geste === "administrative" ? geste : null;
  const points = nature === "completude" ? piecesExaminees(type, versions) : nature === "administrative" ? criteresExamines(parametre) : [];
  const brouillonBrut = examens.find((x) => x.conclusion === null && x.nature === nature) ?? null;
  const derniere = [...conclus].reverse().find((x) => x.conclusion === "questions");
  const questionsOuvertes = derniere && !derniere.jourReponse ? derniere : null;
  const recevable = [...conclus].reverse().find((x) => x.nature === "administrative" && x.conclusion === "conforme" && x.voie);
  const voieRetenue = recevable ? parametre.voies.find((v) => v.code === recevable.voie) : undefined;
  // Ce qui est interne à l'agence (verdicts conformes, rapports, brouillons) ne sort pas vers le demandeur ni vers les experts.
  const estExpert = accesParDesignation(c, f.portee);
  return {
    fiche: f,
    numero: f.numero,
    canal: h.canal,
    type,
    parametre,
    deposee: h.depose_le !== null,
    geste,
    peutAgir,
    passage: passageCourant(series),
    passagesMax: parametre.passages_max,
    // Le demandeur ne voit pas le nom des agents (comme sur la fiche).
    examens:
      agent && !estExpert
        ? conclus
        : conclus
            .filter((x) => x.conclusion !== "conforme")
            .map((x) => ({ ...x, par: agent ? x.par : null, verdicts: x.verdicts.filter((v) => v.statut !== "conforme") })),
    brouillon: agent && peutAgir && brouillonBrut ? brouillonBrut : null,
    points,
    questionsOuvertes,
    piecesAttendues: questionsOuvertes && questionsOuvertes.nature === "completude" ? piecesSansNouvelleVersion(questionsOuvertes.verdicts, versions) : [],
    echantillons: agent ? echantillons : echantillons.map((x) => ({ ...x, recuPar: null })),
    voie: voieRetenue && recevable ? { code: voieRetenue.code, libelle: voieRetenue.libelle, reference: recevable.reference } : null,
    expertises: agent ? (estExpert ? expertises.filter((x) => x.expertId === c.id) : expertises) : [],
    maExpertise,
    candidats:
      geste === "affectation" && peutAgir
        ? await candidatsDe(sql, f, h.organisation_id, jour, new Set(expertises.filter(enCours).map((x) => x.expertId)))
        : [],
    autorites,
    motifs,
  };
}

// ── Cadre commun des gestes ─────────────────────────────────────────────

export type Cadre = { f: Fiche; h: LigneHomologation; geste: Geste; parametre: Parametre; type: TypeDemande };

const CHANGE = "Le dossier a changé d'étape entre-temps : rechargez la page avant d'agir.";

/**
 * Verrouille le dossier, relit sa fiche et sa demande, et vérifie que le
 * geste attendu est bien celui de l'étape lue par l'écran. Le contrôle des
 * droits propre au geste suit.
 */
export async function cadre(tx: Tx, c: Compte, numero: string, etapeLue: string, attendus: readonly Geste[]): Promise<Cadre> {
  const [d] = await tx<{ id: string }[]>`select id from dossier where numero = ${numero} for update`;
  if (!d) throw new Introuvable();
  const f = await chargerFiche(tx as unknown as Sql, numero);
  if (!f || f.fonction !== "rs" || !peutLireDossier(c, f.portee)) throw new Introuvable();
  const h = await ligneDemande(tx, f.id);
  if (!h || !h.depose_le) throw new Introuvable();
  if (!f.ouverte || f.etapeCode !== etapeLue) throw new ErreurMetier(CHANGE);
  const geste = gesteDeLEtape(f.definition, f.etapeCode);
  if (!geste || !attendus.includes(geste)) throw new ErreurMetier(CHANGE);
  const { parametre, type } = await reglagesDe(tx, h);
  return { f, h, geste, parametre, type };
}

export function exigerAgentDeLEtape(c: Compte, k: Cadre): void {
  if (c.espace !== "agents" || !peutAgirSurEtape(c, k.f.portee, k.f.ouverte!.etape, ouverteDe(k.f.ouverte!.ligne))) throw new Introuvable();
}

export type Qui = { compteId: string; jour: string; adresseIp?: string | null; pays?: CodePays; origine?: string };

/**
 * Fait franchir la suite de l'étape ouverte qui suit ce déclencheur, puis,
 * si le type n'attend pas d'échantillons, les étapes des échantillons. Rend
 * les événements à journaliser et les documents produits par les suites.
 */
export async function avancer(tx: Tx, k: Cadre, declencheur: string, qui: Qui, motif: string | null): Promise<{ evenements: Evenement[]; documents: string[] }> {
  const evenements: Evenement[] = [];
  const documents: string[] = [];
  let courant: string | null = declencheur;
  for (let i = 0; courant && i < 10; i++) {
    const [d] = await tx<{ etape_code: string; statut: string }[]>`select etape_code, statut from dossier where id = ${k.f.id}`;
    if (!d || d.statut !== "en_cours") break;
    const t = k.f.definition.transitions.find((x) => x.de === d.etape_code && x.declencheur === courant);
    if (!t) {
      if (i === 0) throw new ErreurMetier("Le circuit de cette demande ne prévoit pas cette suite : l'agence doit le corriger (Paramétrage → Circuits).");
      break;
    }
    const m = t.motif === "interdit" ? null : i === 0 ? motif : null;
    if (t.motif === "obligatoire" && !m) throw new ErreurMetier(`« ${t.libelle} » demande un motif que ce geste ne donne pas : l'agence doit corriger le circuit.`);
    const r = await franchirTx(tx, {
      dossierId: k.f.id,
      action: t.action,
      declencheur: courant,
      motif: m,
      compteId: qui.compteId,
      jour: qui.jour,
      adresseIp: qui.adresseIp,
      autoriser: () => true,
      pays: qui.pays,
      origine: qui.origine,
    });
    evenements.push(...r.evenements);
    documents.push(...r.documents);
    courant = k.type.echantillons ? null : declencheurSansEchantillons(k.f.definition, r.etape);
  }
  return { evenements, documents };
}

/** Prévient les représentants du titulaire (sauf le demandeur, que le moteur prévient déjà). */
export async function prevenirRepresentants(tx: Tx, k: Cadre, type: string, titre: string): Promise<void> {
  const r = await representantsDuDossier(tx as unknown as Sql, k.f.id);
  for (const id of r ?? []) {
    if (id === k.h.demandeur_id) continue;
    await tx`insert into notification (compte_id, dossier_id, type, titre) values (${id}, ${k.f.id}, ${type}, ${titre})`;
  }
}

export const evenementInstruction = (qui: Qui, k: Cadre, details: Record<string, unknown>): Evenement => ({
  action: "homologation",
  compteId: qui.compteId,
  entite: "dossier",
  entiteId: k.f.id,
  adresseIp: qui.adresseIp,
  details: { numero: k.f.numero, ...details },
});

export const quiDe = (ctx: ContexteInstruction): Qui => ({ compteId: ctx.compte.id, jour: ctx.jour, adresseIp: ctx.adresseIp, pays: ctx.pays, origine: ctx.origine });

export type Resultat<T extends object = object> = ({ ok: true; documents: string[] } & T) | { ok: false; erreurs: Record<string, string> };

// ── Examens : complétude, évaluation administrative ─────────────────────

/**
 * Enregistre l'examen en cours (brouillon) ou le conclut. Conclu : complet
 * (ou recevable, voie retenue), questions au demandeur (horloge arrêtée,
 * échéance de la réponse), ou rejet au dernier passage permis ; la suite du
 * circuit est franchie dans la foulée.
 */
export async function enregistrerExamen(
  ctx: ContexteInstruction,
  numero: string,
  etapeLue: string,
  brut: unknown,
  conclure: boolean,
): Promise<Resultat<{ conclusion: ConclusionExamen | null }>> {
  return ctx.sql.begin(async (tx) => {
    const k = await cadre(tx, ctx.compte, numero, etapeLue, ["completude", "administrative"]);
    exigerAgentDeLEtape(ctx.compte, k);
    const nature = k.geste as NatureExamen;
    const versions = await versionsDesPieces(tx, k.f.id);
    const points = nature === "completude" ? piecesExaminees(k.type, versions) : criteresExamines(k.parametre);
    const [serie] = await tx<{ n: number }[]>`
      select count(*)::int as n from examen_homologation where dossier_id = ${k.f.id} and conclusion = 'questions'`;
    const passage = passageCourant(serie!.n);
    const [brouillon] = await tx<{ id: string; nature: NatureExamen }[]>`
      select id, nature from examen_homologation where dossier_id = ${k.f.id} and conclu_le is null for update`;
    // Un brouillon laissé à une autre étape (le dossier a été avancé à la main) ne vaut plus.
    if (brouillon && brouillon.nature !== nature) await tx`delete from examen_homologation where id = ${brouillon.id}`;
    const garde = brouillon && brouillon.nature === nature ? brouillon.id : null;

    if (!conclure) {
      const b = verdictsDuBrouillon(points, brut);
      const s = brut as { voie?: unknown; reference?: unknown } | null;
      const voie = typeof s?.voie === "string" && k.parametre.voies.some((v) => v.code === s.voie) ? s.voie : null;
      if (garde) {
        await tx`
          update examen_homologation set passage = ${passage}, verdicts = ${tx.json(b.verdicts)}, questions = ${tx.json(b.questions)},
            voie = ${nature === "administrative" ? voie : null}, modifie_le = now()
          where id = ${garde}`;
      } else {
        await tx`
          insert into examen_homologation (dossier_id, nature, passage, verdicts, questions, voie, cree_par)
          values (${k.f.id}, ${nature}, ${passage}, ${tx.json(b.verdicts)}, ${tx.json(b.questions)}, ${nature === "administrative" ? voie : null}, ${ctx.compte.id})`;
      }
      return { ok: true, documents: [], conclusion: null };
    }

    const autorites = new Set((await nomenclature(tx, "autorite_reference")).map((x) => x.code));
    const motifs = new Set((await nomenclature(tx, "motif_complement")).map((x) => x.code));
    const r = controlerExamen(nature, points, brut, {
      passage,
      passagesMax: k.parametre.passages_max,
      voies: k.parametre.voies,
      autorites,
      motifs,
      jour: ctx.jour,
    });
    if (!r.ok) return r;
    const x = r.examen;
    const feries = await feriesDuPays(tx as unknown as Sql);
    const echeance = x.conclusion === "questions" ? finDuree(ctx.jour, nature === "completude" ? k.type.regularisation : k.parametre.instruction.reponse_administrative, feries) : null;
    const valeurs = {
      passage,
      verdicts: tx.json(x.verdicts),
      conclusion: x.conclusion,
      questions: x.conclusion === "questions" ? tx.json(x.questions) : null,
      echeance,
      voie: x.voie?.code ?? null,
      reference: x.reference ? tx.json(x.reference) : null,
    };
    let id: string;
    if (garde) {
      await tx`
        update examen_homologation set passage = ${valeurs.passage}, verdicts = ${valeurs.verdicts}, conclusion = ${valeurs.conclusion},
          questions = ${valeurs.questions}, echeance = ${valeurs.echeance}, voie = ${valeurs.voie}, reference = ${valeurs.reference},
          conclu_le = now(), jour = ${ctx.jour}, conclu_par = ${ctx.compte.id}, modifie_le = now()
        where id = ${garde}`;
      id = garde;
    } else {
      const [e] = await tx<{ id: string }[]>`
        insert into examen_homologation (dossier_id, nature, passage, verdicts, conclusion, questions, echeance, voie, reference,
          conclu_le, jour, conclu_par, cree_par)
        values (${k.f.id}, ${nature}, ${valeurs.passage}, ${valeurs.verdicts}, ${valeurs.conclusion}, ${valeurs.questions}, ${valeurs.echeance},
          ${valeurs.voie}, ${valeurs.reference}, now(), ${ctx.jour}, ${ctx.compte.id}, ${ctx.compte.id})
        returning id`;
      id = e!.id;
    }
    const qui = quiDe(ctx);
    const declencheur = x.conclusion === "conforme" ? (nature === "completude" ? "dossier_complet" : "recevable") : x.conclusion === "questions" ? "questions_envoyees" : "rejet_passages";
    const motif =
      x.conclusion === "rejet"
        ? `Passage ${passage} sur ${k.parametre.passages_max}, toujours ${nature === "completude" ? "incomplet" : "non recevable"} : ${resumeQuestions(x.questions)}`
        : x.conclusion === "questions"
          ? resumeQuestions(x.questions)
          : null;
    const a = await avancer(tx, k, declencheur, qui, motif);
    if (x.conclusion === "questions" && echeance) {
      const [o] = await tx<{ acteur: string }[]>`select acteur from etape_dossier where dossier_id = ${k.f.id} and sortie_le is null`;
      if (o?.acteur === "demandeur") await fixerEcheanceTx(tx, k.f.id, echeance);
      await prevenirRepresentants(tx, k, "action_demandeur", `Questions de l'agence · ${k.f.numero}`);
    }
    if (x.conclusion === "rejet") await prevenirRepresentants(tx, k, "decision", `Décision rendue · ${k.f.numero}`);
    await journaliser(tx, [
      evenementInstruction(qui, k, {
        operation: "examen",
        examen: id,
        nature,
        passage,
        conclusion: x.conclusion,
        ...(x.questions.length ? { questions: x.questions.length } : {}),
        ...(echeance ? { echeance } : {}),
        ...(x.voie ? { voie: x.voie.code } : {}),
        ...(x.reference ? { reference: x.reference } : {}),
      }),
      ...a.evenements,
    ]);
    return { ok: true, documents: a.documents, conclusion: x.conclusion };
  });
}

// ── Réponse du demandeur ────────────────────────────────────────────────

/**
 * Dépose la réponse aux dernières questions : texte, et une nouvelle version
 * de chaque pièce à compléter (déjà jointe au dossier). Le dossier revient à
 * l'examen, pour un nouveau passage.
 */
export async function repondreAuxQuestions(ctx: ContexteInstruction, numero: string, etapeLue: string, brut: unknown): Promise<Resultat> {
  const s = schemaReponse.safeParse(brut);
  if (!s.success) return { ok: false, erreurs: { reponse: s.error.issues[0]?.message ?? "Réponse incomplète." } };
  return ctx.sql.begin(async (tx) => {
    const k = await cadre(tx, ctx.compte, numero, etapeLue, ["reponse"]);
    if (!peutAgirPourDemandeur(ctx.compte, k.f.portee, k.h.canal)) throw new Introuvable();
    const [x] = await tx<{ id: string; nature: NatureExamen; verdicts: Verdict[] }[]>`
      select id, nature, verdicts from examen_homologation
      where dossier_id = ${k.f.id} and conclusion = 'questions' and repondu_le is null
      order by conclu_le desc limit 1 for update`;
    if (!x) throw new ErreurMetier("Aucune question n'attend de réponse sur cette demande.");
    if (x.nature === "completude") {
      const manque = piecesSansNouvelleVersion(x.verdicts, await versionsDesPieces(tx, k.f.id));
      if (manque.length) {
        return { ok: false, erreurs: { pieces: `Déposer une nouvelle version de ${manque.map((m) => `« ${m} »`).join(", ")} avant de répondre.` } };
      }
    }
    await tx`
      update examen_homologation set reponse = ${s.data.reponse}, repondu_le = now(), jour_reponse = ${ctx.jour}, repondu_par = ${ctx.compte.id}
      where id = ${x.id}`;
    const qui = quiDe(ctx);
    const a = await avancer(tx, k, "reponse_deposee", qui, null);
    await journaliser(tx, [evenementInstruction(qui, k, { operation: "reponse", examen: x.id, nature: x.nature }), ...a.evenements]);
    return { ok: true, documents: a.documents };
  });
}

// ── Échantillons ────────────────────────────────────────────────────────

/** Fixe le rendez-vous de dépôt des échantillons (lots annoncés). */
export async function prendreRendezVous(ctx: ContexteInstruction, numero: string, etapeLue: string, brut: unknown): Promise<Resultat> {
  const s = schemaRendezVous(ctx.jour).safeParse(brut);
  if (!s.success) {
    const i = s.error.issues[0];
    return { ok: false, erreurs: { [String(i?.path[0] ?? "_")]: i?.message ?? "Saisie incomplète." } };
  }
  return ctx.sql.begin(async (tx) => {
    const k = await cadre(tx, ctx.compte, numero, etapeLue, ["rendez_vous"]);
    if (!peutAgirPourDemandeur(ctx.compte, k.f.portee, k.h.canal)) throw new Introuvable();
    const [attente] = await tx`select 1 from echantillon_homologation where dossier_id = ${k.f.id} and recu_le is null`;
    if (attente) throw new ErreurMetier("Un rendez-vous attend déjà la réception des échantillons.");
    const [e] = await tx<{ id: string }[]>`
      insert into echantillon_homologation (dossier_id, rendez_vous, lots, jour_pris, pris_par)
      values (${k.f.id}, ${s.data.rendez_vous}, ${s.data.lots}, ${ctx.jour}, ${ctx.compte.id})
      returning id`;
    const qui = quiDe(ctx);
    const a = await avancer(tx, k, "rendez_vous_pris", qui, null);
    // L'échéance de la réception : le jour du rendez-vous, plus le délai de l'étape.
    const [o] = await tx<{ etape_code: string }[]>`select etape_code from etape_dossier where dossier_id = ${k.f.id} and sortie_le is null`;
    if (o) {
      const e2 = etapeDe(k.f.definition, o.etape_code);
      const plan = planifier(e2, s.data.rendez_vous, await feriesDuPays(tx as unknown as Sql));
      if (plan.echeance) await fixerEcheanceTx(tx, k.f.id, plan.echeance);
    }
    await journaliser(tx, [
      evenementInstruction(qui, k, { operation: "rendez_vous", echantillon: e!.id, rendez_vous: s.data.rendez_vous, lots: s.data.lots }),
      ...a.evenements,
    ]);
    return { ok: true, documents: a.documents };
  });
}

/** Enregistre la réception des échantillons : conformes (emplacement), ou non (motif : nouveau dépôt). */
export async function receptionnerEchantillons(
  ctx: ContexteInstruction,
  numero: string,
  etapeLue: string,
  brut: unknown,
): Promise<Resultat<{ conforme: boolean }>> {
  return ctx.sql.begin(async (tx) => {
    const k = await cadre(tx, ctx.compte, numero, etapeLue, ["reception"]);
    exigerAgentDeLEtape(ctx.compte, k);
    const [e] = await tx<{ id: string; jour_pris: string }[]>`
      select id, jour_pris from echantillon_homologation where dossier_id = ${k.f.id} and recu_le is null for update`;
    if (!e) throw new ErreurMetier("Aucun rendez-vous n'attend de réception : le demandeur doit d'abord en prendre un.");
    const r = controlerReception(k.parametre, brut, { jour: ctx.jour, rendezVousPrisLe: e.jour_pris });
    if (!r.ok) return { ok: false, erreurs: { _: r.erreur } };
    await tx`
      update echantillon_homologation set recu_le = ${r.recuLe}, controles = ${tx.json(r.controles)}, conforme = ${r.conforme},
        emplacement = ${r.emplacement}, observation = ${r.observation}, receptionne_le = now(), recu_par = ${ctx.compte.id}
      where id = ${e.id}`;
    const qui = quiDe(ctx);
    const a = await avancer(tx, k, r.conforme ? "echantillons_conformes" : "echantillons_refuses", qui, r.conforme ? null : r.observation);
    if (!r.conforme) await prevenirRepresentants(tx, k, "action_demandeur", `Échantillons non conformes · ${k.f.numero}`);
    await journaliser(tx, [
      evenementInstruction(qui, k, {
        operation: "reception",
        echantillon: e.id,
        conforme: r.conforme,
        ...(r.emplacement ? { emplacement: r.emplacement } : {}),
        ...(r.conforme ? {} : { non_conformes: r.controles.filter((x) => !x.conforme).map((x) => x.code) }),
      }),
      ...a.evenements,
    ]);
    return { ok: true, documents: a.documents, conforme: r.conforme };
  });
}

// ── Experts ─────────────────────────────────────────────────────────────

/**
 * Échéance des experts : le délai d'évaluation de la voie retenue ; sans voie
 * (circuit sans évaluation administrative), celui de l'étape d'évaluation ;
 * à défaut, sept jours ouvrés.
 */
async function echeanceExperts(tx: Tx, k: Cadre, jour: string, feries: ReadonlySet<string>): Promise<{ echeance: string; parVoie: boolean }> {
  const [x] = await tx<{ voie: string }[]>`
    select voie from examen_homologation
    where dossier_id = ${k.f.id} and nature = 'administrative' and conclusion = 'conforme' and voie is not null
    order by conclu_le desc limit 1`;
  const voie = x ? k.parametre.voies.find((v) => v.code === x.voie) : undefined;
  if (voie) return { echeance: finDuree(jour, voie.evaluation, feries), parVoie: true };
  const t = k.f.definition.transitions.find((y) => y.de === k.f.etapeCode && y.declencheur === "experts_affectes");
  const plan = t ? planifier(etapeDe(k.f.definition, t.vers), jour, feries) : null;
  return { echeance: plan?.echeance ?? ajouterJoursOuvres(jour, 7, feries), parVoie: false };
}

/**
 * Désigne les experts du dossier (au plus le nombre réglé), parmi ceux qui
 * tiennent le rôle de l'étape d'évaluation. Chacun est prévenu ; l'échéance
 * vient de la voie retenue.
 */
export async function affecterExperts(ctx: ContexteInstruction, numero: string, etapeLue: string, brut: unknown): Promise<Resultat> {
  const s = schemaAffectation.safeParse(brut);
  if (!s.success) return { ok: false, erreurs: { experts: s.error.issues[0]?.message ?? "Choisir au moins un expert." } };
  const experts = [...new Set(s.data.experts)];
  return ctx.sql.begin(async (tx) => {
    const k = await cadre(tx, ctx.compte, numero, etapeLue, ["affectation"]);
    exigerAgentDeLEtape(ctx.compte, k);
    if (experts.length > k.parametre.instruction.experts_max) {
      return { ok: false, erreurs: { experts: `${k.parametre.instruction.experts_max} expert${k.parametre.instruction.experts_max > 1 ? "s" : ""} au plus sur un dossier.` } };
    }
    const role = roleDesExperts(k.f);
    if (!role) throw new ErreurMetier("Le circuit ne dit pas qui évalue après l'affectation : l'agence doit le corriger.");
    const eligibles = new Set(await comptesDuRole(tx, role, ctx.jour));
    if (experts.some((x) => !eligibles.has(x))) return { ok: false, erreurs: { experts: "Choisir parmi les experts proposés." } };
    const [deja] = await tx`
      select 1 from expertise_homologation where dossier_id = ${k.f.id} and expert_id in ${tx(experts)}
        and retire_le is null and lien_interets is not true`;
    if (deja) return { ok: false, erreurs: { experts: "Un de ces experts est déjà désigné sur ce dossier." } };
    const feries = await feriesDuPays(tx as unknown as Sql);
    const { echeance, parVoie } = await echeanceExperts(tx, k, ctx.jour, feries);
    for (const x of experts) {
      await tx`
        insert into expertise_homologation (dossier_id, expert_id, jour, echeance, designe_par)
        values (${k.f.id}, ${x}, ${ctx.jour}, ${echeance}, ${ctx.compte.id})`;
      await tx`
        insert into notification (compte_id, dossier_id, type, titre)
        values (${x}, ${k.f.id}, 'attribution', ${`Évaluation demandée · ${k.f.numero}`})`;
    }
    const qui = quiDe(ctx);
    const a = await avancer(tx, k, "experts_affectes", qui, null);
    if (parVoie) await fixerEcheanceTx(tx, k.f.id, echeance);
    await journaliser(tx, [evenementInstruction(qui, k, { operation: "affectation", experts, echeance }), ...a.evenements]);
    return { ok: true, documents: a.documents };
  });
}

type CadreExpertise = Cadre & { x: { id: string; expert_id: string; declare_le: Date | null; lien_interets: boolean | null; transmis_le: Date | null; retire_le: Date | null; designe_par: string } };

/** Relit et verrouille l'expertise du compte sur le dossier (désignation active), sous le verrou du dossier. */
async function cadreExpertise(tx: Tx, c: Compte, numero: string): Promise<CadreExpertise> {
  const [d] = await tx<{ id: string }[]>`select id from dossier where numero = ${numero} for update`;
  if (!d) throw new Introuvable();
  const f = await chargerFiche(tx as unknown as Sql, numero);
  if (!f || f.fonction !== "rs" || !peutEvaluerDossier(c, f.portee)) throw new Introuvable();
  const h = await ligneDemande(tx, f.id);
  if (!h) throw new Introuvable();
  const [x] = await tx<CadreExpertise["x"][]>`
    select id, expert_id, declare_le, lien_interets, transmis_le, retire_le, designe_par
    from expertise_homologation
    where dossier_id = ${f.id} and expert_id = ${c.id} and retire_le is null and lien_interets is not true
    for update`;
  if (!x) throw new Introuvable();
  if (x.transmis_le) throw new ErreurMetier("Votre rapport est déjà transmis : il ne change plus.");
  const { parametre, type } = await reglagesDe(tx, h);
  return { f, h, geste: "evaluation", parametre, type, x };
}

/**
 * Déclaration d'intérêts de l'expert, avant tout accès au rapport. Un lien
 * déclaré le récuse : il ne voit plus le dossier, et qui l'a désigné est
 * prévenu pour en désigner un autre.
 */
export async function declarerInterets(ctx: ContexteInstruction, numero: string, brut: unknown): Promise<Resultat<{ recuse: boolean }>> {
  const s = schemaDeclaration.safeParse(brut);
  if (!s.success) return { ok: false, erreurs: { declaration: s.error.issues[0]?.message ?? "Déclaration incomplète." } };
  if (s.data.lien && s.data.declaration.length < 3) return { ok: false, erreurs: { declaration: "Décrire le lien d'intérêts (nature, avec qui, depuis quand)." } };
  return ctx.sql.begin(async (tx) => {
    const k = await cadreExpertise(tx, ctx.compte, numero);
    if (k.x.declare_le) throw new ErreurMetier("Votre déclaration d'intérêts est déjà signée.");
    await tx`
      update expertise_homologation set declare_le = now(), lien_interets = ${s.data.lien}, declaration = ${s.data.declaration || null}
      where id = ${k.x.id}`;
    if (s.data.lien) {
      await tx`
        insert into notification (compte_id, dossier_id, type, titre)
        values (${k.x.designe_par}, ${k.f.id}, 'attribution', ${`Expert récusé (lien d'intérêts) · ${k.f.numero}`})`;
    }
    const qui = quiDe(ctx);
    const evenements = [evenementInstruction(qui, k, { operation: "declaration_interets", expertise: k.x.id, lien: s.data.lien })];
    // Le dernier expert attendu se récuse alors que les autres ont rendu : l'évaluation est rendue.
    const a = s.data.lien ? await evaluationsRendues(tx, k, qui) : { evenements: [], documents: [] };
    await journaliser(tx, [...evenements, ...a.evenements]);
    return { ok: true, documents: a.documents, recuse: s.data.lien };
  });
}

/** Tous les experts actifs ont transmis (et il en reste au moins un) : la suite « évaluations rendues » est franchie. */
async function evaluationsRendues(tx: Tx, k: Cadre, qui: Qui): Promise<{ evenements: Evenement[]; documents: string[] }> {
  const [e] = await tx<{ actifs: number; attendus: number }[]>`
    select count(*)::int as actifs, count(*) filter (where transmis_le is null)::int as attendus
    from expertise_homologation where dossier_id = ${k.f.id} and retire_le is null and lien_interets is not true`;
  if (!e || e.actifs === 0 || e.attendus > 0) return { evenements: [], documents: [] };
  const [d] = await tx<{ etape_code: string; statut: string }[]>`select etape_code, statut from dossier where id = ${k.f.id}`;
  if (d?.statut !== "en_cours" || gesteDeLEtape(k.f.definition, d.etape_code) !== "evaluation") return { evenements: [], documents: [] };
  return avancer(tx, k, "evaluations_rendues", qui, null);
}

/**
 * Enregistre le rapport de l'expert (brouillon) ou le transmet : chaque
 * section appréciée, la conclusion proposée, la synthèse. Le dernier rapport
 * attendu fait franchir la suite « évaluations rendues ».
 */
export async function enregistrerRapport(ctx: ContexteInstruction, numero: string, brut: unknown, transmettre: boolean): Promise<Resultat> {
  return ctx.sql.begin(async (tx) => {
    const k = await cadreExpertise(tx, ctx.compte, numero);
    if (!k.x.declare_le) throw new ErreurMetier("Signer d'abord la déclaration d'intérêts.");
    const r = controlerRapport(k.parametre, brut, transmettre);
    if (!r.ok) return r;
    await tx`
      update expertise_homologation set sections = ${tx.json(r.sections)}, conclusion = ${r.conclusion}, synthese = ${r.synthese},
        transmis_le = ${transmettre ? tx`now()` : null}, jour_transmission = ${transmettre ? ctx.jour : null}
      where id = ${k.x.id}`;
    if (!transmettre) return { ok: true, documents: [] };
    const qui = quiDe(ctx);
    const a = await evaluationsRendues(tx, k, qui);
    await journaliser(tx, [evenementInstruction(qui, k, { operation: "rapport", expertise: k.x.id, conclusion: r.conclusion }), ...a.evenements]);
    return { ok: true, documents: a.documents };
  });
}

/**
 * Retire un expert qui n'a pas transmis (indisponible, hors délai), avec un
 * motif : il ne voit plus le dossier. Un agent de l'étape d'évaluation ou de
 * l'affectation qui suit le dossier ; s'il reste des rapports transmis et
 * plus aucun attendu, l'évaluation est rendue.
 */
export async function retirerExpert(ctx: ContexteInstruction, numero: string, expertiseId: string, motif: string): Promise<Resultat> {
  const m = motif.trim();
  if (m.length < 3 || m.length > 500) return { ok: false, erreurs: { motif: "Indiquer le motif du retrait (indisponibilité, délai dépassé…)." } };
  return ctx.sql.begin(async (tx) => {
    const [d] = await tx<{ id: string }[]>`select id from dossier where numero = ${numero} for update`;
    if (!d) throw new Introuvable();
    const f = await chargerFiche(tx as unknown as Sql, numero);
    if (!f || f.fonction !== "rs" || !peutLireDossier(ctx.compte, f.portee) || ctx.compte.espace !== "agents") throw new Introuvable();
    if (!f.ouverte || gesteDeLEtape(f.definition, f.etapeCode) !== "evaluation") throw new ErreurMetier("Les experts ne se retirent que pendant l'évaluation technique.");
    // Le suivi du dossier : qui tient le rôle de l'affectation (étape qui mène à l'évaluation).
    const affectation = f.definition.transitions.find((t) => t.vers === f.etapeCode && t.declencheur === "experts_affectes");
    const roleSuivi = affectation ? etapeDe(f.definition, affectation.de).role : null;
    if (!roleSuivi || !ctx.compte.roles.includes(roleSuivi)) throw new Introuvable();
    const h = await ligneDemande(tx, f.id);
    if (!h) throw new Introuvable();
    const [x] = await tx<{ id: string; expert_id: string; transmis_le: Date | null }[]>`
      select id, expert_id, transmis_le from expertise_homologation
      where id = ${expertiseId} and dossier_id = ${f.id} and retire_le is null and lien_interets is not true for update`;
    if (!x) throw new Introuvable();
    if (x.transmis_le) throw new ErreurMetier("Cet expert a transmis son rapport : il ne se retire plus.");
    await tx`update expertise_homologation set retire_le = now(), retire_par = ${ctx.compte.id}, motif_retrait = ${m} where id = ${x.id}`;
    await tx`
      insert into notification (compte_id, dossier_id, type, titre)
      values (${x.expert_id}, ${f.id}, 'attribution', ${`Désignation levée · ${f.numero}`})`;
    const { parametre, type } = await reglagesDe(tx, h);
    const k: Cadre = { f, h, geste: "evaluation", parametre, type };
    const qui = quiDe(ctx);
    const a = await evaluationsRendues(tx, k, qui);
    await journaliser(tx, [evenementInstruction(qui, k, { operation: "retrait_expert", expertise: x.id, expert: x.expert_id, motif: m }), ...a.evenements]);
    return { ok: true, documents: a.documents };
  });
}

export { LIBELLES_GESTE };
