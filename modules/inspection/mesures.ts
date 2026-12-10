import "server-only";
import type postgres from "postgres";
import { peutEvaluerAlerte, peutLeverMesure, peutMaintenirMesure, peutVoirInspection, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { aujourdhui, formatDate, formatHorodatage } from "@/lib/format";
import { journaliser, type Evenement } from "@/lib/journal";
import type { CodePays } from "@/lib/pays";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import { demanderDocument, modelesAbsents, valeursEtablissement } from "@/modules/documents/documents";
import type { Champ } from "@/modules/documents/gabarit";
import {
  controlerLevee,
  controlerMaintien,
  controlerNotificationMesure,
  decisionAvant,
  echeancesAlerte,
  LIBELLES_ALERTE,
  LIBELLES_MESURE,
  LIBELLES_ROLE_PV,
  schemaEvaluation,
  type EtatMesure,
  type RolePv,
  type TypeAlerte,
  type TypeMesure,
} from "@/modules/inspection/mesures-regles";
import { ficheMission, type FicheMission } from "@/modules/inspection/missions";
import { slugMission } from "@/modules/inspection/programmation";
import type { Synchronisation } from "@/modules/inspection/releve-regles";
import { LIBELLES_CANAL, type Canal } from "@/modules/inspection/suites-regles";

// Actions immédiates sur site (migration 0018) : alertes de risque immédiat
// et mesures conservatoires, inscrites à la synchronisation de la tablette,
// puis évaluées, maintenues ou levées par la direction. Le procès-verbal
// d'une mesure, signé sur la tablette, devient un PDF du dossier de la
// mission (modèle « inspection_pv ») ; s'il manque, la mesure s'inscrit
// quand même — le relevé ne se bloque pas sur un réglage — et le PDF se
// produit ensuite depuis « Décisions et suites ».

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export const MODELE_PV = "inspection_pv";

export type ContexteMesures = { sql: Sql; compte: Compte; jour: string; fuseau: string; adresseIp?: string | null; pays: CodePays; origine: string };
/** Contexte de la synchronisation : sans pays ni origine, pas de PDF (essais). */
export type ContexteInscription = { compte: Compte; jour: string; adresseIp?: string | null; fuseau?: string; pays?: CodePays; origine?: string };

const nomDe = (c: Compte) => [c.prenom, c.nom].filter(Boolean).join(" ");

/** Comptes actifs de l'espace agents qui tiennent l'un de ces droits ce jour, ou le suppléent. */
export async function comptesAyantDroit(sql: Executeur, droits: string[], jour: string): Promise<string[]> {
  const l = await sql<{ id: string }[]>`
    with titulaires as (
      select distinct a.compte_id from affectation a
      join role r on r.id = a.role_id and r.actif and r.espace = 'agents'
      join role_droit rd on rd.role_id = r.id and rd.droit = any(${droits}::text[])
      where a.debut <= ${jour} and (a.fin is null or a.fin >= ${jour})
    )
    select c.id from compte c
    where c.actif and c.espace = 'agents'
      and (c.id in (select compte_id from titulaires)
           or c.id in (select s.suppleant_id from suppleance s
                       where s.titulaire_id in (select compte_id from titulaires) and s.debut <= ${jour} and s.fin >= ${jour}))`;
  return l.map((x) => x.id);
}

async function prevenir(tx: Executeur, comptes: string[], dossierId: string | null, type: string, titre: string) {
  for (const c of comptes) {
    await tx`insert into notification (compte_id, dossier_id, type, titre) values (${c}, ${dossierId}, ${type}, ${titre.slice(0, 300)})`;
  }
}

async function dossierDe(tx: Executeur, missionId: string): Promise<{ id: string; numero: string } | null> {
  const [d] = await tx<{ id: string; numero: string }[]>`
    select d.id, d.numero from mission m join dossier d on d.id = m.dossier_id where m.id = ${missionId}`;
  return d ?? null;
}

// ─── Synchronisation ───────────────────────────────────────────────────────

/** Une heure de tablette hors de la mission (horloge déréglée) n'est pas inscrite. */
export function jourDeTablette(f: FicheMission, heure: string, jour: string, fuseau: string | undefined, quoi: string): string {
  const j = aujourdhui(new Date(heure), fuseau);
  if (j < ajouterJours(f.debut, -1) || j > ajouterJours(jour, 1)) {
    throw new ErreurMetier(`${quoi} est datée du ${formatDate(j)}, hors de la mission : vérifiez la date et l'heure de la tablette, puis synchronisez de nouveau.`);
  }
  return j;
}

/**
 * Inscrit les alertes et les mesures nouvelles (un envoi repris ne crée pas
 * de doublon) ; les signatures du procès-verbal suivent, dans la même
 * transaction. Rend les mesures nouvelles, pour leurs procès-verbaux.
 */
export async function inscrireActionsImmediates(tx: Tx, ctx: ContexteInscription, f: FicheMission, s: Synchronisation): Promise<{ alertes: string[]; mesures: string[] }> {
  const dossier = await dossierDe(tx, f.id);
  const prevenus = s.alertes.length || s.mesures.length ? await comptesAyantDroit(tx, ["inspection.valider", "inspection.signer"], ctx.jour) : [];
  const nomEtab = (id: string) => f.etablissements.find((e) => e.id === id)?.nom ?? "";
  const suffixe = dossier ? ` · ${dossier.numero}` : "";

  const alertes: string[] = [];
  for (const a of s.alertes) {
    jourDeTablette(f, a.donnee_le, ctx.jour, ctx.fuseau, "L'alerte");
    const r = await tx`
      insert into alerte_risque (id, mission_id, etablissement_id, type, description, donnee_le, donnee_par)
      values (${a.id}, ${f.id}, ${a.etablissement}, ${a.type}, ${a.description}, ${a.donnee_le}, ${ctx.compte.id})
      on conflict (id) do nothing`;
    if (!r.count) continue;
    alertes.push(a.id);
    await prevenir(tx, prevenus, dossier?.id ?? null, "risque_immediat", `Risque immédiat (${LIBELLES_ALERTE[a.type].toLowerCase()}) : ${nomEtab(a.etablissement)}${suffixe}`);
  }

  const mesures: string[] = [];
  for (const m of s.mesures) {
    const j = jourDeTablette(f, m.prise_le, ctx.jour, ctx.fuseau, "La mesure conservatoire");
    const [deja] = await tx`select 1 from mesure_conservatoire where id = ${m.id}`;
    if (deja) continue;
    const annee = Number(j.slice(0, 4));
    const [cpt] = await tx<{ dernier: number }[]>`
      insert into compteur_mesure (annee, dernier) values (${annee}, 1)
      on conflict (annee) do update set dernier = compteur_mesure.dernier + 1
      returning dernier`;
    const numero = `MC ${annee}-${String(cpt!.dernier).padStart(3, "0")}`;
    await tx`
      insert into mesure_conservatoire (id, numero, mission_id, etablissement_id, type, objet, scelles, opj, prise_le, prise_par, decision_avant)
      values (${m.id}, ${numero}, ${f.id}, ${m.etablissement}, ${m.type}, ${m.objet}, ${m.scelles}, ${m.opj}, ${m.prise_le}, ${ctx.compte.id},
              ${decisionAvant(j, f.parametre.parametre.mesure_decision_jours)})`;
    mesures.push(m.id);
    await prevenir(tx, prevenus, dossier?.id ?? null, "mesure_conservatoire", `${LIBELLES_MESURE[m.type]} (${numero}) : ${nomEtab(m.etablissement)}${suffixe}`);
  }
  return { alertes, mesures };
}

/** Les valeurs du procès-verbal d'une mesure, signatures comprises. */
async function valeursPv(tx: Executeur, f: FicheMission, mesureId: string, fuseau: string | undefined): Promise<Partial<Record<Champ, string>>> {
  const [m] = await tx<{ numero: string; etablissement_id: string; type: TypeMesure; objet: string; scelles: string | null; opj: boolean; prise_le: Date; par: string; decision_avant: string }[]>`
    select m.numero, m.etablissement_id, m.type, m.objet, m.scelles, m.opj, m.prise_le, concat_ws(' ', c.prenom, c.nom) as par, m.decision_avant
    from mesure_conservatoire m join compte c on c.id = m.prise_par where m.id = ${mesureId}`;
  const signatures = await tx<{ role: RolePv; nom: string; qualite: string; refus: boolean; motif_refus: string | null; signee_le: Date }[]>`
    select role, nom, qualite, refus, motif_refus, signee_le from visite_signature where mesure_id = ${mesureId}
    order by array_position(array['inspecteur', 'etablissement', 'opj'], role)`;
  const heure = (d: Date) => formatHorodatage(d, fuseau).slice(-5);
  return {
    ...(await valeursEtablissement(tx, m!.etablissement_id)),
    "inspection.reference": f.reference,
    "inspection.type": f.type_libelle,
    "inspection.dates": f.debut === f.fin ? `le ${formatDate(f.debut)}` : `du ${formatDate(f.debut)} au ${formatDate(f.fin)}`,
    "inspection.inspecteurs": f.equipe.map((x, i) => (i === 0 ? `${x.nom} (inspecteur principal)` : x.nom)).join(", "),
    "inspection.inspecteur_principal": f.equipe[0]?.nom ?? "",
    "mesure.numero": m!.numero,
    "mesure.type": LIBELLES_MESURE[m!.type],
    "mesure.objet": m!.objet,
    "mesure.scelles": m!.scelles ?? "Aucun scellé.",
    "mesure.prise_le": formatHorodatage(m!.prise_le, fuseau).replace(" ", " à "),
    "mesure.inspecteur": m!.par,
    "mesure.opj": m!.opj ? "Avec l'appui d'un officier de police judiciaire." : "Sans appui d'un officier de police judiciaire.",
    "mesure.signatures": signatures
      .map((g) =>
        g.refus
          ? `${LIBELLES_ROLE_PV[g.role]} : ${g.nom} (${g.qualite}), a refusé de signer à ${heure(g.signee_le)}${g.motif_refus ? ` — motif : ${g.motif_refus}` : ""}`
          : `${LIBELLES_ROLE_PV[g.role]} : ${g.nom} (${g.qualite}), signé à ${heure(g.signee_le)}`,
      )
      .join("\n"),
    "mesure.decision_avant": formatDate(m!.decision_avant),
  };
}

/**
 * Demande le PDF du procès-verbal de chaque mesure (après ses signatures).
 * Sans modèle publié, rien : la mesure reste inscrite, le PDF attend.
 */
export async function demanderProcesVerbaux(tx: Tx, ctx: ContexteInscription, f: FicheMission, mesures: string[]): Promise<{ documents: string[]; evenements: Evenement[] }> {
  if (!mesures.length || !ctx.pays || !ctx.origine) return { documents: [], evenements: [] };
  if ((await modelesAbsents(tx, [MODELE_PV])).length) return { documents: [], evenements: [] };
  const dossier = await dossierDe(tx, f.id);
  if (!dossier) return { documents: [], evenements: [] };
  const documents: string[] = [];
  const evenements: Evenement[] = [];
  for (const id of mesures) {
    const doc = await demanderDocument(tx, {
      pays: ctx.pays,
      dossierId: dossier.id,
      modeleCode: MODELE_PV,
      compteId: ctx.compte.id,
      jour: ctx.jour,
      origine: ctx.origine,
      complements: await valeursPv(tx, f, id, ctx.fuseau),
    });
    await tx`update mesure_conservatoire set document_id = ${doc.id} where id = ${id}`;
    documents.push(doc.id);
    evenements.push(doc.evenement);
  }
  return { documents, evenements };
}

// ─── Lecture ───────────────────────────────────────────────────────────────

export type DocumentPv = { id: string; numero: string; etat: string };

export type AlerteVue = {
  id: string;
  mission: { reference: string; slug: string };
  etablissement: { id: string; nom: string };
  type: TypeAlerte;
  description: string;
  donneeLe: Date;
  donneePar: string;
  echeances: { evaluation: Date; informationDg: Date };
  evaluee: { le: Date; par: string; evaluation: string } | null;
};

export type MesureVue = {
  id: string;
  numero: string;
  mission: { reference: string; slug: string };
  etablissement: { id: string; nom: string };
  type: TypeMesure;
  objet: string;
  scelles: string | null;
  opj: boolean;
  priseLe: Date;
  jourMesure: string;
  prisePar: string;
  decisionAvant: string;
  document: DocumentPv | null;
  signatures: { role: RolePv; nom: string; refus: boolean }[];
  maintien: { le: string; par: string; motif: string; leveePrevue: string | null; notifiee: { le: string; canal: Canal } | null } | null;
  levee: { le: string; par: string; motif: string; verification: string | null; notifiee: { le: string; canal: Canal } } | null;
  etat: EtatMesure;
};

const ALERTE_DEFAUT = { evaluation_heures: 24, information_dg_heures: 48 };

export async function actionsImmediates(sql: Sql, compte: Compte, fuseau: string): Promise<{ alertes: AlerteVue[]; mesures: MesureVue[] }> {
  if (!peutVoirInspection(compte)) throw new Introuvable();
  const alertes = await sql<
    { id: string; reference: string; etablissement_id: string; nom: string; type: TypeAlerte; description: string; donnee_le: Date; par: string; reglage: typeof ALERTE_DEFAUT | null; evaluee_le: Date | null; evalue_par: string | null; evaluation: string | null }[]
  >`
    select a.id, m.reference, a.etablissement_id, e.nom, a.type, a.description, a.donnee_le, concat_ws(' ', c.prenom, c.nom) as par,
           pi.contenu->'alerte' as reglage, a.evaluee_le, nullif(concat_ws(' ', v.prenom, v.nom), '') as evalue_par, a.evaluation
    from alerte_risque a
    join mission m on m.id = a.mission_id
    join parametre_inspection pi on pi.id = m.parametre_inspection_id
    join etablissement e on e.id = a.etablissement_id
    join compte c on c.id = a.donnee_par
    left join compte v on v.id = a.evaluee_par
    order by a.evaluee_le is not null, a.donnee_le desc`;
  const mesures = await sql<
    {
      id: string; numero: string; reference: string; etablissement_id: string; nom: string; type: TypeMesure; objet: string; scelles: string | null; opj: boolean;
      prise_le: Date; par: string; decision_avant: string; document_id: string | null; document_numero: string | null; document_etat: string | null; document_annule: boolean;
      maintenue_le: string | null; maintenue_nom: string | null; motif_maintien: string | null; levee_prevue: string | null; maintien_notifie_le: string | null; maintien_canal: Canal | null;
      levee_le: string | null; levee_nom: string | null; motif_levee: string | null; verification_le: string | null; levee_notifiee_le: string | null; levee_canal: Canal | null;
      signatures: { role: RolePv; nom: string; refus: boolean }[];
    }[]
  >`
    select x.id, x.numero, m.reference, x.etablissement_id, e.nom, x.type, x.objet, x.scelles, x.opj, x.prise_le, concat_ws(' ', c.prenom, c.nom) as par,
           x.decision_avant, x.document_id, d.numero as document_numero, d.etat as document_etat, d.annule_le is not null as document_annule,
           x.maintenue_le, nullif(concat_ws(' ', cm.prenom, cm.nom), '') as maintenue_nom, x.motif_maintien, x.levee_prevue, x.maintien_notifie_le, x.maintien_canal,
           x.levee_le, nullif(concat_ws(' ', cl.prenom, cl.nom), '') as levee_nom, x.motif_levee, x.verification_le, x.levee_notifiee_le, x.levee_canal,
           coalesce((select json_agg(json_build_object('role', s.role, 'nom', s.nom, 'refus', s.refus)
                                     order by array_position(array['inspecteur', 'etablissement', 'opj'], s.role))
                     from visite_signature s where s.mesure_id = x.id), '[]') as signatures
    from mesure_conservatoire x
    join mission m on m.id = x.mission_id
    join etablissement e on e.id = x.etablissement_id
    join compte c on c.id = x.prise_par
    left join document d on d.id = x.document_id
    left join compte cm on cm.id = x.maintenue_par
    left join compte cl on cl.id = x.levee_par
    order by x.levee_le is not null, x.decision_avant, x.numero`;
  const mission = (reference: string) => ({ reference, slug: slugMission(reference) });
  return {
    alertes: alertes.map((a) => ({
      id: a.id,
      mission: mission(a.reference),
      etablissement: { id: a.etablissement_id, nom: a.nom },
      type: a.type,
      description: a.description,
      donneeLe: a.donnee_le,
      donneePar: a.par,
      echeances: echeancesAlerte(a.donnee_le, a.reglage ?? ALERTE_DEFAUT),
      evaluee: a.evaluee_le ? { le: a.evaluee_le, par: a.evalue_par ?? "", evaluation: a.evaluation ?? "" } : null,
    })),
    mesures: mesures.map((x) => ({
      id: x.id,
      numero: x.numero,
      mission: mission(x.reference),
      etablissement: { id: x.etablissement_id, nom: x.nom },
      type: x.type,
      objet: x.objet,
      scelles: x.scelles,
      opj: x.opj,
      priseLe: x.prise_le,
      jourMesure: aujourdhui(x.prise_le, fuseau),
      prisePar: x.par,
      decisionAvant: x.decision_avant,
      document: x.document_id ? { id: x.document_id, numero: x.document_numero!, etat: x.document_annule ? "annule" : x.document_etat! } : null,
      signatures: x.signatures,
      maintien: x.maintenue_le
        ? {
            le: x.maintenue_le,
            par: x.maintenue_nom ?? "",
            motif: x.motif_maintien ?? "",
            leveePrevue: x.levee_prevue,
            notifiee: x.maintien_notifie_le ? { le: x.maintien_notifie_le, canal: x.maintien_canal! } : null,
          }
        : null,
      levee: x.levee_le
        ? { le: x.levee_le, par: x.levee_nom ?? "", motif: x.motif_levee ?? "", verification: x.verification_le, notifiee: { le: x.levee_notifiee_le!, canal: x.levee_canal! } }
        : null,
      etat: x.levee_le ? "levee" : x.maintenue_le ? "maintenue" : "en_vigueur",
    })),
  };
}

/** Ce qui attend, pour le compteur : alertes à évaluer, mesures sans levée. */
export async function actionsEnAttente(sql: Sql): Promise<{ alertes: number; mesures: number }> {
  const [r] = await sql<{ alertes: number; mesures: number }[]>`
    select (select count(*)::int from alerte_risque where evaluee_le is null) as alertes,
           (select count(*)::int from mesure_conservatoire where levee_le is null) as mesures`;
  return r!;
}

// ─── Gestes de la direction ────────────────────────────────────────────────

type LigneMesure = { id: string; numero: string; mission_id: string; reference: string; etablissement_id: string; nom: string; prise_le: Date; maintenue_le: string | null; maintien_notifie_le: string | null; levee_le: string | null; document_id: string | null };

async function mesure(sql: Executeur, id: string, verrou = false): Promise<LigneMesure> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Introuvable();
  const [m] = verrou
    ? await sql<LigneMesure[]>`
        select x.id, x.numero, x.mission_id, m.reference, x.etablissement_id, e.nom, x.prise_le, x.maintenue_le, x.maintien_notifie_le, x.levee_le, x.document_id
        from mesure_conservatoire x join mission m on m.id = x.mission_id join etablissement e on e.id = x.etablissement_id
        where x.id = ${id} for update of x`
    : await sql<LigneMesure[]>`
        select x.id, x.numero, x.mission_id, m.reference, x.etablissement_id, e.nom, x.prise_le, x.maintenue_le, x.maintien_notifie_le, x.levee_le, x.document_id
        from mesure_conservatoire x join mission m on m.id = x.mission_id join etablissement e on e.id = x.etablissement_id
        where x.id = ${id}`;
  if (!m) throw new Introuvable();
  return m;
}

