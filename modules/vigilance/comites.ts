import "server-only";
import type postgres from "postgres";
import { peutConduireInvestigation, peutEvaluerCas, peutRendreInvestigation, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { journaliser, type Evenement } from "@/lib/journal";
import {
  cadreSeance,
  conflitsDe,
  evenementCommission,
  exigerPreparation,
  jourFr,
  prevenirConvoques,
  quiDe,
  rapporteursDuCas,
  type CadreSeance,
  type ContexteCommission,
} from "@/modules/homologation/commission";
import { articles, quorumAtteint, votantsDuPoint, type StatutSeance } from "@/modules/homologation/commission-regles";
import type { Resultat } from "@/modules/homologation/instruction";
import { comptesAyantDroit } from "@/modules/inspection/mesures";
import type { ContexteVigilance } from "@/modules/vigilance/cas";
import { ajouterJours, numeroDeSaisie, slugCas, type EtatCas, type NatureCas } from "@/modules/vigilance/cas-regles";
import {
  classificationDuCas,
  controlerAvisCas,
  controlerRapport,
  schemaMotif,
  schemaOuvertureInvestigation,
  schemaRapportInvestigation,
  schemaSaisine,
  type NaturePoint,
  type RapportInvestigation,
} from "@/modules/vigilance/comites-regles";
import { parametreDuCas } from "@/modules/vigilance/parametrage";
import { casPrets, gesteObjet, type ObjetSaisi } from "@/modules/vigilance/points";

// MAPI et comités de vigilance (migration 0031, VIG-05, ACC-03).
//
// Côté cas : l'évaluateur (ou un trieur) ouvre l'investigation d'une MAPI
// et en désigne l'enquêteur ; l'enquêteur, ou l'évaluateur, rend le rapport ;
// l'évaluateur soumet le cas à une instance désignée dans les réglages, ou
// retire sa saisine tant qu'aucune séance ne l'a inscrit.
//
// Côté séance : le secrétariat de l'instance inscrit le cas à une séance en
// préparation (moteur des séances de 0027), choisit le rapporteur, présente
// la synthèse, et arrête en séance l'avis de l'instance — classification,
// conclusion, recommandation — au quorum des membres présents sans lien
// déclaré. La clôture applique l'avis au cas (modules/vigilance/points.ts).

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

const nom = (prenom: string | null, n: string | null) => (n ? [prenom, n].filter(Boolean).join(" ") : null);
const lien = (numero: string) => `/vigilance/cas/${slugCas(numero)}`;

function lire<T>(r: { success: true; data: T } | { success: false; error: { issues: { message: string }[] } }): T {
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Saisie incomplète.");
  return r.data;
}

const trace = (numero: string, compteId: string | null, adresseIp: string | null | undefined, details: Record<string, unknown>): Evenement => ({
  action: "vigilance",
  compteId,
  adresseIp: adresseIp ?? null,
  entite: "cas_vigilance",
  entiteId: numero,
  details,
});

async function geste(tx: Tx, casId: string, nature: string, par: string | null, motif: string | null, details: Record<string, unknown> = {}) {
  await tx`insert into geste_cas (cas_id, nature, par, motif, details) values (${casId}, ${nature}, ${par}, ${motif}, ${tx.json(details as postgres.JSONValue)})`;
}

async function prevenir(tx: Executeur, comptes: Iterable<string>, numero: string, titre: string, sauf?: string) {
  for (const c of new Set(comptes)) {
    if (c === sauf) continue;
    await tx`insert into notification (compte_id, type, titre, lien) values (${c}, 'vigilance', ${titre.slice(0, 300)}, ${lien(numero)})`;
  }
}

type Verrou = { id: string; numero: string; etat: EtatCas; nature: NatureCas; evaluateur_id: string | null; valide_le: Date | null };

async function verrouiller(tx: Tx, slug: string): Promise<Verrou> {
  const numero = numeroDeSaisie(slug);
  if (!numero) throw new Introuvable();
  const [c] = await tx<Verrou[]>`select id, numero, etat, nature, evaluateur_id, valide_le from cas_vigilance where numero = ${numero} for update`;
  if (!c) throw new Introuvable();
  return c;
}

const peutConduire = (c: Compte, v: Pick<Verrou, "evaluateur_id">) => peutConduireInvestigation(c, v.evaluateur_id);
const EN_COURS: readonly EtatCas[] = ["evaluation", "complement"];

/** Agents qui peuvent conduire une investigation : ceux qui saisissent, trient ou évaluent les cas. */
export async function enqueteursAuChoix(sql: Executeur, jour: string): Promise<{ id: string; nom: string }[]> {
  const ids = await comptesAyantDroit(sql, ["vigilance.saisir", "vigilance.trier", "vigilance.evaluer"], jour);
  if (!ids.length) return [];
  return sql<{ id: string; nom: string }[]>`select id, concat_ws(' ', prenom, nom) as nom from compte where id in ${sql(ids)} order by nom, prenom`;
}

// ─── Investigation d'une MAPI ──────────────────────────────────────────────

export async function ouvrirInvestigation(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const o = lire(schemaOuvertureInvestigation.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!peutConduire(ctx.compte, c)) throw new Introuvable();
    if (c.nature !== "mapi") throw new ErreurMetier("Seule une manifestation post-vaccinale (MAPI) fait l'objet d'une investigation.");
    if (!c.valide_le || !EN_COURS.includes(c.etat)) throw new ErreurMetier("Une investigation s'ouvre sur un cas valide, en cours d'évaluation.");
    const [deja] = await tx`select 1 from investigation_mapi where cas_id = ${c.id} and rendue_le is null and annulee_le is null`;
    if (deja) throw new ErreurMetier("Une investigation est déjà en cours sur ce cas.");
    if (!(await enqueteursAuChoix(tx, ctx.jour)).some((x) => x.id === o.enqueteur)) {
      throw new ErreurMetier("Cet agent ne traite pas les cas de vigilance : choisissez l'enquêteur dans la liste.");
    }
    const { parametre } = await parametreDuCas(tx, null);
    const avant = ajouterJours(new Date(`${ctx.jour}T12:00:00Z`), parametre.delais.investigation_jours).toISOString().slice(0, 10);
    await tx`
      insert into investigation_mapi (cas_id, ouverte_par, enqueteur_id, consignes, rendre_avant)
      values (${c.id}, ${ctx.compte.id}, ${o.enqueteur}, ${o.consignes}, ${avant})`;
    await geste(tx, c.id, "investigation", ctx.compte.id, o.consignes, { enqueteur: o.enqueteur, avant });
    await prevenir(tx, [o.enqueteur], c.numero, `Cas ${c.numero} : investigation de la MAPI à rendre avant le ${jourFr(avant)}`, ctx.compte.id);
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "investigation", enqueteur: o.enqueteur, avant }));
  });
}

