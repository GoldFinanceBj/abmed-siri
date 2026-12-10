import "server-only";
import type postgres from "postgres";
import { peut, peutOuvrirSignal, peutPiloterSignal, peutRattacherCas, peutVoirVigilance, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import { articles } from "@/modules/homologation/commission-regles";
import { comptesAyantDroit } from "@/modules/inspection/mesures";
import type { ContexteVigilance } from "@/modules/vigilance/cas";
import { numeroDeSaisie as numeroCasDeSaisie, resumeCas, type Contenu, type EtatCas, type NatureCas } from "@/modules/vigilance/cas-regles";
import { etatComite, instancesSaisissables, secretariat, type EtatComite, type InstanceSaisissable } from "@/modules/vigilance/comites";
import { parametreDuCas } from "@/modules/vigilance/parametrage";
import type { EffetMesureSignal, Parametre } from "@/modules/vigilance/regles";
import {
  gestesDuSignal,
  lienSignal,
  mesureEnPlace,
  numeroSignal,
  numeroSignalDeSaisie,
  prochainPoint,
  schemaBilan,
  schemaCloture,
  schemaConstat,
  schemaMesure,
  schemaMotif,
  schemaOuverture,
  schemaRattachement,
  schemaSaisineSignal,
  schemaSurveillance,
  schemaValidation,
  titreDuSignal,
  typeDeMesure,
  type ConclusionSignal,
  type EtatSignal,
  type Gestes,
  type OrigineSignal,
  type Ouverture,
} from "@/modules/vigilance/signaux-regles";

// Signaux et mesures (migration 0032, VIG-07, SUR-02). Un agent qui tient
// le droit des signaux ouvre un signal sur un produit du référentiel et en
// devient le pilote (ou en désigne un). Le pilote le valide, rattache les
// cas qui le fondent, rédige son constat, le met au besoin sous surveillance
// jusqu'à un point daté, le soumet à une instance (même chemin que les cas :
// saisine, séance, avis arrêté par le secrétariat, appliqué à la clôture de
// la séance), décide des mesures, en constate la mise en œuvre et clôt.
// Une suspension ou un retrait d'AMM s'ouvre à l'homologation (dossier de
// mesure d'office, 0029) qui porte la mesure du signal ; la mise en œuvre
// se constate quand l'AMM a changé de statut. Le journal ne reprend ni le
// constat ni le contenu des cas.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

function lire<T>(r: { success: true; data: T } | { success: false; error: { issues: { message: string }[] } }): T {
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Saisie incomplète.");
  return r.data;
}

const trace = (numero: string, compteId: string | null, adresseIp: string | null | undefined, details: Record<string, unknown>): Evenement => ({
  action: "vigilance",
  compteId,
  adresseIp: adresseIp ?? null,
  entite: "signal_vigilance",
  entiteId: numero,
  details,
});

async function geste(tx: Tx, signalId: string, nature: string, par: string | null, motif: string | null, details: Record<string, unknown> = {}) {
  await tx`insert into geste_signal (signal_id, nature, par, motif, details) values (${signalId}, ${nature}, ${par}, ${motif}, ${tx.json(details as postgres.JSONValue)})`;
}

async function prevenir(tx: Executeur, comptes: Iterable<string>, titre: string, lien: string, sauf?: string) {
  for (const c of new Set(comptes)) {
    if (c === sauf) continue;
    await tx`insert into notification (compte_id, type, titre, lien) values (${c}, 'vigilance', ${titre.slice(0, 300)}, ${lien})`;
  }
}

const nom = (prenom: string | null, n: string | null) => (n ? [prenom, n].filter(Boolean).join(" ") : null);
/** Lien (sans paramètre : la notification n'en porte pas) qui mène à « Prendre une mesure » sur l'AMM, pour la mesure du signal. */
export const lienMesureAmm = (mesureId: string) => `/dossiers/mesure/signal/${mesureId}`;

// ─── Lecture ───────────────────────────────────────────────────────────────

export type LigneSignal = {
  id: string;
  numero: string;
  titre: string;
  produitId: string;
  produit: string;
  effet: string;
  origine: OrigineSignal;
  etat: EtatSignal;
  ouvertLe: Date;
  piloteId: string;
  pilote: string;
  nbCas: number;
  revoirLe: string | null;
  /** Saisine en attente : soumise, ou inscrite à une séance. */
  saisine: "saisine" | "inscrit" | null;
  mesuresOuvertes: number;
  /** La dernière mesure décidée (libellé), pour la liste. */
  derniereMesure: string | null;
  conclusion: ConclusionSignal | null;
  closLe: Date | null;
};

type LigneBrute = {
  id: string; numero: string; titre: string; produit_id: string; produit: string; effet: string; origine: OrigineSignal; etat: EtatSignal;
  ouvert_le: Date; pilote_id: string; pilote: string; nb_cas: number; revoir_le: string | null; saisine: "saisine" | "inscrit" | null;
  mesures_ouvertes: number; derniere_mesure: string | null; conclusion: ConclusionSignal | null; clos_le: Date | null;
};

const SELECTION = (sql: Executeur) => sql`
  s.id, s.numero, s.titre, s.produit_id, p.nom as produit, s.effet, s.origine, s.etat, s.ouvert_le, s.pilote_id,
  concat_ws(' ', pi.prenom, pi.nom) as pilote,
  (select count(*)::int from signal_cas sc where sc.signal_id = s.id and sc.detache_le is null) as nb_cas,
  s.revoir_le::text as revoir_le,
  (select case when exists (select 1 from point_vigilance pv where pv.saisine_id = sa.id and pv.retire_le is null and pv.traite_le is null) then 'inscrit' else 'saisine' end
     from saisine_comite sa where sa.signal_id = s.id and sa.avis_le is null and sa.retiree_le is null) as saisine,
  (select count(*)::int from mesure_signal m where m.signal_id = s.id and m.appliquee_le is null and m.annulee_le is null) as mesures_ouvertes,
  (select m.libelle from mesure_signal m where m.signal_id = s.id and m.annulee_le is null order by m.decidee_le desc limit 1) as derniere_mesure,
  s.conclusion, s.clos_le`;

const JOINTURES = (sql: Executeur) => sql`join produit p on p.id = s.produit_id join compte pi on pi.id = s.pilote_id`;

const ligne = (x: LigneBrute): LigneSignal => ({
  id: x.id, numero: x.numero, titre: x.titre, produitId: x.produit_id, produit: x.produit, effet: x.effet, origine: x.origine, etat: x.etat,
  ouvertLe: x.ouvert_le, piloteId: x.pilote_id, pilote: x.pilote, nbCas: x.nb_cas, revoirLe: x.revoir_le, saisine: x.saisine,
  mesuresOuvertes: x.mesures_ouvertes, derniereMesure: x.derniere_mesure, conclusion: x.conclusion, closLe: x.clos_le,
});

/** Les signaux, les ouverts d'abord puis les plus récents ; un signal clos depuis plus de deux ans n'est plus listé. */
export async function listeSignaux(sql: Sql, compte: Compte, limite = 500): Promise<LigneSignal[]> {
  if (!peutVoirVigilance(compte)) throw new Introuvable();
  const l = await sql<LigneBrute[]>`
    select ${SELECTION(sql)} from signal_vigilance s ${JOINTURES(sql)}
    where s.etat <> 'clos' or s.clos_le > now() - interval '2 years'
    order by (s.etat = 'clos'), s.ouvert_le desc limit ${limite}`;
  return l.map(ligne);
}

/** Signaux à mener par l'agent (pilote ou suppléant) : à valider, point de surveillance atteint, avis rendu, mesures à constater. */
export async function signauxAFaire(sql: Sql, compte: Compte, jour: string): Promise<number> {
  if (!peutOuvrirSignal(compte)) return 0;
  const [n] = await sql<{ n: number }[]>`
    select count(*)::int as n from signal_vigilance s
    where s.pilote_id in ${sql([compte.id, ...compte.supplee])}
      and (s.etat = 'validation'
        or (s.etat = 'surveillance' and s.revoir_le <= ${jour})
        or (s.etat = 'avis' and not exists (select 1 from saisine_comite sa where sa.signal_id = s.id and sa.avis_le is null and sa.retiree_le is null))
        or s.etat = 'mesure')`;
  return n!.n;
}

export type CasLie = {
  numero: string;
  recuLe: Date;
  etat: EtatCas;
  nature: NatureCas;
  grave: boolean | null;
  produit: string;
  effet: string;
  rattacheLe: Date;
  rattachePar: string | null;
};

export type MesureLue = {
  id: string;
  typeCode: string;
  libelle: string;
  effet: EffetMesureSignal;
  description: string;
  echeance: string | null;
  decideeLe: Date;
  decideePar: string;
  appliqueeLe: Date | null;
  appliqueePar: string | null;
  bilan: string | null;
  annuleeLe: Date | null;
  motifAnnulation: string | null;
  autorisation: { id: string; numero: string; statut: string } | null;
  /** Dossier de mesure ouvert à l'homologation (suspension, retrait). */
  dossier: { numero: string; statut: string } | null;
  /** L'AMM a pris le statut que la mesure demande. */
  enPlace: boolean;
};

export type GesteSignalLu = { nature: string; le: Date; par: string | null; motif: string | null; details: Record<string, unknown>; /** Le pilote désigné, nommé. */ cible: string | null };

export type FicheSignal = LigneSignal & {
  codeMeddra: string | null;
  precisionOrigine: string | null;
  titulaire: string | null;
  ouvertPar: string | null;
  constat: string | null;
  valideLe: Date | null;
  motifCloture: string | null;
  closPar: string | null;
  cas: CasLie[];
  mesures: MesureLue[];
  comite: EtatComite;
  gestes: GesteSignalLu[];
  parametre: Parametre;
  /** AMM du produit, pour une mesure. */
  autorisations: { id: string; numero: string; statut: string }[];
  instances: InstanceSaisissable[];
  /** Ce que l'agent peut faire du signal. */
  droits: Gestes & { piloter: boolean; designer: boolean; ouvrirMesureAmm: boolean };
};

type SignalBrut = LigneBrute & {
  code_meddra: string | null; precision_origine: string | null; titulaire: string | null; ouvert_par: string | null; constat: string | null;
  valide_le: Date | null; motif_cloture: string | null; clos_par: string | null; parametre_id: string | null;
};

async function signalDuSlug(sql: Executeur, slug: string): Promise<SignalBrut> {
  const numero = numeroSignalDeSaisie(slug);
  if (!numero) throw new Introuvable();
  const [s] = await sql<SignalBrut[]>`
    select ${SELECTION(sql)}, s.code_meddra, s.precision_origine, o.raison_sociale as titulaire,
           nullif(concat_ws(' ', op.prenom, op.nom), '') as ouvert_par, s.constat, s.valide_le, s.motif_cloture,
           nullif(concat_ws(' ', cp.prenom, cp.nom), '') as clos_par, s.parametre_id
    from signal_vigilance s ${JOINTURES(sql)}
    left join organisation o on o.id = p.titulaire_id
    left join compte op on op.id = s.ouvert_par left join compte cp on cp.id = s.clos_par
    where s.numero = ${numero}`;
  if (!s) throw new Introuvable();
  return s;
}

/** Situation du signal : ce que les gestes permis en déduisent. */
function situation(s: { etat: EtatSignal }, comite: EtatComite, p: Parametre, instances: InstanceSaisissable[], mesuresOuvertes: number) {
  const requis = p.signaux.avis_prealable ? instances.find((i) => i.code === p.signaux.avis_prealable) : undefined;
  return {
    etat: s.etat,
    saisineOuverte: Boolean(comite.saisine),
    avisObtenu: requis ? comite.saisines.some((x) => x.avis && x.instance.code === requis.code) : true,
    avisRequis: requis ? articles(requis).de : p.signaux.avis_prealable ? `de l'instance ${p.signaux.avis_prealable}` : null,
    mesuresOuvertes,
    instancesSaisissables: instances.length,
  };
}

export async function ficheSignal(sql: Sql, compte: Compte, slug: string): Promise<FicheSignal> {
  if (!peutVoirVigilance(compte)) throw new Introuvable();
  const s = await signalDuSlug(sql, slug);
  const { parametre } = await parametreDuCas(sql, s.parametre_id);
  const cas = await sql<{ numero: string; recu_le: Date; etat: EtatCas; nature: NatureCas; grave: boolean | null; contenu: Contenu; rattache_le: Date; rattache_par: string | null }[]>`
    select c.numero, c.recu_le, c.etat, c.nature, c.grave, v.contenu, l.rattache_le, nullif(concat_ws(' ', r.prenom, r.nom), '') as rattache_par
    from signal_cas l join cas_vigilance c on c.id = l.cas_id
    join lateral (select contenu from cas_version where cas_id = c.id order by numero desc limit 1) v on true
    left join compte r on r.id = l.rattache_par
    where l.signal_id = ${s.id} and l.detache_le is null order by c.recu_le`;
  const mesures = await sql<{
    id: string; type_code: string; libelle: string; effet: EffetMesureSignal; description: string; echeance: string | null;
    decidee_le: Date; decidee_par: string; appliquee_le: Date | null; appliquee_par: string | null; bilan: string | null;
    annulee_le: Date | null; motif_annulation: string | null; a_id: string | null; a_numero: string | null; a_statut: string | null;
    d_numero: string | null; d_statut: string | null;
  }[]>`
    select m.id, m.type_code, m.libelle, m.effet, m.description, m.echeance::text as echeance, m.decidee_le,
           concat_ws(' ', dp.prenom, dp.nom) as decidee_par, m.appliquee_le, nullif(concat_ws(' ', ap.prenom, ap.nom), '') as appliquee_par,
           m.bilan, m.annulee_le, m.motif_annulation, a.id as a_id, a.numero as a_numero, a.statut as a_statut,
           d.numero as d_numero, d.statut as d_statut
    from mesure_signal m join compte dp on dp.id = m.decidee_par left join compte ap on ap.id = m.appliquee_par
    left join autorisation a on a.id = m.autorisation_id
    left join demande_homologation dh on dh.mesure_signal_id = m.id left join dossier d on d.id = dh.dossier_id
    where m.signal_id = ${s.id} order by m.decidee_le`;
  const gestes = await sql<GesteSignalLu[]>`
    select g.nature, g.le, nullif(concat_ws(' ', p.prenom, p.nom), '') as par, g.motif, g.details,
           nullif(concat_ws(' ', d.prenom, d.nom), '') as cible
    from geste_signal g left join compte p on p.id = g.par left join compte d on d.id::text = g.details->>'pilote'
    where g.signal_id = ${s.id} order by g.ordre`;
  const autorisations = await sql<{ id: string; numero: string; statut: string }[]>`
    select id, numero, statut from autorisation where produit_id = ${s.produit_id} and type = 'amm' order by numero`;
  const comite = await etatComite(sql, s.id, "signal");
  const instances = await instancesSaisissables(sql);
  const mesuresLues: MesureLue[] = mesures.map((m) => ({
    id: m.id, typeCode: m.type_code, libelle: m.libelle, effet: m.effet, description: m.description, echeance: m.echeance,
    decideeLe: m.decidee_le, decideePar: m.decidee_par, appliqueeLe: m.appliquee_le, appliqueePar: m.appliquee_par, bilan: m.bilan,
    annuleeLe: m.annulee_le, motifAnnulation: m.motif_annulation,
    autorisation: m.a_id ? { id: m.a_id, numero: m.a_numero!, statut: m.a_statut! } : null,
    dossier: m.d_numero ? { numero: m.d_numero, statut: m.d_statut! } : null,
    enPlace: mesureEnPlace(m.effet, m.a_statut),
  }));
  const ouvertes = mesuresLues.filter((m) => !m.appliqueeLe && !m.annuleeLe).length;
  const pilote = peutPiloterSignal(compte, s.pilote_id);
  const g = gestesDuSignal(situation(s, comite, parametre, instances, ouvertes));
  const aucun: Gestes = {
    valider: false, constat: false, surveiller: false, reprendre: false, saisir: false, retirerSaisine: false, decider: false,
    deciderEmpeche: null, clore: false, conclusions: [], cloreEmpeche: null, rattacher: false,
  };
  return {
    ...ligne(s),
    codeMeddra: s.code_meddra,
    precisionOrigine: s.precision_origine,
    titulaire: s.titulaire,
    ouvertPar: s.ouvert_par,
    constat: s.constat,
    valideLe: s.valide_le,
    motifCloture: s.motif_cloture,
    closPar: s.clos_par,
    cas: cas.map((c) => {
      const r = resumeCas(c.contenu);
      return { numero: c.numero, recuLe: c.recu_le, etat: c.etat, nature: c.nature, grave: c.grave, produit: r.produit, effet: r.effet, rattacheLe: c.rattache_le, rattachePar: c.rattache_par };
    }),
    mesures: mesuresLues,
    comite,
    gestes,
    parametre,
    autorisations,
    instances,
    droits: {
      ...(pilote ? g : aucun),
      piloter: pilote,
      designer: peutOuvrirSignal(compte) && s.etat !== "clos",
      ouvrirMesureAmm: peut(compte, "homologation.mesures"),
    },
  };
}

/** Produits du référentiel, pour ouvrir un signal : « nom · forme », avec leurs AMM. */
export async function produitsAuChoix(sql: Executeur): Promise<{ id: string; libelle: string }[]> {
  return sql<{ id: string; libelle: string }[]>`
    select p.id, p.nom || coalesce(' · ' || p.forme, '')
             || coalesce(' (AMM ' || (select string_agg(a.numero, ', ' order by a.numero) from autorisation a where a.produit_id = p.id and a.type = 'amm') || ')', '') as libelle
    from produit p order by lower(p.nom), p.forme limit 5000`;
}

/** Agents qui peuvent piloter un signal. */
export async function pilotesAuChoix(sql: Executeur, jour: string): Promise<{ id: string; nom: string }[]> {
  const ids = await comptesAyantDroit(sql, ["vigilance.signaux"], jour);
  if (!ids.length) return [];
  return sql<{ id: string; nom: string }[]>`select id, concat_ws(' ', prenom, nom) as nom from compte where id in ${sql(ids)} order by nom, prenom`;
}

/** Signaux auxquels un cas est rattaché, et signaux ouverts où le rattacher (fiche du cas). */
export async function signauxDuCas(sql: Sql, compte: Compte, casId: string): Promise<{ lies: { numero: string; titre: string; etat: EtatSignal }[]; ouverts: { numero: string; titre: string }[] }> {
  if (!peutVoirVigilance(compte)) return { lies: [], ouverts: [] };
  const lies = await sql<{ numero: string; titre: string; etat: EtatSignal }[]>`
    select s.numero, s.titre, s.etat from signal_cas l join signal_vigilance s on s.id = l.signal_id
    where l.cas_id = ${casId} and l.detache_le is null order by s.ouvert_le desc`;
  const ouverts = await sql<{ numero: string; titre: string }[]>`
    select s.numero, s.titre from signal_vigilance s
    where s.etat <> 'clos' and not exists (select 1 from signal_cas l where l.signal_id = s.id and l.cas_id = ${casId} and l.detache_le is null)
    order by s.ouvert_le desc limit 200`;
  return { lies, ouverts };
}

// ─── Gestes ────────────────────────────────────────────────────────────────

type Verrou = { id: string; numero: string; titre: string; etat: EtatSignal; pilote_id: string; produit_id: string; parametre_id: string | null; revoir_le: string | null };

async function verrouiller(tx: Tx, slug: string): Promise<Verrou> {
  const numero = numeroSignalDeSaisie(slug);
  if (!numero) throw new Introuvable();
  const [s] = await tx<Verrou[]>`
    select id, numero, titre, etat, pilote_id, produit_id, parametre_id, revoir_le::text as revoir_le
    from signal_vigilance where numero = ${numero} for update`;
  if (!s) throw new Introuvable();
  return s;
}

/** Le signal, verrouillé, mené par son pilote ; avec les gestes permis dans son état. */
async function pourLePilote(tx: Tx, c: Compte, slug: string): Promise<{ s: Verrou; g: Gestes; p: Parametre; comite: EtatComite; instances: InstanceSaisissable[] }> {
  const s = await verrouiller(tx, slug);
  if (!peutPiloterSignal(c, s.pilote_id)) throw new Introuvable();
  if (s.etat === "clos") throw new ErreurMetier("Ce signal est clos : il ne change plus. Ouvrez-en un nouveau si une information nouvelle le justifie.");
  const { parametre } = await parametreDuCas(tx, s.parametre_id);
  const comite = await etatComite(tx, s.id, "signal");
  const instances = await instancesSaisissables(tx);
  const [m] = await tx<{ n: number }[]>`select count(*)::int as n from mesure_signal where signal_id = ${s.id} and appliquee_le is null and annulee_le is null`;
  return { s, g: gestesDuSignal(situation(s, comite, parametre, instances, m!.n)), p: parametre, comite, instances };
}

const RECHARGER = "Ce geste n'est plus possible dans l'état du signal : rechargez la page.";

async function controlerPilote(tx: Executeur, id: string, jour: string): Promise<void> {
  if (!(await comptesAyantDroit(tx, ["vigilance.signaux"], jour)).includes(id)) {
    throw new ErreurMetier("Ce compte ne pilote pas les signaux : choisissez un agent de la liste.");
  }
}

async function casValide(tx: Executeur, saisi: string): Promise<{ id: string; numero: string }> {
  const numero = numeroCasDeSaisie(saisi);
  const [c] = numero
    ? await tx<{ id: string; numero: string; valide_le: Date | null; etat: EtatCas }[]>`select id, numero, valide_le, etat from cas_vigilance where numero = ${numero}`
    : [];
  if (!c) throw new ErreurMetier(`Le cas « ${saisi.slice(0, 40)} » n'existe pas : vérifiez son numéro (VIG 2026-0001).`);
  if (!c.valide_le || c.etat === "fusionne" || c.etat === "non_retenu") {
    throw new ErreurMetier(`Le cas ${c.numero} n'est pas un cas valide (à trier, fusionné ou non retenu) : il ne fonde pas un signal.`);
  }
  return c;
}

/** Un agent qui tient le droit des signaux ouvre un signal ; il en est le pilote, sauf s'il en désigne un autre. */
export async function ouvrirSignal(ctx: ContexteVigilance, brut: unknown): Promise<{ numero: string }> {
  if (!peutOuvrirSignal(ctx.compte)) throw new Introuvable();
  const v = lire(schemaOuverture.safeParse(brut));
  return ctx.sql.begin((tx) => ouvrirSignalTx(tx, ctx, v));
}

/**
 * Ouverture dans une transaction en cours — aussi depuis l'évaluation d'un
 * rapport périodique (0033), dont l'évaluateur peut ne pas tenir le droit
 * des signaux : le pilote, lui, le tient toujours. Avec `journal`, l'événement
 * y est rangé, pour que l'appelant l'écrive en dernier.
 */
export async function ouvrirSignalTx(tx: Tx, ctx: ContexteVigilance, v: Ouverture, journal?: Evenement[]): Promise<{ id: string; numero: string }> {
  const [p] = await tx<{ id: string; nom: string }[]>`select id, nom from produit where id = ${v.produit}`;
  if (!p) throw new ErreurMetier("Ce produit n'est pas au référentiel : choisissez-le dans la liste.");
  const pilote = v.pilote ?? ctx.compte.id;
  await controlerPilote(tx, pilote, ctx.jour);
  const cas: { id: string; numero: string }[] = [];
  for (const n of v.cas) {
    const c = await casValide(tx, n);
    if (!cas.some((x) => x.id === c.id)) cas.push(c);
  }
  const { id: parametreId } = await parametreDuCas(tx, null);
  const annee = Number(ctx.jour.slice(0, 4));
  const [k] = await tx<{ dernier: number }[]>`
    insert into compteur_signal (annee, dernier) values (${annee}, 1)
    on conflict (annee) do update set dernier = compteur_signal.dernier + 1 returning dernier`;
  const numero = numeroSignal(annee, k!.dernier);
  const [s] = await tx<{ id: string }[]>`
    insert into signal_vigilance (numero, titre, produit_id, effet, code_meddra, origine, precision_origine, ouvert_par, pilote_id, parametre_id, constat)
    values (${numero}, ${titreDuSignal(p.nom, v.effet, v.titre)}, ${p.id}, ${v.effet}, ${v.code_meddra}, ${v.origine}, ${v.precision_origine},
            ${ctx.compte.id}, ${pilote}, ${parametreId}, ${v.constat})
    returning id`;
  for (const c of cas) await tx`insert into signal_cas (signal_id, cas_id, rattache_par) values (${s!.id}, ${c.id}, ${ctx.compte.id})`;
  await geste(tx, s!.id, "ouverture", ctx.compte.id, null, { produit: p.nom, origine: v.origine, cas: cas.map((c) => c.numero), ...(pilote !== ctx.compte.id ? { pilote } : {}) });
  await prevenir(tx, [pilote], `Signal ${numero} : vous en êtes le pilote`, lienSignal(numero), ctx.compte.id);
  const e = trace(numero, ctx.compte.id, ctx.adresseIp, { operation: "ouverture", produit: p.id, origine: v.origine, cas: cas.length, pilote });
  if (journal) journal.push(e);
  else await journaliser(tx, e);
  return { id: s!.id, numero };
}

/** Un agent qui tient le droit des signaux désigne le pilote (ou se désigne). */
export async function designerPilote(ctx: ContexteVigilance, slug: string, brut: { pilote?: unknown }): Promise<void> {
  if (!peutOuvrirSignal(ctx.compte)) throw new Introuvable();
  const pilote = typeof brut.pilote === "string" ? brut.pilote : "";
  if (!/^[0-9a-f-]{36}$/.test(pilote)) throw new ErreurMetier("Choisissez le pilote.");
  await ctx.sql.begin(async (tx) => {
    const s = await verrouiller(tx, slug);
    if (s.etat === "clos") throw new ErreurMetier("Ce signal est clos : son pilote ne change plus.");
    await controlerPilote(tx, pilote, ctx.jour);
    if (s.pilote_id === pilote) return;
    await tx`update signal_vigilance set pilote_id = ${pilote} where id = ${s.id}`;
    await geste(tx, s.id, "pilote", ctx.compte.id, null, { pilote });
    await prevenir(tx, [pilote], `Signal ${s.numero} : vous en êtes le pilote`, lienSignal(s.numero), ctx.compte.id);
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "pilote", pilote }));
  });
}