const trace = (ctx: { compte: Compte; adresseIp?: string | null }, missionId: string, details: Record<string, unknown>): Evenement => ({
  action: "inspection",
  compteId: ctx.compte.id,
  adresseIp: ctx.adresseIp ?? null,
  entite: "mission",
  entiteId: missionId,
  details,
});

/** La direction évalue l'alerte et en informe le directeur général (notification). */
export async function evaluerAlerte(ctx: ContexteMesures, id: string, brut: unknown): Promise<void> {
  if (!peutEvaluerAlerte(ctx.compte) || !/^[0-9a-f-]{36}$/.test(id)) throw new Introuvable();
  const r = schemaEvaluation.safeParse(brut);
  if (!r.success) throw new ErreurMetier(r.error.issues[0]?.message ?? "Saisie incomplète.");
  await ctx.sql.begin(async (tx) => {
    const [a] = await tx<{ mission_id: string; reference: string; nom: string; type: TypeAlerte; evaluee_le: Date | null }[]>`
      select a.mission_id, m.reference, e.nom, a.type, a.evaluee_le from alerte_risque a
      join mission m on m.id = a.mission_id join etablissement e on e.id = a.etablissement_id
      where a.id = ${id} for update of a`;
    if (!a) throw new Introuvable();
    if (a.evaluee_le) throw new ErreurMetier("Cette alerte est déjà évaluée.");
    await tx`update alerte_risque set evaluee_le = now(), evaluee_par = ${ctx.compte.id}, evaluation = ${r.data.evaluation} where id = ${id}`;
    const dossier = await dossierDe(tx, a.mission_id);
    const dg = (await comptesAyantDroit(tx, ["inspection.signer"], ctx.jour)).filter((c) => c !== ctx.compte.id);
    await prevenir(tx, dg, dossier?.id ?? null, "risque_immediat", `Alerte évaluée par ${nomDe(ctx.compte)} : ${a.nom}${dossier ? ` · ${dossier.numero}` : ""}`);
    await journaliser(tx, trace(ctx, a.mission_id, { operation: "alerte_evaluee", reference: a.reference, etablissement: a.nom, type: a.type, directeur_general_informe: dg.length }));
  });
}