type InvestigationVerrou = { id: string; enqueteur_id: string; rendre_avant: string };

async function investigationEnCours(tx: Tx, casId: string): Promise<InvestigationVerrou> {
  const [i] = await tx<InvestigationVerrou[]>`
    select id, enqueteur_id, rendre_avant::text as rendre_avant from investigation_mapi
    where cas_id = ${casId} and rendue_le is null and annulee_le is null for update`;
  if (!i) throw new ErreurMetier("Aucune investigation n'est en cours sur ce cas : rechargez la page.");
  return i;
}

/** L'évaluateur (ou un trieur) change l'enquêteur d'une investigation en cours. */
export async function designerEnqueteur(ctx: ContexteVigilance, slug: string, brut: { enqueteur?: unknown }): Promise<void> {
  const enqueteur = typeof brut.enqueteur === "string" ? brut.enqueteur : "";
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!peutConduire(ctx.compte, c)) throw new Introuvable();
    const i = await investigationEnCours(tx, c.id);
    if (!(await enqueteursAuChoix(tx, ctx.jour)).some((x) => x.id === enqueteur)) throw new ErreurMetier("Choisissez l'enquêteur dans la liste.");
    if (i.enqueteur_id === enqueteur) return;
    await tx`update investigation_mapi set enqueteur_id = ${enqueteur} where id = ${i.id}`;
    await geste(tx, c.id, "investigation", ctx.compte.id, null, { enqueteur, avant: i.rendre_avant, changement: true });
    await prevenir(tx, [enqueteur], c.numero, `Cas ${c.numero} : investigation de la MAPI à rendre avant le ${jourFr(i.rendre_avant)}`, ctx.compte.id);
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "investigation_enqueteur", enqueteur }));
  });
}

