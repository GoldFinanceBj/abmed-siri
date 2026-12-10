import "server-only";
import { createHash } from "node:crypto";
import {
  peutAgirPourDemandeur,
  peutGererInstances,
  peutLireDossier,
  peutSieger,
  peutTenirSeances,
  type Compte,
} from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import { feriesDuPays } from "@/modules/circuits/corbeille";
import { finDuree } from "@/modules/circuits/jours-ouvres";
import { fixerEcheanceTx } from "@/modules/circuits/moteur";
import { chargerFiche, type Fiche } from "@/modules/dossiers/fiche";
import {
  avisPossibles,
  avancementSeance,
  controlerAvis,
  controlerSeance,
  decompteVotes,
  DECLENCHEURS_AVIS,
  etatMandat,
  etendreDeclaration,
  issueAttendReponse,
  manqueAvantConvocation,
  motifDuCircuit,
  quorumAtteint,
  schemaFinMandat,
  schemaInstance,
  schemaMandat,
  schemaReponseAvis,
  schemaVotes,
  statutSeance,
  texteCanonique,
  votantsDuPoint,
  type ContenuPV,
  type Decompte,
  type EtatMandat,
  type Forme,
  type JalonsSeance,
  type Qualite,
  type StatutSeance,
} from "@/modules/homologation/commission-regles";
import { gesteDeLEtape } from "@/modules/homologation/instruction-regles";
import {
  avancer,
  evenementInstruction,
  ligneDemande,
  nom,
  prevenirRepresentants,
  reglagesDe,
  type Cadre,
  type ContexteInstruction,
  type Option,
  type Qui,
  type Resultat,
  type Tx,
} from "@/modules/homologation/instruction";
import type { Avis, IssueAvis } from "@/modules/homologation/regles";
import { classificationDuCas, LIBELLES_NATURE_POINT } from "@/modules/vigilance/comites-regles";
import { parametreDuCas } from "@/modules/vigilance/parametrage";
import {
  appliquerAvisCas,
  casInscrits,
  casPrets,
  nombreCasInscrits,
  pointsCasDeSeance,
  retirerCasDeSeance,
  type CasPret,
  type PointCasLu,
  type ResumeDeliberation,
} from "@/modules/vigilance/points";

// Commission de l'homologation (lot 3, #53d) : instances et mandats de leurs
// membres (ACC-03), séances (ordre du jour, convocations, présences,
// quorum), déclaration d'intérêts par séance, votes des membres, avis arrêté
// par point (EX-RS-E2.9, P6.1), clôture qui applique les avis aux dossiers
// (suite du circuit par déclencheur) et arrête le procès-verbal, dont
// l'empreinte est gardée. Le secrétariat d'une instance est le rôle de
// l'étape où elle rend son avis ; un membre ne voit que les séances où il
// est convoqué et, sa déclaration signée, les dossiers sans lien déclaré
// (designation_dossier, migration 0027).
//
// Une instance de vigilance (CTVPS, comité des MAPI) tient ses séances par
// le même moteur : les cas qui lui sont soumis s'inscrivent à l'ordre du
// jour à côté des dossiers (modules/vigilance/points.ts, migration 0031),
// comptent pour la convocation, la déclaration d'intérêts et le quorum, et
// figurent au procès-verbal ; leur avis s'arrête et s'applique au cas par
// modules/vigilance/comites.ts.

type Executeur = Sql | Tx;

export type ContexteCommission = ContexteInstruction;

const enDate = (d: Date | null) => (d ? d.toISOString() : null);
export const jourFr = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
};

// ── Instances ───────────────────────────────────────────────────────────

export type InstanceLue = {
  id: string;
  code: string;
  libelle: string;
  sigle: string;
  roleSecretariat: string;
  roleLibelle: string;
  quorum: number;
  actif: boolean;
};

type LigneInstanceBase = { id: string; code: string; libelle: string; sigle: string; role_secretariat: string; role_libelle: string | null; quorum: number; actif: boolean };
const instanceDe = (x: LigneInstanceBase): InstanceLue => ({
  id: x.id,
  code: x.code,
  libelle: x.libelle,
  sigle: x.sigle,
  roleSecretariat: x.role_secretariat,
  roleLibelle: x.role_libelle ?? x.role_secretariat,
  quorum: x.quorum,
  actif: x.actif,
});

async function lireInstances(sql: Executeur, o: { id?: string; code?: string } = {}): Promise<InstanceLue[]> {
  const l = await sql<LigneInstanceBase[]>`
    select i.id, i.code, i.libelle, i.sigle, i.role_secretariat, r.libelle as role_libelle, i.quorum, i.actif
    from instance i left join role r on r.code = i.role_secretariat
    where true ${o.id ? sql`and i.id = ${o.id}` : sql``} ${o.code ? sql`and i.code = ${o.code}` : sql``}
    order by i.actif desc, i.sigle`;
  return l.map(instanceDe);
}

export type LigneInstance = InstanceLue & {
  membres: number;
  finProchaine: string | null;
  prochaine: { id: string; date: string; libelle: string; convoques: number; declarations: number } | null;
};

/** Administration → Instances et mandats : chaque instance, ses membres en fonction, la prochaine séance. */
export async function listeInstances(sql: Sql, c: Compte, jour: string): Promise<LigneInstance[]> {
  if (!peutGererInstances(c)) throw new Introuvable();
  const l = await sql<(LigneInstanceBase & {
    membres: number; fin_prochaine: string | null; s_id: string | null; s_date: string | null; s_libelle: string | null;
    convoques: number | null; declarations: number | null;
  })[]>`
    select i.id, i.code, i.libelle, i.sigle, i.role_secretariat, r.libelle as role_libelle, i.quorum, i.actif,
      (select count(*)::int from mandat_instance m where m.instance_id = i.id and m.debut <= ${jour} and m.fin >= ${jour}) as membres,
      (select min(m.fin)::text from mandat_instance m where m.instance_id = i.id and m.fin >= ${jour}) as fin_prochaine,
      s.id as s_id, s.date::text as s_date, s.libelle as s_libelle,
      (select count(*)::int from convocation_seance cv where cv.seance_id = s.id) as convoques,
      (select count(*)::int from declaration_seance ds where ds.seance_id = s.id) as declarations
    from instance i
    left join role r on r.code = i.role_secretariat
    left join lateral (
      select s.id, s.date, s.libelle from seance s
      where s.instance_id = i.id and s.annulee_le is null and s.close_le is null and s.date >= ${jour}
      order by s.date limit 1) s on true
    order by i.actif desc, i.sigle`;
  return l.map((x) => ({
    ...instanceDe(x),
    membres: x.membres,
    finProchaine: x.fin_prochaine,
    prochaine: x.s_id ? { id: x.s_id, date: x.s_date!, libelle: x.s_libelle!, convoques: x.convoques ?? 0, declarations: x.declarations ?? 0 } : null,
  }));
}

export type MandatLu = {
  id: string;
  compteId: string;
  nom: string;
  courriel: string;
  qualite: Qualite;
  discipline: string;
  debut: string;
  fin: string;
  acte: string | null;
  etat: EtatMandat;
  termineLe: string | null;
  motifFin: string | null;
};

async function mandatsDe(sql: Executeur, instanceId: string, jour: string): Promise<MandatLu[]> {
  const l = await sql<{
    id: string; compte_id: string; prenom: string | null; nom: string; courriel: string; qualite: Qualite; discipline: string;
    debut: string; fin: string; acte: string | null; termine_le: Date | null; motif_fin: string | null;
  }[]>`
    select m.id, m.compte_id, c.prenom, c.nom, c.courriel, m.qualite, m.discipline, m.debut::text as debut, m.fin::text as fin,
           m.acte, m.termine_le, m.motif_fin
    from mandat_instance m join compte c on c.id = m.compte_id
    where m.instance_id = ${instanceId}
    order by (m.fin < ${jour}), array_position(array['president', 'vice_president', 'membre'], m.qualite), c.nom`;
  return l.map((x) => ({
    id: x.id,
    compteId: x.compte_id,
    nom: nom(x.prenom, x.nom)!,
    courriel: x.courriel,
    qualite: x.qualite,
    discipline: x.discipline,
    debut: x.debut,
    fin: x.fin,
    acte: x.acte,
    etat: etatMandat(x, jour),
    termineLe: enDate(x.termine_le),
    motifFin: x.motif_fin,
  }));
}

export type FicheInstance = {
  instance: InstanceLue;
  mandats: MandatLu[];
  /** Rôles des agents, pour le secrétariat. */
  roles: Option[];
  /** Comptes actifs de l'espace des agents, pour un nouveau mandat. */
  comptes: { id: string; nom: string; courriel: string }[];
};

export async function ficheInstance(sql: Sql, c: Compte, code: string, jour: string): Promise<FicheInstance> {
  if (!peutGererInstances(c)) throw new Introuvable();
  const [instance] = await lireInstances(sql, { code });
  if (!instance) throw new Introuvable();
  const [mandats, roles, comptes] = await Promise.all([
    mandatsDe(sql, instance.id, jour),
    rolesDesAgents(sql),
    sql<{ id: string; prenom: string | null; nom: string; courriel: string }[]>`
      select id, prenom, nom, courriel from compte where espace = 'agents' and actif order by nom, prenom`,
  ]);
  return { instance, mandats, roles, comptes: comptes.map((x) => ({ id: x.id, nom: nom(x.prenom, x.nom)!, courriel: x.courriel })) };
}

export async function rolesDesAgents(sql: Executeur): Promise<Option[]> {
  return sql<Option[]>`select code, libelle from role where espace = 'agents' and actif order by libelle`;
}

export const evenementCommission = (qui: Qui, entite: string, entiteId: string, details: Record<string, unknown>): Evenement => ({
  action: "commission",
  compteId: qui.compteId,
  entite,
  entiteId,
  adresseIp: qui.adresseIp,
  details,
});

export const quiDe = (ctx: ContexteCommission): Qui => ({ compteId: ctx.compte.id, jour: ctx.jour, adresseIp: ctx.adresseIp, pays: ctx.pays, origine: ctx.origine });

const erreursDe = (issues: readonly { path: readonly PropertyKey[]; message: string }[]): Record<string, string> => {
  const e: Record<string, string> = {};
  for (const i of issues) e[String(i.path[0] ?? "_")] ??= i.message;
  return e;
};

/** Crée une instance, ou modifie la sienne (le code ne change pas). */
export async function enregistrerInstance(ctx: ContexteCommission, id: string | null, brut: unknown): Promise<Resultat<{ code: string }>> {
  if (!peutGererInstances(ctx.compte)) throw new Introuvable();
  const r = schemaInstance.safeParse(brut);
  if (!r.success) return { ok: false, erreurs: erreursDe(r.error.issues) };
  const s = r.data;
  return ctx.sql.begin(async (tx): Promise<Resultat<{ code: string }>> => {
    const [role] = await tx`select 1 from role where code = ${s.role_secretariat} and espace = 'agents' and actif`;
    if (!role) return { ok: false, erreurs: { role_secretariat: "Choisir un rôle actif des agents." } };
    let instanceId: string;
    if (id) {
      const [avant] = await tx<{ code: string }[]>`select code from instance where id = ${id} for update`;
      if (!avant) throw new Introuvable();
      if (avant.code !== s.code) return { ok: false, erreurs: { code: "Le code d'une instance ne change pas." } };
      await tx`
        update instance set libelle = ${s.libelle}, sigle = ${s.sigle}, role_secretariat = ${s.role_secretariat},
          quorum = ${s.quorum}, actif = ${s.actif}, modifie_le = now()
        where id = ${id}`;
      instanceId = id;
    } else {
      const [deja] = await tx`select 1 from instance where code = ${s.code}`;
      if (deja) return { ok: false, erreurs: { code: "Ce code est déjà pris." } };
      const [x] = await tx<{ id: string }[]>`
        insert into instance (code, libelle, sigle, role_secretariat, quorum, actif, cree_par)
        values (${s.code}, ${s.libelle}, ${s.sigle}, ${s.role_secretariat}, ${s.quorum}, ${s.actif}, ${ctx.compte.id}) returning id`;
      instanceId = x!.id;
    }
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "instance", instanceId, {
        operation: id ? "instance_modifiee" : "instance_creee",
        code: s.code,
        sigle: s.sigle,
        secretariat: s.role_secretariat,
        quorum: s.quorum,
        actif: s.actif,
      }),
    ]);
    return { ok: true, documents: [], code: s.code };
  });
}