/** Le pilote confirme qu'il s'agit bien d'un signal : l'analyse commence. */
export async function validerSignal(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaValidation.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const { s, g } = await pourLePilote(tx, ctx.compte, slug);
    if (!g.valider) throw new ErreurMetier(RECHARGER);
    await tx`update signal_vigilance set etat = 'analyse', valide_le = now(), constat = coalesce(${v.constat}, constat) where id = ${s.id}`;
    await geste(tx, s.id, "validation", ctx.compte.id, v.constat);
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "validation" }));
  });
}

/** Le pilote met à jour son constat ; chaque version reste dans l'histoire du signal. */
export async function mettreAJourConstat(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const { constat } = lire(schemaConstat.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const { s, g } = await pourLePilote(tx, ctx.compte, slug);
    if (!g.constat) throw new ErreurMetier(RECHARGER);
    await tx`update signal_vigilance set constat = ${constat} where id = ${s.id}`;
    await geste(tx, s.id, "analyse", ctx.compte.id, constat);
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "analyse" }));
  });
}

/** Date proposée pour le prochain point de surveillance. */
export async function pointPropose(sql: Executeur, parametreId: string | null, jour: string): Promise<string> {
  const { parametre } = await parametreDuCas(sql, parametreId);
  return prochainPoint(jour, parametre.signaux.surveillance_mois);
}