/** L'enquêteur (ou l'évaluateur) rend le rapport : il ne change plus. */
export async function rendreInvestigation(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const r: RapportInvestigation = lire(schemaRapportInvestigation.safeParse(brut));
  const erreur = controlerRapport(r, ctx.jour);
  if (erreur) throw new ErreurMetier(erreur);
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    const [i] = await tx<InvestigationVerrou[]>`
      select id, enqueteur_id, rendre_avant::text as rendre_avant from investigation_mapi
      where cas_id = ${c.id} and rendue_le is null and annulee_le is null for update`;
    if (!i) {
      if (!peutConduire(ctx.compte, c)) throw new Introuvable();
      throw new ErreurMetier("Aucune investigation n'est en cours sur ce cas : rechargez la page.");
    }
    if (!peutRendreInvestigation(ctx.compte, c.evaluateur_id, i.enqueteur_id)) throw new Introuvable();
    if (c.etat === "fusionne" || c.etat === "non_retenu") throw new ErreurMetier("Ce cas est fusionné ou non retenu : il ne change plus.");
    await tx`update investigation_mapi set rapport = ${tx.json(r as unknown as postgres.JSONValue)}, rendue_le = now(), rendue_par = ${ctx.compte.id} where id = ${i.id}`;
    await geste(tx, c.id, "investigation_rendue", ctx.compte.id, null, { hypothese: r.hypothese });
    if (c.evaluateur_id) await prevenir(tx, [c.evaluateur_id], c.numero, `Cas ${c.numero} : le rapport d'investigation est rendu`, ctx.compte.id);
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "investigation_rendue", hypothese: r.hypothese, vaccins: r.vaccins.length }));
  });
}

export async function annulerInvestigation(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const { motif } = lire(schemaMotif.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!peutConduire(ctx.compte, c)) throw new Introuvable();
    const i = await investigationEnCours(tx, c.id);
    await tx`update investigation_mapi set annulee_le = now(), annulee_par = ${ctx.compte.id}, motif_annulation = ${motif} where id = ${i.id}`;
    await geste(tx, c.id, "investigation_annulee", ctx.compte.id, motif);
    await prevenir(tx, [i.enqueteur_id], c.numero, `Cas ${c.numero} : l'investigation est annulée`, ctx.compte.id);
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "investigation_annulee" }));
  });
}

// ─── Saisine d'une instance ────────────────────────────────────────────────

export type InstanceSaisissable = { code: string; sigle: string; libelle: string };

/** Les instances désignées dans les réglages, actives. */
export async function instancesSaisissables(sql: Executeur): Promise<InstanceSaisissable[]> {
  const { parametre } = await parametreDuCas(sql, null);
  if (!parametre.comites.length) return [];
  const l = await sql<InstanceSaisissable[]>`select code, sigle, libelle from instance where actif and code in ${sql(parametre.comites)}`;
  return parametre.comites.map((k) => l.find((x) => x.code === k)).filter((x): x is InstanceSaisissable => Boolean(x));
}

/** Les agents qui tiennent le secrétariat de l'instance (prévenus d'une saisine). */
export async function secretariat(tx: Executeur, roleCode: string, jour: string): Promise<string[]> {
  return (
    await tx<{ id: string }[]>`
      select distinct a.compte_id as id from affectation a join role r on r.id = a.role_id join compte c on c.id = a.compte_id
      where r.code = ${roleCode} and r.actif and c.actif and a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour})`
  ).map((x) => x.id);
}

/** L'évaluateur soumet le cas à une instance, avec sa question ; le secrétariat de l'instance est prévenu. */
export async function saisirComite(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const v = lire(schemaSaisine.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!peutEvaluerCas(ctx.compte, c.evaluateur_id)) throw new Introuvable();
    if (!c.valide_le || !EN_COURS.includes(c.etat)) throw new ErreurMetier("Seul un cas valide, en cours d'évaluation, se soumet à une instance.");
    const instance = (await instancesSaisissables(tx)).find((x) => x.code === v.instance);
    if (!instance) throw new ErreurMetier("Cette instance n'est pas désignée pour les avis de vigilance (Paramétrage → Vigilance).");
    const [deja] = await tx`select 1 from saisine_comite where cas_id = ${c.id} and avis_le is null and retiree_le is null`;
    if (deja) throw new ErreurMetier("Ce cas attend déjà l'avis d'une instance.");
    const [i] = await tx<{ id: string; role_secretariat: string }[]>`select id, role_secretariat from instance where code = ${instance.code}`;
    await tx`insert into saisine_comite (cas_id, instance_id, question, saisi_par) values (${c.id}, ${i!.id}, ${v.question}, ${ctx.compte.id})`;
    await geste(tx, c.id, "saisine", ctx.compte.id, v.question, { instance: instance.sigle, nom: instance.libelle });
    await prevenir(tx, await secretariat(tx, i!.role_secretariat, ctx.jour), c.numero, `Cas ${c.numero} soumis ${articles(instance).a} : à inscrire à une séance`, ctx.compte.id);
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "saisine", instance: instance.sigle }));
  });
}

