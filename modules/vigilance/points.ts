import "server-only";
import type postgres from "postgres";
import type { Sql } from "@/lib/base";
import type { Evenement } from "@/lib/journal";
import { articles } from "@/modules/homologation/commission-regles";
import { ageEnClair, LIBELLES_SEXE, schemaContenu, slugCas, type NatureCas } from "@/modules/vigilance/cas-regles";
import { LIBELLES_HYPOTHESE, type Hypothese, type NaturePoint } from "@/modules/vigilance/comites-regles";
import { LIBELLES_ORIGINE_SIGNAL, lienSignal, type OrigineSignal } from "@/modules/vigilance/signaux-regles";

// Les cas et les signaux de vigilance à l'ordre du jour d'une séance
// (migrations 0031 et 0032), lus et appliqués par le moteur des séances
// (modules/homologation/commission.ts) : ce module ne dépend pas de lui. Un
// membre d'instance lit du cas ce qu'il faut pour en délibérer — produits,
// effets, âge et sexe du patient, évaluation de l'agence, investigation —,
// jamais l'identité du patient ni celle du déclarant ; d'un signal, le
// produit, l'effet, l'origine, le constat du pilote et le nombre de cas.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

const nom = (prenom: string | null, n: string | null) => (n ? [prenom, n].filter(Boolean).join(" ") : null);

export type ResumeDeliberation = {
  produits: { nom: string; lot: string | null; role: string }[];
  effets: { description: string; grave: boolean }[];
  patient: string | null;
  evaluation: { avis: string; le: string } | null;
  investigation: { hypothese: string; constats: string; le: string } | null;
  /** Un signal : son origine et le nombre de cas qui le fondent. */
  signal?: { origine: string; cas: number };
};

export type PointCasLu = {
  id: string;
  rang: number;
  saisineId: string;
  objet: "cas" | "signal";
  /** Le cas ou le signal soumis (déclarations d'intérêts, rapporteurs). */
  casId: string;
  numero: string;
  lien: string;
  nature: NaturePoint;
  grave: boolean | null;
  question: string;
  saisiLe: string;
  rapporteurId: string | null;
  rapporteur: string | null;
  synthese: string | null;
  classification: string | null;
  classificationLibelle: string | null;
  conclusion: string | null;
  recommandation: string | null;
  avisLe: string | null;
  traiteLe: string | null;
  retireLe: string | null;
  motifRetrait: string | null;
  resume: ResumeDeliberation;
};

type LignePointCommune = {
  id: string; rang: number; saisine_id: string; numero: string; question: string; saisi_le: Date; rapporteur_id: string | null;
  rap_prenom: string | null; rap_nom: string | null; synthese: string | null; classification: string | null; classification_libelle: string | null;
  conclusion: string | null; recommandation: string | null; avis_le: Date | null; traite_le: Date | null; retire_le: Date | null;
  motif_retrait: string | null; inscrit_le: Date;
};
type LignePointCas = LignePointCommune & {
  cas_id: string; nature: NatureCas; grave: boolean | null; contenu: unknown;
  eval_avis: string | null; eval_le: Date | null; inv_rapport: { hypothese?: Hypothese; constats?: string } | null; inv_le: Date | null;
};
type LignePointSignal = LignePointCommune & {
  signal_id: string; produit: string; effet: string; origine: OrigineSignal; constat: string | null; ouvert_le: Date; nb_cas: number;
};

const enDate = (d: Date | null) => (d ? d.toISOString() : null);

function resumeSignal(x: Pick<LignePointSignal, "produit" | "effet" | "origine" | "constat" | "ouvert_le" | "nb_cas">): ResumeDeliberation {
  return {
    produits: [{ nom: x.produit, lot: null, role: "suspect" }],
    effets: [{ description: x.effet, grave: false }],
    patient: null,
    evaluation: x.constat ? { avis: x.constat, le: x.ouvert_le.toISOString() } : null,
    investigation: null,
    signal: { origine: LIBELLES_ORIGINE_SIGNAL[x.origine], cas: x.nb_cas },
  };
}

