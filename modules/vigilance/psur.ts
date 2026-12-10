import "server-only";
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import {
  peutDesignerEvaluateurPsur,
  peutEnregistrerPsur,
  peutEvaluerPsur,
  peutLireDossier,
  peutTransmettrePsur,
  peutVoirVigilance,
  type Compte,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { formatDate } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import type { Stockage } from "@/lib/stockage";
import { chargerFiche, type Fiche } from "@/modules/dossiers/fiche";
import { nomDeCle } from "@/modules/ged/regles";
import { piecesDe, type Piece } from "@/modules/ged/pieces";
import { autorisationsDuTitulaire, representationsDuCompte } from "@/modules/homologation/depot";
import { comptesAyantDroit } from "@/modules/inspection/mesures";
import type { ContexteVigilance } from "@/modules/vigilance/cas";
import { parametreDuCas } from "@/modules/vigilance/parametrage";
import { objetRapport, representantsDuProduit, representeTitulaire, type LigneRapport } from "@/modules/vigilance/psur-objet";
import {
  echeanceApresReprise,
  evaluerAvant,
  gestesDuPsur,
  LIBELLES_DECISION_PSUR,
  lienPsur,
  lienPsurPortail,
  numeroPsur,
  numeroPsurDeSaisie,
  schemaComplements,
  schemaConclusion,
  schemaDepot,
  schemaEnregistrement,
  schemaEvaluateur,
  schemaReponse,
  schemaSignal,
  schemaTransmission,
  type CanalPsur,
  type DecisionPsur,
  type EtatPsur,
  type GestesPsur,
  type SourcePsur,
} from "@/modules/vigilance/psur-regles";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import { ouvrirSignalTx } from "@/modules/vigilance/signaux";

// Rapports périodiques de sécurité des titulaires (migration 0033, VIG-09)
// et demande de l'homologation au renouvellement (EX-RS-P3.2, EX-RS-E3.10).
// Un rapport arrive par le portail, hors plateforme ou par l'homologation ;
// l'évaluateur (désigné, ou n'importe quel agent qui tient le droit tant que
// personne ne l'est) conclut ou demande des compléments au titulaire,
// horloge arrêtée. Le journal ne reprend ni le résumé ni le commentaire.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;
export type ContextePsur = ContexteVigilance & { stockage?: Stockage };

function lire<T>(r: { success: true; data: T } | { success: false; error: { issues: { message: string }[] } }): T {
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Saisie incomplète.");
  return r.data;
}

const trace = (numero: string, compteId: string | null, adresseIp: string | null | undefined, details: Record<string, unknown>): Evenement => ({
  action: "vigilance",
  compteId,
  adresseIp: adresseIp ?? null,
  entite: "rapport_periodique",
  entiteId: numero,
  details,
});

async function geste(tx: Executeur, rapportId: string, nature: string, par: string | null, motif: string | null, details: Record<string, unknown> = {}) {
  await tx`insert into geste_psur (rapport_id, nature, par, motif, details) values (${rapportId}, ${nature}, ${par}, ${motif}, ${tx.json(details as postgres.JSONValue)})`;
}

async function prevenir(tx: Executeur, comptes: Iterable<string>, titre: string, lien: string | null, sauf?: string, dossierId: string | null = null) {
  for (const c of new Set(comptes)) {
    if (c === sauf) continue;
    await tx`insert into notification (compte_id, dossier_id, type, titre, lien) values (${c}, ${dossierId}, 'vigilance', ${titre.slice(0, 300)}, ${lien})`;
  }
}

/** Qui reçoit un rapport : son évaluateur, ou toute la vigilance qui tient le droit des PSUR. */
async function evaluateurs(tx: Executeur, evaluateurId: string | null, jour: string): Promise<string[]> {
  return evaluateurId ? [evaluateurId] : comptesAyantDroit(tx, ["vigilance.psur"], jour);
}

const nom = (prenom: string | null, n: string | null) => (n ? [prenom, n].filter(Boolean).join(" ") : null);

// ─── Lecture ───────────────────────────────────────────────────────────────

export type LignePsur = {
  id: string;
  numero: string;
  produitId: string;
  produit: string;
  titulaire: string;
  organisationId: string;
  amm: string;
  autorisationId: string;
  periodeDebut: string;
  periodeFin: string;
  recuLe: string;
  evaluerAvant: string;
  complementAvant: string | null;
  etat: EtatPsur;
  decision: DecisionPsur | null;
  source: SourcePsur;
  dossier: string | null;
  evaluateurId: string | null;
  evaluateur: string | null;
};

type LigneBrute = {
  id: string; numero: string; produit_id: string; produit: string; titulaire: string; organisation_id: string; amm: string; autorisation_id: string;
  periode_debut: string; periode_fin: string; recu_le: string; evaluer_avant: string; complement_avant: string | null; etat: EtatPsur;
  decision: DecisionPsur | null; source: SourcePsur; dossier: string | null; evaluateur_id: string | null; ev_prenom: string | null; ev_nom: string | null;
};

const SELECTION = (sql: Executeur) => sql`
  r.id, r.numero, r.produit_id, p.nom as produit, coalesce(o.sigle, o.raison_sociale) as titulaire, r.organisation_id, a.numero as amm,
  r.autorisation_id, r.periode_debut::text as periode_debut, r.periode_fin::text as periode_fin, r.recu_le::text as recu_le,
  r.evaluer_avant::text as evaluer_avant, r.complement_avant::text as complement_avant, r.etat, r.decision, r.source,
  d.numero as dossier, r.evaluateur_id, ce.prenom as ev_prenom, ce.nom as ev_nom`;

const JOINTURES = (sql: Executeur) => sql`
  join produit p on p.id = r.produit_id
  join organisation o on o.id = r.organisation_id
  join autorisation a on a.id = r.autorisation_id
  left join dossier d on d.id = r.dossier_id
  left join compte ce on ce.id = r.evaluateur_id`;

const ligne = (x: LigneBrute): LignePsur => ({
  id: x.id, numero: x.numero, produitId: x.produit_id, produit: x.produit, titulaire: x.titulaire, organisationId: x.organisation_id, amm: x.amm,
  autorisationId: x.autorisation_id, periodeDebut: x.periode_debut, periodeFin: x.periode_fin, recuLe: x.recu_le, evaluerAvant: x.evaluer_avant,
  complementAvant: x.complement_avant, etat: x.etat, decision: x.decision, source: x.source, dossier: x.dossier, evaluateurId: x.evaluateur_id,
  evaluateur: nom(x.ev_prenom, x.ev_nom),
});

/** Les rapports, ceux à évaluer d'abord (échéance la plus proche) ; un rapport évalué depuis plus de deux ans n'est plus listé. */
export async function listePsur(sql: Sql, compte: Compte, limite = 500): Promise<LignePsur[]> {
  if (!peutVoirVigilance(compte)) throw new Introuvable();
  const l = await sql<LigneBrute[]>`
    select ${SELECTION(sql)} from rapport_periodique r ${JOINTURES(sql)}
    where r.etat <> 'evalue' or r.evalue_le > now() - interval '2 years'
    order by (r.etat = 'evalue'), (r.etat = 'complements'), r.evaluer_avant, r.numero desc limit ${limite}`;
  return l.map(ligne);
}

/** Rapports qui attendent l'agent : désigné (ou suppléant), ou personne ne l'est et il tient le droit. */
export async function psurAFaire(sql: Sql, compte: Compte): Promise<number> {
  if (!peutDesignerEvaluateurPsur(compte)) return 0;
  const [n] = await sql<{ n: number }[]>`
    select count(*)::int as n from rapport_periodique
    where etat = 'a_evaluer' and (evaluateur_id is null or evaluateur_id in ${sql([compte.id, ...compte.supplee])})`;
  return n!.n;
}

export type AmmAuChoix = { id: string; libelle: string };

/** Les AMM au référentiel, pour enregistrer un rapport reçu hors plateforme. */
export async function ammAuChoix(sql: Executeur): Promise<AmmAuChoix[]> {
  const l = await sql<{ id: string; numero: string; produit: string; titulaire: string }[]>`
    select a.id, a.numero, p.nom as produit, coalesce(o.sigle, o.raison_sociale) as titulaire
    from autorisation a join produit p on p.id = a.produit_id join organisation o on o.id = a.organisation_id
    where a.type = 'amm' order by p.nom, a.numero`;
  return l.map((x) => ({ id: x.id, libelle: `${x.produit} · ${x.numero} · ${x.titulaire}` }));
}

export async function evaluateursAuChoix(sql: Executeur, jour: string): Promise<{ id: string; nom: string }[]> {
  const ids = await comptesAyantDroit(sql, ["vigilance.psur"], jour);
  if (!ids.length) return [];
  const l = await sql<{ id: string; prenom: string | null; nom: string }[]>`select id, prenom, nom from compte where id in ${sql(ids)} order by nom, prenom`;
  return l.map((x) => ({ id: x.id, nom: nom(x.prenom, x.nom)! }));
}

export type GestePsurLu = { nature: string; le: Date; par: string | null; parEspace: "agents" | "usagers" | null; motif: string | null; details: Record<string, unknown> };

export type FichePsur = LignePsur & {
  canal: CanalPsur | null;
  exposition: string | null;
  securite: string | null;
  conclusionTitulaire: string | null;
  pages: number | null;
  commentaire: string | null;
  evalueLe: Date | null;
  evaluePar: string | null;
  signal: string | null;
  creePar: string;
  /** Question posée par l'homologation (transmission). */
  question: string | null;
  /** Dernière demande de compléments. */
  demandeComplements: string | null;
  pieces: Piece[];
  gestes: GestePsurLu[];
  autres: { numero: string; periodeDebut: string; periodeFin: string; etat: EtatPsur; decision: DecisionPsur | null }[];
  permis: GestesPsur;
  peutDeposer: boolean;
  /** Échéance proposée pour des compléments. */
  complementPropose: string;
};

type LigneFiche = LigneBrute & {
  canal: CanalPsur | null; exposition: string | null; securite: string | null; conclusion_titulaire: string | null; pages: number | null;
  commentaire: string | null; evalue_le: Date | null; ep_prenom: string | null; ep_nom: string | null; signal: string | null;
  cp_prenom: string | null; cp_nom: string; parametre_id: string | null;
};

async function chargerRapport(sql: Executeur, numero: string): Promise<LigneFiche | null> {
  const [r] = await sql<LigneFiche[]>`
    select ${SELECTION(sql)}, r.canal, r.exposition, r.securite, r.conclusion_titulaire, r.pages, r.commentaire, r.evalue_le,
           ep.prenom as ep_prenom, ep.nom as ep_nom, s.numero as signal, cp.prenom as cp_prenom, cp.nom as cp_nom, r.parametre_id
    from rapport_periodique r ${JOINTURES(sql)}
    left join compte ep on ep.id = r.evalue_par
    left join compte cp on cp.id = r.cree_par
    left join signal_vigilance s on s.id = r.signal_id
    where r.numero = ${numero}`;
  return r ?? null;
}

const ligneRapport = (r: LigneBrute): LigneRapport => ({
  id: r.id, numero: r.numero, etat: r.etat, organisation_id: r.organisation_id, produit_id: r.produit_id, evaluateur_id: r.evaluateur_id,
});

async function completer(sql: Sql, compte: Compte, r: LigneFiche, jour: string, portail: boolean): Promise<FichePsur> {
  const objet = await objetRapport(sql, compte, ligneRapport(r));
  const [pieces, gestes, autres, { parametre }] = await Promise.all([
    piecesDe(sql, compte, objet),
    sql<{ nature: string; le: Date; motif: string | null; details: Record<string, unknown>; prenom: string | null; nom: string | null; espace: "agents" | "usagers" | null }[]>`
      select g.nature, g.le, g.motif, g.details, c.prenom, c.nom, c.espace
      from geste_psur g left join compte c on c.id = g.par where g.rapport_id = ${r.id} order by g.ordre`,
    sql<{ numero: string; periode_debut: string; periode_fin: string; etat: EtatPsur; decision: DecisionPsur | null }[]>`
      select numero, periode_debut::text, periode_fin::text, etat, decision from rapport_periodique
      where autorisation_id = ${r.autorisation_id} and id <> ${r.id} order by periode_fin desc limit 10`,
    parametreDuCas(sql, r.parametre_id),
  ]);
  // Le titulaire ne lit ni la question interne de l'homologation, ni les gestes internes (désignation, retards).
  const visibles = portail ? gestes.filter((g) => !["evaluateur", "escalade"].includes(g.nature)) : gestes;
  const reception = gestes.find((g) => g.nature === "reception");
  const derniereDemande = [...gestes].reverse().find((g) => g.nature === "complements");
  return {
    ...ligne(r),
    // Le titulaire ne lit pas qui évalue.
    ...(portail ? { evaluateur: null, evaluateurId: null } : {}),
    canal: r.canal,
    exposition: r.exposition,
    securite: r.securite,
    conclusionTitulaire: r.conclusion_titulaire,
    pages: r.pages,
    commentaire: r.commentaire,
    evalueLe: r.evalue_le,
    evaluePar: nom(r.ep_prenom, r.ep_nom),
    signal: portail ? null : r.signal,
    creePar: nom(r.cp_prenom, r.cp_nom)!,
    question: portail ? null : (reception?.motif ?? null),
    demandeComplements: derniereDemande?.motif ?? null,
    pieces,
    gestes: visibles.map((g) => ({
      nature: g.nature,
      le: g.le,
      par: portail && g.espace === "agents" ? "L'agence" : nom(g.prenom, g.nom),
      parEspace: g.espace,
      motif: portail && g.nature === "reception" ? null : g.motif,
      details: portail ? {} : g.details,
    })),
    autres: autres.map((a) => ({ numero: a.numero, periodeDebut: a.periode_debut, periodeFin: a.periode_fin, etat: a.etat, decision: a.decision })),
    permis: gestesDuPsur({
      etat: r.etat,
      fichier: pieces.length > 0,
      evaluateur: peutEvaluerPsur(compte, r.evaluateur_id),
      designer: peutDesignerEvaluateurPsur(compte),
    }),
    peutDeposer: objet.depose(compte),
    complementPropose: ajouterJours(jour, parametre.psur.complement_jours),
  };
}

/** Fiche d'un rapport, vue de la vigilance. */
export async function fichePsur(sql: Sql, compte: Compte, slug: string, jour: string): Promise<FichePsur> {
  if (!peutVoirVigilance(compte)) throw new Introuvable();
  const numero = numeroPsurDeSaisie(slug);
  const r = numero ? await chargerRapport(sql, numero) : null;
  if (!r) throw new Introuvable();
  return completer(sql, compte, r, jour, false);
}

// ─── Réception ─────────────────────────────────────────────────────────────

type Reception = {
  autorisationId: string;
  periodeDebut: string;
  periodeFin: string;
  source: SourcePsur;
  canal: CanalPsur | null;
  dossierId: string | null;
  recuLe: string;
  exposition: string | null;
  securite: string | null;
  conclusion: string | null;
  pages: number | null;
  /** Échéance imposée (transmission par l'homologation) ; sinon : réception + délai des réglages. */
  evaluerAvant?: string;
  /** Question de l'homologation, gardée avec la réception. */
  question?: string | null;
};

async function creerRapport(tx: Tx, ctx: ContexteVigilance, v: Reception): Promise<{ id: string; numero: string; produit: string; evaluerAvant: string; organisationId: string; produitId: string }> {
  const [a] = await tx<{ produit_id: string | null; organisation_id: string | null; produit: string | null }[]>`
    select a.produit_id, a.organisation_id, p.nom as produit from autorisation a left join produit p on p.id = a.produit_id
    where a.id = ${v.autorisationId} and a.type = 'amm'`;
  if (!a) throw new ErreurMetier("Cette AMM n'est pas au référentiel : choisissez-la dans la liste.");
  if (!a.produit_id || !a.organisation_id) throw new ErreurMetier("Cette AMM n'a pas de produit ou de titulaire au référentiel : complétez-la d'abord.");
  if (v.recuLe > ctx.jour) throw new ErreurMetier("La date de réception ne peut pas être dans le futur.");
  if (v.periodeFin > v.recuLe) throw new ErreurMetier("Un rapport se reçoit après la fin de sa période.");
  const { id: parametreId, parametre } = await parametreDuCas(tx, null);
  const echeance = v.evaluerAvant ?? evaluerAvant(v.recuLe, parametre.psur.evaluation_jours);
  const annee = Number(ctx.jour.slice(0, 4));
  const [k] = await tx<{ dernier: number }[]>`
    insert into compteur_psur (annee, dernier) values (${annee}, 1)
    on conflict (annee) do update set dernier = compteur_psur.dernier + 1 returning dernier`;
  const numero = numeroPsur(annee, k!.dernier);
  const [r] = await tx<{ id: string }[]>`
    insert into rapport_periodique (numero, autorisation_id, produit_id, organisation_id, periode_debut, periode_fin, source, canal, dossier_id,
                                    recu_le, cree_par, exposition, securite, conclusion_titulaire, pages, parametre_id, evaluer_avant)
    values (${numero}, ${v.autorisationId}, ${a.produit_id}, ${a.organisation_id}, ${v.periodeDebut}, ${v.periodeFin}, ${v.source}, ${v.canal},
            ${v.dossierId}, ${v.recuLe}, ${ctx.compte.id}, ${v.exposition}, ${v.securite}, ${v.conclusion}, ${v.pages}, ${parametreId}, ${echeance})
    returning id`;
  await geste(tx, r!.id, "reception", ctx.compte.id, v.question ?? null, { source: v.source, ...(v.canal ? { canal: v.canal } : {}), recu_le: v.recuLe });
  await prevenir(
    tx,
    await comptesAyantDroit(tx, ["vigilance.psur"], ctx.jour),
    `${numero} reçu : ${a.produit ?? "rapport périodique"}, à évaluer avant le ${formatDate(echeance)}`,
    lienPsur(numero),
    ctx.compte.id,
  );
  return { id: r!.id, numero, produit: a.produit ?? "", evaluerAvant: echeance, organisationId: a.organisation_id, produitId: a.produit_id };
}

/** La vigilance enregistre un rapport reçu par courriel, courrier ou en main propre ; le fichier se dépose ensuite sur la fiche. */
export async function enregistrerPsur(ctx: ContexteVigilance, brut: unknown): Promise<{ numero: string }> {
  if (!peutEnregistrerPsur(ctx.compte)) throw new Introuvable();
  const v = lire(schemaEnregistrement.safeParse(brut));
  return ctx.sql.begin(async (tx) => {
    const r = await creerRapport(tx, ctx, {
      autorisationId: v.autorisation, periodeDebut: v.periode_debut, periodeFin: v.periode_fin, source: "hors_plateforme", canal: v.canal,
      dossierId: null, recuLe: v.recu_le, exposition: v.exposition, securite: v.securite, conclusion: v.conclusion, pages: v.pages,
    });
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "reception", source: "hors_plateforme", canal: v.canal, autorisation: v.autorisation }));
    return { numero: r.numero };
  });
}