/** L'évaluateur retire sa saisine, tant que le cas n'est inscrit à aucune séance. */
export async function retirerSaisine(ctx: ContexteVigilance, slug: string, brut: unknown): Promise<void> {
  const { motif } = lire(schemaMotif.safeParse(brut));
  await ctx.sql.begin(async (tx) => {
    const c = await verrouiller(tx, slug);
    if (!peutEvaluerCas(ctx.compte, c.evaluateur_id)) throw new Introuvable();
    const [s] = await tx<{ id: string; sigle: string; libelle: string; inscrit: boolean }[]>`
      select sc.id, i.sigle, i.libelle,
             exists (select 1 from point_vigilance p where p.saisine_id = sc.id and p.retire_le is null and p.traite_le is null) as inscrit
      from saisine_comite sc join instance i on i.id = sc.instance_id
      where sc.cas_id = ${c.id} and sc.avis_le is null and sc.retiree_le is null for update of sc`;
    if (!s) throw new ErreurMetier("Ce cas n'attend l'avis d'aucune instance : rechargez la page.");
    if (s.inscrit) throw new ErreurMetier(`Le cas est inscrit à une séance ${articles(s).de} : son secrétariat le retire d'abord de l'ordre du jour.`);
    await tx`update saisine_comite set retiree_le = now(), retiree_par = ${ctx.compte.id}, motif_retrait = ${motif} where id = ${s.id}`;
    await geste(tx, c.id, "saisine_retiree", ctx.compte.id, motif, { instance: s.sigle, nom: s.libelle });
    await journaliser(tx, trace(c.numero, ctx.compte.id, ctx.adresseIp, { operation: "saisine_retiree", instance: s.sigle }));
  });
}

// ─── Lecture, côté cas ─────────────────────────────────────────────────────

export type InvestigationLue = {
  id: string;
  ouverteLe: Date;
  ouvertePar: string | null;
  enqueteurId: string;
  enqueteur: string;
  consignes: string | null;
  rendreAvant: string;
  rapport: RapportInvestigation | null;
  rendueLe: Date | null;
  renduePar: string | null;
  annuleeLe: Date | null;
  motifAnnulation: string | null;
};

export type SaisineLue = {
  id: string;
  instance: { code: string; sigle: string; libelle: string };
  question: string;
  saisiLe: Date;
  saisiPar: string | null;
  /** La séance qui l'a inscrite et n'a pas encore statué. */
  inscription: { seanceId: string; date: string; statut: StatutSeance; rapporteur: string | null } | null;
  avis: { classification: string; libelle: string; conclusion: string; recommandation: string | null; date: string; le: Date } | null;
  retireeLe: Date | null;
  motifRetrait: string | null;
};

export type EtatComite = {
  investigations: InvestigationLue[];
  saisines: SaisineLue[];
  /** L'investigation en cours, la saisine ouverte. */
  investigation: InvestigationLue | null;
  saisine: SaisineLue | null;
};

const statutDe = (s: { ouverte_le: Date | null; close_le: Date | null; annulee_le: Date | null; convoquee_le: Date | null }): StatutSeance =>
  s.annulee_le ? "annulee" : s.close_le ? "close" : s.ouverte_le ? "ouverte" : s.convoquee_le ? "convoquee" : "preparation";