function resumeDe(x: Pick<LignePointCas, "contenu" | "eval_avis" | "eval_le" | "inv_rapport" | "inv_le">): ResumeDeliberation {
  const c = schemaContenu.parse(x.contenu);
  const age = ageEnClair(c.patient);
  const sexe = c.patient.sexe ? LIBELLES_SEXE[c.patient.sexe].toLowerCase() : null;
  return {
    produits: c.produits.map((p) => ({ nom: p.nom, lot: p.lot, role: p.role })),
    effets: c.effets.map((e) => ({ description: e.description, grave: e.criteres.length > 0 })),
    patient: [sexe, age].filter(Boolean).join(", ") || null,
    evaluation: x.eval_avis && x.eval_le ? { avis: x.eval_avis, le: x.eval_le.toISOString() } : null,
    investigation:
      x.inv_rapport?.hypothese && x.inv_le
        ? { hypothese: LIBELLES_HYPOTHESE[x.inv_rapport.hypothese] ?? x.inv_rapport.hypothese, constats: x.inv_rapport.constats ?? "", le: x.inv_le.toISOString() }
        : null,
  };
}

/** Les cas et signaux inscrits à une séance (retirés compris, après les autres). */
export async function pointsCasDeSeance(sql: Executeur, seanceId: string): Promise<PointCasLu[]> {
  const [l, sig] = await Promise.all([
    sql<LignePointCas[]>`
      select p.id, p.rang, p.saisine_id, sc.cas_id, c.numero, c.nature, c.grave, v.contenu, sc.question, sc.saisi_le,
             p.rapporteur_id, r.prenom as rap_prenom, r.nom as rap_nom, p.synthese, p.classification, p.classification_libelle,
             p.conclusion, p.recommandation, p.avis_le, p.traite_le, p.retire_le, p.motif_retrait, p.inscrit_le,
             e.avis as eval_avis, e.le as eval_le, i.rapport as inv_rapport, i.rendue_le as inv_le
      from point_vigilance p
      join saisine_comite sc on sc.id = p.saisine_id
      join cas_vigilance c on c.id = sc.cas_id
      join lateral (select contenu from cas_version where cas_id = c.id order by numero desc limit 1) v on true
      left join lateral (select avis, le from evaluation_cas where cas_id = c.id order by le desc limit 1) e on true
      left join lateral (select rapport, rendue_le from investigation_mapi where cas_id = c.id and rendue_le is not null order by rendue_le desc limit 1) i on true
      left join compte r on r.id = p.rapporteur_id
      where p.seance_id = ${seanceId}`,
    sql<LignePointSignal[]>`
      select p.id, p.rang, p.saisine_id, s.id as signal_id, s.numero, pr.nom as produit, s.effet, s.origine, s.constat, s.ouvert_le,
             (select count(*)::int from signal_cas x where x.signal_id = s.id and x.detache_le is null) as nb_cas,
             sc.question, sc.saisi_le, p.rapporteur_id, r.prenom as rap_prenom, r.nom as rap_nom, p.synthese, p.classification,
             p.classification_libelle, p.conclusion, p.recommandation, p.avis_le, p.traite_le, p.retire_le, p.motif_retrait, p.inscrit_le
      from point_vigilance p
      join saisine_comite sc on sc.id = p.saisine_id
      join signal_vigilance s on s.id = sc.signal_id
      join produit pr on pr.id = s.produit_id
      left join compte r on r.id = p.rapporteur_id
      where p.seance_id = ${seanceId}`,
  ]);
  const commun = (x: LignePointCommune) => ({
    id: x.id,
    rang: x.rang,
    saisineId: x.saisine_id,
    question: x.question,
    saisiLe: x.saisi_le.toISOString(),
    rapporteurId: x.rapporteur_id,
    rapporteur: nom(x.rap_prenom, x.rap_nom),
    synthese: x.synthese,
    classification: x.classification,
    classificationLibelle: x.classification_libelle,
    conclusion: x.conclusion,
    recommandation: x.recommandation,
    avisLe: enDate(x.avis_le),
    traiteLe: enDate(x.traite_le),
    retireLe: enDate(x.retire_le),
    motifRetrait: x.motif_retrait,
  });
  const points: (PointCasLu & { inscrit: number })[] = [
    ...l.map((x) => ({
      ...commun(x),
      objet: "cas" as const,
      casId: x.cas_id,
      numero: x.numero,
      lien: `/vigilance/cas/${slugCas(x.numero)}`,
      nature: x.nature,
      grave: x.grave,
      resume: resumeDe(x),
      inscrit: x.inscrit_le.getTime(),
    })),
    ...sig.map((x) => ({
      ...commun(x),
      objet: "signal" as const,
      casId: x.signal_id,
      numero: x.numero,
      lien: lienSignal(x.numero),
      nature: "signal" as const,
      grave: null,
      resume: resumeSignal(x),
      inscrit: x.inscrit_le.getTime(),
    })),
  ];
  return points
    .sort((a, b) => Number(!!a.retireLe) - Number(!!b.retireLe) || a.rang - b.rang || a.inscrit - b.inscrit)
    .map(({ inscrit: _i, ...p }) => p);
}

