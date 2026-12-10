import "server-only";
import { peutSignerActeHomologation, peutSignerCourrierInspection, peutSignerDecisionInspection, peutSignerOrdreMission, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { actesAuParapheur } from "@/modules/homologation/actes";
import { LIBELLES_NATURE_ACTE } from "@/modules/homologation/actes-regles";
import { LIBELLES_NATURE_DECISION, type NatureDecision } from "@/modules/inspection/decisions-regles";
import { slugMission } from "@/modules/inspection/programmation";
import { LIBELLES_COURRIER, type NatureCourrier } from "@/modules/inspection/suites-regles";

// Parapheur du directeur général (maquette : E.parapheur) : ce qui attend sa
// signature — dans l'inspection, ordres de mission, lettres des suites,
// certificats et décisions, programme annuel visé ; dans l'homologation, les
// actes (AMM, renouvellements, variations, prix) — et ce qu'il a signé ces
// trente derniers jours.
// Chaque pièce ne figure que si le compte a le droit de la signer ; la
// signature elle-même reste le geste de l'écran d'origine, relu par le
// serveur.

export type PieceParapheur = {
  genre: "ordre" | "courrier" | "decision" | "programme" | "acte";
  id: string;
  titre: string;
  /** Établissement et mission, ou programme. */
  objet: string;
  /** Mission, ou année du programme. */
  reference: string;
  document: { id: string; numero: string; etat: string } | null;
  jointe: { id: string; numero: string; etat: string } | null;
  /** Écran d'origine, où le dossier se lit en entier. */
  lien: string;
  /** Date minimale de la signature (jour de préparation). */
  prepareLe: Date;
  signee: { le: string; par: string } | null;
  /** Champs cachés du geste de signature. */
  cache: Record<string, string>;
};

const RECENTS_JOURS = 30;

/** Ce qui attend la signature du compte, puis ce qu'il a signé récemment. */
export async function parapheur(sql: Sql, compte: Compte, jour: string): Promise<PieceParapheur[]> {
  const depuis = new Date(Date.parse(`${jour}T00:00:00Z`) - RECENTS_JOURS * 86_400_000).toISOString().slice(0, 10);
  const pieces: PieceParapheur[] = [];
  if (peutSignerOrdreMission(compte)) {
    const l = await sql<{
      id: string; reference: string; debut: string; fin: string; n: number; premier: string;
      document_id: string; document_numero: string; document_etat: string; cree_le: Date; signe_le: string | null; signe_nom: string | null;
    }[]>`
      select o.id, m.reference, m.debut, m.fin,
             (select count(*)::int from mission_etablissement x where x.mission_id = m.id) as n,
             (select e.nom from mission_etablissement x join etablissement e on e.id = x.etablissement_id where x.mission_id = m.id order by x.ordre limit 1) as premier,
             d.id as document_id, d.numero as document_numero, d.etat as document_etat,
             o.cree_le, o.signe_le, nullif(concat_ws(' ', s.prenom, s.nom), '') as signe_nom
      from ordre_mission o
      join mission m on m.id = o.mission_id
      join document d on d.id = o.document_id
      left join compte s on s.id = o.signe_par
      where o.statut = 'prepare' or (o.statut = 'signe' and o.signe_le >= ${depuis})
      order by o.cree_le`;
    for (const x of l) {
      pieces.push({
        genre: "ordre",
        id: x.id,
        titre: "Ordre de mission",
        objet: x.n > 1 ? `${x.premier} et ${x.n - 1} autre${x.n > 2 ? "s" : ""}` : x.premier,
        reference: x.reference,
        document: { id: x.document_id, numero: x.document_numero, etat: x.document_etat },
        jointe: null,
        lien: `/inspection/missions/${slugMission(x.reference)}#ordre`,
        prepareLe: x.cree_le,
        signee: x.signe_le ? { le: x.signe_le, par: x.signe_nom ?? "—" } : null,
        cache: { ordre: x.id, reference: x.reference, retour: "parapheur" },
      });
    }
  }
  if (peutSignerCourrierInspection(compte)) {
    const l = await sql<{
      id: string; nature: NatureCourrier; reference: string; etablissement_id: string; etablissement: string;
      document_id: string; document_numero: string; document_etat: string; pj_id: string | null; pj_numero: string | null; pj_etat: string | null;
      cree_le: Date; signee_le: string | null; signee_nom: string | null;
    }[]>`
      select l.id, l.nature, m.reference, e.id as etablissement_id, e.nom as etablissement,
             d.id as document_id, d.numero as document_numero, d.etat as document_etat, j.id as pj_id, j.numero as pj_numero, j.etat as pj_etat,
             l.cree_le, l.signee_le, nullif(concat_ws(' ', s.prenom, s.nom), '') as signee_nom
      from courrier_inspection l
      join plan_actions p on p.id = l.plan_id
      join rapport_inspection r on r.id = p.rapport_id
      join mission m on m.id = r.mission_id
      join etablissement e on e.id = r.etablissement_id
      join document d on d.id = l.document_id
      left join document j on j.id = l.piece_jointe_id
      left join compte s on s.id = l.signee_par
      where l.signature_requise and d.annule_le is null and (l.signee_le is null or l.signee_le >= ${depuis})
      order by l.cree_le`;
    for (const x of l) {
      const lien = `/inspection/missions/${slugMission(x.reference)}/rapport?e=${x.etablissement_id}#suites`;
      pieces.push({
        genre: "courrier",
        id: x.id,
        titre: LIBELLES_COURRIER[x.nature],
        objet: x.etablissement,
        reference: x.reference,
        document: { id: x.document_id, numero: x.document_numero, etat: x.document_etat },
        jointe: x.pj_id ? { id: x.pj_id, numero: x.pj_numero!, etat: x.pj_etat! } : null,
        lien,
        prepareLe: x.cree_le,
        signee: x.signee_le ? { le: x.signee_le, par: x.signee_nom ?? "—" } : null,
        cache: { reference: x.reference, etablissement: x.etablissement_id, courrier: x.id, retour: "parapheur" },
      });
    }
  }
  if (peutSignerDecisionInspection(compte)) {
    const l = await sql<{
      id: string; rapport_id: string; nature: NatureDecision; reference: string; etablissement: string;
      document_id: string; document_numero: string; document_etat: string; cree_le: Date; signee_le: string | null; signee_nom: string | null;
    }[]>`
      select d.id, d.rapport_id, d.nature, m.reference, e.nom as etablissement,
             doc.id as document_id, doc.numero as document_numero, doc.etat as document_etat,
             d.cree_le, d.signee_le, nullif(concat_ws(' ', s.prenom, s.nom), '') as signee_nom
      from decision_inspection d
      join rapport_inspection r on r.id = d.rapport_id
      join mission m on m.id = r.mission_id
      join etablissement e on e.id = r.etablissement_id
      join document doc on doc.id = d.document_id
      left join compte s on s.id = d.signee_par
      where d.statut <> 'retiree' and (d.statut = 'preparee' or d.signee_le >= ${depuis})
      order by d.cree_le`;
    for (const x of l) {
      pieces.push({
        genre: "decision",
        id: x.id,
        titre: LIBELLES_NATURE_DECISION[x.nature],
        objet: x.etablissement,
        reference: x.reference,
        document: { id: x.document_id, numero: x.document_numero, etat: x.document_etat },
        jointe: null,
        lien: `/inspection/decisions?vue=toutes#r-${x.rapport_id}`,
        prepareLe: x.cree_le,
        signee: x.signee_le ? { le: x.signee_le, par: x.signee_nom ?? "—" } : null,
        cache: { decision: x.id, rapport: x.rapport_id, retour: "parapheur" },
      });
    }
    // Le programme annuel visé se signe sur son écran, où il se lit en entier.
    const p = await sql<{ id: string; annee: number; version: number; vise_le: Date }[]>`
      select id, annee, version, vise_le from programme_inspection where statut = 'vise' order by annee`;
    for (const x of p) {
      pieces.push({
        genre: "programme",
        id: x.id,
        titre: "Programme annuel d'inspection",
        objet: `Version ${x.version}, visée par le directeur de l'inspection`,
        reference: String(x.annee),
        document: null,
        jointe: null,
        lien: `/inspection/programme?annee=${x.annee}`,
        prepareLe: x.vise_le,
        signee: null,
        cache: {},
      });
    }
  }
  for (const x of await actesAuParapheur(sql, compte, depuis)) {
    pieces.push({
      genre: "acte",
      id: x.id,
      titre: LIBELLES_NATURE_ACTE[x.nature] + (x.autorisation ? ` · ${x.autorisation}` : ""),
      objet: x.objet,
      reference: x.dossier,
      document: x.document,
      jointe: null,
      lien: `/dossiers/${x.dossier}`,
      prepareLe: x.prepareLe,
      signee: x.signe,
      cache: { dossier: x.dossier, etape: x.etape },
    });
  }
  // À signer d'abord, du plus ancien au plus récent ; puis les signées, les plus récentes d'abord.
  return [
    ...pieces.filter((x) => !x.signee).sort((a, b) => a.prepareLe.getTime() - b.prepareLe.getTime()),
    ...pieces.filter((x) => x.signee).sort((a, b) => b.signee!.le.localeCompare(a.signee!.le)),
  ];
}

/** Nombre de pièces qui attendent la signature du compte (rail). */
export async function aSignerParapheur(sql: Sql, compte: Compte): Promise<number> {
  const courriers = peutSignerCourrierInspection(compte);
  const decisions = peutSignerDecisionInspection(compte);
  const ordres = peutSignerOrdreMission(compte);
  const actes = peutSignerActeHomologation(compte);
  if (!courriers && !decisions && !ordres && !actes) return 0;
  const [r] = await sql<{ n: number }[]>`
    select (case when ${ordres} then (select count(*)::int from ordre_mission where statut = 'prepare') else 0 end)
         + (case when ${courriers} then (select count(*)::int from courrier_inspection l join document d on d.id = l.document_id
                                         where l.signature_requise and l.signee_le is null and d.annule_le is null) else 0 end)
         + (case when ${decisions} then (select count(*)::int from decision_inspection where statut = 'preparee')
                                      + (select count(*)::int from programme_inspection where statut = 'vise') else 0 end) as n`;
  // Actes de l'homologation : ceux dont l'étape de signature revient au compte.
  const aSigner = actes ? (await actesAuParapheur(sql, compte, "9999-12-31")).length : 0;
  return r!.n + aSigner;
}