/** Investigations et saisines d'un cas, ou saisines d'un signal (0032). */
export async function etatComite(sql: Executeur, casId: string, objet: "cas" | "signal" = "cas"): Promise<EtatComite> {
  const inv = objet === "signal" ? [] : await sql<{
    id: string; ouverte_le: Date; ouverte_par: string | null; enqueteur_id: string; enqueteur: string; consignes: string | null;
    rendre_avant: string; rapport: RapportInvestigation | null; rendue_le: Date | null; rendue_par: string | null; annulee_le: Date | null; motif_annulation: string | null;
  }[]>`
    select i.id, i.ouverte_le, nullif(concat_ws(' ', o.prenom, o.nom), '') as ouverte_par, i.enqueteur_id,
           concat_ws(' ', e.prenom, e.nom) as enqueteur, i.consignes, i.rendre_avant::text as rendre_avant, i.rapport, i.rendue_le,
           nullif(concat_ws(' ', r.prenom, r.nom), '') as rendue_par, i.annulee_le, i.motif_annulation
    from investigation_mapi i join compte e on e.id = i.enqueteur_id
    left join compte o on o.id = i.ouverte_par left join compte r on r.id = i.rendue_par
    where i.cas_id = ${casId} order by i.ouverte_le desc`;
  const sai = await sql<{
    id: string; code: string; sigle: string; libelle: string; question: string; saisi_le: Date; saisi_par: string | null;
    avis_le: Date | null; retiree_le: Date | null; motif_retrait: string | null;
    p_classification: string | null; p_libelle: string | null; p_conclusion: string | null; p_recommandation: string | null; p_date: string | null;
  }[]>`
    select sc.id, i.code, i.sigle, i.libelle, sc.question, sc.saisi_le, nullif(concat_ws(' ', a.prenom, a.nom), '') as saisi_par,
           sc.avis_le, sc.retiree_le, sc.motif_retrait,
           p.classification as p_classification, p.classification_libelle as p_libelle, p.conclusion as p_conclusion,
           p.recommandation as p_recommandation, s.date::text as p_date
    from saisine_comite sc join instance i on i.id = sc.instance_id left join compte a on a.id = sc.saisi_par
    left join point_vigilance p on p.id = sc.point_id left join seance s on s.id = p.seance_id
    where ${objet === "cas" ? sql`sc.cas_id` : sql`sc.signal_id`} = ${casId} order by sc.saisi_le desc`;
  const inscriptions = sai.length
    ? await sql<{ saisine_id: string; seance_id: string; date: string; ouverte_le: Date | null; close_le: Date | null; annulee_le: Date | null; convoquee_le: Date | null; rap_prenom: string | null; rap_nom: string | null }[]>`
        select p.saisine_id, s.id as seance_id, s.date::text as date, s.ouverte_le, s.close_le, s.annulee_le, s.convoquee_le,
               r.prenom as rap_prenom, r.nom as rap_nom
        from point_vigilance p join seance s on s.id = p.seance_id left join compte r on r.id = p.rapporteur_id
        where p.saisine_id in ${sql(sai.map((x) => x.id))} and p.retire_le is null and p.traite_le is null`
    : [];
  const investigations: InvestigationLue[] = inv.map((x) => ({
    id: x.id, ouverteLe: x.ouverte_le, ouvertePar: x.ouverte_par, enqueteurId: x.enqueteur_id, enqueteur: x.enqueteur, consignes: x.consignes,
    rendreAvant: x.rendre_avant, rapport: x.rapport, rendueLe: x.rendue_le, renduePar: x.rendue_par, annuleeLe: x.annulee_le, motifAnnulation: x.motif_annulation,
  }));
  const saisines: SaisineLue[] = sai.map((x) => {
    const ins = inscriptions.find((y) => y.saisine_id === x.id);
    return {
      id: x.id,
      instance: { code: x.code, sigle: x.sigle, libelle: x.libelle },
      question: x.question,
      saisiLe: x.saisi_le,
      saisiPar: x.saisi_par,
      inscription: ins ? { seanceId: ins.seance_id, date: ins.date, statut: statutDe(ins), rapporteur: nom(ins.rap_prenom, ins.rap_nom) } : null,
      avis:
        x.avis_le && x.p_classification && x.p_libelle && x.p_conclusion && x.p_date
          ? { classification: x.p_classification, libelle: x.p_libelle, conclusion: x.p_conclusion, recommandation: x.p_recommandation, date: x.p_date, le: x.avis_le }
          : null,
      retireeLe: x.retiree_le,
      motifRetrait: x.motif_retrait,
    };
  });
  return {
    investigations,
    saisines,
    investigation: investigations.find((x) => !x.rendueLe && !x.annuleeLe) ?? null,
    saisine: saisines.find((x) => !x.avis && !x.retireeLe) ?? null,
  };
}

export type ComiteDuCas = {
  etat: EtatComite;
  droits: {
    /** Ouvrir une investigation (MAPI valide en évaluation, aucune en cours). */
    ouvrir: boolean;
    /** Réattribuer ou annuler l'investigation en cours. */
    conduire: boolean;
    /** Rédiger et rendre le rapport de l'investigation en cours. */
    rendre: boolean;
    /** Soumettre le cas à une instance. */
    saisir: boolean;
    /** Retirer la saisine ouverte (tant qu'aucune séance ne l'a inscrite). */
    retirer: boolean;
  };
  enqueteurs: { id: string; nom: string }[];
  instances: InstanceSaisissable[];
};