/** Identifiants des cas et signaux à l'ordre du jour (déclarations d'intérêts, votants). */
export async function casInscrits(sql: Executeur, seanceId: string): Promise<string[]> {
  return (
    await sql<{ id: string }[]>`
      select coalesce(sc.cas_id, sc.signal_id) as id from point_vigilance p join saisine_comite sc on sc.id = p.saisine_id
      where p.seance_id = ${seanceId} and p.retire_le is null`
  ).map((x) => x.id);
}

export type CasPret = {
  saisineId: string; objet: "cas" | "signal"; numero: string; lien: string; nature: NaturePoint; grave: boolean | null;
  question: string; saisiLe: string; produit: string; effet: string;
};

const SANS_SEANCE = (sql: Executeur) =>
  sql`not exists (select 1 from point_vigilance p where p.saisine_id = sc.id and p.traite_le is null and p.retire_le is null)`;

/** Les cas et signaux soumis à l'instance qui n'attendent aucune séance (nouveaux ou reportés). */
export async function casPrets(sql: Executeur, instanceId: string): Promise<CasPret[]> {
  const [l, sig] = await Promise.all([
    sql<{ id: string; numero: string; nature: NatureCas; grave: boolean | null; question: string; saisi_le: Date; contenu: unknown }[]>`
      select sc.id, c.numero, c.nature, c.grave, sc.question, sc.saisi_le, v.contenu
      from saisine_comite sc
      join cas_vigilance c on c.id = sc.cas_id
      join lateral (select contenu from cas_version where cas_id = c.id order by numero desc limit 1) v on true
      where sc.instance_id = ${instanceId} and sc.avis_le is null and sc.retiree_le is null and ${SANS_SEANCE(sql)}`,
    sql<{ id: string; numero: string; produit: string; effet: string; question: string; saisi_le: Date }[]>`
      select sc.id, s.numero, p.nom as produit, s.effet, sc.question, sc.saisi_le
      from saisine_comite sc
      join signal_vigilance s on s.id = sc.signal_id
      join produit p on p.id = s.produit_id
      where sc.instance_id = ${instanceId} and sc.avis_le is null and sc.retiree_le is null and ${SANS_SEANCE(sql)}`,
  ]);
  return [
    ...l.map((x) => {
      const c = schemaContenu.parse(x.contenu);
      const suspect = c.produits.find((p) => p.role !== "concomitant") ?? c.produits[0]!;
      return {
        saisineId: x.id,
        objet: "cas" as const,
        numero: x.numero,
        lien: `/vigilance/cas/${slugCas(x.numero)}`,
        nature: x.nature,
        grave: x.grave,
        question: x.question,
        saisiLe: x.saisi_le.toISOString(),
        produit: suspect.nom,
        effet: c.effets[0]!.description,
      };
    }),
    ...sig.map((x) => ({
      saisineId: x.id,
      objet: "signal" as const,
      numero: x.numero,
      lien: lienSignal(x.numero),
      nature: "signal" as const,
      grave: null,
      question: x.question,
      saisiLe: x.saisi_le.toISOString(),
      produit: x.produit,
      effet: x.effet,
    })),
  ].sort((a, b) => a.saisiLe.localeCompare(b.saisiLe));
}

/** Nombre de cas à l'ordre du jour d'une séance (non retirés). */
export async function nombreCasInscrits(sql: Executeur, seanceId: string): Promise<number> {
  const [n] = await sql<{ n: number }[]>`select count(*)::int as n from point_vigilance where seance_id = ${seanceId} and retire_le is null`;
  return n!.n;
}

export type ObjetSaisi = { objet: "cas" | "signal"; id: string };

/** Un geste s'inscrit dans l'histoire de ce qui est soumis : le cas ou le signal. */
export const gesteObjet = (tx: Tx, o: ObjetSaisi, nature: string, par: string | null, motif: string | null, details: Record<string, unknown>) =>
  o.objet === "cas"
    ? tx`insert into geste_cas (cas_id, nature, par, motif, details) values (${o.id}, ${nature}, ${par}, ${motif}, ${tx.json(details as postgres.JSONValue)})`
    : tx`insert into geste_signal (signal_id, nature, par, motif, details) values (${o.id}, ${nature}, ${par}, ${motif}, ${tx.json(details as postgres.JSONValue)})`;