/** Nomme un membre pour un mandat daté (ACC-03). */
export async function ajouterMandat(ctx: ContexteCommission, instanceId: string, brut: unknown): Promise<Resultat> {
  if (!peutGererInstances(ctx.compte)) throw new Introuvable();
  const r = schemaMandat.safeParse(brut);
  if (!r.success) return { ok: false, erreurs: erreursDe(r.error.issues) };
  const m = r.data;
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const [i] = await tx<{ id: string; sigle: string }[]>`select id, sigle from instance where id = ${instanceId} for update`;
    if (!i) throw new Introuvable();
    const [cpt] = await tx<{ espace: string; actif: boolean }[]>`select espace, actif from compte where id = ${m.compte_id}`;
    if (!cpt || cpt.espace !== "agents" || !cpt.actif) return { ok: false, erreurs: { compte_id: "Choisir un compte actif de l'espace des agents (l'inviter d'abord s'il n'en a pas)." } };
    const [chevauche] = await tx`
      select 1 from mandat_instance where instance_id = ${i.id} and compte_id = ${m.compte_id}
        and daterange(debut, fin, '[]') && daterange(${m.debut}::date, ${m.fin}::date, '[]')`;
    if (chevauche) return { ok: false, erreurs: { debut: "Ce membre a déjà un mandat dans cette instance sur ces dates." } };
    if (m.qualite !== "membre") {
      const [occupe] = await tx`
        select 1 from mandat_instance where instance_id = ${i.id} and qualite = ${m.qualite}
          and daterange(debut, fin, '[]') && daterange(${m.debut}::date, ${m.fin}::date, '[]')`;
      if (occupe) return { ok: false, erreurs: { qualite: "Cette fonction est déjà tenue sur ces dates : mettre fin à l'autre mandat d'abord." } };
    }
    const [x] = await tx<{ id: string }[]>`
      insert into mandat_instance (instance_id, compte_id, qualite, discipline, debut, fin, acte, cree_par)
      values (${i.id}, ${m.compte_id}, ${m.qualite}, ${m.discipline}, ${m.debut}, ${m.fin}, ${m.acte}, ${ctx.compte.id}) returning id`;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "mandat_instance", x!.id, {
        operation: "mandat",
        instance: i.sigle,
        compte: m.compte_id,
        qualite: m.qualite,
        debut: m.debut,
        fin: m.fin,
        ...(m.acte ? { acte: m.acte } : {}),
      }),
    ]);
    return { ok: true, documents: [] };
  });
}

/** Met fin à un mandat avant son terme, avec un motif ; l'accès du membre se ferme à cette date. */
export async function terminerMandat(ctx: ContexteCommission, mandatId: string, brut: unknown): Promise<Resultat> {
  if (!peutGererInstances(ctx.compte)) throw new Introuvable();
  const r = schemaFinMandat.safeParse(brut);
  if (!r.success) return { ok: false, erreurs: erreursDe(r.error.issues) };
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const [m] = await tx<{ id: string; debut: string; fin: string; termine_le: Date | null; sigle: string }[]>`
      select m.id, m.debut::text as debut, m.fin::text as fin, m.termine_le, i.sigle
      from mandat_instance m join instance i on i.id = m.instance_id where m.id = ${mandatId} for update of m`;
    if (!m) throw new Introuvable();
    if (m.termine_le) return { ok: false, erreurs: { fin: "Il a déjà été mis fin à ce mandat." } };
    if (r.data.fin < m.debut || r.data.fin > m.fin) return { ok: false, erreurs: { fin: `La fin anticipée se place entre le ${jourFr(m.debut)} et le ${jourFr(m.fin)}.` } };
    await tx`
      update mandat_instance set fin = ${r.data.fin}, termine_le = now(), termine_par = ${ctx.compte.id}, motif_fin = ${r.data.motif}
      where id = ${m.id}`;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "mandat_instance", m.id, { operation: "fin_mandat", instance: m.sigle, fin: r.data.fin, fin_prevue: m.fin, motif: r.data.motif }),
    ]);
    return { ok: true, documents: [] };
  });
}

// ── Séances : lecture ───────────────────────────────────────────────────

/** Instances dont le compte tient le secrétariat. */
export async function instancesTenues(sql: Sql, c: Compte): Promise<InstanceLue[]> {
  if (c.espace !== "agents") return [];
  return (await lireInstances(sql)).filter((i) => peutTenirSeances(c, i));
}

export type SeanceResume = {
  id: string;
  libelle: string;
  date: string;
  debut: string;
  fin: string;
  forme: Forme;
  salle: string | null;
  extraordinaire: boolean;
  statut: StatutSeance;
  points: number;
};

type LigneSeance = {
  id: string; instance_id: string; libelle: string; date: string; debut: string; fin: string; forme: Forme; salle: string | null;
  adresse: string | null; visio: string | null; informations: string | null; extraordinaire: boolean;
  convoquee_le: Date | null; ouverte_le: Date | null; close_le: Date | null; annulee_le: Date | null; motif_annulation: string | null;
  jour_cloture: string | null; empreinte_pv: string | null;
};
const jalons = (s: Pick<LigneSeance, "convoquee_le" | "ouverte_le" | "close_le" | "annulee_le">): JalonsSeance => ({
  convoqueeLe: enDate(s.convoquee_le),
  ouverteLe: enDate(s.ouverte_le),
  closeLe: enDate(s.close_le),
  annuleeLe: enDate(s.annulee_le),
});
const colonnesSeance = (sql: Executeur) => sql`
  s.id, s.instance_id, s.libelle, s.date::text as date, to_char(s.debut, 'HH24:MI') as debut, to_char(s.fin, 'HH24:MI') as fin,
  s.forme, s.salle, s.adresse, s.visio, s.informations, s.extraordinaire, s.convoquee_le, s.ouverte_le, s.close_le, s.annulee_le,
  s.motif_annulation, s.jour_cloture::text as jour_cloture, s.empreinte_pv`;

export type DossierPret = { dossierId: string; numero: string; objet: string; demandeur: string | null; depuis: string };

const DECLENCHEURS_COMMISSION = Object.values(DECLENCHEURS_AVIS);

/** Dossiers parvenus à l'étape où l'instance rend son avis, et inscrits à aucune séance en cours. */
async function dossiersPrets(sql: Executeur, i: InstanceLue): Promise<DossierPret[]> {
  const l = await sql<{ id: string; numero: string; objet: string; demandeur: string | null; depuis: string }[]>`
    select d.id, d.numero, d.objet, coalesce(o.sigle, o.raison_sociale, nullif(btrim(concat(cd.prenom, ' ', cd.nom)), '')) as demandeur,
           e.date_entree::text as depuis
    from dossier d
    join etape_dossier e on e.dossier_id = d.id and e.sortie_le is null
    join circuit_version cv on cv.id = d.circuit_version_id
    join demande_homologation h on h.dossier_id = d.id
    left join organisation o on o.id = d.organisation_id
    left join compte cd on cd.id = d.demandeur_id
    where d.fonction = 'rs' and d.statut = 'en_cours' and e.acteur = 'agence' and e.role_code = ${i.roleSecretariat}
      and exists (select 1 from jsonb_array_elements(cv.definition->'transitions') t
                  where t->>'de' = e.etape_code and t->>'declencheur' in ${sql(DECLENCHEURS_COMMISSION)})
      and not exists (select 1 from point_seance p where p.dossier_id = d.id and p.traite_le is null and p.retire_le is null)
    order by e.date_entree, d.numero`;
  return l.map((x) => ({ dossierId: x.id, numero: x.numero, objet: x.objet, demandeur: x.demandeur, depuis: x.depuis }));
}

export type CalendrierSeances = {
  instances: InstanceLue[];
  instance: InstanceLue;
  seances: SeanceResume[];
  prets: DossierPret[];
  /** Cas de vigilance soumis à l'instance, en attente d'une séance. */
  casPrets: CasPret[];
};

/** Sessions d'une instance tenue par le compte (la première, sans code). */
export async function calendrierSeances(sql: Sql, c: Compte, code: string | null): Promise<CalendrierSeances> {
  const instances = await instancesTenues(sql, c);
  const instance = code ? instances.find((i) => i.code === code) : instances.find((i) => i.actif) ?? instances[0];
  if (!instance) throw new Introuvable();
  const [seances, prets, cas] = await Promise.all([
    sql<(LigneSeance & { points: number })[]>`
      select ${colonnesSeance(sql)},
        (select count(*)::int from point_seance p where p.seance_id = s.id and p.retire_le is null)
        + (select count(*)::int from point_vigilance p where p.seance_id = s.id and p.retire_le is null) as points
      from seance s where s.instance_id = ${instance.id}
      order by s.date, s.annulee_le nulls first`,
    dossiersPrets(sql, instance),
    casPrets(sql, instance.id),
  ]);
  return {
    instances,
    instance,
    seances: seances.map((s) => ({
      id: s.id,
      libelle: s.libelle,
      date: s.date,
      debut: s.debut,
      fin: s.fin,
      forme: s.forme,
      salle: s.salle,
      extraordinaire: s.extraordinaire,
      statut: statutSeance(jalons(s)),
      points: s.points,
    })),
    prets,
    casPrets: cas,
  };
}

export type SeanceLue = SeanceResume & {
  instanceId: string;
  adresse: string | null;
  visio: string | null;
  informations: string | null;
  jalons: JalonsSeance;
  motifAnnulation: string | null;
  jourCloture: string | null;
  empreintePv: string | null;
};

export type AvisVu = { code: string; libelle: string; niveau: Avis["niveau"]; issue: IssueAvis; motif: boolean };

export type RapportExpert = { conclusion: string | null; synthese: string | null; jour: string | null };

export type PointLu = {
  id: string;
  rang: number;
  dossierId: string;
  numero: string;
  objet: string;
  demandeur: string | null;
  rapporteurId: string | null;
  rapporteur: string | null;
  synthese: string | null;
  avis: string | null;
  avisLibelle: string | null;
  niveau: Avis["niveau"] | null;
  issue: IssueAvis | null;
  motif: string | null;
  traiteLe: string | null;
  echeanceReponse: string | null;
  retireLe: string | null;
  motifRetrait: string | null;
  possibles: AvisVu[];
  experts: RapportExpert[];
  decompte: Decompte;
  majoritaire: string | null;
  /** Membres présents sans lien déclaré sur ce dossier (ils prennent part à l'avis). */
  votants: number;
  /** Membres convoqués qui ont déclaré un lien sur ce dossier. */
  deports: string[];
  /** Rapporteurs possibles : le secrétariat et les agents intervenus sur le dossier. */
  rapporteurs: Option[];
};

type LignePoint = {
  id: string; rang: number; dossier_id: string; numero: string; objet: string; demandeur: string | null;
  rapporteur_id: string | null; rap_prenom: string | null; rap_nom: string | null; synthese: string | null;
  avis: string | null; issue: IssueAvis | null; motif: string | null; traite_le: Date | null; echeance_reponse: string | null;
  retire_le: Date | null; motif_retrait: string | null; inscrit_le: Date;
};

async function lignesPoints(sql: Executeur, seanceId: string): Promise<LignePoint[]> {
  return sql<LignePoint[]>`
    select p.id, p.rang, p.dossier_id, d.numero, d.objet,
           coalesce(o.sigle, o.raison_sociale, nullif(btrim(concat(cd.prenom, ' ', cd.nom)), '')) as demandeur,
           p.rapporteur_id, r.prenom as rap_prenom, r.nom as rap_nom, p.synthese, p.avis, p.issue, p.motif, p.traite_le,
           p.echeance_reponse::text as echeance_reponse, p.retire_le, p.motif_retrait, p.inscrit_le
    from point_seance p
    join dossier d on d.id = p.dossier_id
    left join organisation o on o.id = d.organisation_id
    left join compte cd on cd.id = d.demandeur_id
    left join compte r on r.id = p.rapporteur_id
    where p.seance_id = ${seanceId}
    order by p.retire_le nulls first, p.rang, p.inscrit_le`;
}