/** Surveillance prolongée jusqu'à un point daté ; le pilote est prévenu quand il est atteint. */
export async function surveillerSignal(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaSurveillance.safeParse(brut));
  if (v.revoir_le <= ctx.jour) throw new ErreurMetier("Le prochain point de surveillance se fixe après aujourd'hui.");
  await ctx.sql.begin(async (tx) => {
    const { s, g } = await pourLePilote(tx, ctx.compte, slug);
    if (!g.surveiller) throw new ErreurMetier(RECHARGER);
    await tx`update signal_vigilance set etat = 'surveillance', revoir_le = ${v.revoir_le}, escalade_le = null where id = ${s.id}`;
    await geste(tx, s.id, "surveillance", ctx.compte.id, v.motif, { revoir_le: v.revoir_le });
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "surveillance", revoir_le: v.revoir_le }));
  });
}

/** Retour à l'analyse : après une surveillance, ou après l'avis d'une instance. */
export async function reprendreSignal(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const { motif } = lire(schemaMotif.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const { s, g } = await pourLePilote(tx, ctx.compte, slug);
    if (!g.reprendre) throw new ErreurMetier(RECHARGER);
    await tx`update signal_vigilance set etat = 'analyse', revoir_le = null where id = ${s.id}`;
    await geste(tx, s.id, "reprise", ctx.compte.id, motif, { depuis: s.etat });
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "reprise", depuis: s.etat }));
  });
}