/** Le titulaire (un compte du portail qui le représente pour ce produit) dépose un rapport ; le fichier suit, sur la fiche. */
export async function deposerPsur(ctx: ContexteVigilance, brut: unknown): Promise<{ numero: string }> {
  if (ctx.compte.espace !== "usagers") throw new Introuvable();
  const v = lire(schemaDepot.safeParse(brut));
  return ctx.sql.begin(async (tx) => {
    const [a] = await tx<{ produit_id: string | null; organisation_id: string | null }[]>`
      select produit_id, organisation_id from autorisation where id = ${v.autorisation} and type = 'amm'`;
    if (!a?.produit_id || !a.organisation_id || !(await representeTitulaire(tx, ctx.compte, a.organisation_id, a.produit_id))) {
      throw new ErreurMetier("Cette AMM n'est pas l'une de celles que vous représentez : choisissez-la dans la liste.");
    }
    const r = await creerRapport(tx, ctx, {
      autorisationId: v.autorisation, periodeDebut: v.periode_debut, periodeFin: v.periode_fin, source: "portail", canal: null, dossierId: null,
      recuLe: ctx.jour, exposition: v.exposition, securite: v.securite, conclusion: v.conclusion, pages: v.pages,
    });
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "reception", source: "portail", autorisation: v.autorisation }));
    return { numero: r.numero };
  });
}