/** L'investigation et les saisines d'un cas, et ce que le compte peut y faire. */
export async function comiteDuCas(
  sql: Sql,
  compte: Compte,
  f: { id: string; nature: NatureCas; etat: EtatCas; evaluateurId: string | null; validele: Date | null },
  jour: string,
): Promise<ComiteDuCas> {
  const etat = await etatComite(sql, f.id);
  const enCours = Boolean(f.validele) && EN_COURS.includes(f.etat);
  const conduit = peutConduireInvestigation(compte, f.evaluateurId);
  const evalue = peutEvaluerCas(compte, f.evaluateurId);
  const droits = {
    ouvrir: conduit && enCours && f.nature === "mapi" && !etat.investigation,
    conduire: conduit && Boolean(etat.investigation),
    rendre: Boolean(etat.investigation) && peutRendreInvestigation(compte, f.evaluateurId, etat.investigation!.enqueteurId) && f.etat !== "fusionne" && f.etat !== "non_retenu",
    saisir: evalue && enCours && !etat.saisine,
    retirer: evalue && Boolean(etat.saisine) && !etat.saisine!.inscription,
  };
  const instances = droits.saisir ? await instancesSaisissables(sql) : [];
  return {
    etat,
    droits: { ...droits, saisir: droits.saisir && instances.length > 0 },
    enqueteurs: droits.ouvrir || droits.conduire ? await enqueteursAuChoix(sql, jour) : [],
    instances,
  };
}

/** Les investigations que le compte doit rendre (menu, liste des cas). */
export async function investigationsARendre(sql: Sql, compte: Compte): Promise<{ numero: string; rendreAvant: string }[]> {
  if (compte.espace !== "agents") return [];
  return sql<{ numero: string; rendreAvant: string }[]>`
    select c.numero, i.rendre_avant::text as "rendreAvant" from investigation_mapi i join cas_vigilance c on c.id = i.cas_id
    where i.enqueteur_id = ${compte.id} and i.rendue_le is null and i.annulee_le is null order by i.rendre_avant`;
}

// ─── Côté séance : gestes du secrétariat ───────────────────────────────────

/** Inscrit à l'ordre du jour un cas ou un signal soumis à l'instance ; le rapporteur proposé est l'évaluateur du cas, ou le pilote du signal. */
export async function inscrireCas(ctx: ContexteCommission, seanceId: string, saisineId: string): Promise<Resultat> {
  if (!/^[0-9a-f-]{36}$/i.test(saisineId)) throw new Introuvable();
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadreSeance(tx, ctx.compte, seanceId);
    exigerPreparation(k);
    const [sc] = await tx<{ id: string; objet: "cas" | "signal"; objet_id: string; numero: string; responsable_id: string | null }[]>`
      select sc.id, os.objet, os.objet_id, os.numero, os.responsable_id
      from saisine_comite sc join objet_saisine os on os.saisine_id = sc.id
      where sc.id = ${saisineId} for update of sc`;
    if (!sc) throw new Introuvable();
    if (!(await casPrets(tx, k.instance.id)).some((x) => x.saisineId === sc.id)) {
      throw new ErreurMetier(`Ce ${sc.objet} n'attend pas l'avis de cette instance, ou il est déjà inscrit à une séance.`);
    }
    const [rang] = await tx<{ n: number }[]>`select coalesce(max(rang), 0)::int + 1 as n from point_vigilance where seance_id = ${k.s.id} and retire_le is null`;
    const rapporteur =
      sc.responsable_id && (await rapporteursDuCas(tx, sc.objet_id, k.instance, ctx.jour)).some((x) => x.code === sc.responsable_id) ? sc.responsable_id : null;
    const [p] = await tx<{ id: string }[]>`
      insert into point_vigilance (seance_id, saisine_id, rang, rapporteur_id, inscrit_par)
      values (${k.s.id}, ${sc.id}, ${Math.min(rang!.n, 500)}, ${rapporteur}, ${ctx.compte.id}) returning id`;
    await gesteObjet(tx, { objet: sc.objet, id: sc.objet_id }, "inscription", ctx.compte.id, null, { instance: k.instance.sigle, nom: k.instance.libelle, date: k.s.date });
    const prevenus = k.statut === "convoquee" ? await prevenirConvoques(tx, k.s, `Ordre du jour complété : ${k.instance.sigle}, ${jourFr(k.s.date)}`) : 0;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", k.s.id, { operation: "cas_inscrit", instance: k.instance.sigle, date: k.s.date, numero: sc.numero, point: p!.id, ...(prevenus ? { prevenus } : {}) }),
    ]);
    return { ok: true, documents: [] };
  });
}