/** Avis possibles sur la demande d'un dossier : ceux de son type, dans la version de réglages où elle a été déposée. */
async function possiblesDuDossier(sql: Executeur, dossierId: string): Promise<Avis[]> {
  const h = await ligneDemande(sql, dossierId);
  if (!h) return [];
  const { parametre, type } = await reglagesDe(sql, h);
  return avisPossibles(parametre, type);
}

const avisVu = (a: Avis): AvisVu => ({ code: a.code, libelle: a.libelle, niveau: a.niveau, issue: a.issue, motif: a.motif });

async function rapportsTransmis(sql: Executeur, dossierId: string): Promise<RapportExpert[]> {
  return sql<RapportExpert[]>`
    select conclusion, synthese, jour_transmission::text as jour from expertise_homologation
    where dossier_id = ${dossierId} and transmis_le is not null and retire_le is null
    order by transmis_le`;
}

async function rapporteursDe(sql: Executeur, dossierId: string, i: InstanceLue, jour: string): Promise<Option[]> {
  const l = await sql<{ id: string; prenom: string | null; nom: string }[]>`
    select distinct c.id, c.prenom, c.nom from compte c
    where c.espace = 'agents' and c.actif and (
      c.id in (select a.compte_id from affectation a join role r on r.id = a.role_id
               where r.code = ${i.roleSecretariat} and r.actif and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour}))
      or c.id in (select e.par_compte_id from etape_dossier e where e.dossier_id = ${dossierId} and e.acteur = 'agence' and e.par_compte_id is not null)
      or c.id in (select e.attribue_a from etape_dossier e where e.dossier_id = ${dossierId} and e.attribue_a is not null))
      and c.id not in (select expert_id from expertise_homologation where dossier_id = ${dossierId})
    order by c.nom, c.prenom`;
  return l.map((x) => ({ code: x.id, libelle: nom(x.prenom, x.nom)! }));
}

/**
 * Rapporteurs d'un cas de vigilance — le secrétariat de l'instance, l'évaluateur
 * et l'enquêteur du cas — ou d'un signal : le secrétariat et le pilote.
 */
export async function rapporteursDuCas(sql: Executeur, casId: string, i: InstanceLue, jour: string): Promise<Option[]> {
  const l = await sql<{ id: string; prenom: string | null; nom: string }[]>`
    select distinct c.id, c.prenom, c.nom from compte c
    where c.espace = 'agents' and c.actif and (
      c.id in (select a.compte_id from affectation a join role r on r.id = a.role_id
               where r.code = ${i.roleSecretariat} and r.actif and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour}))
      or c.id = (select evaluateur_id from cas_vigilance where id = ${casId})
      or c.id in (select enqueteur_id from investigation_mapi where cas_id = ${casId} and annulee_le is null)
      or c.id = (select pilote_id from signal_vigilance where id = ${casId}))
    order by c.nom, c.prenom`;
  return l.map((x) => ({ code: x.id, libelle: nom(x.prenom, x.nom)! }));
}

export type ConvocationLue = {
  mandatId: string;
  compteId: string;
  nom: string;
  qualite: Qualite;
  discipline: string;
  convoque: boolean;
  present: boolean | null;
  /** Déclaration d'intérêts : signée pour tout l'ordre du jour, à compléter (dossiers ajoutés), ou pas encore. */
  declaration: "signee" | "a_completer" | null;
  conflits: number;
};

export type InviteLu = { id: string; nom: string; qualite: string; present: boolean | null };

/** Un cas de vigilance à l'ordre du jour, vu du secrétariat. */
export type PointCasSeance = PointCasLu & {
  methode: string;
  categories: { code: string; libelle: string }[];
  /** Membres présents sans lien déclaré sur ce cas. */
  votants: number;
  deports: string[];
  /** Rapporteurs possibles : le secrétariat, l'évaluateur et l'enquêteur du cas. */
  rapporteurs: Option[];
};

export type FicheSeance = {
  instance: InstanceLue;
  seance: SeanceLue;
  avancement: { libelle: string; fait: boolean }[];
  points: PointLu[];
  retires: PointLu[];
  cas: PointCasSeance[];
  casRetires: PointCasSeance[];
  casPrets: CasPret[];
  membres: ConvocationLue[];
  invites: InviteLu[];
  prets: DossierPret[];
  presents: number;
  /** Ce qui manque encore pour convoquer (nul : prête). */
  manque: string | null;
  peutPreparer: boolean;
  peutOuvrir: boolean;
  peutCloturer: boolean;
};

async function lireSeance(sql: Executeur, seanceId: string, verrou = false): Promise<LigneSeance | null> {
  if (!/^[0-9a-f-]{36}$/i.test(seanceId)) return null;
  const [s] = verrou
    ? await sql<LigneSeance[]>`select ${colonnesSeance(sql)} from seance s where s.id = ${seanceId} for update`
    : await sql<LigneSeance[]>`select ${colonnesSeance(sql)} from seance s where s.id = ${seanceId}`;
  return s ?? null;
}

async function convocationsDe(sql: Executeur, s: LigneSeance, inscrits: readonly string[]): Promise<ConvocationLue[]> {
  const l = await sql<{
    mandat_id: string; compte_id: string; prenom: string | null; nom: string; qualite: Qualite; discipline: string;
    convoque: boolean; present: boolean | null; points_vus: string[] | null; conflits: string[] | null;
  }[]>`
    select m.id as mandat_id, m.compte_id, c.prenom, c.nom, m.qualite, m.discipline,
           cv.mandat_id is not null as convoque, cv.present, ds.points_vus, ds.conflits
    from mandat_instance m
    join compte c on c.id = m.compte_id
    left join convocation_seance cv on cv.seance_id = ${s.id} and cv.mandat_id = m.id
    left join declaration_seance ds on ds.seance_id = ${s.id} and ds.mandat_id = m.id
    where m.instance_id = ${s.instance_id} and (cv.mandat_id is not null or (m.debut <= ${s.date} and m.fin >= ${s.date}))
    order by array_position(array['president', 'vice_president', 'membre'], m.qualite), c.nom`;
  return l.map((x) => ({
    mandatId: x.mandat_id,
    compteId: x.compte_id,
    nom: nom(x.prenom, x.nom)!,
    qualite: x.qualite,
    discipline: x.discipline,
    convoque: x.convoque,
    present: x.present,
    declaration: x.points_vus ? (inscrits.every((d) => x.points_vus!.includes(d)) ? "signee" : "a_completer") : null,
    conflits: x.conflits?.length ?? 0,
  }));
}

/** Conflits déclarés par les membres convoqués : mandat → dossiers. */
export async function conflitsDe(sql: Executeur, seanceId: string): Promise<Map<string, Set<string>>> {
  const l = await sql<{ mandat_id: string; conflits: string[] }[]>`select mandat_id, conflits from declaration_seance where seance_id = ${seanceId}`;
  return new Map(l.map((x) => [x.mandat_id, new Set(x.conflits)]));
}

async function votesDe(sql: Executeur, seanceId: string): Promise<{ point_id: string; mandat_id: string; avis: string; motif: string | null }[]> {
  return sql`
    select v.point_id, v.mandat_id, v.avis, v.motif from vote_seance v join point_seance p on p.id = v.point_id
    where p.seance_id = ${seanceId}`;
}

function seanceLue(s: LigneSeance, points: number): SeanceLue {
  return {
    id: s.id,
    instanceId: s.instance_id,
    libelle: s.libelle,
    date: s.date,
    debut: s.debut,
    fin: s.fin,
    forme: s.forme,
    salle: s.salle,
    adresse: s.adresse,
    visio: s.visio,
    informations: s.informations,
    extraordinaire: s.extraordinaire,
    statut: statutSeance(jalons(s)),
    points,
    jalons: jalons(s),
    motifAnnulation: s.motif_annulation,
    jourCloture: s.jour_cloture,
    empreintePv: s.empreinte_pv,
  };
}

/** Fiche d'une séance pour son secrétariat : ordre du jour, participants, lieu, avis ; Introuvable sinon. */
export async function ficheSeance(sql: Sql, c: Compte, seanceId: string, jour: string): Promise<FicheSeance> {
  const s = await lireSeance(sql, seanceId);
  if (!s) throw new Introuvable();
  const [instance] = await lireInstances(sql, { id: s.instance_id });
  if (!instance || !peutTenirSeances(c, instance)) throw new Introuvable();
  const lignes = await lignesPoints(sql, s.id);
  const actifs = lignes.filter((p) => !p.retire_le);
  const lignesCas = await pointsCasDeSeance(sql, s.id);
  const casActifs = lignesCas.filter((p) => !p.retireLe);
  const inscrits = [...actifs.map((p) => p.dossier_id), ...casActifs.map((p) => p.casId)];
  const [membres, invites, conflits, votes, prets] = await Promise.all([
    convocationsDe(sql, s, inscrits),
    sql<{ id: string; nom: string; qualite: string; present: boolean | null }[]>`
      select id, nom, qualite, present from invite_seance where seance_id = ${s.id} order by ajoute_le`,
    conflitsDe(sql, s.id),
    votesDe(sql, s.id),
    dossiersPrets(sql, instance),
  ]);
  const presents = membres.filter((m) => m.present === true).map((m) => m.mandatId);
  const noms = new Map(membres.map((m) => [m.mandatId, m.nom]));
  const statut = statutSeance(jalons(s));
  const points: PointLu[] = [];
  for (const p of lignes) {
    const [possibles, experts, rapporteurs] = await Promise.all([
      possiblesDuDossier(sql, p.dossier_id),
      rapportsTransmis(sql, p.dossier_id),
      p.retire_le || p.traite_le ? Promise.resolve([]) : rapporteursDe(sql, p.dossier_id, instance, jour),
    ]);
    const a = p.avis ? possibles.find((x) => x.code === p.avis) : undefined;
    const vp = votes.filter((v) => v.point_id === p.id);
    const { decompte, majoritaire } = decompteVotes(possibles, vp);
    points.push({
      id: p.id,
      rang: p.rang,
      dossierId: p.dossier_id,
      numero: p.numero,
      objet: p.objet,
      demandeur: p.demandeur,
      rapporteurId: p.rapporteur_id,
      rapporteur: nom(p.rap_prenom, p.rap_nom),
      synthese: p.synthese,
      avis: p.avis,
      avisLibelle: a?.libelle ?? p.avis,
      niveau: a?.niveau ?? null,
      issue: p.issue,
      motif: p.motif,
      traiteLe: enDate(p.traite_le),
      echeanceReponse: p.echeance_reponse,
      retireLe: enDate(p.retire_le),
      motifRetrait: p.motif_retrait,
      possibles: possibles.map(avisVu),
      experts,
      decompte,
      majoritaire,
      votants: votantsDuPoint(presents, conflits, p.dossier_id).length,
      deports: [...conflits].filter(([, d]) => d.has(p.dossier_id)).map(([m]) => noms.get(m) ?? "—"),
      rapporteurs,
    });
  }
  const { parametre: reglagesVigilance } = await parametreDuCas(sql, null);
  const cas: PointCasSeance[] = [];
  for (const p of lignesCas) {
    const k = classificationDuCas(p.nature, reglagesVigilance);
    cas.push({
      ...p,
      methode: k.methode,
      categories: k.categories,
      votants: votantsDuPoint(presents, conflits, p.casId).length,
      deports: [...conflits].filter(([, d]) => d.has(p.casId)).map(([m]) => noms.get(m) ?? "—"),
      rapporteurs: p.retireLe || p.traiteLe ? [] : await rapporteursDuCas(sql, p.casId, instance, jour),
    });
  }
  const total = actifs.length + casActifs.length;
  const preparation = statut === "preparation" || statut === "convoquee";
  const convoques = membres.filter((m) => m.convoque).length;
  return {
    instance,
    seance: seanceLue(s, total),
    avancement: avancementSeance(jalons(s), total),
    points: points.filter((p) => !p.retireLe),
    retires: points.filter((p) => p.retireLe),
    cas: cas.filter((p) => !p.retireLe),
    casRetires: cas.filter((p) => p.retireLe),
    casPrets: preparation ? await casPrets(sql, instance.id) : [],
    membres,
    invites,
    prets: preparation ? prets : [],
    presents: presents.length,
    manque: preparation ? manqueAvantConvocation({ points: total, convoques, quorum: instance.quorum, date: s.date, jour }) : null,
    peutPreparer: statut === "preparation" || statut === "convoquee",
    peutOuvrir: statut === "convoquee" && s.date <= jour,
    peutCloturer: statut === "ouverte",
  };
}

