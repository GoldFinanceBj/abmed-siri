// Indicateurs de suivi-évaluation de l'offre (§ 6) que SIRI calcule seul,
// pour le rapport mensuel du comité ad hoc et le rapport trimestriel de la
// tutelle. Pur, sans base : gbt.ts / rapport-donnees.ts lisent le relevé,
// les trajets viennent du pilotage. Les autres indicateurs du § 6 (formation,
// satisfaction, assistance, disponibilité…) ont leur source hors de SIRI.

import { joursOuvresEntre } from "@/modules/circuits/jours-ouvres";
import { dossierTenu, ISSUE_DEFAVORABLE, temps, type Contexte, type Passage, type Periode, type Trajet } from "@/modules/pilotage/regles";

/** Ce qui se lit en base pour une période (bornes : du inclus, au exclu). */
export type Releve = {
  /** 17 : étapes franchies dans SIRI, et celles qui ont leur inscription au journal. */
  actes: { realises: number; inscrits: number };
  /** 18 : rapports d'inspection soumis dans SIRI. */
  rapports: number;
  /** 29 : année du programme, inspections prévues aux trimestres commencés (null : pas de programme validé) et missions réalisées. */
  programme: { annee: number; prevues: number | null; realisees: number };
  /** 30 : fin de mission → envoi de la lettre de suites, pour chaque lettre envoyée dans la période. */
  suites: { fin: string; envoi: string }[];
  /** 20 : notifications de vigilance reçues ; 31 : réception → première évaluation, pour chaque cas évalué dans la période. */
  vigilance: { recus: number; evalues: { recu: string; evalue: string }[] };
  /** 22 : agents en fonction, et ceux connectés dans les sept derniers jours de la période. */
  agents: { total: number; actifs: number };
  /** 33 : étapes encore ouvertes le lendemain de leur échéance, et celles que SIRI a signalées. */
  depassements: { total: number; signales: number };
  /** 35 : changements de paramétrage inscrits au journal. */
  parametrage: number;
  /** 39 : preuves GBT. */
  gbt: { prets: number; total: number };
};

export type LigneIndicateur = {
  n: number;
  titre: string;
  valeur: string;
  detail: string;
  definition: string;
  /** Cible de l'offre (null : référence à fixer au S0). */
  cible: string | null;
  /** Sous la cible chiffrée de l'offre. */
  alerte: boolean;
};

const nb = (n: number) => n.toLocaleString("fr-FR").replace(/ | /g, " ");
const pl = (n: number, un: string, plusieurs: string) => `${nb(n)} ${n > 1 ? plusieurs : un}`;
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);
const moyenne = (l: number[]) => (l.length ? Math.round(l.reduce((a, b) => a + b, 0) / l.length) : null);
const jours = (n: number | null) => (n == null ? "—" : `${nb(n)} j ouvrés`);
const taux = (p: number | null) => (p == null ? "—" : `${p} %`);
const dans = (j: string | null, per: Pick<Periode, "du" | "au">) => !!j && j >= per.du && j < per.au;

/** Premier passage chez l'agence : l'examen de recevabilité (ou de complétude) qui suit le dépôt. */
function recevabilite(t: Trajet): Passage | undefined {
  return t.passages.find((p) => p.famille !== "dem");
}

