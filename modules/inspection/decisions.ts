import "server-only";
import type postgres from "postgres";
import { z } from "zod";
import { peutDeciderSuites, peutSignerDecisionInspection, peutVoirInspection, peutVoirSuitesPenales, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import { demanderDocument } from "@/modules/documents/documents";
import type { Champ } from "@/modules/documents/gabarit";
import {
  controlerSuites,
  echeanceControle,
  LIBELLES_NATURE_DECISION,
  MODELES_DECISIONS,
  natureAttendue,
  suiteEnClair,
  suiviProposeLe,
  validiteCertificat,
  type NatureDecision,
  type ResultatControle,
  type StatutDecision,
  type SuiteChoisie,
} from "@/modules/inspection/decisions-regles";
import { ficheMission, type EtablissementMission, type FicheMission } from "@/modules/inspection/missions";
import { slugMission } from "@/modules/inspection/programmation";
import { schemaParametre, type FamilleSuite, type Parametre, type TypeSuite } from "@/modules/inspection/regles";
import { CANAUX, type Canal } from "@/modules/inspection/suites-regles";
import { dossierDeMission, exigerModeles, valeursSuites, type ContexteSuites, type Produits } from "@/modules/inspection/suites";

// Décisions et suites d'une inspection close (migration 0017, IP-POS-0010) :
// certificat de conformité, inspection de suivi, décision du directeur
// général et ses suites (administratives, pénales, disciplinaires), ou
// classement. Le directeur de l'inspection prépare ; le directeur général
// signe ; la notification fixe les échéances de contrôle ; les suites qui
// vont à un acteur extérieur se transmettent avec leurs pièces.
//
// Les droits sont relus ici, à chaque geste (lib/autorisation.ts) : hors de
// ses droits, l'objet n'existe pas (Introuvable → 404). Une suite pénale ne
// se voit en détail, ne se propose et ne se transmet qu'avec l'habilitation
// « inspection.penal ».

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type ContexteDecisions = ContexteSuites;

// ─── Lecture ───────────────────────────────────────────────────────────────

export type DocumentLu = { id: string; numero: string; etat: string; annule: boolean };

export type SuiteLue = {
  id: string;
  code: string;
  famille: FamilleSuite;
  /** Suite pénale lue sans l'habilitation : ni libellé détaillé, ni pièces. */
  restreinte: boolean;
  libelle: string;
  destinataire: string;
  dureeJours: number | null;
  montant: number | null;
  verification: boolean;
  controleJours: number;
  echeanceControle: string | null;
  transmission: { le: string; par: string; document: DocumentLu | null; pieces: { id: string; numero: string; titre: string }[] } | null;
  controle: { le: string; par: string; resultat: ResultatControle; observation: string | null } | null;
};

export type DecisionLue = {
  id: string;
  nature: NatureDecision;
  statut: StatutDecision;
  motivation: string;
  perimetre: string;
  document: DocumentLu | null;
  signee: { le: string; par: string } | null;
  notifiee: { le: string; canal: Canal; par: string } | null;
  validite: { du: string; au: string } | null;
  suiviLe: string | null;
  creeLe: Date;
  creePar: string;
  retrait: { le: Date; par: string; motif: string } | null;
  suites: SuiteLue[];
};

export type InspectionClose = {
  rapportId: string;
  mission: { id: string; reference: string; slug: string; type: string; debut: string; fin: string };
  etablissement: { id: string; nom: string; categorie: string; commune: string | null };
  conclusion: { code: string; libelle: string; niveau: "fait" | "warn" | "crit" };
  closeLe: Date;
  issue: "plan_accepte" | "sans_plan_accepte";
  planSuivi: boolean;
  /** Ce qu'appelle la conclusion (nul : aucune suite, classement). */
  attendue: Exclude<NatureDecision, "classement"> | null;
  suiviPropose: string;
  decision: DecisionLue | null;
  retirees: DecisionLue[];
  /** Mission de suivi programmée depuis la décision de suivi. */
  suiviProgramme: { reference: string; debut: string } | null;
  catalogue: TypeSuite[];
  incompatibles: [string, string][];
  certificatMois: number;
};

type LigneClose = {
  rapport_id: string; mission_id: string; reference: string; type: string; debut: string; fin: string; parametre_inspection_id: string;
  etablissement_id: string; etablissement: string; categorie: string; categorie_libelle: string | null; commune: string | null;
  conclusion: string; cloture_le: Date; issue: "plan_accepte" | "sans_plan_accepte"; suivi: boolean; suivi_le: string | null;
};

type LigneDecision = {
  id: string; rapport_id: string; nature: NatureDecision; statut: StatutDecision; motivation: string; perimetre: string;
  document_id: string | null; document_numero: string | null; document_etat: string | null; document_annule: boolean | null;
  signee_le: string | null; signee_nom: string | null; notifiee_le: string | null; canal: Canal | null; notifiee_nom: string | null;
  valide_du: string | null; valide_au: string | null; suivi_le: string | null; cree_le: Date; cree_nom: string;
  retiree_le: Date | null; retiree_nom: string | null; motif_retrait: string | null;
};

type LigneSuite = {
  id: string; decision_id: string; code: string; famille: FamilleSuite; libelle: string; destinataire: string; duree_jours: number | null;
  montant: string | null; verification: boolean; controle_jours: number; echeance_controle: string | null;
  transmise_le: string | null; transmise_nom: string | null; document_id: string | null; document_numero: string | null; document_etat: string | null;
  document_annule: boolean | null; pieces: string[]; controle_le: string | null; controle_nom: string | null; resultat: ResultatControle | null; observation: string | null;
};

async function parametresDe(sql: Executeur, ids: string[]): Promise<Map<string, Parametre>> {
  if (!ids.length) return new Map();
  const l = await sql<{ id: string; contenu: unknown }[]>`select id, contenu from parametre_inspection where id = any(${[...new Set(ids)]}::uuid[])`;
  return new Map(l.map((x) => [x.id, schemaParametre.parse(x.contenu)]));
}

const lireSuite = (x: LigneSuite, penal: boolean, pieces: Map<string, { id: string; numero: string; titre: string }>): SuiteLue => {
  const restreinte = x.famille === "penale" && !penal;
  return {
    id: x.id,
    code: x.code,
    famille: x.famille,
    restreinte,
    libelle: restreinte ? "Suite pénale (accès restreint)" : x.libelle,
    destinataire: restreinte ? "" : x.destinataire,
    dureeJours: x.duree_jours,
    montant: x.montant === null ? null : Number(x.montant),
    verification: x.verification,
    controleJours: x.controle_jours,
    echeanceControle: x.echeance_controle,
    transmission:
      x.transmise_le && !restreinte
        ? {
            le: x.transmise_le,
            par: x.transmise_nom ?? "—",
            document: x.document_id ? { id: x.document_id, numero: x.document_numero!, etat: x.document_etat!, annule: Boolean(x.document_annule) } : null,
            pieces: x.pieces.map((p) => pieces.get(p)).filter((p): p is { id: string; numero: string; titre: string } => Boolean(p)),
          }
        : x.transmise_le
          ? { le: x.transmise_le, par: "—", document: null, pieces: [] }
          : null,
    controle: x.controle_le ? { le: x.controle_le, par: x.controle_nom ?? "—", resultat: x.resultat!, observation: restreinte ? null : x.observation } : null,
  };
};

async function decisionsDe(sql: Executeur, rapports: string[], penal: boolean): Promise<Map<string, DecisionLue[]>> {
  const m = new Map<string, DecisionLue[]>();
  if (!rapports.length) return m;
  const ds = await sql<LigneDecision[]>`
    select d.id, d.rapport_id, d.nature, d.statut, d.motivation, d.perimetre,
           d.document_id, doc.numero as document_numero, doc.etat as document_etat, doc.annule_le is not null as document_annule,
           d.signee_le, nullif(concat_ws(' ', s.prenom, s.nom), '') as signee_nom,
           d.notifiee_le, d.canal, nullif(concat_ws(' ', n.prenom, n.nom), '') as notifiee_nom,
           d.valide_du, d.valide_au, d.suivi_le, d.cree_le, concat_ws(' ', c.prenom, c.nom) as cree_nom,
           d.retiree_le, nullif(concat_ws(' ', r.prenom, r.nom), '') as retiree_nom, d.motif_retrait
    from decision_inspection d
    join compte c on c.id = d.cree_par
    left join document doc on doc.id = d.document_id
    left join compte s on s.id = d.signee_par left join compte n on n.id = d.notifiee_par left join compte r on r.id = d.retiree_par
    where d.rapport_id = any(${rapports}::uuid[])
    order by d.cree_le`;
  const ss = ds.length
    ? await sql<LigneSuite[]>`
        select x.id, x.decision_id, x.code, x.famille, x.libelle, x.destinataire, x.duree_jours, x.montant::text as montant, x.verification,
               x.controle_jours, x.echeance_controle, x.transmise_le, nullif(concat_ws(' ', t.prenom, t.nom), '') as transmise_nom,
               x.document_id, doc.numero as document_numero, doc.etat as document_etat, doc.annule_le is not null as document_annule,
               x.pieces::text[] as pieces, x.controle_le, nullif(concat_ws(' ', k.prenom, k.nom), '') as controle_nom, x.resultat, x.observation
        from suite_decision x
        left join document doc on doc.id = x.document_id
        left join compte t on t.id = x.transmise_par left join compte k on k.id = x.controle_par
        where x.decision_id = any(${ds.map((d) => d.id)}::uuid[])
        order by array_position(array['administrative', 'penale', 'disciplinaire'], x.famille), x.libelle`
    : [];
  const idsPieces = [...new Set(ss.flatMap((x) => x.pieces))];
  const pieces = new Map(
    idsPieces.length
      ? (await sql<{ id: string; numero: string; titre: string }[]>`select id, numero, titre from document where id = any(${idsPieces}::uuid[])`).map((p) => [p.id, p])
      : [],
  );
  for (const d of ds) {
    const l = m.get(d.rapport_id) ?? [];
    l.push({
      id: d.id,
      nature: d.nature,
      statut: d.statut,
      motivation: d.motivation,
      perimetre: d.perimetre,
      document: d.document_id ? { id: d.document_id, numero: d.document_numero!, etat: d.document_etat!, annule: Boolean(d.document_annule) } : null,
      signee: d.signee_le ? { le: d.signee_le, par: d.signee_nom ?? "—" } : null,
      notifiee: d.notifiee_le ? { le: d.notifiee_le, canal: d.canal!, par: d.notifiee_nom ?? "—" } : null,
      validite: d.valide_du ? { du: d.valide_du, au: d.valide_au! } : null,
      suiviLe: d.suivi_le,
      creeLe: d.cree_le,
      creePar: d.cree_nom,
      retrait: d.retiree_le ? { le: d.retiree_le, par: d.retiree_nom ?? "—", motif: d.motif_retrait! } : null,
      suites: ss.filter((x) => x.decision_id === d.id).map((x) => lireSuite(x, penal, pieces)),
    });
    m.set(d.rapport_id, l);
  }
  return m;
}

/**
 * Les inspections closes (plan d'actions clos), avec ce qu'appelle leur
 * conclusion et la décision prise. Droits vérifiés par l'appelant
 * (peutVoirInspection) ; le détail des suites pénales suit l'habilitation.
 */
export async function inspectionsCloses(
  sql: Executeur,
  compte: Compte,
  jour: string,
  filtre: { rapportId?: string; etablissementId?: string } = {},
): Promise<InspectionClose[]> {
  const l = await sql<LigneClose[]>`
    select r.id as rapport_id, m.id as mission_id, m.reference, coalesce(t.libelle, m.type) as type, m.debut, m.fin, m.parametre_inspection_id,
           e.id as etablissement_id, e.nom as etablissement, e.categorie, cat.libelle as categorie_libelle, e.commune,
           r.conclusion, p.cloture_le, p.issue, p.suivi, p.suivi_le
    from rapport_inspection r
    join plan_actions p on p.rapport_id = r.id and p.statut = 'cloture'
    join mission m on m.id = r.mission_id
    join etablissement e on e.id = r.etablissement_id
    left join nomenclature t on t.liste = 'type_inspection' and t.code = m.type
    left join nomenclature cat on cat.liste = 'categorie_etablissement' and cat.code = e.categorie
    where (${filtre.rapportId ?? null}::uuid is null or r.id = ${filtre.rapportId ?? null}::uuid)
      and (${filtre.etablissementId ?? null}::uuid is null or e.id = ${filtre.etablissementId ?? null}::uuid)
    order by p.cloture_le desc`;
  const parametres = await parametresDe(sql, l.map((x) => x.parametre_inspection_id));
  const decisions = await decisionsDe(sql, l.map((x) => x.rapport_id), peutVoirSuitesPenales(compte));
  const suivis = l.length
    ? await sql<{ rapport_id: string; reference: string; debut: string }[]>`
        select distinct on (d.rapport_id) d.rapport_id, m.reference, m.debut
        from decision_inspection d
        join rapport_inspection r on r.id = d.rapport_id
        join mission_etablissement me on me.etablissement_id = r.etablissement_id
        join mission m on m.id = me.mission_id
        where d.rapport_id = any(${l.map((x) => x.rapport_id)}::uuid[]) and d.nature = 'suivi'
          and m.type = 'SUIVI' and m.statut <> 'annulee' and m.cree_le >= d.cree_le
        order by d.rapport_id, m.debut`
    : [];
  return l.map((x) => {
    const p = parametres.get(x.parametre_inspection_id)!;
    const c = p.conclusions.find((y) => y.code === x.conclusion);
    const ds = decisions.get(x.rapport_id) ?? [];
    const s = suivis.find((y) => y.rapport_id === x.rapport_id);
    return {
      rapportId: x.rapport_id,
      mission: { id: x.mission_id, reference: x.reference, slug: slugMission(x.reference), type: x.type, debut: x.debut, fin: x.fin },
      etablissement: { id: x.etablissement_id, nom: x.etablissement, categorie: x.categorie_libelle ?? x.categorie, commune: x.commune },
      conclusion: { code: x.conclusion, libelle: c?.libelle ?? x.conclusion, niveau: c?.niveau ?? "warn" },
      closeLe: x.cloture_le,
      issue: x.issue,
      planSuivi: x.suivi,
      attendue: natureAttendue(p, x.conclusion, x.suivi),
      suiviPropose: suiviProposeLe(p, x.fin, x.suivi_le, jour),
      decision: ds.find((d) => d.statut !== "retiree") ?? null,
      retirees: ds.filter((d) => d.statut === "retiree"),
      suiviProgramme: s ? { reference: s.reference, debut: s.debut } : null,
      catalogue: p.suites.catalogue,
      incompatibles: p.suites.incompatibles,
      certificatMois: p.certificat_validite_mois,
    };
  });
}

export type ADecider = { rapports: number; aSigner: number; aNotifier: number; controles: number };

/** Ce qui attend : décisions à prendre, à signer, à notifier ; contrôles échus. */
export async function resumeDecisions(sql: Executeur, jour: string): Promise<ADecider> {
  const [r] = await sql<{ rapports: number; a_signer: number; a_notifier: number; controles: number }[]>`
    select (select count(*)::int from plan_actions p
            where p.statut = 'cloture' and not exists (select 1 from decision_inspection d where d.rapport_id = p.rapport_id and d.statut <> 'retiree')) as rapports,
           (select count(*)::int from decision_inspection where statut = 'preparee') as a_signer,
           (select count(*)::int from decision_inspection where statut = 'signee') as a_notifier,
           (select count(*)::int from suite_decision where controle_le is null and echeance_controle <= ${jour}) as controles`;
  return { rapports: r!.rapports, aSigner: r!.a_signer, aNotifier: r!.a_notifier, controles: r!.controles };
}

// ─── Gestes ────────────────────────────────────────────────────────────────

type Charge = { f: FicheMission; e: EtablissementMission; rapportId: string; conclusion: string; planSuivi: boolean; planSuiviLe: string | null; p: Parametre };

async function charger(ctx: ContexteDecisions, rapportId: string): Promise<Charge> {
  if (!peutVoirInspection(ctx.compte) || !z.uuid().safeParse(rapportId).success) throw new Introuvable();
  const [r] = await ctx.sql<{ reference: string; etablissement_id: string; conclusion: string; statut: string | null; suivi: boolean | null; suivi_le: string | null }[]>`
    select m.reference, r.etablissement_id, r.conclusion, p.statut, p.suivi, p.suivi_le
    from rapport_inspection r join mission m on m.id = r.mission_id left join plan_actions p on p.rapport_id = r.id
    where r.id = ${rapportId}`;
  if (!r) throw new Introuvable();
  if (r.statut !== "cloture") throw new ErreurMetier("L'inspection n'est pas encore close : la décision suit la clôture.");
  const f = await ficheMission(ctx.sql, r.reference);
  const e = f?.etablissements.find((x) => x.id === r.etablissement_id);
  if (!f || !e) throw new Introuvable();
  return { f, e, rapportId, conclusion: r.conclusion, planSuivi: Boolean(r.suivi), planSuiviLe: r.suivi_le, p: f.parametre.parametre };
}

const trace = (ctx: ContexteDecisions, rapportId: string, f: FicheMission, e: EtablissementMission, details: Record<string, unknown>): Evenement => ({
  action: "inspection",
  compteId: ctx.compte.id,
  adresseIp: ctx.adresseIp ?? null,
  entite: "rapport_inspection",
  entiteId: rapportId,
  details: { reference: f.reference, etablissement: e.nom, ...details },
});

const demande = (ctx: ContexteDecisions, dossierId: string, modeleCode: string, complements: Partial<Record<Champ, string>>) => ({
  pays: ctx.pays,
  dossierId,
  modeleCode,
  compteId: ctx.compte.id,
  jour: ctx.jour,
  origine: ctx.origine,
  complements,
});

async function sansDecision(tx: Tx, rapportId: string) {
  await tx`select pg_advisory_xact_lock(hashtext(${`decision:${rapportId}`}))`;
  const [d] = await tx`select 1 from decision_inspection where rapport_id = ${rapportId} and statut <> 'retiree'`;
  if (d) throw new ErreurMetier("Une décision est déjà prise pour cette inspection : rechargez la page.");
}

function exigerNature(c: Charge, voulue: NatureDecision) {
  const attendue = natureAttendue(c.p, c.conclusion, c.planSuivi);
  if (voulue === "classement" ? attendue !== null : attendue !== voulue) {
    const quoi = attendue ? LIBELLES_NATURE_DECISION[attendue].toLowerCase() : "aucune suite";
    throw new ErreurMetier(`La conclusion de cette inspection appelle : ${quoi}. La conclusion n'est pas reprise ici, elle est propagée.`);
  }
}

const schemaCertificat = z.object({ perimetre: z.string().trim().max(1000, "Activités couvertes : 1 000 caractères au plus.").default("") });

/** Prépare le certificat de conformité (conclusion favorable) : il part au parapheur du directeur général. */
export async function preparerCertificat(ctx: ContexteDecisions, rapportId: string, brut: unknown): Promise<Produits> {
  const c = await charger(ctx, rapportId);
  if (!peutDeciderSuites(ctx.compte)) throw new Introuvable();
  exigerNature(c, "certificat");
  const s = schemaCertificat.safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  const perimetre = s.data.perimetre || c.e.categorie;
  await exigerModeles(ctx.sql, [MODELES_DECISIONS.certificat]);
  return ctx.sql.begin(async (tx) => {
    await sansDecision(tx, rapportId);
    const dossierId = await dossierDeMission(tx, c.f.id);
    const v = await valeursSuites(tx, ctx, c.f, c.e, rapportId, {
      "certificat.perimetre": perimetre,
      "certificat.validite_mois": String(c.p.certificat_validite_mois),
    });
    const doc = await demanderDocument(tx, demande(ctx, dossierId, MODELES_DECISIONS.certificat, v));
    await tx`
      insert into decision_inspection (rapport_id, nature, conclusion, statut, perimetre, document_id, cree_par, prepare_le)
      values (${rapportId}, 'certificat', ${c.conclusion}, 'preparee', ${perimetre}, ${doc.id}, ${ctx.compte.id}, ${ctx.jour})`;
    await journaliser(tx, [doc.evenement, trace(ctx, rapportId, c.f, c.e, { operation: "certificat_prepare", document: doc.numero })]);
    return { documents: [doc.id] };
  });
}

/** La ligne d'une suite dans la décision : « Fermeture temporaire (30 jours) — contrôle sous 15 jours après notification ». */
function ligneDecision(s: SuiteChoisie): string {
  const suite = s.destinataire ? `transmise à : ${s.destinataire}` : `contrôle sous ${s.controle_jours} jour${s.controle_jours > 1 ? "s" : ""} après notification`;
  return `${suiteEnClair(s)} — ${suite}`;
}

/** Prépare la décision du directeur général (conclusion défavorable) : fondement, motivation et suites. */
export async function preparerDecision(ctx: ContexteDecisions, rapportId: string, brut: unknown): Promise<Produits> {
  const c = await charger(ctx, rapportId);
  if (!peutDeciderSuites(ctx.compte)) throw new Introuvable();
  exigerNature(c, "decision");
  const r = controlerSuites(c.p, brut, peutVoirSuitesPenales(ctx.compte));
  if (!r.ok) throw new ErreurMetier(r.erreur);
  await exigerModeles(ctx.sql, [MODELES_DECISIONS.decision]);
  return ctx.sql.begin(async (tx) => {
    await sansDecision(tx, rapportId);
    const dossierId = await dossierDeMission(tx, c.f.id);
    const v = await valeursSuites(tx, ctx, c.f, c.e, rapportId, {
      "decision.motivation": r.motivation,
      "decision.suites": r.suites.map(ligneDecision).join("\n"),
    });
    const doc = await demanderDocument(tx, demande(ctx, dossierId, MODELES_DECISIONS.decision, v));
    const [d] = await tx<{ id: string }[]>`
      insert into decision_inspection (rapport_id, nature, conclusion, statut, motivation, document_id, cree_par, prepare_le)
      values (${rapportId}, 'decision', ${c.conclusion}, 'preparee', ${r.motivation}, ${doc.id}, ${ctx.compte.id}, ${ctx.jour})
      returning id`;
    for (const s of r.suites) {
      await tx`
        insert into suite_decision (decision_id, code, famille, libelle, destinataire, duree_jours, montant, verification, controle_jours)
        values (${d!.id}, ${s.code}, ${s.famille}, ${s.libelle}, ${s.destinataire}, ${s.duree_jours}, ${s.montant}, ${s.verification}, ${s.controle_jours})`;
    }
    await journaliser(tx, [
      doc.evenement,
      trace(ctx, rapportId, c.f, c.e, { operation: "decision_preparee", document: doc.numero, suites: r.suites.map((s) => s.code) }),
    ]);
    return { documents: [doc.id] };
  });
}

const schemaJour = (quoi: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `Indiquez ${quoi}.`);

/** Décide l'inspection de suivi : l'établissement rejoint la liste « À programmer » à partir de cette date. */
export async function deciderSuivi(ctx: ContexteDecisions, rapportId: string, brut: unknown): Promise<void> {
  const c = await charger(ctx, rapportId);
  if (!peutDeciderSuites(ctx.compte)) throw new Introuvable();
  exigerNature(c, "suivi");
  const s = z.object({ suivi_le: schemaJour("à partir de quand programmer l'inspection de suivi") }).safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  if (s.data.suivi_le < ctx.jour) throw new ErreurMetier("L'inspection de suivi ne peut pas être prévue dans le passé.");
  await ctx.sql.begin(async (tx) => {
    await sansDecision(tx, rapportId);
    await tx`
      insert into decision_inspection (rapport_id, nature, conclusion, statut, suivi_le, cree_par, prepare_le)
      values (${rapportId}, 'suivi', ${c.conclusion}, 'decidee', ${s.data.suivi_le}, ${ctx.compte.id}, ${ctx.jour})`;
    await journaliser(tx, trace(ctx, rapportId, c.f, c.e, { operation: "suivi_decide", suivi_le: s.data.suivi_le }));
  });
}

/** Classe l'inspection sans suite, quand la conclusion n'en appelle aucune : motif exigé. */
export async function classer(ctx: ContexteDecisions, rapportId: string, brut: unknown): Promise<void> {
  const c = await charger(ctx, rapportId);
  if (!peutDeciderSuites(ctx.compte)) throw new Introuvable();
  exigerNature(c, "classement");
  const s = z.object({ motif: z.string().trim().min(3, "Indiquez le motif du classement.").max(4000) }).safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  await ctx.sql.begin(async (tx) => {
    await sansDecision(tx, rapportId);
    await tx`
      insert into decision_inspection (rapport_id, nature, conclusion, statut, motivation, cree_par, prepare_le)
      values (${rapportId}, 'classement', ${c.conclusion}, 'decidee', ${s.data.motif}, ${ctx.compte.id}, ${ctx.jour})`;
    await journaliser(tx, trace(ctx, rapportId, c.f, c.e, { operation: "classement" }));
  });
}

type DecisionVerrouillee = { id: string; rapport_id: string; nature: NatureDecision; statut: StatutDecision; prepare_le: string; signee_le: string | null; document_id: string | null };

async function chargerDecision(ctx: ContexteDecisions, decisionId: string): Promise<Charge & { decisionId: string }> {
  if (!peutVoirInspection(ctx.compte) || !z.uuid().safeParse(decisionId).success) throw new Introuvable();
  const [d] = await ctx.sql<{ rapport_id: string }[]>`select rapport_id from decision_inspection where id = ${decisionId}`;
  if (!d) throw new Introuvable();
  return { ...(await charger(ctx, d.rapport_id)), decisionId };
}

async function verrouillerDecision(tx: Tx, decisionId: string, attendus: readonly StatutDecision[]): Promise<DecisionVerrouillee> {
  const [d] = await tx<DecisionVerrouillee[]>`
    select id, rapport_id, nature, statut, prepare_le, signee_le, document_id from decision_inspection where id = ${decisionId} for update`;
  if (!d || !attendus.includes(d.statut)) throw new ErreurMetier("La décision a changé entre-temps : rechargez la page avant d'agir.");
  return d;
}

/** Le directeur général atteste avoir signé le certificat ou la décision, à sa date. */
export async function signerDecision(ctx: ContexteDecisions, decisionId: string, brut: unknown): Promise<void> {
  const c = await chargerDecision(ctx, decisionId);
  if (!peutSignerDecisionInspection(ctx.compte)) throw new Introuvable();
  const s = z.object({ le: schemaJour("la date de signature") }).safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  if (s.data.le > ctx.jour) throw new ErreurMetier("La date de signature ne peut pas être dans le futur.");
  await ctx.sql.begin(async (tx) => {
    const d = await verrouillerDecision(tx, decisionId, ["preparee"]);
    if (s.data.le < d.prepare_le) throw new ErreurMetier("La signature ne peut pas précéder la préparation du document.");
    const v = d.nature === "certificat" ? validiteCertificat(c.p, s.data.le) : null;
    await tx`
      update decision_inspection set statut = 'signee', signee_le = ${s.data.le}, signee_par = ${ctx.compte.id},
        valide_du = ${v?.du ?? null}, valide_au = ${v?.au ?? null}
      where id = ${d.id}`;
    await journaliser(tx, trace(ctx, c.rapportId, c.f, c.e, { operation: "decision_signee", nature: d.nature, le: s.data.le, ...(v ? { valide_au: v.au } : {}) }));
  });
}

const schemaNotification = z.object({ le: schemaJour("la date de notification"), canal: z.enum(CANAUX, { error: "Indiquez comment la décision a été remise." }) });

/** Inscrit la notification à l'établissement : les échéances de contrôle des suites en partent. */
export async function notifierDecision(ctx: ContexteDecisions, decisionId: string, brut: unknown): Promise<void> {
  const c = await chargerDecision(ctx, decisionId);
  if (!peutDeciderSuites(ctx.compte)) throw new Introuvable();
  const s = schemaNotification.safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  if (s.data.le > ctx.jour) throw new ErreurMetier("La date de notification ne peut pas être dans le futur.");
  await ctx.sql.begin(async (tx) => {
    const d = await verrouillerDecision(tx, decisionId, ["signee"]);
    if (s.data.le < d.signee_le!) throw new ErreurMetier("La notification ne peut pas précéder la signature.");
    await tx`update decision_inspection set statut = 'notifiee', notifiee_le = ${s.data.le}, canal = ${s.data.canal}, notifiee_par = ${ctx.compte.id} where id = ${d.id}`;
    const suites = await tx<{ id: string; controle_jours: number }[]>`select id, controle_jours from suite_decision where decision_id = ${d.id}`;
    for (const x of suites) await tx`update suite_decision set echeance_controle = ${echeanceControle(s.data.le, x.controle_jours)} where id = ${x.id}`;
    await journaliser(tx, trace(ctx, c.rapportId, c.f, c.e, { operation: "decision_notifiee", nature: d.nature, le: s.data.le, canal: s.data.canal }));
  });
}

/** Retire une décision pas encore signée (le directeur général la refuse, une erreur s'y est glissée) : son document est annulé. */
export async function retirerDecision(ctx: ContexteDecisions, decisionId: string, brut: unknown): Promise<void> {
  const c = await chargerDecision(ctx, decisionId);
  if (!peutDeciderSuites(ctx.compte) && !peutSignerDecisionInspection(ctx.compte)) throw new Introuvable();
  const s = z.object({ motif: z.string().trim().min(3, "Indiquez le motif du retrait.").max(2000) }).safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  await ctx.sql.begin(async (tx) => {
    const d = await verrouillerDecision(tx, decisionId, ["preparee"]);
    const [doc] = await tx<{ etat: string }[]>`select etat from document where id = ${d.document_id} for update`;
    if (doc?.etat === "en_preparation") throw new ErreurMetier("Le document est encore en préparation : réessayez dans un instant.");
    if (doc?.etat === "pret") {
      await tx`update document set annule_le = now(), annule_par = ${ctx.compte.id}, motif_annulation = ${`Décision retirée : ${s.data.motif}`} where id = ${d.document_id} and annule_le is null`;
    }
    await tx`update decision_inspection set statut = 'retiree', retiree_le = now(), retiree_par = ${ctx.compte.id}, motif_retrait = ${s.data.motif} where id = ${d.id}`;
    await journaliser(tx, trace(ctx, c.rapportId, c.f, c.e, { operation: "decision_retiree", nature: d.nature, motif: s.data.motif }));
  });
}

type SuiteVerrouillee = {
  id: string; decision_id: string; famille: FamilleSuite; libelle: string; destinataire: string; echeance_controle: string | null;
  transmise_le: string | null; controle_le: string | null; decision_statut: StatutDecision; signee_le: string | null; notifiee_le: string | null;
  document_id: string | null;
};

async function chargerSuite(ctx: ContexteDecisions, suiteId: string): Promise<Charge & { suiteId: string; famille: FamilleSuite }> {
  if (!peutVoirInspection(ctx.compte) || !z.uuid().safeParse(suiteId).success) throw new Introuvable();
  const [x] = await ctx.sql<{ rapport_id: string; famille: FamilleSuite }[]>`
    select d.rapport_id, s.famille from suite_decision s join decision_inspection d on d.id = s.decision_id where s.id = ${suiteId}`;
  if (!x) throw new Introuvable();
  if (x.famille === "penale" && !peutVoirSuitesPenales(ctx.compte)) throw new Introuvable();
  return { ...(await charger(ctx, x.rapport_id)), suiteId, famille: x.famille };
}

async function verrouillerSuite(tx: Tx, suiteId: string): Promise<SuiteVerrouillee> {
  const [s] = await tx<SuiteVerrouillee[]>`
    select s.id, s.decision_id, s.famille, s.libelle, s.destinataire, s.echeance_controle, s.transmise_le, s.controle_le,
           d.statut as decision_statut, d.signee_le, d.notifiee_le, d.document_id
    from suite_decision s join decision_inspection d on d.id = s.decision_id
    where s.id = ${suiteId} for update of s`;
  if (!s) throw new Introuvable();
  return s;
}

/** Documents de l'inspection qui peuvent accompagner une transmission : rapport, lettres, décision. */
export async function piecesPossibles(sql: Executeur, rapportId: string): Promise<{ id: string; numero: string; titre: string }[]> {
  return sql<{ id: string; numero: string; titre: string }[]>`
    select doc.id, doc.numero, doc.titre
    from document doc
    where doc.annule_le is null and doc.id in (
      select l.piece_jointe_id from courrier_inspection l join plan_actions p on p.id = l.plan_id where p.rapport_id = ${rapportId}
      union select l.document_id from courrier_inspection l join plan_actions p on p.id = l.plan_id where p.rapport_id = ${rapportId}
      union select d.document_id from decision_inspection d where d.rapport_id = ${rapportId} and d.statut in ('signee', 'notifiee'))
    order by doc.numero`;
}

const schemaTransmission = z.object({
  le: schemaJour("la date de transmission"),
  pieces: z.array(z.uuid("Pièce inconnue : rechargez la page.")).min(1, "Cochez au moins une pièce à communiquer.").max(30),
});

/** Transmet une suite à son destinataire extérieur (procureur, ordre) : lettre de transmission, pièces communiquées. */
export async function transmettreSuite(ctx: ContexteDecisions, suiteId: string, brut: unknown): Promise<Produits> {
  const c = await chargerSuite(ctx, suiteId);
  if (!peutDeciderSuites(ctx.compte)) throw new Introuvable();
  const s = schemaTransmission.safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  if (s.data.le > ctx.jour) throw new ErreurMetier("La date de transmission ne peut pas être dans le futur.");
  await exigerModeles(ctx.sql, [MODELES_DECISIONS.saisine]);
  return ctx.sql.begin(async (tx) => {
    const x = await verrouillerSuite(tx, suiteId);
    if (!x.destinataire) throw new ErreurMetier("Cette suite est notifiée à l'établissement avec la décision ; elle ne se transmet pas.");
    if (x.transmise_le) throw new ErreurMetier("Cette suite est déjà transmise : rechargez la page.");
    if (x.decision_statut !== "signee" && x.decision_statut !== "notifiee") throw new ErreurMetier("La décision doit d'abord être signée par le directeur général.");
    if (s.data.le < x.signee_le!) throw new ErreurMetier("La transmission ne peut pas précéder la signature de la décision.");
    const possibles = new Map((await piecesPossibles(tx, c.rapportId)).map((p) => [p.id, p]));
    const pieces = [...new Set(s.data.pieces)];
    if (pieces.some((p) => !possibles.has(p))) throw new ErreurMetier("Une pièce cochée n'appartient pas à cette inspection : rechargez la page.");
    const [dec] = await tx<{ numero: string }[]>`select numero from document where id = ${x.document_id}`;
    const dossierId = await dossierDeMission(tx, c.f.id);
    const v = await valeursSuites(tx, ctx, c.f, c.e, c.rapportId, {
      "saisine.destinataire": x.destinataire,
      "saisine.suite": x.libelle,
      "saisine.pieces": pieces.map((p) => `${possibles.get(p)!.numero} — ${possibles.get(p)!.titre}`).join("\n"),
      "decision.reference": dec?.numero ?? "",
      "decision.signee_le": formatDate(x.signee_le!),
    });
    const doc = await demanderDocument(tx, demande(ctx, dossierId, MODELES_DECISIONS.saisine, v));
    await tx`
      update suite_decision set transmise_le = ${s.data.le}, transmise_par = ${ctx.compte.id}, document_id = ${doc.id}, pieces = ${pieces}::uuid[]
      where id = ${x.id}`;
    await journaliser(tx, [
      doc.evenement,
      trace(ctx, c.rapportId, c.f, c.e, {
        operation: "suite_transmise",
        suite: x.libelle,
        famille: x.famille,
        destinataire: x.destinataire,
        le: s.data.le,
        lettre: doc.numero,
        pieces: pieces.map((p) => possibles.get(p)!.numero),
      }),
    ]);
    return { documents: [doc.id] };
  });
}

const schemaControle = z
  .object({
    le: schemaJour("la date du contrôle"),
    resultat: z.enum(["executee", "non_executee"], { error: "Indiquez si la mesure est mise en œuvre." }),
    observation: z.string().trim().max(2000).default(""),
  })
  .refine((x) => x.resultat === "executee" || x.observation.length >= 3, { message: "Décrivez ce qui n'est pas mis en œuvre.", path: ["observation"] });

/** Inscrit le contrôle de la mise en œuvre d'une suite (vérification sur place ou sur pièces). */
export async function controlerSuite(ctx: ContexteDecisions, suiteId: string, brut: unknown): Promise<ResultatControle> {
  const c = await chargerSuite(ctx, suiteId);
  if (!peutDeciderSuites(ctx.compte)) throw new Introuvable();
  const s = schemaControle.safeParse(brut);
  if (!s.success) throw new ErreurMetier(s.error.issues[0]!.message);
  if (s.data.le > ctx.jour) throw new ErreurMetier("La date du contrôle ne peut pas être dans le futur.");
  await ctx.sql.begin(async (tx) => {
    const x = await verrouillerSuite(tx, suiteId);
    if (x.controle_le) throw new ErreurMetier("Le contrôle de cette suite est déjà inscrit : rechargez la page.");
    if (!x.echeance_controle) throw new ErreurMetier("La décision n'est pas encore notifiée : le contrôle vient après.");
    if (s.data.le < x.notifiee_le!) throw new ErreurMetier("Le contrôle ne peut pas précéder la notification de la décision.");
    await tx`
      update suite_decision set controle_le = ${s.data.le}, controle_par = ${ctx.compte.id}, resultat = ${s.data.resultat},
        observation = ${s.data.observation || null}
      where id = ${x.id}`;
    await journaliser(tx, trace(ctx, c.rapportId, c.f, c.e, { operation: "suite_controlee", suite: x.libelle, famille: x.famille, le: s.data.le, resultat: s.data.resultat }));
  });
  return s.data.resultat;
}