// ── Séances : gestes du secrétariat ─────────────────────────────────────

export type CadreSeance = { s: LigneSeance; instance: InstanceLue; statut: StatutSeance };

export async function cadreSeance(tx: Tx, c: Compte, seanceId: string): Promise<CadreSeance> {
  const s = await lireSeance(tx, seanceId, true);
  if (!s) throw new Introuvable();
  const [instance] = await lireInstances(tx, { id: s.instance_id });
  if (!instance || !peutTenirSeances(c, instance)) throw new Introuvable();
  return { s, instance, statut: statutSeance(jalons(s)) };
}

export function exigerPreparation(k: CadreSeance): void {
  if (k.statut !== "preparation" && k.statut !== "convoquee") {
    throw new ErreurMetier(k.statut === "ouverte" ? "La séance est ouverte : sa préparation ne change plus." : "Cette séance est close ou annulée : elle ne change plus.");
  }
}

/** Notifie les membres convoqués d'une séance déjà convoquée (lien vers la séance). */
export async function prevenirConvoques(tx: Tx, s: LigneSeance, titre: string, sauf: readonly string[] = []): Promise<number> {
  const l = await tx<{ compte_id: string }[]>`
    select m.compte_id from convocation_seance cv join mandat_instance m on m.id = cv.mandat_id where cv.seance_id = ${s.id}`;
  let n = 0;
  for (const x of l) {
    if (sauf.includes(x.compte_id)) continue;
    await tx`insert into notification (compte_id, type, titre, lien) values (${x.compte_id}, 'convocation', ${titre}, ${`/seances/${s.id}`})`;
    n++;
  }
  return n;
}

export async function creerSeance(ctx: ContexteCommission, instanceCode: string, brut: unknown): Promise<Resultat<{ id: string }>> {
  const v = controlerSeance(brut, ctx.jour);
  if (!v.ok) return v;
  const s = v.seance;
  return ctx.sql.begin(async (tx): Promise<Resultat<{ id: string }>> => {
    const [instance] = await lireInstances(tx, { code: instanceCode });
    if (!instance || !peutTenirSeances(ctx.compte, instance)) throw new Introuvable();
    if (!instance.actif) throw new ErreurMetier("Cette instance n'est plus active : elle ne tient plus de séance.");
    const [deja] = await tx`select 1 from seance where instance_id = ${instance.id} and date = ${s.date} and annulee_le is null`;
    if (deja) return { ok: false, erreurs: { date: "Une séance de cette instance est déjà prévue ce jour-là." } };
    const [x] = await tx<{ id: string }[]>`
      insert into seance (instance_id, libelle, date, debut, fin, forme, salle, adresse, visio, informations, extraordinaire, cree_par)
      values (${instance.id}, ${s.libelle}, ${s.date}, ${s.debut}, ${s.fin}, ${s.forme}, ${s.salle}, ${s.adresse}, ${s.visio},
              ${s.informations}, ${s.extraordinaire}, ${ctx.compte.id})
      returning id`;
    // Les membres dont le mandat couvre la date sont convoqués d'office ; le secrétariat ajuste.
    await tx`
      insert into convocation_seance (seance_id, mandat_id)
      select ${x!.id}, m.id from mandat_instance m where m.instance_id = ${instance.id} and m.debut <= ${s.date} and m.fin >= ${s.date}`;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", x!.id, { operation: "seance_creee", instance: instance.sigle, date: s.date, extraordinaire: s.extraordinaire }),
    ]);
    return { ok: true, documents: [], id: x!.id };
  });
}

export async function modifierSeance(ctx: ContexteCommission, seanceId: string, brut: unknown): Promise<Resultat> {
  const v = controlerSeance(brut, ctx.jour);
  if (!v.ok) return v;
  const s = v.seance;
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadreSeance(tx, ctx.compte, seanceId);
    exigerPreparation(k);
    if (s.date !== k.s.date) {
      const [deja] = await tx`select 1 from seance where instance_id = ${k.instance.id} and date = ${s.date} and annulee_le is null and id <> ${k.s.id}`;
      if (deja) return { ok: false, erreurs: { date: "Une séance de cette instance est déjà prévue ce jour-là." } };
    }
    await tx`
      update seance set libelle = ${s.libelle}, date = ${s.date}, debut = ${s.debut}, fin = ${s.fin}, forme = ${s.forme}, salle = ${s.salle},
        adresse = ${s.adresse}, visio = ${s.visio}, informations = ${s.informations}, extraordinaire = ${s.extraordinaire}, modifie_le = now()
      where id = ${k.s.id}`;
    const prevenus = k.statut === "convoquee" ? await prevenirConvoques(tx, k.s, `Séance modifiée : ${k.instance.sigle}, ${jourFr(s.date)}, ${s.debut}`) : 0;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", k.s.id, {
        operation: "seance_modifiee",
        instance: k.instance.sigle,
        date: s.date,
        ...(s.date !== k.s.date ? { date_avant: k.s.date } : {}),
        ...(prevenus ? { prevenus } : {}),
      }),
    ]);
    return { ok: true, documents: [] };
  });
}

export async function annulerSeance(ctx: ContexteCommission, seanceId: string, motif: string): Promise<Resultat> {
  const m = motif.trim();
  if (m.length < 3 || m.length > 500) return { ok: false, erreurs: { motif: "Motiver l'annulation (3 à 500 caractères)." } };
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadreSeance(tx, ctx.compte, seanceId);
    exigerPreparation(k);
    const retires = await tx`
      update point_seance set retire_le = now(), retire_par = ${ctx.compte.id}, motif_retrait = ${`Séance annulée : ${m}`}
      where seance_id = ${k.s.id} and retire_le is null`;
    const casRetires = await retirerCasDeSeance(tx, k.s.id, ctx.compte.id, `Séance annulée : ${m}`);
    const prevenus = k.statut === "convoquee" ? await prevenirConvoques(tx, k.s, `Séance annulée : ${k.instance.sigle}, ${jourFr(k.s.date)}`) : 0;
    await tx`update seance set annulee_le = now(), annulee_par = ${ctx.compte.id}, motif_annulation = ${m} where id = ${k.s.id}`;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", k.s.id, { operation: "seance_annulee", instance: k.instance.sigle, date: k.s.date, motif: m, points: retires.count + casRetires, prevenus }),
    ]);
    return { ok: true, documents: [] };
  });
}

/** Inscrit à l'ordre du jour un dossier prêt pour l'instance ; le rapporteur proposé est l'agent qui l'a transmis. */
export async function inscrireDossier(ctx: ContexteCommission, seanceId: string, numero: string): Promise<Resultat> {
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadreSeance(tx, ctx.compte, seanceId);
    exigerPreparation(k);
    const [d] = await tx<{ id: string }[]>`select id from dossier where numero = ${numero} for update`;
    if (!d) throw new Introuvable();
    const pret = (await dossiersPrets(tx, k.instance)).find((x) => x.dossierId === d.id);
    if (!pret) throw new ErreurMetier("Ce dossier n'attend pas l'avis de cette instance, ou il est déjà inscrit à une séance.");
    const [rang] = await tx<{ n: number }[]>`select coalesce(max(rang), 0)::int + 1 as n from point_seance where seance_id = ${k.s.id} and retire_le is null`;
    const [transmis] = await tx<{ par: string | null }[]>`
      select e.par_compte_id as par from etape_dossier e join compte c on c.id = e.par_compte_id
      where e.dossier_id = ${d.id} and e.sortie_le is not null and e.acteur = 'agence' and c.espace = 'agents' and c.actif
      order by e.sortie_le desc limit 1`;
    const [p] = await tx<{ id: string }[]>`
      insert into point_seance (seance_id, dossier_id, rang, rapporteur_id, inscrit_par)
      values (${k.s.id}, ${d.id}, ${Math.min(rang!.n, 500)}, ${transmis?.par ?? null}, ${ctx.compte.id}) returning id`;
    const prevenus = k.statut === "convoquee" ? await prevenirConvoques(tx, k.s, `Ordre du jour complété : ${k.instance.sigle}, ${jourFr(k.s.date)}`) : 0;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", k.s.id, { operation: "point_inscrit", instance: k.instance.sigle, date: k.s.date, numero, point: p!.id, ...(prevenus ? { prevenus } : {}) }),
    ]);
    return { ok: true, documents: [] };
  });
}

type CadrePoint = CadreSeance & { p: { id: string; dossier_id: string; numero: string; rang: number; avis: string | null; traite_le: Date | null; retire_le: Date | null } };

async function cadrePoint(tx: Tx, c: Compte, pointId: string): Promise<CadrePoint> {
  if (!/^[0-9a-f-]{36}$/i.test(pointId)) throw new Introuvable();
  const [x] = await tx<{ seance_id: string }[]>`select seance_id from point_seance where id = ${pointId}`;
  if (!x) throw new Introuvable();
  const k = await cadreSeance(tx, c, x.seance_id);
  const [p] = await tx<CadrePoint["p"][]>`
    select p.id, p.dossier_id, d.numero, p.rang, p.avis, p.traite_le, p.retire_le
    from point_seance p join dossier d on d.id = p.dossier_id where p.id = ${pointId} for update of p`;
  if (!p) throw new Introuvable();
  if (p.retire_le) throw new ErreurMetier("Ce point a été retiré de l'ordre du jour.");
  return { ...k, p };
}

export const LIMITE_SYNTHESE = 8000;

/** Rapporteur et synthèse présentée (rapport consolidé) : le rapporteur ne change plus une fois la séance ouverte. */
export async function modifierPoint(ctx: ContexteCommission, pointId: string, brut: { rapporteur?: unknown; synthese?: unknown }): Promise<Resultat> {
  const synthese = typeof brut.synthese === "string" ? brut.synthese.trim() : null;
  if (synthese !== null && synthese.length > LIMITE_SYNTHESE) return { ok: false, erreurs: { synthese: "Synthèse : 8 000 caractères au plus." } };
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadrePoint(tx, ctx.compte, pointId);
    if (k.statut === "close" || k.statut === "annulee" || k.p.traite_le) throw new ErreurMetier("Cette séance est close : ses points ne changent plus.");
    let rapporteur: string | null | undefined;
    if (brut.rapporteur !== undefined) {
      if (k.statut === "ouverte") throw new ErreurMetier("La séance est ouverte : le rapporteur ne change plus.");
      rapporteur = typeof brut.rapporteur === "string" && brut.rapporteur ? brut.rapporteur : null;
      if (rapporteur && !(await rapporteursDe(tx, k.p.dossier_id, k.instance, ctx.jour)).some((x) => x.code === rapporteur)) {
        return { ok: false, erreurs: { rapporteur: "Choisir un agent du secrétariat ou intervenu sur le dossier." } };
      }
    }
    await tx`
      update point_seance set
        rapporteur_id = ${rapporteur === undefined ? tx`rapporteur_id` : rapporteur},
        synthese = ${synthese === null ? tx`synthese` : synthese || null}
      where id = ${k.p.id}`;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", k.s.id, {
        operation: "point_modifie",
        numero: k.p.numero,
        point: k.p.id,
        ...(rapporteur !== undefined ? { rapporteur } : {}),
        ...(synthese !== null ? { synthese: synthese.length } : {}),
      }),
    ]);
    return { ok: true, documents: [] };
  });
}