// ─── Renouvellement : la demande de l'homologation (EX-RS-P3.2, E3.10) ─────

export type PsurDuDossier = {
  /** L'agent peut transmettre un PSUR (dossier de renouvellement en cours, aucune demande ouverte). */
  peutTransmettre: boolean;
  /** Pourquoi il ne le peut pas (affiché à qui intervient). */
  empeche: string | null;
  pieces: { id: string; libelle: string }[];
  echeanceProposee: string;
  demandes: {
    numero: string;
    demandeeLe: string;
    demandeePar: string;
    repondreAvant: string;
    question: string | null;
    etat: EtatPsur;
    decision: DecisionPsur | null;
    commentaire: string | null;
    evalueLe: Date | null;
    evaluePar: string | null;
    /** La vigilance voit aussi le rapport. */
    lien: string | null;
  }[];
};

/** Encart du dossier de renouvellement : la demande à la vigilance et sa réponse. Null hors renouvellement. */
export async function psurDuDossier(sql: Sql, compte: Compte, f: Fiche, jour: string): Promise<PsurDuDossier | null> {
  if (compte.espace !== "agents" || !peutLireDossier(compte, f.portee)) return null;
  const [h] = await sql<{ famille: string; autorisation_id: string | null }[]>`select famille, autorisation_id from demande_homologation where dossier_id = ${f.id}`;
  if (!h || h.famille !== "renouvellement") return null;
  const [demandes, pieces, { parametre }] = await Promise.all([
    sql<{ numero: string; recu_le: string; evaluer_avant: string; etat: EtatPsur; decision: DecisionPsur | null; commentaire: string | null;
          evalue_le: Date | null; cp_prenom: string | null; cp_nom: string; ep_prenom: string | null; ep_nom: string | null; question: string | null }[]>`
      select r.numero, r.recu_le::text, r.evaluer_avant::text, r.etat, r.decision, r.commentaire, r.evalue_le,
             cp.prenom as cp_prenom, cp.nom as cp_nom, ep.prenom as ep_prenom, ep.nom as ep_nom,
             (select g.motif from geste_psur g where g.rapport_id = r.id and g.nature = 'reception' order by g.ordre limit 1) as question
      from rapport_periodique r join compte cp on cp.id = r.cree_par left join compte ep on ep.id = r.evalue_par
      where r.dossier_id = ${f.id} order by r.cree_le desc`,
    sql<{ id: string; libelle: string }[]>`
      select p.id, p.libelle from piece p
      where p.objet_type = 'dossier' and p.objet_id = ${f.id} and p.retiree_le is null
        and exists (select 1 from piece_version v where v.piece_id = p.id)
      order by p.cree_le`,
    parametreDuCas(sql, null),
  ]);
  const ouverte = demandes.some((d) => d.etat !== "evalue");
  const peut = peutTransmettrePsur(compte, f.portee);
  const empeche = !peut
    ? null
    : !h.autorisation_id
      ? "Ce renouvellement n'est pas rattaché à une AMM : le PSUR ne peut pas être transmis."
      : ouverte
        ? null
        : !pieces.length
          ? "Aucune pièce n'est encore déposée : le PSUR se transmet une fois au dossier."
          : null;
  return {
    peutTransmettre: peut && !ouverte && !empeche,
    empeche,
    pieces,
    echeanceProposee: ajouterJours(jour, parametre.psur.reponse_jours),
    demandes: demandes.map((d) => ({
      numero: d.numero,
      demandeeLe: d.recu_le,
      demandeePar: nom(d.cp_prenom, d.cp_nom)!,
      repondreAvant: d.evaluer_avant,
      question: d.question,
      etat: d.etat,
      decision: d.decision,
      commentaire: d.commentaire,
      evalueLe: d.evalue_le,
      evaluePar: nom(d.ep_prenom, d.ep_nom),
      lien: peutVoirVigilance(compte) ? lienPsur(d.numero) : null,
    })),
  };
}