/** Le pilote soumet le signal à une instance désignée dans les réglages ; son secrétariat est prévenu. */
export async function saisirInstanceSignal(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaSaisineSignal.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const { s, g, instances } = await pourLePilote(tx, ctx.compte, slug);
    if (!g.saisir) throw new ErreurMetier(s.etat === "analyse" ? "Aucune instance n'est désignée pour les avis de vigilance (Paramétrage → Vigilance)." : RECHARGER);
    const instance = instances.find((x) => x.code === v.instance);
    if (!instance) throw new ErreurMetier("Cette instance n'est pas désignée pour les avis de vigilance (Paramétrage → Vigilance).");
    const [i] = await tx<{ id: string; role_secretariat: string }[]>`select id, role_secretariat from instance where code = ${instance.code}`;
    await tx`insert into saisine_comite (signal_id, instance_id, question, saisi_par) values (${s.id}, ${i!.id}, ${v.question}, ${ctx.compte.id})`;
    await tx`update signal_vigilance set etat = 'avis' where id = ${s.id}`;
    await geste(tx, s.id, "saisine", ctx.compte.id, v.question, { instance: instance.sigle, nom: instance.libelle });
    await prevenir(
      tx,
      await secretariat(tx, i!.role_secretariat, ctx.jour),
      `Signal ${s.numero} soumis ${articles(instance).a} : à inscrire à une séance`,
      lienSignal(s.numero),
      ctx.compte.id,
    );
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "saisine", instance: instance.sigle }));
  });
}