/** Avance ou recule un point dans l'ordre du jour, avant l'ouverture. */
export async function deplacerPoint(ctx: ContexteCommission, pointId: string, sens: -1 | 1): Promise<Resultat> {
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadrePoint(tx, ctx.compte, pointId);
    exigerPreparation(k);
    const l = await tx<{ id: string }[]>`
      select id from point_seance where seance_id = ${k.s.id} and retire_le is null order by rang, inscrit_le for update`;
    const i = l.findIndex((x) => x.id === k.p.id);
    const j = i + sens;
    if (i < 0 || j < 0 || j >= l.length) return { ok: true, documents: [] };
    const ordre = l.map((x) => x.id);
    [ordre[i], ordre[j]] = [ordre[j]!, ordre[i]!];
    for (const [n, id] of ordre.entries()) await tx`update point_seance set rang = ${n + 1} where id = ${id}`;
    await journaliser(tx, [evenementCommission(quiDe(ctx), "seance", k.s.id, { operation: "point_deplace", numero: k.p.numero, rang: j + 1 })]);
    return { ok: true, documents: [] };
  });
}

/** Retire un point : effacé avant la convocation (brouillon), retiré avec un motif ensuite (il redevient prêt). */
export async function retirerPoint(ctx: ContexteCommission, pointId: string, motif: string): Promise<Resultat> {
  const m = motif.trim();
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadrePoint(tx, ctx.compte, pointId);
    if (k.statut === "close" || k.statut === "annulee") throw new ErreurMetier("Cette séance est close ou annulée : elle ne change plus.");
    if (k.statut === "preparation") {
      await tx`delete from point_seance where id = ${k.p.id}`;
    } else {
      if (m.length < 3 || m.length > 500) return { ok: false, erreurs: { motif: "Motiver le retrait (3 à 500 caractères) : il figure au procès-verbal." } };
      if (k.p.avis) throw new ErreurMetier("L'avis est arrêté sur ce dossier : il s'applique à la clôture.");
      await tx`update point_seance set retire_le = now(), retire_par = ${ctx.compte.id}, motif_retrait = ${m} where id = ${k.p.id}`;
    }
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", k.s.id, { operation: "point_retire", numero: k.p.numero, point: k.p.id, ...(k.statut !== "preparation" ? { motif: m } : {}) }),
    ]);
    return { ok: true, documents: [] };
  });
}

/** Convoque un membre, ou retire sa convocation, avant l'ouverture. */
export async function convoquerMembre(ctx: ContexteCommission, seanceId: string, mandatId: string, convoquer: boolean): Promise<Resultat> {
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadreSeance(tx, ctx.compte, seanceId);
    exigerPreparation(k);
    const [m] = await tx<{ id: string; compte_id: string; debut: string; fin: string }[]>`
      select id, compte_id, debut::text as debut, fin::text as fin from mandat_instance where id = ${mandatId} and instance_id = ${k.instance.id}`;
    if (!m) throw new Introuvable();
    if (convoquer) {
      if (!(m.debut <= k.s.date && k.s.date <= m.fin)) throw new ErreurMetier("Le mandat de ce membre ne couvre pas la date de la séance.");
      const r = await tx`insert into convocation_seance (seance_id, mandat_id) values (${k.s.id}, ${m.id}) on conflict do nothing`;
      if (r.count && k.statut === "convoquee") {
        await tx`insert into notification (compte_id, type, titre, lien)
                 values (${m.compte_id}, 'convocation', ${`Convocation : ${k.instance.sigle}, séance du ${jourFr(k.s.date)}`}, ${`/seances/${k.s.id}`})`;
      }
    } else {
      await tx`delete from convocation_seance where seance_id = ${k.s.id} and mandat_id = ${m.id}`;
    }
    await journaliser(tx, [evenementCommission(quiDe(ctx), "seance", k.s.id, { operation: convoquer ? "membre_convoque" : "convocation_retiree", mandat: m.id })]);
    return { ok: true, documents: [] };
  });
}

export async function ajouterInvite(ctx: ContexteCommission, seanceId: string, brut: { nom?: unknown; qualite?: unknown }): Promise<Resultat> {
  const n = typeof brut.nom === "string" ? brut.nom.trim() : "";
  const q = (typeof brut.qualite === "string" ? brut.qualite.trim() : "") || "Invité";
  if (n.length < 3 || n.length > 120) return { ok: false, erreurs: { nom: "Indiquer le nom de l'invité (3 à 120 caractères)." } };
  if (q.length > 120) return { ok: false, erreurs: { qualite: "Qualité : 120 caractères au plus." } };
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadreSeance(tx, ctx.compte, seanceId);
    exigerPreparation(k);
    const [x] = await tx<{ id: string }[]>`
      insert into invite_seance (seance_id, nom, qualite, ajoute_par) values (${k.s.id}, ${n}, ${q}, ${ctx.compte.id}) returning id`;
    await journaliser(tx, [evenementCommission(quiDe(ctx), "seance", k.s.id, { operation: "invite_ajoute", invite: x!.id, nom: n, qualite: q })]);
    return { ok: true, documents: [] };
  });
}

export async function retirerInvite(ctx: ContexteCommission, inviteId: string): Promise<Resultat> {
  if (!/^[0-9a-f-]{36}$/i.test(inviteId)) throw new Introuvable();
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const [x] = await tx<{ seance_id: string; nom: string }[]>`select seance_id, nom from invite_seance where id = ${inviteId}`;
    if (!x) throw new Introuvable();
    const k = await cadreSeance(tx, ctx.compte, x.seance_id);
    exigerPreparation(k);
    await tx`delete from invite_seance where id = ${inviteId}`;
    await journaliser(tx, [evenementCommission(quiDe(ctx), "seance", k.s.id, { operation: "invite_retire", invite: inviteId, nom: x.nom })]);
    return { ok: true, documents: [] };
  });
}

/**
 * Envoie (ou renvoie) les convocations : aux membres convoqués et aux
 * rapporteurs, avec le lien de la séance. Exige des dossiers inscrits, le
 * quorum parmi les convoqués et une date à venir.
 */
export async function envoyerConvocations(ctx: ContexteCommission, seanceId: string): Promise<Resultat<{ envoyees: number }>> {
  return ctx.sql.begin(async (tx): Promise<Resultat<{ envoyees: number }>> => {
    const k = await cadreSeance(tx, ctx.compte, seanceId);
    exigerPreparation(k);
    const [n] = await tx<{ points: number; convoques: number }[]>`
      select (select count(*)::int from point_seance where seance_id = ${k.s.id} and retire_le is null)
             + (select count(*)::int from point_vigilance where seance_id = ${k.s.id} and retire_le is null) as points,
             (select count(*)::int from convocation_seance where seance_id = ${k.s.id}) as convoques`;
    const manque = manqueAvantConvocation({ points: n!.points, convoques: n!.convoques, quorum: k.instance.quorum, date: k.s.date, jour: ctx.jour });
    if (manque) return { ok: false, erreurs: { _: manque } };
    const premiere = k.statut === "preparation";
    if (premiere) await tx`update seance set convoquee_le = now(), convoquee_par = ${ctx.compte.id} where id = ${k.s.id}`;
    const titre = `${premiere ? "Convocation" : "Convocation renvoyée"} : ${k.instance.sigle}, séance du ${jourFr(k.s.date)}`;
    const membres = await prevenirConvoques(tx, k.s, titre);
    const rapporteurs = await tx<{ id: string }[]>`
      select rapporteur_id as id from point_seance where seance_id = ${k.s.id} and retire_le is null and rapporteur_id is not null
      union
      select rapporteur_id from point_vigilance where seance_id = ${k.s.id} and retire_le is null and rapporteur_id is not null`;
    for (const r of rapporteurs) {
      await tx`insert into notification (compte_id, type, titre, lien) values (${r.id}, 'convocation', ${`Rapporteur : ${k.instance.sigle}, séance du ${jourFr(k.s.date)}`}, ${`/seances/${k.s.id}`})`;
    }
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", k.s.id, {
        operation: premiere ? "convocations" : "convocations_renvoyees",
        instance: k.instance.sigle,
        date: k.s.date,
        membres,
        rapporteurs: rapporteurs.length,
        points: n!.points,
      }),
    ]);
    return { ok: true, documents: [], envoyees: membres + rapporteurs.length };
  });
}

/** Ouvre la séance le jour venu : présences relevées, quorum atteint. */
export async function ouvrirSeance(ctx: ContexteCommission, seanceId: string, brut: { presents?: unknown; invites?: unknown }): Promise<Resultat<{ dossiers: number }>> {
  const liste = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === "string") : []);
  const presents = new Set(liste(brut.presents));
  const invitesPresents = new Set(liste(brut.invites));
  return ctx.sql.begin(async (tx): Promise<Resultat<{ dossiers: number }>> => {
    const k = await cadreSeance(tx, ctx.compte, seanceId);
    if (k.statut !== "convoquee") throw new ErreurMetier(k.statut === "preparation" ? "Envoyer d'abord les convocations." : "Cette séance est déjà ouverte, close ou annulée.");
    if (k.s.date > ctx.jour) throw new ErreurMetier(`La séance s'ouvre le jour venu (${jourFr(k.s.date)}).`);
    const convoques = await tx<{ mandat_id: string }[]>`select mandat_id from convocation_seance where seance_id = ${k.s.id}`;
    const n = convoques.filter((x) => presents.has(x.mandat_id)).length;
    if (!quorumAtteint(n, k.instance.quorum)) {
      return { ok: false, erreurs: { _: `Quorum non atteint : ${n} membre${n > 1 ? "s" : ""} présent${n > 1 ? "s" : ""}, ${k.instance.quorum} requis. Reporter la séance.` } };
    }
    for (const x of convoques) await tx`update convocation_seance set present = ${presents.has(x.mandat_id)} where seance_id = ${k.s.id} and mandat_id = ${x.mandat_id}`;
    const invites = await tx<{ id: string }[]>`select id from invite_seance where seance_id = ${k.s.id}`;
    for (const x of invites) await tx`update invite_seance set present = ${invitesPresents.has(x.id)} where id = ${x.id}`;
    await tx`update seance set ouverte_le = now(), ouverte_par = ${ctx.compte.id} where id = ${k.s.id}`;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", k.s.id, { operation: "seance_ouverte", instance: k.instance.sigle, date: k.s.date, presents: n, convoques: convoques.length, quorum: k.instance.quorum }),
    ]);
    const [d] = await tx<{ n: number }[]>`select count(*)::int as n from point_seance where seance_id = ${k.s.id} and retire_le is null`;
    return { ok: true, documents: [], dossiers: d!.n };
  });
}

/**
 * Arrête l'avis de l'instance sur un point, en séance : un avis du type de
 * la demande, motivé si les réglages l'exigent, le quorum atteint parmi les
 * membres présents sans lien déclaré. Modifiable jusqu'à la clôture.
 */