/**
 * L'agent du renouvellement transmet le dernier PSUR du dossier à la
 * vigilance, avec une échéance : la dernière version de la pièce est copiée
 * (même empreinte, même analyse) sur un rapport ouvert pour l'occasion.
 */
export async function transmettrePsur(ctx: ContextePsur, numeroDossier: string, brut: unknown): Promise<{ numero: string }> {
  if (!ctx.stockage) throw new Error("Stockage absent : la transmission copie un fichier.");
  const stockage = ctx.stockage;
  const f = await chargerFiche(ctx.sql, numeroDossier);
  if (!f || !peutLireDossier(ctx.compte, f.portee)) throw new Introuvable();
  if (!peutTransmettrePsur(ctx.compte, f.portee)) throw new ErreurMetier("Seul un agent qui intervient sur ce dossier en cours transmet le PSUR à la vigilance.");
  const v = lire(schemaTransmission.safeParse(brut));
  if (v.repondre_avant < ctx.jour) throw new ErreurMetier("L'échéance de la réponse ne peut pas être passée.");
  let cle: string | null = null;
  try {
    return await ctx.sql.begin(async (tx) => {
      const [h] = await tx<{ famille: string; autorisation_id: string | null }[]>`
        select famille, autorisation_id from demande_homologation where dossier_id = ${f.id} for update`;
      if (!h || h.famille !== "renouvellement") throw new ErreurMetier("Seul un dossier de renouvellement transmet un PSUR à la vigilance.");
      if (!h.autorisation_id) throw new ErreurMetier("Ce renouvellement n'est pas rattaché à une AMM : le PSUR ne peut pas être transmis.");
      const [ouverte] = await tx<{ numero: string }[]>`select numero from rapport_periodique where dossier_id = ${f.id} and etat <> 'evalue'`;
      if (ouverte) throw new ErreurMetier(`Le PSUR de ce dossier attend déjà la réponse de la vigilance (${ouverte.numero}).`);
      const [p] = await tx<{ id: string; libelle: string; origine: "agents" | "usagers"; visibilite: "dossier" | "interne" }[]>`
        select id, libelle, origine, visibilite from piece where id = ${v.piece} and objet_type = 'dossier' and objet_id = ${f.id} and retiree_le is null`;
      if (!p) throw new ErreurMetier("Cette pièce n'est pas au dossier : choisissez-la dans la liste.");
      const [s] = await tx<{ id: string; numero: number; nom_fichier: string; type_mime: string; taille: string; sha256: string; cle_stockage: string;
                             deposee_le: Date; deposee_par: string; etat_analyse: string; analyse_le: Date | null; analyse_detail: string | null }[]>`
        select id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_le, deposee_par, etat_analyse, analyse_le, analyse_detail
        from piece_version where piece_id = ${p.id} order by numero desc limit 1`;
      if (!s) throw new ErreurMetier("Cette pièce n'a pas encore de fichier.");
      if (s.etat_analyse === "en_attente") throw new ErreurMetier("Ce fichier est en cours d'analyse antivirus : réessayez dans une minute.");
      if (s.etat_analyse === "infectee") throw new ErreurMetier("L'antivirus a bloqué ce fichier : demandez une version saine au demandeur.");

      const r = await creerRapport(tx, ctx, {
        autorisationId: h.autorisation_id, periodeDebut: v.periode_debut, periodeFin: v.periode_fin, source: "renouvellement", canal: null,
        dossierId: f.id, recuLe: ctx.jour, exposition: null, securite: null, conclusion: null, pages: null, evaluerAvant: v.repondre_avant,
        question: v.question,
      });
      const [np] = await tx<{ id: string }[]>`
        insert into piece (objet_type, objet_id, libelle, origine, visibilite, cree_par)
        values ('rapport_periodique', ${r.id}, ${p.libelle}, ${p.origine}, ${p.origine === "usagers" ? "dossier" : p.visibilite}, ${ctx.compte.id})
        returning id`;
      const versionId = randomUUID();
      cle = `pieces/rapport_periodique/${r.id}/${np!.id}/${versionId}/${nomDeCle(s.nom_fichier)}`;
      await stockage.copier(s.cle_stockage, cle);
      await tx`
        insert into piece_version (id, piece_id, numero, nom_fichier, type_mime, taille, sha256, cle_stockage, deposee_le, deposee_par,
                                   etat_analyse, analyse_le, analyse_detail)
        values (${versionId}, ${np!.id}, 1, ${s.nom_fichier}, ${s.type_mime}, ${s.taille}, ${s.sha256}, ${cle}, ${s.deposee_le}, ${s.deposee_par},
                ${s.etat_analyse}, ${s.analyse_le}, ${s.analyse_detail})`;
      await journaliser(tx, [
        trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "reception", source: "renouvellement", dossier: f.numero, repondre_avant: v.repondre_avant }),
        {
          action: "homologation",
          compteId: ctx.compte.id,
          adresseIp: ctx.adresseIp ?? null,
          entite: "dossier",
          entiteId: f.id,
          details: { numero: f.numero, operation: "psur_transmis", rapport: r.numero, piece: p.id, version: s.id, sha256: s.sha256, repondre_avant: v.repondre_avant },
        },
      ]);
      return { numero: r.numero };
    });
  } catch (e) {
    if (cle) await stockage.supprimer(cle).catch(() => {});
    throw e;
  }
}

