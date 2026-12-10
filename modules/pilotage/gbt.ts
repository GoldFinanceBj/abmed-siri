import "server-only";

// Preuves GBT : le constat lu en base (gbt-regles.ts en tire les preuves et
// ce qui manque) et les pièces versées par l'agence sur chaque indicateur.
// Les droits se vérifient avant (lib/autorisation.ts : peutPiloter,
// peutVerserPreuveGbt).

import { peut, peutGererInterfaces, peutVerserPreuveGbt, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { piecesDe, type Piece } from "@/modules/ged/pieces";
import { FONCTIONS_GBT, indicateursGbt, type Acces, type Constat, type Indicateur } from "@/modules/pilotage/gbt-regles";
import { objetIndicateur, type LigneIndicateur } from "@/modules/pilotage/gbt-objet";
import { ISSUE_DEFAVORABLE, temps, type Contexte, type Trajet } from "@/modules/pilotage/regles";
import { nombreEtablissementsPublics } from "@/modules/referentiels/etablissements-publics";

/** Entité du journal des rapports de pilotage produits (preuve PERF). */
export const ENTITE_RAPPORT = "rapport_pilotage";

/** Fonctions GBT présentes, dans l'ordre de l'OMS, sans la ligne transverse. */
const ordonner = (l: Iterable<string>) => {
  const s = new Set(l);
  return FONCTIONS_GBT.filter((f) => s.has(f));
};

const moyenne = (l: number[]) => (l.length ? Math.round(l.reduce((a, b) => a + b, 0) / l.length) : null);

/** Voie de confiance : AMM accordées dans l'année et délais comparés, sur les trajets du pilotage. */
export function confianceDesTrajets(l: readonly Trajet[], annee: number, c: Contexte): Pick<Constat["confiance"], "accordees" | "moyen" | "normal"> {
  const clos = l.filter((t) => t.fonction === "rs" && t.fin && t.fin.startsWith(`${annee}-`) && !ISSUE_DEFAVORABLE.test(t.issue ?? ""));
  const conf = clos.filter((t) => t.confiance);
  const procedures = new Set(conf.map((t) => t.procedure));
  const autres = clos.filter((t) => !t.confiance && procedures.has(t.procedure));
  const agence = (t: Trajet) => temps(t, c.jour, c.feries).agence;
  return { accordees: conf.length, moyen: moyenne(conf.map(agence)), normal: moyenne(autres.map(agence)) };
}

/** Ce que SIRI peut montrer à la date du constat, pour l'année donnée. */
export async function constatGbt(sql: Sql, o: { annee: number; jour: string; trajets: readonly Trajet[]; contexte: Contexte }): Promise<Constat> {
  const du = `${o.annee}-01-01`;
  const au = `${o.annee}-12-31`;
  const [[proc], [dec], [jr], anomalies, [amm], [alertes], etablissements, voies, [pc], [ref], [itf], [rap], versees] = await Promise.all([
    sql<{ n: number; fonctions: string[] | null }[]>`
      select count(distinct c.id)::int as n, array_agg(distinct c.fonction) as fonctions
      from circuit c join circuit_version v on v.circuit_id = c.id where v.statut = 'publiee'`,
    sql<{ n: number }[]>`
      select count(*)::int as n from etape_dossier
      where date_sortie between ${du} and ${au} and par_compte_id is not null and action is distinct from 'fin'`,
    sql<{ n: number }[]>`select count(*)::int as n from evenement`,
    verifierJournal(sql),
    sql<{ n: number }[]>`
      select count(*)::int as n from repertoire_public
      where statut in ('valide', 'suspendue') and (expire_le is null or expire_le >= ${o.jour})`,
    sql<{ n: number }[]>`select count(*)::int as n from alertes_publiques where diffusee_le::date between ${du} and ${au}`,
    nombreEtablissementsPublics(sql, o.jour),
    sql<{ libelle: string }[]>`
      select v->>'libelle' as libelle
      from parametre_homologation p, jsonb_array_elements(p.contenu->'voies') v
      where p.statut = 'publiee' and (v->>'reference')::boolean`,
    sql<{ pieces: number; versions: number; infectees: number; attente: number }[]>`
      select (select count(*) from piece where retiree_le is null)::int as pieces,
             count(*)::int as versions,
             count(*) filter (where etat_analyse = 'infectee')::int as infectees,
             count(*) filter (where etat_analyse = 'en_attente')::int as attente
      from piece_version`,
    sql<{ produits: number; etablissements: number }[]>`
      select (select count(*) from produit)::int as produits, (select count(*) from etablissement)::int as etablissements`,
    sql<{ ouverts: number; appels: number }[]>`
      select (select count(*) from connecteur where etat = 'ouvert')::int as ouverts,
             (select count(*) from appel_api where le >= ${du}::date and le < (${au}::date + 1))::int as appels`,
    sql<{ n: number }[]>`
      select count(*)::int as n from evenement
      where action = 'export' and entite = ${ENTITE_RAPPORT} and survenu_le >= ${du}::date and survenu_le < (${au}::date + 1)`,
    sql<{ code: string; n: number }[]>`
      select i.code, count(p.id)::int as n from indicateur_gbt i
      join piece p on p.objet_type = 'indicateur_gbt' and p.objet_id = i.id and p.retiree_le is null
      group by i.code`,
  ]);
  // SIRI instruit dans les fonctions de ses circuits publiés, et dans ses guichets propres :
  // signalements (inspection) et cas de vigilance.
  const fonctions = ordonner([...(proc!.fonctions ?? []), "ri", "vl"]);
  return {
    annee: o.annee,
    procedures: { publiees: proc!.n, fonctions: ordonner(proc!.fonctions ?? []) },
    decisions: dec!.n,
    journal: { evenements: jr!.n, anomalies: anomalies.length },
    publics: { amm: amm!.n, alertes: alertes!.n, etablissements },
    confiance: { voies: [...new Set(voies.map((v) => v.libelle))], ...confianceDesTrajets(o.trajets, o.annee, o.contexte) },
    pieces: { pieces: pc!.pieces, versions: pc!.versions, infectees: pc!.infectees, enAttente: pc!.attente },
    fonctions,
    referentiels: ref!,
    interfaces: itf!,
    suivi: { fonctions: ordonner(o.trajets.map((t) => t.fonction)), rapports: rap!.n },
    versees: Object.fromEntries(versees.map((x) => [x.code, x.n])),
  };
}

export function accesGbt(c: Compte): Acces {
  return {
    circuits: peut(c, "parametrage.circuits"),
    journal: peut(c, "journal.lire"),
    interfaces: peutGererInterfaces(c),
    transfert: peut(c, "parametrage.circuits"),
  };
}

export async function donneesGbt(
  sql: Sql,
  compte: Compte,
  o: { annee: number; jour: string; trajets: readonly Trajet[]; contexte: Contexte },
): Promise<{ constat: Constat; indicateurs: Indicateur[] }> {
  const constat = await constatGbt(sql, o);
  return { constat, indicateurs: indicateursGbt(constat, accesGbt(compte)) };
}

/** Les pièces versées sur un indicateur, et si ce compte peut en verser ; null si le code est inconnu. */
export async function preuvesVersees(sql: Sql, compte: Compte, code: string): Promise<{ pieces: Piece[]; peutVerser: boolean } | null> {
  const [x] = await sql<LigneIndicateur[]>`select id, code from indicateur_gbt where code = ${code}`;
  if (!x) return null;
  return { pieces: await piecesDe(sql, compte, objetIndicateur(x)), peutVerser: peutVerserPreuveGbt(compte) };
}