/** Le pilote retire sa saisine, tant que le signal n'est inscrit à aucune séance : l'analyse reprend. */
export async function retirerSaisineSignal(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const { motif } = lire(schemaMotif.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const { s, g } = await pourLePilote(tx, ctx.compte, slug);
    if (!g.retirerSaisine) throw new ErreurMetier("Ce signal n'attend l'avis d'aucune instance : rechargez la page.");
    const [x] = await tx<{ id: string; sigle: string; libelle: string; inscrit: boolean }[]>`
      select sc.id, i.sigle, i.libelle,
             exists (select 1 from point_vigilance p where p.saisine_id = sc.id and p.retire_le is null and p.traite_le is null) as inscrit
      from saisine_comite sc join instance i on i.id = sc.instance_id
      where sc.signal_id = ${s.id} and sc.avis_le is null and sc.retiree_le is null for update of sc`;
    if (!x) throw new ErreurMetier("Ce signal n'attend l'avis d'aucune instance : rechargez la page.");
    if (x.inscrit) throw new ErreurMetier(`Le signal est inscrit à une séance ${articles(x).de} : son secrétariat le retire d'abord de l'ordre du jour.`);
    await tx`update saisine_comite set retiree_le = now(), retiree_par = ${ctx.compte.id}, motif_retrait = ${motif} where id = ${x.id}`;
    await tx`update signal_vigilance set etat = 'analyse' where id = ${s.id}`;
    await geste(tx, s.id, "saisine_retiree", ctx.compte.id, motif, { instance: x.sigle, nom: x.libelle });
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "saisine_retiree", instance: x.sigle }));
  });
}