// ─── Évaluation ────────────────────────────────────────────────────────────

async function rapportPourEvaluer(tx: Tx, compte: Compte, slug: string): Promise<LigneFiche> {
  if (!peutVoirVigilance(compte)) throw new Introuvable();
  const numero = numeroPsurDeSaisie(slug);
  const [verrou] = numero ? await tx<{ id: string }[]>`select id from rapport_periodique where numero = ${numero} for update` : [];
  const r = verrou && numero ? await chargerRapport(tx, numero) : null;
  if (!r) throw new Introuvable();
  return r;
}

function exigerEvaluateur(compte: Compte, r: LigneFiche) {
  if (r.etat === "evalue") throw new ErreurMetier("Ce rapport est déjà évalué : une évaluation ne se modifie plus.");
  if (!peutEvaluerPsur(compte, r.evaluateur_id)) {
    throw new ErreurMetier(r.evaluateur_id ? "Ce rapport a un évaluateur désigné : lui seul (ou qui le supplée) l'évalue." : "L'évaluation des PSUR demande le droit correspondant.");
  }
}

async function exigerFichier(tx: Tx, rapportId: string) {
  const [x] = await tx<{ n: number }[]>`
    select count(*)::int as n from piece p join piece_version v on v.piece_id = p.id
    where p.objet_type = 'rapport_periodique' and p.objet_id = ${rapportId} and p.retiree_le is null`;
  if (!x!.n) throw new ErreurMetier("Le rapport n'a pas encore de fichier : déposez-le avant de conclure.");
}