/** Le directeur général maintient la mesure : décision datée et motivée. */
export async function maintenirMesure(ctx: ContexteMesures, id: string, brut: unknown): Promise<void> {
  if (!peutMaintenirMesure(ctx.compte)) throw new Introuvable();
  await ctx.sql.begin(async (tx) => {
    const m = await mesure(tx, id, true);
    if (m.levee_le) throw new ErreurMetier("Cette mesure est déjà levée.");
    if (m.maintenue_le) throw new ErreurMetier("Le maintien de cette mesure est déjà inscrit.");
    const r = controlerMaintien(brut, aujourdhui(m.prise_le, ctx.fuseau), ctx.jour);
    if (!r.ok) throw new ErreurMetier(r.erreur);
    await tx`
      update mesure_conservatoire set maintenue_le = ${r.v.le}, maintenue_par = ${ctx.compte.id}, motif_maintien = ${r.v.motif}, levee_prevue = ${r.v.levee_prevue}
      where id = ${id}`;
    await journaliser(tx, trace(ctx, m.mission_id, { operation: "mesure_maintenue", mesure: m.numero, reference: m.reference, etablissement: m.nom, le: r.v.le, levee_prevue: r.v.levee_prevue }));
  });
}

/** Le maintien est notifié à l'établissement. */
export async function notifierMaintien(ctx: ContexteMesures, id: string, brut: unknown): Promise<void> {
  if (!peutLeverMesure(ctx.compte)) throw new Introuvable();
  await ctx.sql.begin(async (tx) => {
    const m = await mesure(tx, id, true);
    if (!m.maintenue_le) throw new ErreurMetier("Le maintien n'est pas encore décidé.");
    if (m.maintien_notifie_le) throw new ErreurMetier("Le maintien est déjà notifié.");
    if (m.levee_le) throw new ErreurMetier("Cette mesure est déjà levée.");
    const r = controlerNotificationMesure(brut, m.maintenue_le, ctx.jour);
    if (!r.ok) throw new ErreurMetier(r.erreur);
    await tx`
      update mesure_conservatoire set maintien_notifie_le = ${r.v.le}, maintien_canal = ${r.v.canal}, maintien_notifie_par = ${ctx.compte.id}
      where id = ${id}`;
    await journaliser(tx, trace(ctx, m.mission_id, { operation: "maintien_notifie", mesure: m.numero, reference: m.reference, etablissement: m.nom, le: r.v.le, canal: r.v.canal }));
  });
}