export async function arreterAvis(ctx: ContexteCommission, pointId: string, brut: unknown): Promise<Resultat> {
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadrePoint(tx, ctx.compte, pointId);
    if (k.statut !== "ouverte") throw new ErreurMetier("Un avis s'arrête en séance, une fois la séance ouverte et avant sa clôture.");
    const r = controlerAvis(await possiblesDuDossier(tx, k.p.dossier_id), brut);
    if (!r.ok) return { ok: false, erreurs: { avis: r.erreur } };
    const f = await chargerFiche(tx as unknown as Sql, k.p.numero);
    if (!f?.ouverte || !f.ouverte.transitions.some((t) => t.declencheur === DECLENCHEURS_AVIS[r.avis.issue])) {
      return { ok: false, erreurs: { avis: `Le circuit de ce dossier ne prévoit pas de suite pour un avis « ${r.avis.libelle} » : l'agence doit le corriger (Paramétrage → Circuits).` } };
    }
    const presents = (await tx<{ mandat_id: string }[]>`select mandat_id from convocation_seance where seance_id = ${k.s.id} and present`).map((x) => x.mandat_id);
    const votants = votantsDuPoint(presents, await conflitsDe(tx, k.s.id), k.p.dossier_id).length;
    if (!quorumAtteint(votants, k.instance.quorum)) {
      return {
        ok: false,
        erreurs: { avis: `Quorum non atteint pour ce dossier : ${votants} membre${votants > 1 ? "s" : ""} présent${votants > 1 ? "s" : ""} sans lien d'intérêts, ${k.instance.quorum} requis. Le reporter.` },
      };
    }
    await tx`
      update point_seance set avis = ${r.avis.code}, issue = ${r.avis.issue}, motif = ${r.motif}, avis_le = now(), avis_par = ${ctx.compte.id}
      where id = ${k.p.id}`;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", k.s.id, {
        operation: k.p.avis ? "avis_modifie" : "avis_arrete",
        numero: k.p.numero,
        point: k.p.id,
        avis: r.avis.code,
        issue: r.avis.issue,
        votants,
        ...(k.p.avis && k.p.avis !== r.avis.code ? { avis_avant: k.p.avis } : {}),
      }),
    ]);
    return { ok: true, documents: [] };
  });
}

/** Contenu du procès-verbal d'une séance, lu dans la base (transaction de clôture ou lecture). */
async function construirePV(sql: Executeur, s: LigneSeance, instance: InstanceLue, close: { le: string; par: string } | null, avisPourReportes: string | null): Promise<ContenuPV> {
  const lignes = await lignesPoints(sql, s.id);
  const membres = await sql<{ mandat_id: string; prenom: string | null; nom: string; qualite: Qualite; discipline: string; present: boolean | null }[]>`
    select cv.mandat_id, c.prenom, c.nom, m.qualite, m.discipline, cv.present
    from convocation_seance cv join mandat_instance m on m.id = cv.mandat_id join compte c on c.id = m.compte_id
    where cv.seance_id = ${s.id}
    order by array_position(array['president', 'vice_president', 'membre'], m.qualite), c.nom`;
  const noms = new Map(membres.map((m) => [m.mandat_id, nom(m.prenom, m.nom)!]));
  const invites = await sql<{ nom: string; qualite: string; present: boolean | null }[]>`
    select nom, qualite, present from invite_seance where seance_id = ${s.id} order by ajoute_le`;
  const conflits = await conflitsDe(sql, s.id);
  const votes = await votesDe(sql, s.id);
  const points = [];
  for (const p of lignes) {
    const possibles = await possiblesDuDossier(sql, p.dossier_id);
    const a = p.avis ? possibles.find((x) => x.code === p.avis) : undefined;
    points.push({
      rang: p.rang,
      numero: p.numero,
      objet: p.objet,
      demandeur: p.demandeur,
      rapporteur: nom(p.rap_prenom, p.rap_nom),
      deports: [...conflits].filter(([, d]) => d.has(p.dossier_id)).map(([m]) => noms.get(m) ?? "—"),
      votes: decompteVotes(possibles, votes.filter((v) => v.point_id === p.id)).decompte,
      avis: a?.libelle ?? p.avis,
      issue: p.issue,
      motif: p.motif,
      retrait: p.motif_retrait ?? (!p.avis && avisPourReportes ? avisPourReportes : null),
    });
  }
  const cas = (await pointsCasDeSeance(sql, s.id)).map((p) => ({
    rang: p.rang,
    numero: p.numero,
    nature: LIBELLES_NATURE_POINT[p.nature],
    produit: p.resume.produits.filter((x) => x.role !== "concomitant").map((x) => x.nom).join(", ") || p.resume.produits[0]?.nom || "—",
    effet: p.resume.effets.map((x) => x.description).join(" ; "),
    question: p.question,
    rapporteur: p.rapporteur,
    deports: [...conflits].filter(([, d]) => d.has(p.casId)).map(([m]) => noms.get(m) ?? "—"),
    classification: p.classificationLibelle,
    conclusion: p.conclusion,
    recommandation: p.recommandation,
    retrait: p.motifRetrait ?? (!p.classification && avisPourReportes ? avisPourReportes : null),
  }));
  return {
    instance: { sigle: instance.sigle, libelle: instance.libelle, quorum: instance.quorum },
    seance: {
      libelle: s.libelle,
      date: s.date,
      debut: s.debut,
      fin: s.fin,
      forme: s.forme,
      lieu: s.forme === "en_ligne" ? null : [s.salle, s.adresse].filter(Boolean).join(", "),
      extraordinaire: s.extraordinaire,
    },
    membres: membres.map((m) => ({ nom: noms.get(m.mandat_id)!, qualite: m.qualite, discipline: m.discipline, present: m.present })),
    invites,
    points: points.sort((a, b) => Number(!!a.retrait) - Number(!!b.retrait) || a.rang - b.rang),
    // Seulement s'il y en a : les procès-verbaux des instances de l'homologation ne changent pas de forme.
    ...(cas.length ? { cas: cas.sort((a, b) => Number(!!a.retrait) - Number(!!b.retrait) || a.rang - b.rang) } : {}),
    close,
  };
}

const REPORTE = "Non examiné en séance : reporté à une séance ultérieure.";

/**
 * Clôt la séance : chaque avis arrêté s'applique à son dossier (suite du
 * circuit selon son sens, échéance de la réponse pour une réserve ou un
 * ajournement), les points sans avis sont reportés, le procès-verbal est
 * arrêté et son empreinte gardée. Plus rien ne change ensuite.
 */
export async function cloturerSeance(ctx: ContexteCommission, seanceId: string): Promise<Resultat<{ appliques: number; reportes: number }>> {
  return ctx.sql.begin(async (tx): Promise<Resultat<{ appliques: number; reportes: number }>> => {
    const k = await cadreSeance(tx, ctx.compte, seanceId);
    if (k.statut !== "ouverte") throw new ErreurMetier("Seule une séance ouverte se clôt.");
    const qui = quiDe(ctx);
    const evenements: Evenement[] = [];
    const documents: string[] = [];
    const feries = await feriesDuPays(tx as unknown as Sql);
    const points = await tx<{ id: string; dossier_id: string; avis: string | null; issue: IssueAvis | null; motif: string | null }[]>`
      select id, dossier_id, avis, issue, motif from point_seance where seance_id = ${k.s.id} and retire_le is null order by rang for update`;
    let appliques = 0;
    let reportes = 0;
    for (const p of points) {
      if (!p.avis || !p.issue) {
        await tx`update point_seance set retire_le = now(), retire_par = ${ctx.compte.id}, motif_retrait = ${REPORTE} where id = ${p.id}`;
        reportes++;
        continue;
      }
      const [d] = await tx<{ numero: string }[]>`select numero from dossier where id = ${p.dossier_id} for update`;
      const f = await chargerFiche(tx as unknown as Sql, d!.numero);
      if (!f || !f.ouverte || gesteDeLEtape(f.definition, f.etapeCode) !== "commission") {
        throw new ErreurMetier(`Le dossier ${d!.numero} n'attend plus l'avis de l'instance : le retirer de l'ordre du jour avant de clore.`);
      }
      const h = await ligneDemande(tx, f.id);
      if (!h) throw new Introuvable();
      const { parametre, type } = await reglagesDe(tx, h);
      const a = parametre.avis.find((x) => x.code === p.avis);
      if (!a) throw new ErreurMetier(`L'avis « ${p.avis} » n'existe plus dans les réglages de la demande ${f.numero}.`);
      const cadre: Cadre = { f, h, geste: "commission", parametre, type };
      const r = await avancer(tx, cadre, DECLENCHEURS_AVIS[p.issue], qui, motifDuCircuit(a, k.instance.sigle, k.s.date, p.motif));
      evenements.push(...r.evenements);
      documents.push(...r.documents);
      let echeance: string | null = null;
      if (issueAttendReponse(p.issue) && a.reponse) {
        echeance = finDuree(ctx.jour, a.reponse, feries);
        const [o] = await tx<{ acteur: string }[]>`select acteur from etape_dossier where dossier_id = ${f.id} and sortie_le is null`;
        if (o?.acteur === "demandeur") await fixerEcheanceTx(tx, f.id, echeance);
      }
      await tx`update point_seance set traite_le = now(), echeance_reponse = ${echeance} where id = ${p.id}`;
      await prevenirRepresentants(
        tx,
        cadre,
        issueAttendReponse(p.issue) ? "action_demandeur" : "decision",
        `Avis ${k.instance.sigle} : ${a.libelle} · ${f.numero}`,
      );
      evenements.push(evenementInstruction(qui, cadre, { operation: "avis_instance", instance: k.instance.sigle, seance: k.s.id, avis: a.code, issue: a.issue, ...(echeance ? { echeance } : {}) }));
      appliques++;
    }
    const v = await appliquerAvisCas(tx, { seanceId: k.s.id, compteId: ctx.compte.id, adresseIp: ctx.adresseIp, sigle: k.instance.sigle, libelle: k.instance.libelle, date: k.s.date, reporte: REPORTE });
    evenements.push(...v.evenements);
    appliques += v.appliques;
    reportes += v.reportes;
    const [par] = await tx<{ prenom: string | null; nom: string }[]>`select prenom, nom from compte where id = ${ctx.compte.id}`;
    const maintenant = new Date().toISOString();
    const pv = await construirePV(tx, k.s, k.instance, { le: maintenant, par: nom(par!.prenom, par!.nom)! }, null);
    const empreinte = empreinteDe(pv);
    await tx`
      update seance set close_le = ${maintenant}, close_par = ${ctx.compte.id}, jour_cloture = ${ctx.jour},
        proces_verbal = ${tx.json(pv as unknown as Parameters<typeof tx.json>[0])}, empreinte_pv = ${empreinte}
      where id = ${k.s.id}`;
    await journaliser(tx, [
      ...evenements,
      evenementCommission(qui, "seance", k.s.id, { operation: "seance_close", instance: k.instance.sigle, date: k.s.date, appliques, reportes, empreinte_pv: empreinte }),
    ]);
    return { ok: true, documents, appliques, reportes };
  });
}

export type ProcesVerbal = {
  contenu: ContenuPV;
  /** Gardée à la clôture ; nulle pour le projet d'une séance en cours. */
  empreinte: string | null;
  /** Le contenu figé correspond-il encore à son empreinte ? Nul pour un projet. */
  intact: boolean | null;
  statut: StatutSeance;
  seanceId: string;
};

/** Procès-verbal d'une séance : arrêté (close, empreinte vérifiable) ou projet (en séance). Secrétariat et membres convoqués. */
export async function procesVerbal(sql: Sql, c: Compte, seanceId: string): Promise<ProcesVerbal> {
  const s = await lireSeance(sql, seanceId);
  if (!s) throw new Introuvable();
  const [instance] = await lireInstances(sql, { id: s.instance_id });
  if (!instance) throw new Introuvable();
  if (!peutTenirSeances(c, instance) && !peutSieger(c, await porteeSeance(sql, c, s))) throw new Introuvable();
  const statut = statutSeance(jalons(s));
  if (statut === "close") {
    // Le contenu figé à la clôture, et son empreinte recalculée : intact s'il n'a pas été touché.
    const [x] = await sql<{ proces_verbal: ContenuPV }[]>`select proces_verbal from seance where id = ${s.id}`;
    const contenu = x!.proces_verbal;
    return { contenu, empreinte: s.empreinte_pv, intact: empreinteDe(contenu) === s.empreinte_pv, statut, seanceId: s.id };
  }
  if (statut !== "ouverte") throw new Introuvable();
  return { contenu: await construirePV(sql, s, instance, null, null), empreinte: null, intact: null, statut, seanceId: s.id };
}

/** Empreinte SHA-256 du texte canonique d'un procès-verbal. */
export function empreinteDe(pv: ContenuPV): string {
  return createHash("sha256").update(texteCanonique(pv)).digest("hex");
}

// ── Membres d'instance ──────────────────────────────────────────────────