/** Qui l'évaluation prévient : le titulaire (portail) et, au renouvellement, l'agent qui a transmis. */
async function prevenirConclusion(tx: Tx, ctx: ContexteVigilance, r: LigneFiche, decision: DecisionPsur) {
  const titre = `${r.numero} évalué : ${LIBELLES_DECISION_PSUR[decision].toLowerCase()}`;
  await prevenir(tx, await representantsDuProduit(tx, r.organisation_id, r.produit_id), titre, lienPsurPortail(r.numero), ctx.compte.id);
  if (r.source === "renouvellement" && r.dossier) {
    const [d] = await tx<{ id: string; cree_par: string }[]>`
      select d.id, x.cree_par from dossier d join rapport_periodique x on x.dossier_id = d.id where x.id = ${r.id}`;
    if (d) await prevenir(tx, [d.cree_par], `${r.dossier} : la vigilance a répondu sur le dernier PSUR`, null, ctx.compte.id, d.id);
  }
}

/** Désigner l'évaluateur (ou se désigner). */
export async function designerEvaluateurPsur(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  if (!peutDesignerEvaluateurPsur(ctx.compte)) throw new Introuvable();
  const v = lire(schemaEvaluateur.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const r = await rapportPourEvaluer(tx, ctx.compte, slug);
    if (r.etat === "evalue") throw new ErreurMetier("Ce rapport est déjà évalué.");
    if (!(await comptesAyantDroit(tx, ["vigilance.psur"], ctx.jour)).includes(v.evaluateur)) {
      throw new ErreurMetier("Ce compte n'évalue pas les PSUR : choisissez un agent de la liste.");
    }
    if (v.evaluateur === r.evaluateur_id) return;
    await tx`update rapport_periodique set evaluateur_id = ${v.evaluateur} where id = ${r.id}`;
    await geste(tx, r.id, "evaluateur", ctx.compte.id, null, { evaluateur: v.evaluateur });
    await prevenir(tx, [v.evaluateur], `${r.numero} : vous en êtes l'évaluateur`, lienPsur(r.numero), ctx.compte.id);
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "evaluateur", evaluateur: v.evaluateur }));
  });
}