/** Les indicateurs du § 6 calculés par SIRI sur une période, dans l'ordre de l'offre. */
export function indicateursOffre(r: Releve, l: readonly Trajet[], per: Pick<Periode, "du" | "au">, c: Contexte): LigneIndicateur[] {
  const { jour, feries } = c;
  const rs = l.filter((t) => t.fonction === "rs");
  const closRs = rs.filter((t) => dans(t.fin, per));
  // 26 : de la recevabilité à la décision, sans le temps chez le demandeur.
  const instruits = closRs.filter((t) => !ISSUE_DEFAVORABLE.test(t.issue ?? "") && recevabilite(t)?.sortie);
  const instruction = moyenne(
    instruits.map((t) => {
      const p = recevabilite(t)!;
      return Math.max(0, temps(t, jour, feries).agence - joursOuvresEntre(p.entree, p.sortie!, feries));
    }),
  );
  // 27 : dossiers traités dans le délai réglementaire.
  const tenus = closRs.map((t) => dossierTenu(t, jour, feries)).filter((v): v is boolean => v != null);
  // 28 : du dépôt à la décision de recevabilité, pour les recevabilités prononcées dans la période.
  const recev = rs.map(recevabilite).filter((p): p is Passage => !!p && dans(p.sortie, per));
  const delaiRecev = moyenne(recev.map((p) => joursOuvresEntre(p.entree, p.sortie!, feries)));
  const deposes = rs.filter((t) => dans(t.depot, per)).length;
  // Une lettre partie avant la fin prévue de la mission compte pour zéro jour.
  const suites = moyenne(r.suites.map((s) => Math.max(0, joursOuvresEntre(s.fin, s.envoi, feries))));
  const notif = moyenne(r.vigilance.evalues.map((v) => Math.max(0, joursOuvresEntre(v.recu, v.evalue, feries))));
  const actes = pct(r.actes.inscrits, r.actes.realises);
  const actifs = pct(r.agents.actifs, r.agents.total);
  const prog = r.programme.prevues ? pct(r.programme.realisees, r.programme.prevues) : null;
  const dep = pct(r.depassements.signales, r.depassements.total);
  const gbt = pct(r.gbt.prets, r.gbt.total);

  return [
    {
      n: 17,
      titre: "Traçabilité des actes",
      valeur: taux(actes),
      detail: r.actes.realises ? `${nb(r.actes.inscrits)} sur ${pl(r.actes.realises, "étape franchie", "étapes franchies")}` : "Aucune étape franchie",
      definition: "Actes inscrits au journal d'audit / actes réalisés dans SIRI",
      cible: "100 %",
      alerte: actes != null && actes < 100,
    },
    {
      n: 18,
      titre: "Inspections dans SIRI",
      valeur: nb(r.rapports),
      detail: `${pl(r.rapports, "rapport d'inspection soumis", "rapports d'inspection soumis")} dans SIRI ; les inspections réalisées hors de SIRI se comptent au registre de l'agence`,
      definition: "Inspections programmées et rapportées dans SIRI / inspections réalisées",
      cible: "100 %",
      alerte: false,
    },
    {
      n: 19,
      titre: "Homologation dans SIRI",
      valeur: nb(deposes),
      detail: `${pl(deposes, "dossier d'homologation déposé", "dossiers d'homologation déposés")} dans SIRI ; les dépôts papier se comptent au courrier arrivé`,
      definition: "Nouveaux dossiers instruits dans SIRI / dossiers déposés",
      cible: "100 %",
      alerte: false,
    },
    {
      n: 20,
      titre: "Vigilances dans SIRI",
      valeur: nb(r.vigilance.recus),
      detail: `${pl(r.vigilance.recus, "notification enregistrée", "notifications enregistrées")} dans SIRI ; les fiches reçues hors de SIRI se comptent au registre`,
      definition: "Déclarations enregistrées dans SIRI / déclarations reçues",
      cible: "100 %",
      alerte: false,
    },
    {
      n: 22,
      titre: "Agents actifs",
      valeur: taux(actifs),
      detail: `${nb(r.agents.actifs)} sur ${pl(r.agents.total, "agent en fonction", "agents en fonction")}, connectés dans les sept derniers jours`,
      definition: "Agents connectés au moins une fois par semaine / agents concernés",
      cible: "80 %",
      alerte: actifs != null && actifs < 80,
    },
    {
      n: 26,
      titre: "Délai d'instruction des demandes d'AMM",
      valeur: jours(instruction),
      detail: instruits.length ? `Moyenne sur ${pl(instruits.length, "décision", "décisions")}, de la recevabilité à la décision, hors temps du demandeur` : "Aucune décision dans la période",
      definition: "Jours entre la recevabilité et la décision",
      cible: null,
      alerte: false,
    },
    {
      n: 27,
      titre: "Dossiers d'homologation dans les délais",
      valeur: taux(pct(tenus.filter(Boolean).length, tenus.length)),
      detail: tenus.length ? `${nb(tenus.filter(Boolean).length)} sur ${pl(tenus.length, "dossier traité", "dossiers traités")} avec un délai` : "Aucun dossier traité avec un délai",
      definition: "Dossiers traités dans le délai réglementaire / dossiers traités",
      cible: null,
      alerte: false,
    },
    {
      n: 28,
      titre: "Délai de recevabilité",
      valeur: jours(delaiRecev),
      detail: recev.length ? `Moyenne sur ${pl(recev.length, "recevabilité prononcée", "recevabilités prononcées")}` : "Aucune recevabilité prononcée",
      definition: "Jours entre le dépôt et la décision de recevabilité",
      cible: null,
      alerte: false,
    },
    {
      n: 29,
      titre: "Réalisation du programme d'inspection",
      valeur: taux(prog),
      detail:
        r.programme.prevues == null
          ? `Pas de programme ${r.programme.annee} validé ; ${pl(r.programme.realisees, "mission réalisée", "missions réalisées")}`
          : `${nb(r.programme.realisees)} sur ${pl(r.programme.prevues, "inspection prévue", "inspections prévues")} aux trimestres commencés de ${r.programme.annee}`,
      definition: "Inspections réalisées / inspections programmées",
      cible: null,
      alerte: false,
    },
    {
      n: 30,
      titre: "Délai des suites d'inspection",
      valeur: jours(suites),
      detail: r.suites.length ? `Moyenne sur ${pl(r.suites.length, "lettre envoyée", "lettres envoyées")}, de la fin de la mission à l'envoi` : "Aucune lettre de suites envoyée",
      definition: "Jours entre l'inspection et l'envoi du rapport ou de la lettre de suites",
      cible: null,
      alerte: false,
    },
    {
      n: 31,
      titre: "Traitement des notifications de vigilance",
      valeur: jours(notif),
      detail: r.vigilance.evalues.length ? `Moyenne sur ${pl(r.vigilance.evalues.length, "cas évalué", "cas évalués")}, de la réception à la première évaluation` : "Aucun cas évalué",
      definition: "Jours entre la réception et l'évaluation d'une notification",
      cible: null,
      alerte: false,
    },
    {
      n: 33,
      titre: "Alertes de dépassement",
      valeur: taux(dep),
      detail: r.depassements.total ? `${nb(r.depassements.signales)} sur ${pl(r.depassements.total, "étape en dépassement", "étapes en dépassement")}` : "Aucune étape en dépassement",
      definition: "Dossiers en dépassement signalés automatiquement / dossiers en dépassement",
      cible: "100 %",
      alerte: dep != null && dep < 100,
    },
    {
      n: 35,
      titre: "Paramétrage sans le prestataire",
      valeur: nb(r.parametrage),
      detail: `${pl(r.parametrage, "changement de paramétrage inscrit", "changements de paramétrage inscrits")} au journal`,
      definition: "Évolutions de paramétrage réalisées par l'agence",
      cible: "3 au moins avant la fin de la garantie",
      alerte: false,
    },
    {
      n: 39,
      titre: "Preuves GBT produites",
      valeur: taux(gbt),
      detail: `${nb(r.gbt.prets)} sur ${pl(r.gbt.total, "indicateur ciblé", "indicateurs ciblés")} avec une preuve complète`,
      definition: "Indicateurs GBT ciblés disposant d'une preuve produite par SIRI / indicateurs ciblés",
      cible: "100 %",
      alerte: gbt != null && gbt < 100,
    },
  ];
}