/** Statuts d'AMM sur lesquels une mesure d'effet donné a un sens. */
const STATUTS_VISES: Record<Exclude<EffetMesureSignal, "suivi">, string[]> = { suspension: ["valide"], retrait: ["valide", "suspendue"] };

/**
 * Le pilote décide une mesure (type des réglages). Une suspension ou un
 * retrait vise une AMM du produit : les agents qui préparent les mesures
 * d'homologation sont prévenus, avec le lien qui ouvre le dossier.
 */
export async function deciderMesure(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<{ id: string }> {
  const v = lire(schemaMesure.safeParse(brut));
  if (v.echeance && v.echeance < ctx.jour) throw new ErreurMetier("L'échéance de la mesure ne peut pas être passée.");
  return ctx.sql.begin(async (tx) => {
    const { s, g, p } = await pourLePilote(tx, ctx.compte, slug);
    if (!g.decider) throw new ErreurMetier(g.deciderEmpeche ?? RECHARGER);
    const t = typeDeMesure(p, v.type);
    if (!t) throw new ErreurMetier("Ce type de mesure n'est pas dans les réglages du signal : rechargez la page.");
    if (t.effet !== "suivi" && !v.autorisation) throw new ErreurMetier(`« ${t.libelle} » vise une AMM du produit : choisissez-la.`);
    const [a] = v.autorisation
      ? await tx<{ id: string; numero: string; statut: string }[]>`
          select id, numero, statut from autorisation where id = ${v.autorisation} and produit_id = ${s.produit_id} and type = 'amm'`
      : [];
    if (v.autorisation && !a) throw new ErreurMetier("Cette AMM n'est pas celle du produit du signal : rechargez la page.");
    if (a && t.effet !== "suivi" && !STATUTS_VISES[t.effet].includes(a.statut)) {
      throw new ErreurMetier(`L'AMM ${a.numero} n'est pas en vigueur : « ${t.libelle} » ne s'y applique pas.`);
    }
    const [m] = await tx<{ id: string }[]>`
      insert into mesure_signal (signal_id, type_code, libelle, effet, autorisation_id, description, echeance, decidee_par)
      values (${s.id}, ${t.code}, ${t.libelle}, ${t.effet}, ${a?.id ?? null}, ${v.description}, ${v.echeance}, ${ctx.compte.id})
      returning id`;
    if (s.etat !== "mesure") await tx`update signal_vigilance set etat = 'mesure', revoir_le = null where id = ${s.id}`;
    await geste(tx, s.id, "mesure", ctx.compte.id, v.description, {
      type: t.code, libelle: t.libelle, effet: t.effet, ...(a ? { autorisation: a.numero } : {}), ...(v.echeance ? { echeance: v.echeance } : {}),
    });
    if (a && t.effet !== "suivi") {
      await prevenir(
        tx,
        await comptesAyantDroit(tx, ["homologation.mesures"], ctx.jour),
        `Signal ${s.numero} : « ${t.libelle} » demandée pour l'AMM ${a.numero}`,
        lienMesureAmm(m!.id),
        ctx.compte.id,
      );
    }
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "mesure", type: t.code, effet: t.effet, autorisation: a?.numero ?? null }));
    return { id: m!.id };
  });
}

type MesureVerrou = { id: string; libelle: string; effet: EffetMesureSignal; autorisation_id: string | null; statut: string | null; numero: string | null; dossier: string | null; dossier_statut: string | null };

async function mesureOuverte(tx: Tx, signalId: string, mesureId: unknown): Promise<MesureVerrou> {
  const id = typeof mesureId === "string" && /^[0-9a-f-]{36}$/.test(mesureId) ? mesureId : null;
  const [m] = id
    ? await tx<MesureVerrou[]>`
        select m.id, m.libelle, m.effet, m.autorisation_id, a.statut, a.numero, d.numero as dossier, d.statut as dossier_statut
        from mesure_signal m left join autorisation a on a.id = m.autorisation_id
        left join demande_homologation dh on dh.mesure_signal_id = m.id left join dossier d on d.id = dh.dossier_id
        where m.id = ${id} and m.signal_id = ${signalId} and m.appliquee_le is null and m.annulee_le is null
        for update of m`
    : [];
  if (!m) throw new ErreurMetier("Cette mesure est déjà mise en œuvre ou annulée : rechargez la page.");
  return m;
}