/** Conclure : bénéfice/risque inchangé, ou mise à jour du RCP (motivée). Sans évaluateur désigné, qui conclut le devient. */
export async function conclurePsur(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaConclusion.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const r = await rapportPourEvaluer(tx, ctx.compte, slug);
    exigerEvaluateur(ctx.compte, r);
    if (r.etat !== "a_evaluer") throw new ErreurMetier("Des compléments sont attendus du titulaire : enregistrez d'abord sa réponse.");
    await exigerFichier(tx, r.id);
    await tx`
      update rapport_periodique set etat = 'evalue', decision = ${v.decision}, commentaire = ${v.commentaire}, evalue_le = now(),
             evalue_par = ${ctx.compte.id}, evaluateur_id = coalesce(evaluateur_id, ${ctx.compte.id})
      where id = ${r.id}`;
    await geste(tx, r.id, "evaluation", ctx.compte.id, v.commentaire, { decision: v.decision });
    await prevenirConclusion(tx, ctx, r, v.decision);
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "evaluation", decision: v.decision }));
  });
}

/** Conclure en ouvrant un signal sur le produit (origine : ce rapport) ; le pilote tient le droit des signaux. */
export async function ouvrirSignalDuPsur(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<{ signal: string }> {
  const v = lire(schemaSignal.safeParse(brut));
  return ctx.sql.begin(async (tx) => {
    const r = await rapportPourEvaluer(tx, ctx.compte, slug);
    exigerEvaluateur(ctx.compte, r);
    if (r.etat !== "a_evaluer") throw new ErreurMetier("Des compléments sont attendus du titulaire : enregistrez d'abord sa réponse.");
    await exigerFichier(tx, r.id);
    const journal: Evenement[] = [];
    const s = await ouvrirSignalTx(
      tx,
      ctx,
      {
        produit: r.produit_id,
        effet: v.effet,
        titre: null,
        code_meddra: null,
        origine: "rapport_periodique",
        precision_origine: `${r.numero} (${r.titulaire}, ${formatDate(r.periode_debut)} – ${formatDate(r.periode_fin)})`,
        constat: v.commentaire,
        cas: [],
        pilote: v.pilote,
      },
      journal,
    );
    await tx`
      update rapport_periodique set etat = 'evalue', decision = 'signal', commentaire = ${v.commentaire}, evalue_le = now(),
             evalue_par = ${ctx.compte.id}, evaluateur_id = coalesce(evaluateur_id, ${ctx.compte.id}), signal_id = ${s.id}
      where id = ${r.id}`;
    await geste(tx, r.id, "evaluation", ctx.compte.id, v.commentaire, { decision: "signal", signal: s.numero });
    await prevenirConclusion(tx, ctx, r, "signal");
    journal.push(trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "evaluation", decision: "signal", signal: s.numero }));
    await journaliser(tx, journal);
    return { signal: s.numero };
  });
}

/** Demander des compléments au titulaire : l'horloge s'arrête jusqu'à sa réponse. */
export async function demanderComplementsPsur(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaComplements.safeParse(brut));
  if (v.repondre_avant <= ctx.jour) throw new ErreurMetier("L'échéance de la réponse vient après aujourd'hui.");
  await ctx.sql.begin(async (tx) => {
    const r = await rapportPourEvaluer(tx, ctx.compte, slug);
    exigerEvaluateur(ctx.compte, r);
    if (r.etat !== "a_evaluer") throw new ErreurMetier("Des compléments sont déjà attendus du titulaire.");
    await tx`
      update rapport_periodique set etat = 'complements', horloge_arretee_le = ${ctx.jour}, complement_avant = ${v.repondre_avant},
             relance_le = null, evaluateur_id = coalesce(evaluateur_id, ${ctx.compte.id})
      where id = ${r.id}`;
    await geste(tx, r.id, "complements", ctx.compte.id, v.demande, { repondre_avant: v.repondre_avant });
    await prevenir(
      tx,
      await representantsDuProduit(tx, r.organisation_id, r.produit_id),
      `${r.numero} : compléments demandés avant le ${formatDate(v.repondre_avant)}`,
      lienPsurPortail(r.numero),
      ctx.compte.id,
    );
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "complements", repondre_avant: v.repondre_avant }));
  });
}

/** La réponse aux compléments relance l'horloge : l'échéance recule du temps d'attente. */
async function reprendre(tx: Tx, ctx: ContexteVigilance, r: LigneFiche, reponse: string, horsPlateforme: boolean) {
  const [h] = await tx<{ horloge_arretee_le: string; evaluer_avant: string }[]>`
    select horloge_arretee_le::text, evaluer_avant::text from rapport_periodique where id = ${r.id}`;
  const echeance = echeanceApresReprise(h!.evaluer_avant, h!.horloge_arretee_le, ctx.jour);
  await tx`
    update rapport_periodique set etat = 'a_evaluer', horloge_arretee_le = null, complement_avant = null, evaluer_avant = ${echeance}
    where id = ${r.id}`;
  await geste(tx, r.id, "reponse", ctx.compte.id, reponse, { evaluer_avant: echeance, ...(horsPlateforme ? { hors_plateforme: true } : {}) });
  return echeance;
}

/** Le titulaire répond aux compléments (ses fichiers se déposent sur la fiche). */
export async function repondrePsur(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  if (ctx.compte.espace !== "usagers") throw new Introuvable();
  const v = lire(schemaReponse.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const numero = numeroPsurDeSaisie(slug);
    const [verrou] = numero ? await tx<{ id: string }[]>`select id from rapport_periodique where numero = ${numero} for update` : [];
    const r = verrou && numero ? await chargerRapport(tx, numero) : null;
    if (!r || !(await representeTitulaire(tx, ctx.compte, r.organisation_id, r.produit_id))) throw new Introuvable();
    if (r.etat !== "complements") throw new ErreurMetier("Aucun complément n'est attendu sur ce rapport.");
    await reprendre(tx, ctx, r, v.reponse, false);
    await prevenir(tx, await evaluateurs(tx, r.evaluateur_id, ctx.jour), `${r.numero} : le titulaire a répondu`, lienPsur(r.numero), ctx.compte.id);
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "reponse" }));
  });
}