async function porteeSeance(sql: Executeur, c: Compte, s: LigneSeance) {
  const [m] = await sql<{ id: string; compte_id: string; debut: string; fin: string }[]>`
    select m.id, m.compte_id, m.debut::text as debut, m.fin::text as fin
    from convocation_seance cv join mandat_instance m on m.id = cv.mandat_id
    where cv.seance_id = ${s.id} and m.compte_id = ${c.id}`;
  return {
    date: s.date,
    convoquee: s.convoquee_le !== null,
    annulee: s.annulee_le !== null,
    mandat: m ? { compteId: m.compte_id, debut: m.debut, fin: m.fin } : null,
    mandatId: m?.id ?? null,
  };
}

export type SeanceDuMembreResume = { id: string; instance: string; libelle: string; date: string; debut: string; statut: StatutSeance; declaration: boolean };

/** Les séances où le compte est convoqué, sous un mandat qui en couvre la date. */
export async function mesSeances(sql: Sql, c: Compte): Promise<SeanceDuMembreResume[]> {
  if (c.espace !== "agents") return [];
  const l = await sql<(LigneSeance & { sigle: string; declaration: boolean })[]>`
    select ${colonnesSeance(sql)}, i.sigle, ds.mandat_id is not null as declaration
    from seance s
    join instance i on i.id = s.instance_id
    join convocation_seance cv on cv.seance_id = s.id
    join mandat_instance m on m.id = cv.mandat_id and m.compte_id = ${c.id} and m.debut <= s.date and m.fin >= s.date
    left join declaration_seance ds on ds.seance_id = s.id and ds.mandat_id = m.id
    where s.convoquee_le is not null and s.annulee_le is null
    order by s.date desc`;
  return l.map((s) => ({ id: s.id, instance: s.sigle, libelle: s.libelle, date: s.date, debut: s.debut, statut: statutSeance(jalons(s)), declaration: s.declaration }));
}

export type PointDuMembre = {
  id: string;
  rang: number;
  numero: string;
  objet: string;
  /** Pas encore couvert par la déclaration : seul l'intitulé se voit, pour déclarer. */
  aDeclarer: boolean;
  /** Le dossier, à cocher dans la déclaration : donné seulement tant qu'il est à déclarer. */
  dossierId: string | null;
  /** Lien déclaré : masqué, sans vote. */
  conflit: boolean;
  demandeur: string | null;
  rapporteur: string | null;
  synthese: string | null;
  experts: RapportExpert[];
  possibles: AvisVu[];
  monVote: { avis: string; libelle: string; motif: string | null } | null;
  avis: { libelle: string; niveau: Avis["niveau"] | null; motif: string | null } | null;
  peutVoter: boolean;
};

/** Un cas de vigilance à l'ordre du jour, vu d'un membre : de quoi déclarer ses liens, puis délibérer. */
export type CasDuMembre = {
  id: string;
  rang: number;
  numero: string;
  nature: string;
  /** Produits suspects : ce qui fonde un lien d'intérêts. */
  produits: string;
  aDeclarer: boolean;
  /** Le cas, à cocher dans la déclaration : donné seulement tant qu'il est à déclarer. */
  casId: string | null;
  conflit: boolean;
  question: string | null;
  resume: ResumeDeliberation | null;
  rapporteur: string | null;
  synthese: string | null;
  avis: { classification: string; conclusion: string; recommandation: string | null } | null;
};

export type SeanceDuMembre = {
  seance: SeanceLue;
  instance: { sigle: string; libelle: string };
  qualite: Qualite;
  present: boolean | null;
  declaration: { signeeLe: string; jour: string; conflits: number; precisions: string | null } | null;
  /** Dossiers et cas inscrits que la déclaration ne couvre pas encore. */
  aDeclarer: number;
  points: PointDuMembre[];
  cas: CasDuMembre[];
};

/** La séance telle que la voit un membre convoqué ; Introuvable sinon. */
export async function seanceDuMembre(sql: Sql, c: Compte, seanceId: string): Promise<SeanceDuMembre> {
  const s = await lireSeance(sql, seanceId);
  if (!s) throw new Introuvable();
  const portee = await porteeSeance(sql, c, s);
  if (!peutSieger(c, portee) || !portee.mandatId) throw new Introuvable();
  const [instance] = await lireInstances(sql, { id: s.instance_id });
  const [conv] = await sql<{ present: boolean | null; qualite: Qualite }[]>`
    select cv.present, m.qualite from convocation_seance cv join mandat_instance m on m.id = cv.mandat_id
    where cv.seance_id = ${s.id} and cv.mandat_id = ${portee.mandatId}`;
  const [decl] = await sql<{ signee_le: Date; jour: string; points_vus: string[]; conflits: string[]; precisions: string | null }[]>`
    select signee_le, jour::text as jour, points_vus, conflits, precisions from declaration_seance where seance_id = ${s.id} and mandat_id = ${portee.mandatId}`;
  const statut = statutSeance(jalons(s));
  const lignes = (await lignesPoints(sql, s.id)).filter((p) => !p.retire_le);
  const mesVotes = await sql<{ point_id: string; avis: string; motif: string | null }[]>`
    select v.point_id, v.avis, v.motif from vote_seance v join point_seance p on p.id = v.point_id
    where p.seance_id = ${s.id} and v.mandat_id = ${portee.mandatId}`;
  const vus = new Set(decl?.points_vus ?? []);
  const conflits = new Set(decl?.conflits ?? []);
  const points: PointDuMembre[] = [];
  for (const p of lignes) {
    const aDeclarer = !vus.has(p.dossier_id);
    const conflit = conflits.has(p.dossier_id);
    const ouvert = !aDeclarer && !conflit;
    const possibles = ouvert ? await possiblesDuDossier(sql, p.dossier_id) : [];
    const v = mesVotes.find((x) => x.point_id === p.id);
    const a = p.avis ? possibles.find((x) => x.code === p.avis) : undefined;
    points.push({
      id: p.id,
      rang: p.rang,
      numero: p.numero,
      objet: p.objet,
      aDeclarer,
      dossierId: aDeclarer ? p.dossier_id : null,
      conflit,
      demandeur: ouvert ? p.demandeur : null,
      rapporteur: ouvert ? nom(p.rap_prenom, p.rap_nom) : null,
      synthese: ouvert ? p.synthese : null,
      experts: ouvert ? await rapportsTransmis(sql, p.dossier_id) : [],
      possibles: possibles.map(avisVu),
      monVote: v ? { avis: v.avis, libelle: possibles.find((x) => x.code === v.avis)?.libelle ?? v.avis, motif: v.motif } : null,
      avis: ouvert && p.avis ? { libelle: a?.libelle ?? p.avis, niveau: a?.niveau ?? null, motif: p.motif } : null,
      peutVoter: ouvert && statut === "ouverte" && conv?.present === true && !v && !p.avis && !p.traite_le,
    });
  }
  const cas: CasDuMembre[] = (await pointsCasDeSeance(sql, s.id))
    .filter((p) => !p.retireLe)
    .map((p) => {
      const aDeclarer = !vus.has(p.casId);
      const conflit = conflits.has(p.casId);
      const ouvert = !aDeclarer && !conflit;
      return {
        id: p.id,
        rang: p.rang,
        numero: p.numero,
        nature: LIBELLES_NATURE_POINT[p.nature],
        produits: p.resume.produits.filter((x) => x.role !== "concomitant").map((x) => x.nom).join(", ") || "—",
        aDeclarer,
        casId: aDeclarer ? p.casId : null,
        conflit,
        question: ouvert ? p.question : null,
        resume: ouvert ? p.resume : null,
        rapporteur: ouvert ? p.rapporteur : null,
        synthese: ouvert ? p.synthese : null,
        avis: ouvert && p.classificationLibelle && p.conclusion ? { classification: p.classificationLibelle, conclusion: p.conclusion, recommandation: p.recommandation } : null,
      };
    });
  return {
    seance: seanceLue(s, lignes.length + cas.length),
    instance: { sigle: instance!.sigle, libelle: instance!.libelle },
    qualite: conv!.qualite,
    present: conv?.present ?? null,
    declaration: decl ? { signeeLe: decl.signee_le.toISOString(), jour: decl.jour, conflits: decl.conflits.length, precisions: decl.precisions } : null,
    aDeclarer: lignes.filter((p) => !vus.has(p.dossier_id)).length + cas.filter((p) => p.aDeclarer).length,
    points,
    cas,
  };
}

/**
 * Signe la déclaration d'intérêts du jour, ou l'étend aux dossiers inscrits
 * depuis : chaque dossier coché est un lien déclaré (le membre ne le voit
 * plus et ne vote pas). Ce qui est déclaré ne se retire pas.
 */
export async function signerDeclaration(ctx: ContexteCommission, seanceId: string, brut: unknown): Promise<Resultat<{ conflits: number }>> {
  return ctx.sql.begin(async (tx): Promise<Resultat<{ conflits: number }>> => {
    const s = await lireSeance(tx, seanceId, true);
    if (!s) throw new Introuvable();
    const portee = await porteeSeance(tx, ctx.compte, s);
    if (!peutSieger(ctx.compte, portee) || !portee.mandatId) throw new Introuvable();
    const statut = statutSeance(jalons(s));
    if (statut === "close") throw new ErreurMetier("Cette séance est close.");
    const inscrits = [
      ...(await tx<{ dossier_id: string }[]>`select dossier_id from point_seance where seance_id = ${s.id} and retire_le is null`).map((x) => x.dossier_id),
      ...(await casInscrits(tx, s.id)),
    ];
    const [deja] = await tx<{ points_vus: string[]; conflits: string[]; precisions: string | null }[]>`
      select points_vus, conflits, precisions from declaration_seance where seance_id = ${s.id} and mandat_id = ${portee.mandatId} for update`;
    const r = etendreDeclaration(inscrits, deja ? { pointsVus: deja.points_vus, conflits: deja.conflits } : null, brut);
    if (!r.ok) return { ok: false, erreurs: { _: r.erreur } };
    const precisions = typeof (brut as { precisions?: unknown })?.precisions === "string" ? ((brut as { precisions: string }).precisions.trim() || null) : null;
    if (deja) {
      const suite = deja.precisions && precisions && precisions !== deja.precisions ? `${deja.precisions}\n${precisions}` : (deja.precisions ?? precisions);
      await tx`
        update declaration_seance set points_vus = ${r.pointsVus}::uuid[], conflits = ${r.conflits}::uuid[], precisions = ${suite}, modifiee_le = now()
        where seance_id = ${s.id} and mandat_id = ${portee.mandatId}`;
    } else {
      await tx`
        insert into declaration_seance (seance_id, mandat_id, jour, points_vus, conflits, precisions)
        values (${s.id}, ${portee.mandatId}, ${ctx.jour}, ${r.pointsVus}::uuid[], ${r.conflits}::uuid[], ${precisions})`;
    }
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", s.id, {
        operation: deja ? "declaration_etendue" : "declaration_signee",
        mandat: portee.mandatId,
        dossiers: r.nouveaux,
        conflits: r.conflits.length,
      }),
    ]);
    return { ok: true, documents: [], conflits: r.conflits.length };
  });
}