/** Le pilote constate la mise en œuvre d'une mesure ; une suspension ou un retrait se constate sur l'AMM. */
export async function constaterMesure(ctx: ContexteVigilance, slug: string, mesureId: unknown, brut: unknown): Promise<void> {
  const { bilan } = lire(schemaBilan.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const { s } = await pourLePilote(tx, ctx.compte, slug);
    const m = await mesureOuverte(tx, s.id, mesureId);
    if (!mesureEnPlace(m.effet, m.statut)) {
      throw new ErreurMetier(
        m.dossier
          ? `L'AMM ${m.numero} n'a pas encore changé de statut : la mesure se constate une fois l'acte du dossier ${m.dossier} signé.`
          : `L'AMM ${m.numero} n'a pas encore changé de statut : ouvrez d'abord la mesure à l'homologation, puis faites signer l'acte.`,
      );
    }
    await tx`update mesure_signal set appliquee_le = now(), appliquee_par = ${ctx.compte.id}, bilan = ${bilan} where id = ${m.id}`;
    await geste(tx, s.id, "mesure_appliquee", ctx.compte.id, bilan, { libelle: m.libelle, ...(m.numero ? { autorisation: m.numero } : {}) });
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "mesure_appliquee", mesure: m.id }));
  });
}

/** Le pilote annule une mesure décidée ; une mesure en cours à l'homologation s'y abandonne d'abord. */
export async function annulerMesure(ctx: ContexteVigilance, slug: string, mesureId: unknown, brut: unknown): Promise<void> {
  const { motif } = lire(schemaMotif.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const { s } = await pourLePilote(tx, ctx.compte, slug);
    const m = await mesureOuverte(tx, s.id, mesureId);
    if (m.dossier && m.dossier_statut === "en_cours") {
      throw new ErreurMetier(`Le dossier ${m.dossier} est en cours à l'homologation : il s'abandonne d'abord là, puis la mesure s'annule ici.`);
    }
    await tx`update mesure_signal set annulee_le = now(), annulee_par = ${ctx.compte.id}, motif_annulation = ${motif} where id = ${m.id}`;
    await geste(tx, s.id, "mesure_annulee", ctx.compte.id, motif, { libelle: m.libelle });
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "mesure_annulee", mesure: m.id }));
  });
}

async function lier(tx: Tx, ctx: ContexteVigilance, s: Pick<Verrou, "id" | "numero" | "pilote_id">, c: { id: string; numero: string }): Promise<void> {
  const [deja] = await tx`select 1 from signal_cas where signal_id = ${s.id} and cas_id = ${c.id} and detache_le is null`;
  if (deja) throw new ErreurMetier(`Le cas ${c.numero} est déjà rattaché au signal ${s.numero}.`);
  await tx`insert into signal_cas (signal_id, cas_id, rattache_par) values (${s.id}, ${c.id}, ${ctx.compte.id})`;
  await geste(tx, s.id, "rattachement", ctx.compte.id, null, { cas: c.numero });
  await prevenir(tx, [s.pilote_id], `Signal ${s.numero} : le cas ${c.numero} y est rattaché`, lienSignal(s.numero), ctx.compte.id);
  await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "rattachement", cas: c.numero }));
}

/** Depuis le signal : le pilote y rattache un cas valide. */
export async function rattacherCas(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaRattachement.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const { s, g } = await pourLePilote(tx, ctx.compte, slug);
    if (!g.rattacher) throw new ErreurMetier(RECHARGER);
    await lier(tx, ctx, s, await casValide(tx, v.cas));
  });
}

/** Depuis le cas : son évaluateur, ou un agent qui tient le droit des signaux, le rattache à un signal ouvert. */
export async function rattacherCasASignal(ctx: ContexteVigilance, casSlug: string, brut: { signal?: unknown }): Promise<void> {
  const saisi = typeof brut.signal === "string" ? brut.signal : "";
  await ctx.sql.begin(async (tx) => {
    const numeroCas = numeroCasDeSaisie(casSlug);
    const [c] = numeroCas ? await tx<{ id: string; evaluateur_id: string | null }[]>`select id, evaluateur_id from cas_vigilance where numero = ${numeroCas}` : [];
    if (!c || !peutRattacherCas(ctx.compte, c.evaluateur_id)) throw new Introuvable();
    const cas = await casValide(tx, numeroCas!);
    if (!numeroSignalDeSaisie(saisi)) throw new ErreurMetier("Choisissez le signal.");
    const s = await verrouiller(tx, saisi);
    if (s.etat === "clos") throw new ErreurMetier("Ce signal est clos : il ne reçoit plus de cas.");
    await lier(tx, ctx, s, cas);
  });
}

/** Le pilote défait un rattachement, avec un motif ; il reste dans l'histoire. */
export async function detacherCas(ctx: ContexteVigilance, slug: string, brut: { cas?: unknown; motif?: unknown }): Promise<void> {
  const { motif } = lire(schemaMotif.safeParse({ motif: brut.motif }));
  const numeroCas = typeof brut.cas === "string" ? numeroCasDeSaisie(brut.cas) : null;
  await ctx.sql.begin(async (tx) => {
    const { s, g } = await pourLePilote(tx, ctx.compte, slug);
    if (!g.rattacher) throw new ErreurMetier(RECHARGER);
    const [l] = numeroCas
      ? await tx<{ id: string }[]>`
          update signal_cas l set detache_le = now(), detache_par = ${ctx.compte.id}, motif_detachement = ${motif}
          from cas_vigilance c
          where c.id = l.cas_id and c.numero = ${numeroCas} and l.signal_id = ${s.id} and l.detache_le is null
          returning l.id`
      : [];
    if (!l) throw new ErreurMetier("Ce cas n'est pas rattaché au signal : rechargez la page.");
    await geste(tx, s.id, "detachement", ctx.compte.id, motif, { cas: numeroCas });
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "detachement", cas: numeroCas }));
  });
}

