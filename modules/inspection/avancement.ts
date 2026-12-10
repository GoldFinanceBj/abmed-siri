import "server-only";
import type postgres from "postgres";
import type { Evenement } from "@/lib/journal";
import { schemaDefinition } from "@/modules/circuits/definition";
import { franchirTx } from "@/modules/circuits/moteur";
import { actionRequise } from "@/modules/inspection/suites-regles";
import { schemaParametre, type Gravite } from "@/modules/inspection/regles";

// Le dossier d'une mission suit le travail : chaque geste de l'inspection
// (relevé synchronisé, rapport, lettre, plan d'actions, clôture) recalcule où
// en est chaque établissement, et le circuit franchit d'elles-mêmes les
// suites dont le déclencheur est atteint (modules/circuits/declencheurs.ts).
// Les suites sans déclencheur restent aux agents, depuis la fiche du dossier.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;

export type EtatEtablissement = {
  ouverte: boolean;
  close: boolean;
  preliminaire: boolean;
  rapport: "redaction" | "soumis" | "relu" | "approuve" | "diffuse" | null;
  /** Un écart du rapport appelle une action (réglages de la mission). */
  planAttendu: boolean;
  plan: "transmission" | "attente" | "evaluation" | "complement" | "accepte" | "cloture" | null;
};

/**
 * Stade d'un établissement, de 0 (rien) à 8 (inspection close). Un stade
 * atteint vaut pour les précédents : une mission documentaire, sans relevé,
 * n'en reste pas à la préparation une fois son rapport ouvert.
 */
export function stade(e: EtatEtablissement): number {
  if (e.plan === "cloture") return 8;
  if (e.rapport === "diffuse") {
    if (!e.planAttendu || e.plan === "accepte") return 7;
    if (e.plan === "evaluation") return 6;
    return 5;
  }
  if (e.rapport && e.rapport !== "redaction") return 4;
  if (e.preliminaire) return 3;
  if (e.rapport || e.close) return 2;
  return e.ouverte ? 1 : 0;
}

const SEUILS: Record<string, number> = {
  visites_closes: 2,
  preliminaires_remis: 3,
  rapports_conclus: 4,
  rapports_diffuses: 5,
  plans_recus: 6,
  plans_acceptes: 7,
  inspections_closes: 8,
};

/** Déclencheurs atteints par la mission : le premier relevé suffit à partir ; les autres attendent tous les établissements. */
export function declencheursAtteints(l: EtatEtablissement[]): Set<string> {
  const r = new Set<string>();
  if (!l.length) return r;
  const stades = l.map(stade);
  if (Math.max(...stades) >= 1) r.add("releve_commence");
  const min = Math.min(...stades);
  for (const [code, seuil] of Object.entries(SEUILS)) if (min >= seuil) r.add(code);
  if (l.some((e) => e.rapport === "diffuse" && e.plan === "complement")) r.add("complement_demande");
  return r;
}

/**
 * Fait franchir au dossier de la mission les suites dont le déclencheur est
 * atteint, l'une après l'autre (un geste peut en faire franchir plusieurs).
 * Dans la transaction du geste, après ses écritures : rend les événements à
 * journaliser avec les siens. Rien si la mission n'a pas de dossier ouvert
 * ou si son circuit ne suit aucun déclencheur.
 */
export async function avancerMission(tx: Tx, missionId: string, qui: { compteId: string | null; jour: string; adresseIp?: string | null }): Promise<Evenement[]> {
  const [m] = await tx<{ dossier_id: string; statut: string; definition: unknown; contenu: unknown }[]>`
    select d.id as dossier_id, d.statut, cv.definition, pi.contenu
    from mission m
    join dossier d on d.id = m.dossier_id
    join circuit_version cv on cv.id = d.circuit_version_id
    join parametre_inspection pi on pi.id = m.parametre_inspection_id
    where m.id = ${missionId} and m.statut = 'validee'`;
  if (!m || m.statut !== "en_cours") return [];
  const def = schemaDefinition.parse(m.definition);
  if (!def.transitions.some((t) => t.declencheur)) return [];
  const plan = schemaParametre.parse(m.contenu).plan;
  const lignes = await tx<(Omit<EtatEtablissement, "planAttendu"> & { gravites: Gravite[] })[]>`
    select
      exists (select 1 from visite_jalon j where j.mission_id = me.mission_id and j.etablissement_id = me.etablissement_id and j.jalon = 'ouverture')
        or exists (select 1 from constat k where k.mission_id = me.mission_id and k.etablissement_id = me.etablissement_id) as ouverte,
      exists (select 1 from visite_jalon j where j.mission_id = me.mission_id and j.etablissement_id = me.etablissement_id and j.jalon = 'cloture') as close,
      r.preliminaire_le is not null as preliminaire,
      r.statut as rapport,
      pa.statut as plan,
      coalesce((select array_agg(x.gravite) from ecart_inspection x where x.rapport_id = r.id), '{}'::text[]) as gravites
    from mission_etablissement me
    left join rapport_inspection r on r.mission_id = me.mission_id and r.etablissement_id = me.etablissement_id
    left join plan_actions pa on pa.rapport_id = r.id
    where me.mission_id = ${missionId}`;
  const atteints = declencheursAtteints(lignes.map(({ gravites, ...e }) => ({ ...e, planAttendu: gravites.some((g) => actionRequise(plan, g)) })));
  const evenements: Evenement[] = [];
  let etape: string | null = null;
  for (let i = 0; i < def.etapes.length; i++) {
    const [d] = await tx<{ etape_code: string; statut: string }[]>`select etape_code, statut from dossier where id = ${m.dossier_id}`;
    if (d!.statut !== "en_cours" || d!.etape_code === etape) break;
    etape = d!.etape_code;
    const t = def.transitions.find((x) => x.de === etape && x.declencheur && atteints.has(x.declencheur));
    if (!t) break;
    const r = await franchirTx(tx, { dossierId: m.dossier_id, action: t.action, declencheur: t.declencheur, compteId: qui.compteId, jour: qui.jour, adresseIp: qui.adresseIp, autoriser: () => true });
    evenements.push(...r.evenements);
  }
  return evenements;
}