/** Votes d'un membre présent, en séance, sur les points sans lien déclaré et dont l'avis n'est pas encore arrêté. */
export async function voter(ctx: ContexteCommission, seanceId: string, brut: unknown): Promise<Resultat<{ votes: number }>> {
  const r = schemaVotes.safeParse(brut);
  if (!r.success) return { ok: false, erreurs: { _: r.error.issues[0]?.message ?? "Votes incomplets." } };
  return ctx.sql.begin(async (tx): Promise<Resultat<{ votes: number }>> => {
    const s = await lireSeance(tx, seanceId, true);
    if (!s) throw new Introuvable();
    const portee = await porteeSeance(tx, ctx.compte, s);
    if (!peutSieger(ctx.compte, portee) || !portee.mandatId) throw new Introuvable();
    if (statutSeance(jalons(s)) !== "ouverte") throw new ErreurMetier("Les avis des membres se donnent en séance, une fois la séance ouverte.");
    const [conv] = await tx<{ present: boolean | null }[]>`select present from convocation_seance where seance_id = ${s.id} and mandat_id = ${portee.mandatId}`;
    if (conv?.present !== true) throw new ErreurMetier("Seul un membre présent à la séance donne son avis.");
    const [decl] = await tx<{ points_vus: string[]; conflits: string[] }[]>`
      select points_vus, conflits from declaration_seance where seance_id = ${s.id} and mandat_id = ${portee.mandatId}`;
    if (!decl) throw new ErreurMetier("Signer d'abord votre déclaration d'intérêts.");
    const erreurs: Record<string, string> = {};
    const aEnregistrer: { point: string; avis: string; motif: string | null; numero: string }[] = [];
    for (const [pointId, v] of Object.entries(r.data.votes)) {
      const [p] = await tx<{ id: string; dossier_id: string; numero: string; avis: string | null; traite_le: Date | null; retire_le: Date | null }[]>`
        select p.id, p.dossier_id, d.numero, p.avis, p.traite_le, p.retire_le from point_seance p join dossier d on d.id = p.dossier_id
        where p.id = ${pointId} and p.seance_id = ${s.id}`;
      if (!p || p.retire_le || !decl.points_vus.includes(p.dossier_id) || decl.conflits.includes(p.dossier_id)) {
        erreurs[pointId] = "Ce dossier n'est pas ouvert à votre avis.";
        continue;
      }
      if (p.avis || p.traite_le) {
        erreurs[pointId] = "L'avis de l'instance est déjà arrêté sur ce dossier.";
        continue;
      }
      const [deja] = await tx`select 1 from vote_seance where point_id = ${p.id} and mandat_id = ${portee.mandatId}`;
      if (deja) {
        erreurs[pointId] = "Votre avis sur ce dossier est déjà transmis.";
        continue;
      }
      const c = controlerAvis(await possiblesDuDossier(tx, p.dossier_id), v);
      if (!c.ok) {
        erreurs[pointId] = c.erreur;
        continue;
      }
      aEnregistrer.push({ point: p.id, avis: c.avis.code, motif: c.motif, numero: p.numero });
    }
    if (Object.keys(erreurs).length) return { ok: false, erreurs };
    if (!aEnregistrer.length) return { ok: false, erreurs: { _: "Donner au moins un avis." } };
    for (const x of aEnregistrer) {
      await tx`insert into vote_seance (point_id, mandat_id, avis, motif) values (${x.point}, ${portee.mandatId}, ${x.avis}, ${x.motif})`;
    }
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", s.id, { operation: "votes", mandat: portee.mandatId, votes: aEnregistrer.map((x) => ({ numero: x.numero, avis: x.avis })) }),
    ]);
    return { ok: true, documents: [], votes: aEnregistrer.length };
  });
}

// ── Côté dossier ────────────────────────────────────────────────────────

export type AvisDuDossier = {
  pointId: string;
  instance: string;
  seance: string;
  date: string;
  avis: string;
  niveau: Avis["niveau"] | null;
  issue: IssueAvis;
  motif: string | null;
  echeanceReponse: string | null;
  reponse: string | null;
  jourReponse: string | null;
};

export type EtatCommission = {
  /** Séance à laquelle le dossier est inscrit (agents de l'agence). */
  inscription: { seanceId: string; instance: string; libelle: string; date: string; statut: StatutSeance; rapporteur: string | null } | null;
  /** Avis appliqués au dossier, du plus ancien au plus récent. */
  avis: AvisDuDossier[];
  /** Avis qui attend la réponse du demandeur (réserve, ajournement). */
  attenteReponse: AvisDuDossier | null;
};

/**
 * Ce que la fiche d'un dossier montre de la commission. Le demandeur ne voit
 * que les avis appliqués ; un compte désigné (expert, membre) n'en voit rien
 * ici (le membre a la séance).
 */
export async function etatCommission(sql: Sql, c: Compte, f: Fiche, designation: boolean): Promise<EtatCommission | null> {
  if (f.fonction !== "rs" || !peutLireDossier(c, f.portee) || designation) return null;
  const l = await sql<{
    id: string; sigle: string; libelle: string; date: string; avis: string | null; issue: IssueAvis | null; motif: string | null;
    traite_le: Date | null; echeance_reponse: string | null; reponse: string | null; jour_reponse: string | null; seance_id: string;
    rap_prenom: string | null; rap_nom: string | null; retire_le: Date | null;
    convoquee_le: Date | null; ouverte_le: Date | null; close_le: Date | null; annulee_le: Date | null;
  }[]>`
    select p.id, i.sigle, s.libelle, s.date::text as date, p.avis, p.issue, p.motif, p.traite_le, p.echeance_reponse::text as echeance_reponse,
           p.reponse, p.jour_reponse::text as jour_reponse, s.id as seance_id, r.prenom as rap_prenom, r.nom as rap_nom, p.retire_le,
           s.convoquee_le, s.ouverte_le, s.close_le, s.annulee_le
    from point_seance p join seance s on s.id = p.seance_id join instance i on i.id = s.instance_id
    left join compte r on r.id = p.rapporteur_id
    where p.dossier_id = ${f.id}
    order by p.inscrit_le`;
  if (!l.length) return { inscription: null, avis: [], attenteReponse: null };
  const possibles = await possiblesDuDossier(sql, f.id);
  const avis: AvisDuDossier[] = l
    .filter((x) => x.traite_le && x.avis && x.issue)
    .map((x) => {
      const a = possibles.find((y) => y.code === x.avis);
      return {
        pointId: x.id,
        instance: x.sigle,
        seance: x.libelle,
        date: x.date,
        avis: a?.libelle ?? x.avis!,
        niveau: a?.niveau ?? null,
        issue: x.issue!,
        motif: x.motif,
        echeanceReponse: x.echeance_reponse,
        reponse: x.reponse,
        jourReponse: x.jour_reponse,
      };
    });
  const enAttente = c.espace === "agents" ? l.find((x) => !x.traite_le && !x.retire_le) : undefined;
  const derniere = avis.at(-1);
  return {
    inscription: enAttente
      ? {
          seanceId: enAttente.seance_id,
          instance: enAttente.sigle,
          libelle: enAttente.libelle,
          date: enAttente.date,
          statut: statutSeance(jalons(enAttente)),
          rapporteur: nom(enAttente.rap_prenom, enAttente.rap_nom),
        }
      : null,
    avis,
    attenteReponse: derniere && issueAttendReponse(derniere.issue) && !derniere.jourReponse ? derniere : null,
  };
}

/** Le demandeur répond à une réserve ou à un ajournement ; le dossier revient au suivi, pour un nouvel avis. */
export async function repondreALAvis(ctx: ContexteCommission, numero: string, etapeLue: string, brut: unknown): Promise<Resultat> {
  const r = schemaReponseAvis.safeParse(brut);
  if (!r.success) return { ok: false, erreurs: { reponse: r.error.issues[0]?.message ?? "Réponse incomplète." } };
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const [d] = await tx<{ id: string }[]>`select id from dossier where numero = ${numero} for update`;
    if (!d) throw new Introuvable();
    const f = await chargerFiche(tx as unknown as Sql, numero);
    if (!f || f.fonction !== "rs" || !peutLireDossier(ctx.compte, f.portee)) throw new Introuvable();
    const h = await ligneDemande(tx, f.id);
    if (!h || !h.depose_le) throw new Introuvable();
    if (!peutAgirPourDemandeur(ctx.compte, f.portee, h.canal)) throw new Introuvable();
    if (!f.ouverte || f.etapeCode !== etapeLue || gesteDeLEtape(f.definition, f.etapeCode) !== "reponse_avis") {
      throw new ErreurMetier("Le dossier a changé d'étape entre-temps : rechargez la page avant d'agir.");
    }
    const [p] = await tx<{ id: string; sigle: string }[]>`
      select p.id, i.sigle from point_seance p join seance s on s.id = p.seance_id join instance i on i.id = s.instance_id
      where p.dossier_id = ${f.id} and p.traite_le is not null and p.issue in ('reserve', 'ajourne') and p.repondu_le is null
      order by p.traite_le desc limit 1 for update of p`;
    if (!p) throw new ErreurMetier("Aucun avis de l'instance n'attend de réponse sur cette demande.");
    await tx`update point_seance set reponse = ${r.data.reponse}, repondu_le = now(), jour_reponse = ${ctx.jour}, repondu_par = ${ctx.compte.id} where id = ${p.id}`;
    const { parametre, type } = await reglagesDe(tx, h);
    const cadre: Cadre = { f, h, geste: "reponse_avis", parametre, type };
    const qui = quiDe(ctx);
    const a = await avancer(tx, cadre, "reponse_avis_deposee", qui, null);
    await journaliser(tx, [evenementInstruction(qui, cadre, { operation: "reponse_avis", instance: p.sigle, point: p.id }), ...a.evenements]);
    return { ok: true, documents: a.documents };
  });
}

// ── Rapporteurs, menu ───────────────────────────────────────────────────

export type SeanceDuRapporteur = {
  seance: SeanceLue;
  instance: { sigle: string; libelle: string };
  points: { rang: number; numero: string; objet: string; avis: string | null; lien: string }[];
};

/** La convocation d'un rapporteur : la séance et les seuls dossiers qu'il présente ; Introuvable sinon. */
export async function seanceDuRapporteur(sql: Sql, c: Compte, seanceId: string): Promise<SeanceDuRapporteur> {
  if (c.espace !== "agents") throw new Introuvable();
  const s = await lireSeance(sql, seanceId);
  if (!s || !s.convoquee_le || s.annulee_le) throw new Introuvable();
  const [instance] = await lireInstances(sql, { id: s.instance_id });
  if (!instance) throw new Introuvable();
  const l = await sql<{ rang: number; numero: string; objet: string; avis: string | null }[]>`
    select p.rang, d.numero, d.objet, p.avis from point_seance p join dossier d on d.id = p.dossier_id
    where p.seance_id = ${s.id} and p.rapporteur_id = ${c.id} and p.retire_le is null order by p.rang`;
  const cas = (await pointsCasDeSeance(sql, s.id)).filter((p) => p.rapporteurId === c.id && !p.retireLe);
  if (!l.length && !cas.length) throw new Introuvable();
  const [n] = await sql<{ n: number }[]>`select count(*)::int as n from point_seance where seance_id = ${s.id} and retire_le is null`;
  return {
    seance: seanceLue(s, n!.n + (await nombreCasInscrits(sql, s.id))),
    instance: { sigle: instance.sigle, libelle: instance.libelle },
    points: [
      ...l.map((x) => ({ ...x, lien: `/dossiers/${x.numero}` })),
      ...cas.map((p) => ({ rang: p.rang, numero: p.numero, objet: `${LIBELLES_NATURE_POINT[p.nature]} · ${p.question}`, avis: p.classification, lien: p.lien })),
    ],
  };
}

/** Pour le menu : le compte tient-il ou siège-t-il dans une instance, et combien de déclarations attendent sa signature. */
export async function resumeSeances(sql: Sql, c: Compte): Promise<{ acces: boolean; aDeclarer: number }> {
  if (c.espace !== "agents") return { acces: false, aDeclarer: 0 };
  const [tenues, [m]] = await Promise.all([
    instancesTenues(sql, c),
    sql<{ mandats: number; a_declarer: number }[]>`
      select count(distinct m.id)::int as mandats,
             count(distinct s.id) filter (where s.id is not null and ds.mandat_id is null)::int as a_declarer
      from mandat_instance m
      left join convocation_seance cv on cv.mandat_id = m.id
      left join seance s on s.id = cv.seance_id and s.convoquee_le is not null and s.ouverte_le is null and s.annulee_le is null
                        and m.debut <= s.date and m.fin >= s.date
      left join declaration_seance ds on ds.seance_id = s.id and ds.mandat_id = m.id
      where m.compte_id = ${c.id}`,
  ]);
  return { acces: tenues.length > 0 || m!.mandats > 0, aDeclarer: m!.a_declarer };
}
