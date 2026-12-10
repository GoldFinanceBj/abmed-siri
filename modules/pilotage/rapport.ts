import "server-only";

// Rapports PDF du pilotage : rapport mensuel (comité ad hoc), rapport
// trimestriel (tutelle, sans nom ni dossier) et dossier de preuves GBT.
// Chaque production s'inscrit au journal avec l'empreinte SHA-256 du PDF ;
// les rapports de pilotage comptent pour la preuve « suivi des performances ».
// Les droits se vérifient avant (lib/autorisation.ts : peutPiloter,
// peutVoirTutelle).

import { createHash } from "node:crypto";
import type { Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { formatHorodatage } from "@/lib/format";
import { journaliser } from "@/lib/journal";
import type { Pays } from "@/lib/pays";
import { ajouterJours } from "@/modules/circuits/jours-ouvres";
import { nomFichierDocument } from "@/modules/documents/gabarit";
import type { Convertisseur } from "@/modules/documents/gotenberg";
import { CODES_GBT, preuvesProduites } from "@/modules/pilotage/gbt-regles";
import { donneesGbt, ENTITE_RAPPORT, preuvesVersees } from "@/modules/pilotage/gbt";
import { indicateursOffre, type Releve } from "@/modules/pilotage/indicateurs";
import { donneesPilotage } from "@/modules/pilotage/pilotage";
import { FILTRES_VIDES, periode, periodeParDefaut, type Periode } from "@/modules/pilotage/regles";
import { preuvesHtml, rapportHtml, type LigneFonction } from "@/modules/pilotage/rapport-html";
import { construireVue } from "@/modules/pilotage/vue";

export type Produit = { pdf: Uint8Array; nom: string };

const nomDe = (c: Compte) => [c.prenom, c.nom].filter(Boolean).join(" ") || c.courriel;

/** Ce que les indicateurs de l'offre lisent en base, sur une période. */
export async function releveOffre(sql: Sql, o: { per: Pick<Periode, "du" | "au">; jour: string; fuseau: string; gbt: Releve["gbt"] }): Promise<Releve> {
  const { du } = o.per;
  // Une période en cours s'arrête au jour de production.
  const au = o.per.au <= o.jour ? o.per.au : ajouterJours(o.jour, 1);
  const dernier = ajouterJours(au, -1);
  const annee = Number(dernier.slice(0, 4));
  const trimestre = Math.floor((Number(dernier.slice(5, 7)) - 1) / 3) + 1;
  const fz = o.fuseau;
  const [[actes], [rap], [prog], [mis], suites, [vig], evalues, [ag], [dep], [par]] = await Promise.all([
    sql<{ realises: number; inscrits: number }[]>`
      select count(*)::int as realises,
             count(*) filter (where exists (
               select 1 from evenement v
                where v.entite = 'dossier' and v.entite_id = e.dossier_id::text
                  and v.survenu_le between e.sortie_le - interval '2 minutes' and e.sortie_le + interval '2 minutes'))::int as inscrits
        from etape_dossier e
       where e.date_sortie >= ${du} and e.date_sortie < ${au} and e.action is distinct from 'fin'`,
    sql<{ n: number }[]>`
      select count(*)::int as n from rapport_inspection
       where soumis_le is not null and (soumis_le at time zone ${fz})::date >= ${du} and (soumis_le at time zone ${fz})::date < ${au}`,
    sql<{ prevues: number | null }[]>`
      select (select sum(x)::int from unnest(prevus[1:${trimestre}]) x) as prevues
        from programme_inspection where annee = ${annee} and statut = 'valide'`,
    sql<{ n: number }[]>`
      select count(*)::int as n from mission where annee = ${annee} and statut = 'validee' and fin < ${au}`,
    sql<{ fin: string; envoi: string }[]>`
      select m.fin::text as fin, c.envoye_le::text as envoi
        from courrier_inspection c
        join plan_actions p on p.id = c.plan_id
        join rapport_inspection r on r.id = p.rapport_id
        join mission m on m.id = r.mission_id
       where c.nature = 'transmission' and c.envoye_le >= ${du} and c.envoye_le < ${au}`,
    sql<{ n: number }[]>`
      select count(*)::int as n from cas_vigilance
       where (recu_le at time zone ${fz})::date >= ${du} and (recu_le at time zone ${fz})::date < ${au}`,
    sql<{ recu: string; evalue: string }[]>`
      select (c.recu_le at time zone ${fz})::date::text as recu, (min(e.le) at time zone ${fz})::date::text as evalue
        from cas_vigilance c join evaluation_cas e on e.cas_id = c.id
       group by c.id, c.recu_le
      having (min(e.le) at time zone ${fz})::date >= ${du} and (min(e.le) at time zone ${fz})::date < ${au}`,
    sql<{ total: number; actifs: number }[]>`
      select count(*)::int as total,
             count(*) filter (where exists (
               select 1 from evenement v
                where v.compte_id = c.id and v.action = 'connexion'
                  and (v.survenu_le at time zone ${fz})::date >= ${ajouterJours(au, -7)} and (v.survenu_le at time zone ${fz})::date < ${au}))::int as actifs
        from compte c
       where c.espace = 'agents' and c.actif
         and exists (select 1 from affectation a where a.compte_id = c.id and a.debut <= ${dernier} and (a.fin is null or a.fin >= ${dernier}))`,
    // Une étape encore ouverte le lendemain de son échéance est en dépassement ; l'échéancier a eu le jour pour la signaler.
    sql<{ total: number; signales: number }[]>`
      select count(*)::int as total, count(*) filter (where t.resultat = 'faite')::int as signales
        from tache_planifiee t join etape_dossier e on e.id = t.etape_dossier_id
       where t.type = 'depassement' and t.du_le >= ${du} and t.du_le < ${au} and t.du_le < ${o.jour}
         and (e.date_sortie is null or e.date_sortie > t.du_le)`,
    sql<{ n: number }[]>`
      select count(*)::int as n from evenement
       where action = 'parametrage' and (survenu_le at time zone ${fz})::date >= ${du} and (survenu_le at time zone ${fz})::date < ${au}`,
  ]);
  return {
    actes: actes!,
    rapports: rap!.n,
    programme: { annee, prevues: prog?.prevues ?? null, realisees: mis!.n },
    suites,
    vigilance: { recus: vig!.n, evalues },
    agents: ag!,
    depassements: dep!,
    parametrage: par!.n,
    gbt: o.gbt,
  };
}

/** Le rapport mensuel (comité ad hoc) ou trimestriel (tutelle), en PDF, journalisé. */
export async function produireRapport(
  sql: Sql,
  compte: Compte,
  o: { nature: "mensuel" | "trimestriel"; per: string | null; pays: Pays; convertir: Convertisseur; adresseIp: string | null; maintenant?: Date },
): Promise<Produit> {
  const tutelle = o.nature === "trimestriel";
  const maintenant = o.maintenant ?? new Date();
  const { trajets, catalogue, contexte } = await donneesPilotage(sql, o.pays.fuseau, maintenant);
  const code = o.per && periode(o.per, contexte.jour).code === o.per ? o.per : periodeParDefaut(o.nature, contexte.jour);
  const per = periode(code, contexte.jour);
  const vue = construireVue(trajets, catalogue, { ...FILTRES_VIDES, per: per.code }, contexte, { tutelle, agence: o.pays.agence });
  const fonctions: LigneFonction[] = vue.lignes.map((x) => {
    if (!x.mesure) return { titre: x.titre, mesure: null, procedures: [] };
    const v = construireVue(trajets, catalogue, { ...FILTRES_VIDES, per: per.code, fn: x.cle }, contexte, { tutelle, agence: o.pays.agence });
    return { titre: x.titre, mesure: x.mesure, procedures: v.lignes.filter((p) => p.mesure).map((p) => ({ titre: p.titre, mesure: p.mesure! })) };
  });
  const gbt = await donneesGbt(sql, compte, { annee: Number(per.du.slice(0, 4)), jour: contexte.jour, trajets, contexte });
  const releve = await releveOffre(sql, { per, jour: contexte.jour, fuseau: o.pays.fuseau, gbt: preuvesProduites(gbt.indicateurs) });
  const { html, pied, titre } = rapportHtml({
    nature: o.nature,
    pays: o.pays,
    produitLe: formatHorodatage(maintenant, o.pays.fuseau),
    auteur: tutelle ? null : nomDe(compte),
    per,
    enCours: per.au > contexte.jour,
    m: vue.m,
    ecarts: vue.ecarts,
    fonctions,
    indicateurs: indicateursOffre(releve, trajets, per, contexte),
    gbt: gbt.indicateurs.map((g) => ({ code: g.code, question: g.question, pret: g.pret, manque: tutelle ? [] : g.manque })),
    retards: tutelle ? null : vue.retards.slice(0, 15).map((r) => ({ numero: r.trajet.numero, procedure: r.trajet.procedureLibelle, etape: r.passage?.libelle ?? "Délai global", jours: r.jours })),
    retardsTotal: vue.retards.length,
  });
  const pdf = await o.convertir({ html, pied, titre, auteur: o.pays.agence });
  await journaliser(sql, {
    action: "export",
    compteId: compte.id,
    entite: ENTITE_RAPPORT,
    adresseIp: o.adresseIp,
    details: { nature: o.nature, periode: per.code, sha256: createHash("sha256").update(pdf).digest("hex"), taille: pdf.length },
  });
  return { pdf, nom: nomFichierDocument(titre.replace(" · ", " "), o.pays.agence) };
}

/** Le dossier de preuves GBT d'une année (tous les indicateurs, ou un seul), en PDF, journalisé. */
export async function produirePreuves(
  sql: Sql,
  compte: Compte,
  o: { annee: number; code: string | null; pays: Pays; convertir: Convertisseur; adresseIp: string | null; maintenant?: Date },
): Promise<Produit | null> {
  const maintenant = o.maintenant ?? new Date();
  if (o.code && !(CODES_GBT as readonly string[]).includes(o.code)) return null;
  const { trajets, contexte } = await donneesPilotage(sql, o.pays.fuseau, maintenant);
  const { indicateurs } = await donneesGbt(sql, compte, { annee: o.annee, jour: contexte.jour, trajets, contexte });
  const retenus = o.code ? indicateurs.filter((g) => g.code === o.code) : indicateurs;
  const avecPieces = await Promise.all(
    retenus.map(async (g) => {
      const v = await preuvesVersees(sql, compte, g.code);
      return {
        ...g,
        pieces: (v?.pieces ?? []).map((p) => {
          const x = p.versions[0]!;
          return { libelle: p.libelle, version: x.numero, nom: x.nom, deposeeLe: formatHorodatage(x.deposeeLe, o.pays.fuseau), par: x.deposeePar, sha256: x.sha256 };
        }),
      };
    }),
  );
  const { html, pied, titre } = preuvesHtml({
    pays: o.pays,
    produitLe: formatHorodatage(maintenant, o.pays.fuseau),
    auteur: nomDe(compte),
    annee: o.annee,
    indicateurs: avecPieces,
  });
  const pdf = await o.convertir({ html, pied, titre, auteur: o.pays.agence });
  await journaliser(sql, {
    action: "export",
    compteId: compte.id,
    entite: "preuves_gbt",
    adresseIp: o.adresseIp,
    details: { annee: o.annee, indicateur: o.code, sha256: createHash("sha256").update(pdf).digest("hex"), taille: pdf.length },
  });
  return { pdf, nom: nomFichierDocument(titre.replace(" · ", " "), o.pays.agence) };
}