/** Le pilote clôt le signal : confirmé (mesures mises en œuvre) ou non confirmé, avec un motif. */
export async function cloreSignal(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaCloture.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const { s, g } = await pourLePilote(tx, ctx.compte, slug);
    if (!g.clore) throw new ErreurMetier(g.cloreEmpeche ?? RECHARGER);
    if (!g.conclusions.includes(v.conclusion)) {
      throw new ErreurMetier(
        s.etat === "validation"
          ? "Un signal qui n'a pas été validé se clôt comme non confirmé."
          : "Des mesures ont été décidées sur ce signal : il se clôt comme confirmé.",
      );
    }
    await tx`
      update signal_vigilance set etat = 'clos', revoir_le = null, conclusion = ${v.conclusion}, clos_le = now(), clos_par = ${ctx.compte.id}, motif_cloture = ${v.motif}
      where id = ${s.id}`;
    await geste(tx, s.id, "cloture", ctx.compte.id, v.motif, { conclusion: v.conclusion });
    await journaliser(tx, trace(s.numero, ctx.compte.id, ctx.adresseIp, { operation: "cloture", conclusion: v.conclusion }));
  });
}

// ─── Mesure ouverte à l'homologation ───────────────────────────────────────

export type MesureATransmettre = { id: string; signal: string; libelle: string; effet: "suspension" | "retrait"; autorisationId: string; description: string };

/** La mesure d'un signal qu'un agent de l'homologation ouvre sur l'AMM (page « Prendre une mesure »). */
export async function mesureATransmettre(sql: Executeur, mesureId: string): Promise<MesureATransmettre | null> {
  if (!/^[0-9a-f-]{36}$/.test(mesureId)) return null;
  const [m] = await sql<(Omit<MesureATransmettre, "autorisationId"> & { autorisation_id: string })[]>`
    select m.id, s.numero as signal, m.libelle, m.effet, m.autorisation_id, m.description
    from mesure_signal m join signal_vigilance s on s.id = m.signal_id
    where m.id = ${mesureId} and m.effet <> 'suivi' and m.appliquee_le is null and m.annulee_le is null
      and not exists (select 1 from demande_homologation dh where dh.mesure_signal_id = m.id)`;
  return m ? { id: m.id, signal: m.signal, libelle: m.libelle, effet: m.effet, autorisationId: m.autorisation_id, description: m.description } : null;
}

/**
 * Dans la transaction qui ouvre le dossier de mesure : la mesure du signal
 * doit viser la même AMM, avec le même effet, être encore à mettre en œuvre
 * et ne porter aucun autre dossier. Le geste s'inscrit sur le signal et son
 * pilote est prévenu.
 */
export async function transmettreMesure(
  tx: Tx,
  o: { mesureId: string; autorisationId: string; nature: string | null; dossier: string; compteId: string },
): Promise<Evenement> {
  const [m] = /^[0-9a-f-]{36}$/.test(o.mesureId)
    ? await tx<{ id: string; signal_id: string; numero: string; pilote_id: string; libelle: string; effet: EffetMesureSignal; autorisation_id: string | null; ouverte: boolean }[]>`
        select m.id, m.signal_id, s.numero, s.pilote_id, m.libelle, m.effet, m.autorisation_id,
               (m.appliquee_le is null and m.annulee_le is null) as ouverte
        from mesure_signal m join signal_vigilance s on s.id = m.signal_id where m.id = ${o.mesureId} for update of m`
    : [];
  if (!m || !m.ouverte) throw new ErreurMetier("La mesure du signal est déjà mise en œuvre ou annulée : ouvrez la mesure sans la rattacher au signal.");
  if (m.autorisation_id !== o.autorisationId) throw new ErreurMetier(`La mesure du signal ${m.numero} vise une autre AMM.`);
  if (m.effet !== o.nature) throw new ErreurMetier(`Le signal ${m.numero} demande : « ${m.libelle} ». Choisissez un type de mesure de même effet.`);
  const [deja] = await tx`select 1 from demande_homologation where mesure_signal_id = ${m.id}`;
  if (deja) throw new ErreurMetier(`Un dossier porte déjà la mesure du signal ${m.numero}.`);
  await geste(tx, m.signal_id, "transmission", o.compteId, null, { libelle: m.libelle, dossier: o.dossier });
  await prevenir(tx, [m.pilote_id], `Signal ${m.numero} : dossier ${o.dossier} ouvert à l'homologation (« ${m.libelle} »)`, lienSignal(m.numero), o.compteId);
  return trace(m.numero, o.compteId, null, { operation: "transmission", dossier: o.dossier, mesure: m.id });
}

// ─── Échéancier ────────────────────────────────────────────────────────────

/** Point de surveillance atteint, mesure non mise en œuvre à son échéance : le pilote est prévenu, une fois. */
export async function escaladerSignaux(sql: Sql, jour: string): Promise<number> {
  return sql.begin(async (tx) => {
    const points = await tx<{ id: string; numero: string; pilote_id: string; revoir_le: string }[]>`
      update signal_vigilance set escalade_le = now()
      where etat = 'surveillance' and revoir_le <= ${jour} and escalade_le is null
      returning id, numero, pilote_id, revoir_le::text as revoir_le`;
    for (const x of points) {
      await prevenir(tx, [x.pilote_id], `Signal ${x.numero} : le point de surveillance est atteint`, lienSignal(x.numero));
      await geste(tx, x.id, "escalade", null, null, { delai: "surveillance", revoir_le: x.revoir_le });
      await journaliser(tx, trace(x.numero, null, null, { operation: "escalade", delai: "surveillance" }));
    }
    const mesures = await tx<{ signal_id: string; numero: string; pilote_id: string; libelle: string; echeance: string }[]>`
      update mesure_signal m set rappel_le = now()
      from signal_vigilance s
      where s.id = m.signal_id and m.appliquee_le is null and m.annulee_le is null and m.echeance < ${jour} and m.rappel_le is null
      returning m.signal_id, s.numero, s.pilote_id, m.libelle, m.echeance::text as echeance`;
    for (const x of mesures) {
      await prevenir(tx, [x.pilote_id], `Signal ${x.numero} : « ${x.libelle} » n'est pas mise en œuvre à son échéance`, lienSignal(x.numero));
      await geste(tx, x.signal_id, "escalade", null, null, { delai: "mesure", libelle: x.libelle, echeance: x.echeance });
      await journaliser(tx, trace(x.numero, null, null, { operation: "escalade", delai: "mesure" }));
    }
    return points.length + mesures.length;
  });
}