/** Levée datée de la mesure, notifiée à l'établissement. */
export async function leverMesure(ctx: ContexteMesures, id: string, brut: unknown): Promise<void> {
  if (!peutLeverMesure(ctx.compte)) throw new Introuvable();
  await ctx.sql.begin(async (tx) => {
    const m = await mesure(tx, id, true);
    if (m.levee_le) throw new ErreurMetier("Cette mesure est déjà levée.");
    const jourMesure = aujourdhui(m.prise_le, ctx.fuseau);
    const r = controlerLevee(brut, m.maintenue_le ?? jourMesure, jourMesure, ctx.jour);
    if (!r.ok) throw new ErreurMetier(r.erreur);
    await tx`
      update mesure_conservatoire set levee_le = ${r.v.le}, levee_par = ${ctx.compte.id}, motif_levee = ${r.v.motif}, verification_le = ${r.v.verification_le},
             levee_notifiee_le = ${r.v.notifiee_le}, levee_canal = ${r.v.canal}, levee_inscrite_le = now()
      where id = ${id}`;
    await journaliser(
      tx,
      trace(ctx, m.mission_id, {
        operation: "mesure_levee",
        mesure: m.numero,
        reference: m.reference,
        etablissement: m.nom,
        le: r.v.le,
        verification_le: r.v.verification_le,
        notifiee: `${formatDate(r.v.notifiee_le)} (${LIBELLES_CANAL[r.v.canal].toLowerCase()})`,
      }),
    );
  });
}