type CadrePointCas = CadreSeance & {
  p: {
    id: string; objet: "cas" | "signal"; cas_id: string; numero: string; nature: NaturePoint;
    classification: string | null; traite_le: Date | null; retire_le: Date | null;
  };
  /** Ce qui est soumis : le cas ou le signal. */
  o: ObjetSaisi;
};

async function cadrePointCas(tx: Tx, c: Compte, pointId: string): Promise<CadrePointCas> {
  if (!/^[0-9a-f-]{36}$/i.test(pointId)) throw new Introuvable();
  const [x] = await tx<{ seance_id: string }[]>`select seance_id from point_vigilance where id = ${pointId}`;
  if (!x) throw new Introuvable();
  const k = await cadreSeance(tx, c, x.seance_id);
  const [p] = await tx<CadrePointCas["p"][]>`
    select p.id, os.objet, os.objet_id as cas_id, os.numero, os.nature, p.classification, p.traite_le, p.retire_le
    from point_vigilance p join objet_saisine os on os.saisine_id = p.saisine_id
    where p.id = ${pointId} for update of p`;
  if (!p) throw new Introuvable();
  if (p.retire_le) throw new ErreurMetier(`Ce ${p.objet} a été retiré de l'ordre du jour.`);
  return { ...k, p, o: { objet: p.objet, id: p.cas_id } };
}

/** Rapporteur et synthèse présentée ; le rapporteur ne change plus une fois la séance ouverte. */
export async function modifierPointCas(ctx: ContexteCommission, pointId: string, brut: { rapporteur?: unknown; synthese?: unknown }): Promise<Resultat> {
  const synthese = typeof brut.synthese === "string" ? brut.synthese.trim() : null;
  if (synthese !== null && synthese.length > 8000) return { ok: false, erreurs: { synthese: "Synthèse : 8 000 caractères au plus." } };
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadrePointCas(tx, ctx.compte, pointId);
    if (k.statut === "close" || k.statut === "annulee" || k.p.traite_le) throw new ErreurMetier("Cette séance est close : ses points ne changent plus.");
    let rapporteur: string | null | undefined;
    if (brut.rapporteur !== undefined) {
      if (k.statut === "ouverte") throw new ErreurMetier("La séance est ouverte : le rapporteur ne change plus.");
      rapporteur = typeof brut.rapporteur === "string" && brut.rapporteur ? brut.rapporteur : null;
      if (rapporteur && !(await rapporteursDuCas(tx, k.p.cas_id, k.instance, ctx.jour)).some((x) => x.code === rapporteur)) {
        return {
          ok: false,
          erreurs: { rapporteur: k.p.objet === "cas" ? "Choisir un agent du secrétariat, l'évaluateur ou l'enquêteur du cas." : "Choisir un agent du secrétariat ou le pilote du signal." },
        };
      }
    }
    await tx`
      update point_vigilance set
        rapporteur_id = ${rapporteur === undefined ? tx`rapporteur_id` : rapporteur},
        synthese = ${synthese === null ? tx`synthese` : synthese || null}
      where id = ${k.p.id}`;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", k.s.id, {
        operation: "cas_modifie",
        numero: k.p.numero,
        point: k.p.id,
        ...(rapporteur !== undefined ? { rapporteur } : {}),
        ...(synthese !== null ? { synthese: synthese.length } : {}),
      }),
    ]);
    return { ok: true, documents: [] };
  });
}