const trace = (o: { objet: "cas" | "signal"; numero: string }, compteId: string, adresseIp: string | null | undefined, details: Record<string, unknown>): Evenement => ({
  action: "vigilance",
  compteId,
  adresseIp: adresseIp ?? null,
  entite: o.objet === "cas" ? "cas_vigilance" : "signal_vigilance",
  entiteId: o.numero,
  details,
});

/** Le lien de ce qui est soumis à l'instance. */
export const lienObjet = (o: { objet: "cas" | "signal"; numero: string }) => (o.objet === "cas" ? `/vigilance/cas/${slugCas(o.numero)}` : lienSignal(o.numero));

/** Retire de l'ordre du jour les cas d'une séance annulée : ils reviennent parmi les cas en attente. */
export async function retirerCasDeSeance(tx: Tx, seanceId: string, compteId: string, motif: string): Promise<number> {
  const l = await tx<{ id: string; cas_id: string | null; signal_id: string | null }[]>`
    update point_vigilance p set retire_le = now(), retire_par = ${compteId}, motif_retrait = ${motif}
    from saisine_comite sc
    where p.seance_id = ${seanceId} and p.retire_le is null and p.traite_le is null and sc.id = p.saisine_id
    returning p.id, sc.cas_id, sc.signal_id`;
  for (const x of l) {
    await gesteObjet(tx, x.cas_id ? { objet: "cas", id: x.cas_id } : { objet: "signal", id: x.signal_id! }, "report", compteId, motif, { seance: seanceId });
  }
  return l.length;
}

/**
 * À la clôture de la séance : chaque avis arrêté s'applique à ce qui était
 * soumis — le cas, ou le signal (0032) — : la saisine se ferme, l'évaluateur
 * du cas ou le pilote du signal est prévenu ; sans avis, le point est
 * reporté et revient parmi ceux qui attendent l'instance.
 */
export async function appliquerAvisCas(
  tx: Tx,
  o: { seanceId: string; compteId: string; adresseIp?: string | null; sigle: string; libelle: string; date: string; reporte: string },
): Promise<{ appliques: number; reportes: number; evenements: Evenement[] }> {
  const points = await tx<{
    id: string; saisine_id: string; objet: "cas" | "signal"; objet_id: string; numero: string; responsable_id: string | null;
    classification: string | null; classification_libelle: string | null; conclusion: string | null;
  }[]>`
    select p.id, p.saisine_id, os.objet, os.objet_id, os.numero, os.responsable_id, p.classification, p.classification_libelle, p.conclusion
    from point_vigilance p join objet_saisine os on os.saisine_id = p.saisine_id
    where p.seance_id = ${o.seanceId} and p.retire_le is null and p.traite_le is null
    order by p.rang for update of p`;
  const evenements: Evenement[] = [];
  let appliques = 0;
  let reportes = 0;
  for (const p of points) {
    const objet = { objet: p.objet, id: p.objet_id };
    if (!p.classification) {
      await tx`update point_vigilance set retire_le = now(), retire_par = ${o.compteId}, motif_retrait = ${o.reporte} where id = ${p.id}`;
      await gesteObjet(tx, objet, "report", o.compteId, o.reporte, { instance: o.sigle, nom: o.libelle, date: o.date });
      evenements.push(trace(p, o.compteId, o.adresseIp, { operation: "report", instance: o.sigle, seance: o.seanceId }));
      reportes++;
      continue;
    }
    await tx`update point_vigilance set traite_le = now() where id = ${p.id}`;
    await tx`update saisine_comite set avis_le = now(), point_id = ${p.id} where id = ${p.saisine_id}`;
    await gesteObjet(tx, objet, "avis_comite", o.compteId, p.conclusion, {
      instance: o.sigle,
      nom: o.libelle,
      date: o.date,
      classification: p.classification,
      libelle: p.classification_libelle,
    });
    if (p.responsable_id) {
      const quoi = p.objet === "cas" ? "Cas" : "Signal";
      await tx`
        insert into notification (compte_id, type, titre, lien)
        values (${p.responsable_id}, 'vigilance', ${`${quoi} ${p.numero} : avis ${articles(o).de} (${p.classification_libelle})`.slice(0, 300)}, ${lienObjet(p)})`;
    }
    evenements.push(trace(p, o.compteId, o.adresseIp, { operation: "avis_comite", instance: o.sigle, seance: o.seanceId, classification: p.classification }));
    appliques++;
  }
  return { appliques, reportes, evenements };
}