/** Le PDF du procès-verbal, quand le modèle manquait à la synchronisation. */
export async function produireProcesVerbal(ctx: ContexteMesures, id: string): Promise<{ documents: string[] }> {
  if (!peutLeverMesure(ctx.compte)) throw new Introuvable();
  const absents = await modelesAbsents(ctx.sql, [MODELE_PV]);
  if (absents.length) {
    throw new ErreurMetier(`Modèle de document manquant (${MODELE_PV}) : publiez-le dans Paramétrage → Modèles de documents, fonction Inspection, puis recommencez.`);
  }
  const m = await mesure(ctx.sql, id);
  const f = await ficheMission(ctx.sql, m.reference);
  if (!f) throw new Introuvable();
  return ctx.sql.begin(async (tx) => {
    const x = await mesure(tx, id, true);
    if (x.document_id) throw new ErreurMetier("Le procès-verbal de cette mesure est déjà produit.");
    const r = await demanderProcesVerbaux(tx, ctx, f, [id]);
    if (!r.documents.length) throw new ErreurMetier("Cette mission n'a pas de dossier : le procès-verbal ne peut pas y être rangé.");
    await journaliser(tx, [...r.evenements, trace(ctx, m.mission_id, { operation: "pv_produit", mesure: m.numero, reference: m.reference, etablissement: m.nom })]);
    return { documents: r.documents };
  });
}
