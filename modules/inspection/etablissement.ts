import "server-only";
import type postgres from "postgres";
import { peutVoirInspection, peutVoirSuitesPenales, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { LIBELLES_NATURE_DECISION, LIBELLES_STATUT_DECISION, type NatureDecision, type StatutDecision } from "@/modules/inspection/decisions-regles";
import { DECISIONS_IMPORT, etatImport, slugImport, type DecisionImport, type EtatImport } from "@/modules/inspection/importations-regles";
import { LIBELLES_MESURE, type TypeMesure } from "@/modules/inspection/mesures-regles";
import { ecartsDuDernierRapport } from "@/modules/inspection/missions";
import { parametreEnVigueur } from "@/modules/inspection/parametrage";
import { slugMission, type StatutMission } from "@/modules/inspection/programmation";
import type { StatutRapport } from "@/modules/inspection/rapport-regles";
import { facteursRisque, reinspectionDue, type FacteurRisque, type NiveauRisque } from "@/modules/inspection/regles";
import { etatSignalement, slugSignalement, type EtatSignalement, type Risque } from "@/modules/inspection/signalements-regles";
import { LIBELLES_STATUT_PLAN, type StatutPlan } from "@/modules/inspection/suites-regles";

// Fiche d'inspection d'un établissement (IP-POS-0001, objets « Établissement
// pharmaceutique » et « Note de risque relatif ») : la note calculée et son
// détail, l'échéance de réinspection, la conformité et le certificat en cours,
// l'historique des inspections, ce qui reste ouvert (décisions, plans
// d'actions, mesures conservatoires, contrôles de suites), les signalements et
// les contrôles à l'importation qui le visent. Lecture seule ; réservée à
// l'inspection. Les suites pénales ne se comptent qu'avec l'habilitation.

type Tx = postgres.TransactionSql<{ dateSeule: string }>;
type Executeur = Sql | Tx;

export type Teinte = "fait" | "warn" | "crit";

export type RisqueEtablissement = {
  niveau: NiveauRisque;
  libelle: string;
  note: number;
  facteurs: FacteurRisque[];
  /** Le dernier rapport approuvé compte des écarts, mais les poids des réglages sont nuls. */
  ecartsSansPoids: boolean;
  /** Rapport approuvé dont vient le niveau (nul : niveau inscrit sans rapport dans SIRI). */
  source: { reference: string; slug: string; approuveLe: Date } | null;
  periodiciteMois: number;
  /** Réinspection due (AAAA-MM-JJ) : dernière inspection plus la périodicité du niveau. */
  due: string | null;
};

export type InspectionPassee = {
  reference: string;
  slug: string;
  type: string;
  debut: string;
  fin: string;
  statut: StatutMission;
  rapport: {
    statut: StatutRapport;
    conclusion: { libelle: string; niveau: Teinte } | null;
    niveauRisque: NiveauRisque | null;
    critiques: number;
    majeurs: number;
    mineurs: number;
  } | null;
};

export type FicheInspection = {
  etablissement: { id: string; nom: string; categorie: string; statut: string; commune: string | null; departement: string | null; responsable: string | null };
  /** Nul : jamais coté (aucun rapport approuvé) ou aucun réglage en vigueur. */
  risque: RisqueEtablissement | null;
  reglage: boolean;
  /** Fin de la dernière mission validée passée (AAAA-MM-JJ). */
  derniere: string | null;
  aVenir: { reference: string; slug: string; debut: string; fin: string } | null;
  /** Conclusion du dernier rapport approuvé. */
  conformite: { libelle: string; niveau: Teinte; reference: string; slug: string } | null;
  certificat: { reference: string; slug: string; valideDu: string | null; valideAu: string } | null;
  inspections: InspectionPassee[];
  ouverts: {
    decisions: { id: string; nature: NatureDecision; libelle: string; statut: string; reference: string; slug: string }[];
    plans: { statut: StatutPlan; libelle: string; echeance: string | null; reference: string; slug: string }[];
    mesures: { numero: string; libelle: string; priseLe: Date; leveePrevue: string | null; reference: string; slug: string }[];
    /** Suites dont la mise en œuvre reste à contrôler (les pénales seulement avec l'habilitation). */
    controles: { libelle: string; echeance: string; reference: string; slug: string }[];
    /** Inspection de suivi décidée, pas encore programmée (AAAA-MM-JJ). */
    suivi: string | null;
  };
  signalements: { numero: string; slug: string; recuLe: Date; objet: string; etat: EtatSignalement; risque: Risque | null }[];
  importations: { numero: string; slug: string; arrivee: Date; etat: EtatImport; decision: DecisionImport | null }[];
};

export async function ficheInspection(sql: Executeur, compte: Compte, id: string, jour: string): Promise<FicheInspection> {
  if (!peutVoirInspection(compte) || !/^[0-9a-f-]{36}$/.test(id)) throw new Introuvable();
  const [e] = await sql<(FicheInspection["etablissement"] & { niveau: NiveauRisque | null })[]>`
    select id, nom, categorie, statut, commune, departement,
      nullif(concat_ws(', ', responsable_nom, responsable_qualite), '') as responsable, niveau_risque as niveau
    from etablissement where id = ${id}`;
  if (!e) throw new Introuvable();
  const penal = peutVoirSuitesPenales(compte);

  const [v, inspections, dernier, decisions, plans, mesures, controles, signalements, importations] = await Promise.all([
    parametreEnVigueur(sql),
    sql<(Omit<InspectionPassee, "slug" | "rapport"> & {
      r_statut: StatutRapport | null; conclusion: string | null; c_libelle: string | null; c_niveau: Teinte | null;
      niveau_risque: NiveauRisque | null; critiques: number; majeurs: number; mineurs: number;
    })[]>`
      select m.reference, m.type, m.debut::text as debut, m.fin::text as fin, m.statut,
        r.statut as r_statut, r.conclusion, r.niveau_risque,
        c.libelle as c_libelle, c.niveau as c_niveau,
        (select count(*)::int from ecart_inspection x where x.rapport_id = r.id and x.gravite = 'critique') as critiques,
        (select count(*)::int from ecart_inspection x where x.rapport_id = r.id and x.gravite = 'majeur') as majeurs,
        (select count(*)::int from ecart_inspection x where x.rapport_id = r.id and x.gravite = 'mineur') as mineurs
      from mission_etablissement me
      join mission m on m.id = me.mission_id
      left join rapport_inspection r on r.mission_id = m.id and r.etablissement_id = me.etablissement_id
      left join parametre_inspection pi on pi.id = m.parametre_inspection_id
      left join lateral (
        select x->>'libelle' as libelle, x->>'niveau' as niveau
        from jsonb_array_elements(pi.contenu->'conclusions') x where x->>'code' = r.conclusion limit 1
      ) c on true
      where me.etablissement_id = ${id} and m.statut <> 'annulee'
      order by m.debut desc, m.reference desc`,
    sql<{ id: string; critiques: number; majeurs: number; reference: string; approuve_le: Date }[]>`
      select der.id, der.critiques, der.majeurs, m.reference, r.approuve_le
      from etablissement e
      join lateral (${ecartsDuDernierRapport(sql)}) der on true
      join rapport_inspection r on r.id = der.id
      join mission m on m.id = r.mission_id
      where e.id = ${id}`,
    sql<{ id: string; nature: NatureDecision; statut: StatutDecision; reference: string; valide_du: string | null; valide_au: string | null; suivi_le: string | null; suivi_programme: boolean }[]>`
      select d.id, d.nature, d.statut, m.reference, d.valide_du::text as valide_du, d.valide_au::text as valide_au, d.suivi_le::text as suivi_le,
        exists (select 1 from mission_etablissement me join mission s on s.id = me.mission_id
          where me.etablissement_id = r.etablissement_id and s.type = 'SUIVI' and s.statut <> 'annulee' and s.cree_le >= d.cree_le) as suivi_programme
      from decision_inspection d
      join rapport_inspection r on r.id = d.rapport_id
      join mission m on m.id = r.mission_id
      where r.etablissement_id = ${id} and d.statut <> 'retiree'
      order by d.cree_le desc`,
    sql<{ statut: StatutPlan; echeance: string | null; reference: string }[]>`
      select p.statut, p.echeance::text as echeance, m.reference
      from plan_actions p
      join rapport_inspection r on r.id = p.rapport_id
      join mission m on m.id = r.mission_id
      where r.etablissement_id = ${id} and p.statut not in ('accepte', 'cloture')
      order by p.echeance nulls last`,
    sql<{ numero: string; type: TypeMesure; prise_le: Date; levee_prevue: string | null; reference: string }[]>`
      select x.numero, x.type, x.prise_le, x.levee_prevue::text as levee_prevue, m.reference
      from mesure_conservatoire x join mission m on m.id = x.mission_id
      where x.etablissement_id = ${id} and x.levee_le is null
      order by x.prise_le desc`,
    sql<{ libelle: string; echeance: string; reference: string }[]>`
      select s.libelle, s.echeance_controle::text as echeance, m.reference
      from suite_decision s
      join decision_inspection d on d.id = s.decision_id
      join rapport_inspection r on r.id = d.rapport_id
      join mission m on m.id = r.mission_id
      where r.etablissement_id = ${id} and d.statut <> 'retiree' and s.controle_le is null
        and s.echeance_controle is not null and (s.famille <> 'penale' or ${penal})
      order by s.echeance_controle, array_position(array['administrative', 'penale', 'disciplinaire'], s.famille), s.libelle`,
    sql<{ numero: string; recu_le: Date; objet: string; recevable: boolean | null; cote_le: Date | null; transmis_le: Date | null; risque: Risque | null }[]>`
      select numero, recu_le, objet, recevable, cote_le, transmis_le, risque
      from signalement where etablissement_id = ${id}
      order by recu_le desc`,
    sql<{ numero: string; arrivee_prevue: Date; programme_le: Date | null; controle_le: Date | null; decide_le: Date | null; decision: string | null }[]>`
      select numero, arrivee_prevue, programme_le, controle_le, decide_le, decision
      from controle_import where etablissement_id = ${id}
      order by depose_le desc`,
  ]);

  const passees = inspections.map<InspectionPassee>((x) => ({
    reference: x.reference,
    slug: slugMission(x.reference),
    type: x.type,
    debut: x.debut,
    fin: x.fin,
    statut: x.statut,
    rapport: x.r_statut
      ? {
          statut: x.r_statut,
          conclusion: x.conclusion ? { libelle: x.c_libelle ?? x.conclusion, niveau: x.c_niveau ?? "warn" } : null,
          niveauRisque: x.niveau_risque,
          critiques: x.critiques,
          majeurs: x.majeurs,
          mineurs: x.mineurs,
        }
      : null,
  }));
  const derniere = passees.filter((x) => x.statut === "validee" && x.fin < jour).map((x) => x.fin).sort().at(-1) ?? null;
  const prochaine = passees.filter((x) => x.fin >= jour).sort((a, b) => a.debut.localeCompare(b.debut))[0];
  const d = dernier[0];

  let risque: RisqueEtablissement | null = null;
  if (v && e.niveau) {
    const niveau = v.parametre.risque.niveaux.find((n) => n.code === e.niveau)!;
    const { note, facteurs } = facteursRisque(v.parametre, e.niveau, d);
    risque = {
      niveau: e.niveau,
      libelle: niveau.libelle,
      note,
      facteurs,
      ecartsSansPoids: Boolean(d && ((d.critiques > 0 && v.parametre.risque.poids_critique === 0) || (d.majeurs > 0 && v.parametre.risque.poids_majeur === 0))),
      source: d ? { reference: d.reference, slug: slugMission(d.reference), approuveLe: d.approuve_le } : null,
      periodiciteMois: niveau.periodicite_mois,
      due: derniere ? reinspectionDue(v.parametre, e.niveau, derniere) : null,
    };
  }

  const approuvee = d ? passees.find((x) => x.reference === d.reference) : undefined;
  const cert = decisions.find((x) => x.nature === "certificat" && x.valide_au && x.valide_au >= jour && x.statut === "notifiee");
  return {
    etablissement: { id: e.id, nom: e.nom, categorie: e.categorie, statut: e.statut, commune: e.commune, departement: e.departement, responsable: e.responsable },
    risque,
    reglage: Boolean(v),
    derniere,
    aVenir: prochaine ? { reference: prochaine.reference, slug: prochaine.slug, debut: prochaine.debut, fin: prochaine.fin } : null,
    conformite: approuvee?.rapport?.conclusion ? { ...approuvee.rapport.conclusion, reference: approuvee.reference, slug: approuvee.slug } : null,
    certificat: cert ? { reference: cert.reference, slug: slugMission(cert.reference), valideDu: cert.valide_du, valideAu: cert.valide_au! } : null,
    inspections: passees,
    ouverts: {
      decisions: decisions
        .filter((x) => (x.statut === "preparee" || x.statut === "signee") && x.nature !== "classement")
        .map((x) => ({ id: x.id, nature: x.nature, libelle: LIBELLES_NATURE_DECISION[x.nature], statut: LIBELLES_STATUT_DECISION[x.statut], reference: x.reference, slug: slugMission(x.reference) })),
      plans: plans.map((x) => ({ statut: x.statut, libelle: LIBELLES_STATUT_PLAN[x.statut], echeance: x.echeance, reference: x.reference, slug: slugMission(x.reference) })),
      mesures: mesures.map((x) => ({ numero: x.numero, libelle: LIBELLES_MESURE[x.type], priseLe: x.prise_le, leveePrevue: x.levee_prevue, reference: x.reference, slug: slugMission(x.reference) })),
      controles: controles.map((x) => ({ ...x, slug: slugMission(x.reference) })),
      suivi: decisions.filter((x) => x.nature === "suivi" && x.statut === "decidee" && !x.suivi_programme && x.suivi_le).map((x) => x.suivi_le!).sort()[0] ?? null,
    },
    signalements: signalements.map((x) => ({ numero: x.numero, slug: slugSignalement(x.numero), recuLe: x.recu_le, objet: x.objet, etat: etatSignalement(x), risque: x.risque })),
    importations: importations.map((x) => ({
      numero: x.numero,
      slug: slugImport(x.numero),
      arrivee: x.arrivee_prevue,
      etat: etatImport(x),
      decision: x.decision && (DECISIONS_IMPORT as readonly string[]).includes(x.decision) ? (x.decision as DecisionImport) : null,
    })),
  };
}

export type NoteEtablissement = { niveau: NiveauRisque; libelle: string; note: number };

/** Niveau et note de risque de chaque établissement, pour la colonne « Risque » du répertoire (inspection seulement). */
export async function notesRisque(sql: Executeur, ids: readonly string[]): Promise<Map<string, NoteEtablissement>> {
  const r = new Map<string, NoteEtablissement>();
  if (!ids.length) return r;
  const v = await parametreEnVigueur(sql);
  if (!v) return r;
  const l = await sql<{ id: string; niveau: NiveauRisque; critiques: number | null; majeurs: number | null }[]>`
    select e.id, e.niveau_risque as niveau, der.critiques, der.majeurs
    from etablissement e
    left join lateral (${ecartsDuDernierRapport(sql)}) der on true
    where e.id in ${sql(ids as string[])} and e.niveau_risque is not null`;
  for (const x of l) {
    const n = v.parametre.risque.niveaux.find((y) => y.code === x.niveau)!;
    const ecarts = x.critiques === null ? null : { critiques: x.critiques, majeurs: x.majeurs ?? 0 };
    r.set(x.id, { niveau: x.niveau, libelle: n.libelle, note: facteursRisque(v.parametre, x.niveau, ecarts).note });
  }
  return r;
}