/** Réponse du titulaire reçue hors plateforme : l'évaluateur l'enregistre et reprend l'évaluation. */
export async function reprendrePsur(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaReponse.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const r = await rapportPourEvaluer(tx, ctx.compte, slug);
    exigerEvaluateur(ctx.compte, r);
    if (r.etat !== "complements") throw new ErreurMetier("Aucun complément n'est attendu sur ce rapport.");
    await reprendre(tx, ctx, r, v.reponse, true);
    await journaliser(tx, trace(r.numero, ctx.compte.id, ctx.adresseIp, { operation: "reponse", hors_plateforme: true }));
  });
}

// ─── Portail du titulaire ──────────────────────────────────────────────────

export type PsurPortail = {
  /** AMM que le compte représente, pour déposer. */
  amm: AmmAuChoix[];
  rapports: LignePsur[];
};

/** Les rapports des AMM que couvrent les représentations en cours du compte. */
export async function psurDuCompte(sql: Sql, compte: Compte): Promise<PsurPortail> {
  if (compte.espace !== "usagers") throw new Introuvable();
  const reps = await representationsDuCompte(sql, compte.id);
  const amm = (await Promise.all(reps.map((r) => autorisationsDuTitulaire(sql, r).then((l) => l.map((a) => ({ ...a, titulaire: r.organisation }))))))
    .flat()
    .filter((a) => a.produit_id)
    .map((a) => ({ id: a.id, libelle: `${a.produit} · ${a.numero}${reps.length > 1 ? ` · ${a.titulaire}` : ""}` }));
  if (!amm.length) return { amm, rapports: [] };
  const l = await sql<LigneBrute[]>`
    select ${SELECTION(sql)} from rapport_periodique r ${JOINTURES(sql)}
    where r.autorisation_id in ${sql(amm.map((a) => a.id))}
    order by (r.etat = 'evalue'), r.recu_le desc limit 200`;
  return { amm, rapports: l.map((x) => ({ ...ligne(x), evaluateur: null, evaluateurId: null })) };
}

/** Fiche d'un rapport, vue du titulaire. */
export async function fichePsurPortail(sql: Sql, compte: Compte, slug: string, jour: string): Promise<FichePsur> {
  if (compte.espace !== "usagers") throw new Introuvable();
  const numero = numeroPsurDeSaisie(slug);
  const r = numero ? await chargerRapport(sql, numero) : null;
  if (!r || !(await representeTitulaire(sql, compte, r.organisation_id, r.produit_id))) throw new Introuvable();
  return completer(sql, compte, r, jour, true);
}

// ─── Échéancier ────────────────────────────────────────────────────────────

/** Évaluation en retard, titulaire silencieux : l'évaluateur (ou la vigilance) est prévenu, une fois ; le titulaire est relancé. */
export async function escaladerPsur(sql: Sql, jour: string): Promise<number> {
  return sql.begin(async (tx) => {
    const retards = await tx<{ id: string; numero: string; evaluateur_id: string | null; evaluer_avant: string; dossier_id: string | null; cree_par: string; dossier: string | null }[]>`
      update rapport_periodique r set escalade_le = now()
      from rapport_periodique x left join dossier d on d.id = x.dossier_id
      where r.id = x.id and r.etat = 'a_evaluer' and r.evaluer_avant < ${jour} and r.escalade_le is null
      returning r.id, r.numero, r.evaluateur_id, r.evaluer_avant::text as evaluer_avant, r.dossier_id, r.cree_par, d.numero as dossier`;
    for (const x of retards) {
      await prevenir(tx, await evaluateurs(tx, x.evaluateur_id, jour), `${x.numero} : l'évaluation est en retard (échéance du ${formatDate(x.evaluer_avant)})`, lienPsur(x.numero));
      if (x.dossier_id) await prevenir(tx, [x.cree_par], `${x.dossier} : la vigilance n'a pas encore répondu sur le dernier PSUR`, null, undefined, x.dossier_id);
      await geste(tx, x.id, "escalade", null, null, { echeance: x.evaluer_avant });
    }
    const silences = await tx<{ id: string; numero: string; evaluateur_id: string | null; organisation_id: string; produit_id: string; complement_avant: string }[]>`
      update rapport_periodique set relance_le = now()
      where etat = 'complements' and complement_avant < ${jour} and relance_le is null
      returning id, numero, evaluateur_id, organisation_id, produit_id, complement_avant::text as complement_avant`;
    for (const x of silences) {
      await prevenir(tx, await representantsDuProduit(tx, x.organisation_id, x.produit_id), `${x.numero} : les compléments demandés sont attendus`, lienPsurPortail(x.numero));
      await prevenir(tx, await evaluateurs(tx, x.evaluateur_id, jour), `${x.numero} : le titulaire n'a pas répondu (échéance du ${formatDate(x.complement_avant)})`, lienPsur(x.numero));
      await geste(tx, x.id, "relance", null, null, { echeance: x.complement_avant });
    }
    if (retards.length + silences.length) {
      await journaliser(tx, [
        ...retards.map((x) => trace(x.numero, null, null, { operation: "escalade", delai: "evaluation" })),
        ...silences.map((x) => trace(x.numero, null, null, { operation: "relance", delai: "complements" })),
      ]);
    }
    return retards.length + silences.length;
  });
}