/** Retire un cas de l'ordre du jour (avec un motif après la convocation) : il revient parmi les cas en attente. */
export async function retirerPointCas(ctx: ContexteCommission, pointId: string, motif: string): Promise<Resultat> {
  const m = motif.trim();
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadrePointCas(tx, ctx.compte, pointId);
    if (k.statut === "close" || k.statut === "annulee") throw new ErreurMetier("Cette séance est close ou annulée : elle ne change plus.");
    if (k.p.classification) throw new ErreurMetier(`L'avis est arrêté sur ce ${k.p.objet} : il s'applique à la clôture.`);
    const preparation = k.statut === "preparation";
    if (!preparation && (m.length < 3 || m.length > 500)) return { ok: false, erreurs: { motif: "Motiver le retrait (3 à 500 caractères) : il figure au procès-verbal." } };
    const raison = preparation ? "Retiré de l'ordre du jour avant la convocation." : m;
    await tx`update point_vigilance set retire_le = now(), retire_par = ${ctx.compte.id}, motif_retrait = ${raison} where id = ${k.p.id}`;
    await gesteObjet(tx, k.o, "report", ctx.compte.id, raison, { instance: k.instance.sigle, nom: k.instance.libelle, date: k.s.date });
    await journaliser(tx, [evenementCommission(quiDe(ctx), "seance", k.s.id, { operation: "cas_retire", numero: k.p.numero, point: k.p.id, motif: raison })]);
    return { ok: true, documents: [] };
  });
}

/**
 * Arrête en séance l'avis de l'instance sur un cas : classification (celle
 * des réglages pour sa nature), conclusion, recommandation, au quorum des
 * membres présents sans lien déclaré. Modifiable jusqu'à la clôture.
 */
export async function arreterAvisCas(ctx: ContexteCommission, pointId: string, brut: unknown): Promise<Resultat> {
  return ctx.sql.begin(async (tx): Promise<Resultat> => {
    const k = await cadrePointCas(tx, ctx.compte, pointId);
    if (k.statut !== "ouverte") throw new ErreurMetier("Un avis s'arrête en séance, une fois la séance ouverte et avant sa clôture.");
    const { parametre } = await parametreDuCas(tx, null);
    const r = controlerAvisCas(brut, classificationDuCas(k.p.nature, parametre));
    if (!r.ok) return { ok: false, erreurs: { avis: r.erreur } };
    const presents = (await tx<{ mandat_id: string }[]>`select mandat_id from convocation_seance where seance_id = ${k.s.id} and present`).map((x) => x.mandat_id);
    const votants = votantsDuPoint(presents, await conflitsDe(tx, k.s.id), k.p.cas_id).length;
    if (!quorumAtteint(votants, k.instance.quorum)) {
      return {
        ok: false,
        erreurs: { avis: `Quorum non atteint pour ce ${k.p.objet} : ${votants} membre${votants > 1 ? "s" : ""} présent${votants > 1 ? "s" : ""} sans lien d'intérêts, ${k.instance.quorum} requis. Le reporter.` },
      };
    }
    await tx`
      update point_vigilance set classification = ${r.avis.code}, classification_libelle = ${r.avis.libelle}, conclusion = ${r.avis.conclusion},
        recommandation = ${r.avis.recommandation}, avis_le = now(), avis_par = ${ctx.compte.id}
      where id = ${k.p.id}`;
    await journaliser(tx, [
      evenementCommission(quiDe(ctx), "seance", k.s.id, {
        operation: k.p.classification ? "avis_cas_modifie" : "avis_cas_arrete",
        numero: k.p.numero,
        point: k.p.id,
        classification: r.avis.code,
        votants,
        ...(k.p.classification && k.p.classification !== r.avis.code ? { avant: k.p.classification } : {}),
      }),
    ]);
    return { ok: true, documents: [] };
  });
}

// ─── Échéancier ────────────────────────────────────────────────────────────

/** Investigation en retard : l'enquêteur, l'évaluateur et les trieurs sont prévenus, une fois par échéance. */
export async function escaladerInvestigations(sql: Sql, jour: string): Promise<number> {
  return sql.begin(async (tx) => {
    const l = await tx<{ cas_id: string; numero: string; enqueteur_id: string; evaluateur_id: string | null }[]>`
      update investigation_mapi i set escalade_le = now()
      from cas_vigilance c
      where c.id = i.cas_id and i.rendue_le is null and i.annulee_le is null and i.rendre_avant < ${jour} and i.escalade_le is null
      returning i.cas_id, c.numero, i.enqueteur_id, c.evaluateur_id`;
    if (!l.length) return 0;
    const trieurs = await comptesAyantDroit(tx, ["vigilance.trier"], jour);
    for (const x of l) {
      await prevenir(tx, [x.enqueteur_id, ...(x.evaluateur_id ? [x.evaluateur_id] : []), ...trieurs], x.numero, `Cas ${x.numero} : le délai de l'investigation est dépassé`);
      await geste(tx, x.cas_id, "escalade", null, null, { delai: "investigation" });
      await journaliser(tx, trace(x.numero, null, null, { operation: "escalade", delai: "investigation" }));
    }
    return l.length;
  });
}
