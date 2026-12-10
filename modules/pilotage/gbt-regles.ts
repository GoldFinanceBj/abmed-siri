// Preuves GBT (lot 5, #5b ; GBT-SR02.02, SR03.02, SR03.04, SR05.07, SR09.08,
// offre § 2.5) : règles pures, sans base.
//
// L'OMS évalue l'agence indicateur par indicateur avec son outil mondial de
// référence (Global Benchmarking Tool). Pour chacun des indicateurs visés,
// SIRI rassemble les preuves issues du travail quotidien (un constat chiffré,
// lu en base par gbt.ts) et dit ce qui manque encore. Ce que SIRI ne peut pas
// produire (une procédure écrite et signée) est versé par l'agence : une
// pièce de la GED rattachée à l'indicateur. Un indicateur est « prêt » quand
// rien ne manque.

import { FONCTIONS, LIBELLES_FONCTIONS } from "@/modules/circuits/definition";

/** Les neuf fonctions du référentiel de l'OMS (sans le transverse). */
export const FONCTIONS_GBT = FONCTIONS.filter((f) => f !== "transverse");

export type Constat = {
  annee: number;
  /** Circuits publiés (procédures décrites et appliquées) et leurs fonctions. */
  procedures: { publiees: number; fonctions: string[] };
  /** Étapes franchies dans l'année, chacune avec son auteur et sa date. */
  decisions: number;
  journal: { evenements: number; anomalies: number };
  /** Ce que lit le public, au jour du constat (alertes : diffusées dans l'année). */
  publics: { amm: number; alertes: number; etablissements: number };
  /** Voie de confiance réglementaire : voies paramétrées et dossiers clos dans l'année. */
  confiance: {
    voies: string[];
    accordees: number;
    /** Délai moyen de l'agence (jours ouvrés) par la voie de confiance, et par les autres voies, mêmes procédures. */
    moyen: number | null;
    normal: number | null;
  };
  pieces: { pieces: number; versions: number; infectees: number; enAttente: number };
  /** Fonctions où SIRI instruit (circuit publié, ou guichet propre). */
  fonctions: string[];
  referentiels: { produits: number; etablissements: number };
  interfaces: { ouverts: number; appels: number };
  /** Suivi des performances : fonctions qui ont des trajets mesurés ; rapports de pilotage produits dans l'année. */
  suivi: { fonctions: string[]; rapports: number };
  /** Pièces versées par l'agence, par code d'indicateur. */
  versees: Record<string, number>;
};

/** Les écrans liés, selon les droits de celui qui regarde (un lien qu'il ne peut pas ouvrir n'est pas montré). */
export type Acces = { circuits: boolean; journal: boolean; interfaces: boolean; transfert: boolean };

export type Preuve = { titre: string; sous: string; lien?: string; niv?: "ok" | "warn" };

export type Indicateur = {
  code: string;
  intitule: string;
  /** La question, en mots simples. */
  question: string;
  preuves: Preuve[];
  manque: string[];
  /** Pièce que l'agence doit verser elle-même (absente : toute pièce est un complément). */
  attendue: string | null;
  versees: number;
  pret: boolean;
};

export const INTITULES_GBT: Record<string, string> = {
  "SR02.02": "Canaux de communication et mécanismes décisionnels clairement établis",
  "SR03.02": "Vision, mission et priorités stratégiques déclarées",
  "SR03.04": "Procédures écrites pour la confiance réglementaire et la reconnaissance des décisions d'autres autorités",
  "SR05.07": "Gestion de la documentation et traçabilité des activités",
  "SR09.08": "Systèmes informatisés pour traiter l'information, gérer les dossiers et analyser les données",
  PERF: "Chaque fonction : mécanismes de suivi des performances, dont des bases de données",
};
export const CODES_GBT = Object.keys(INTITULES_GBT);

const nb = (n: number) => n.toLocaleString("fr-FR").replace(/ | /g, " ");
const pl = (n: number, un: string, plusieurs: string) => `${nb(n)} ${n > 1 ? plusieurs : un}`;
const liste = (l: string[]) => (l.length <= 1 ? (l[0] ?? "") : `${l.slice(0, -1).join(", ")} et ${l.at(-1)}`);
const nomFonction = (f: string) => (LIBELLES_FONCTIONS as Record<string, string>)[f] ?? f;

/** Les six indicateurs, avec leurs preuves et ce qui manque. */
export function indicateursGbt(c: Constat, acces: Acces): Indicateur[] {
  const a = c.annee;
  const pil = `/pilotage?per=annee:${a}`;
  const journal = c.journal.anomalies
    ? { titre: `Journal d'audit : ${pl(c.journal.anomalies, "anomalie", "anomalies")}`, sous: "La chaîne d'empreintes ne se vérifie plus : à examiner", niv: "warn" as const }
    : { titre: "Journal d'audit chaîné, intact", sous: `${pl(c.journal.evenements, "événement", "événements")} ; rien ne se modifie après coup`, niv: "ok" as const };
  const lienJournal = acces.journal ? "/administration/journal" : undefined;
  const manqueJournal = c.journal.anomalies ? [`Le journal d'audit présente ${pl(c.journal.anomalies, "anomalie", "anomalies")} : à examiner avant l'évaluation.`] : [];
  const hors = FONCTIONS_GBT.filter((f) => !c.fonctions.includes(f));
  const sansSuivi = c.fonctions.filter((f) => !c.suivi.fonctions.includes(f));

  const brut: Omit<Indicateur, "intitule" | "versees" | "pret">[] = [
    {
      code: "SR02.02",
      question: "Les procédures sont-elles écrites et appliquées ?",
      preuves: [
        { titre: `${pl(c.procedures.publiees, "procédure décrite", "procédures décrites")} dans SIRI`, sous: "Étapes, rôles, délais et suppléances de chaque circuit publié", lien: acces.circuits ? "/parametrage/circuits" : undefined },
        { titre: `${pl(c.decisions, "décision horodatée", "décisions horodatées")} en ${a}`, sous: "Chaque étape franchie garde son auteur, sa date et son motif", lien: pil },
        { ...journal, lien: lienJournal },
        ...(acces.transfert ? [{ titre: "Circuits exportables", sous: "Fichier du paramétrage, lisible hors de SIRI", lien: "/parametrage/transfert" }] : []),
      ],
      manque: [
        ...(c.procedures.publiees ? [] : ["Aucune procédure n'est encore publiée dans SIRI."]),
        ...(c.decisions ? [] : [`Aucune étape franchie dans SIRI en ${a} : l'application des procédures ne se prouve pas encore.`]),
        ...manqueJournal,
      ],
      attendue: null,
    },
    {
      code: "SR03.02",
      question: "Le public est-il informé des décisions ?",
      preuves: [
        { titre: "Répertoire des médicaments autorisés", sous: `${pl(c.publics.amm, "AMM en ligne", "AMM en ligne")}, sans compte`, lien: "/medicaments" },
        { titre: "Alertes de sécurité publiées", sous: `${nb(c.publics.alertes)} en ${a}`, lien: "/alertes" },
        { titre: "Établissements agréés", sous: `${pl(c.publics.etablissements, "établissement en ligne", "établissements en ligne")}, par département`, lien: "/etablissements" },
        { titre: "Tableaux de pilotage", sous: "Construits sur les priorités de l'agence, présentés chaque mois", lien: pil },
      ],
      manque: [
        ...(c.publics.amm ? [] : ["Le répertoire public ne contient encore aucune AMM."]),
        ...(c.publics.etablissements ? [] : ["La liste publique des établissements agréés est vide : enregistrez leurs licences et agréments."]),
      ],
      attendue: null,
    },
    {
      code: "SR03.04",
      question: "L'agence s'appuie-t-elle sur les décisions d'autres autorités ?",
      preuves: [
        c.confiance.voies.length
          ? { titre: `Voie « ${c.confiance.voies[0]} » paramétrée dans l'homologation`, sous: "Décision de référence exigée (préqualification de l'OMS, autorité de référence, procédure régionale)" }
          : { titre: "Aucune voie de confiance paramétrée", sous: "Réglages de l'homologation, voies d'instruction", niv: "warn" },
        {
          titre: `${pl(c.confiance.accordees, "AMM accordée", "AMM accordées")} par la voie de confiance en ${a}`,
          sous: "Préqualification de l'OMS, autorité de référence",
          lien: c.confiance.voies.length ? `/pilotage?fn=rs&voie=${encodeURIComponent(c.confiance.voies[0]!)}&per=annee:${a}` : undefined,
        },
        ...(c.confiance.moyen != null
          ? [{
              titre: `Délai moyen : ${nb(c.confiance.moyen)} j ouvrés${c.confiance.normal != null ? `, contre ${nb(c.confiance.normal)} j` : ""}`,
              sous: "Comparaison avec les autres voies, mêmes procédures",
              lien: `/pilotage?fn=rs&per=annee:${a}`,
            }]
          : []),
      ],
      manque: [
        ...(c.confiance.voies.length ? [] : ["Paramétrez une voie de confiance réglementaire dans les réglages de l'homologation."]),
        ...(c.versees["SR03.04"] ? [] : ["Procédure écrite de la voie de confiance à verser (signée)."]),
      ],
      attendue: "Procédure écrite de la voie de confiance, signée",
    },
    {
      code: "SR05.07",
      question: "Les documents sont-ils maîtrisés ?",
      preuves: [
        { titre: `${pl(c.pieces.pieces, "pièce versionnée", "pièces versionnées")}`, sous: `${pl(c.pieces.versions, "version", "versions")}, chacune avec son empreinte SHA-256` },
        c.pieces.infectees
          ? { titre: `Antivirus : ${pl(c.pieces.infectees, "pièce infectée bloquée", "pièces infectées bloquées")}`, sous: "Contrôle à chaque dépôt ; une pièce infectée ne se télécharge pas", niv: "ok" }
          : { titre: "Antivirus : aucune pièce infectée", sous: "Contrôle à chaque dépôt", niv: "ok" },
        { ...journal, sous: c.journal.anomalies ? journal.sous : "Qui a ouvert quoi, et quand", lien: lienJournal },
      ],
      manque: manqueJournal,
      attendue: null,
    },
    {
      code: "SR09.08",
      question: "Un système d'information couvre-t-il les fonctions ?",
      preuves: [
        { titre: `${c.fonctions.length} fonctions sur ${FONCTIONS_GBT.length} dans SIRI`, sous: liste(c.fonctions.map(nomFonction)) || "Aucune encore" },
        { titre: "Référentiels partagés", sous: `${pl(c.referentiels.produits, "produit", "produits")}, ${pl(c.referentiels.etablissements, "établissement", "établissements")}, une seule saisie` },
        {
          titre: `API d'interopérabilité : ${pl(c.interfaces.ouverts, "connecteur ouvert", "connecteurs ouverts")}`,
          sous: `${pl(c.interfaces.appels, "appel reçu", "appels reçus")} en ${a}, chacun inscrit`,
          lien: acces.interfaces ? "/administration/interfaces" : undefined,
        },
      ],
      manque: hors.length ? [`Pas encore dans SIRI : ${liste(hors.map(nomFonction))}.`] : [],
      attendue: null,
    },
    {
      code: "PERF",
      question: "Chaque fonction suit-elle ses performances ?",
      preuves: [
        { titre: `Délais, volumes et dépassements calculés pour ${pl(c.suivi.fonctions.length, "fonction", "fonctions")}`, sous: liste(c.suivi.fonctions.map(nomFonction)) || "Aucune encore", lien: pil },
        { titre: `${pl(c.suivi.rapports, "rapport de pilotage produit", "rapports de pilotage produits")} en ${a}`, sous: "Présentés chaque mois au comité ad hoc" },
      ],
      manque: [
        ...(sansSuivi.length ? [`Pas encore de délais mesurés pour : ${liste(sansSuivi.map(nomFonction))}.`] : []),
        ...(c.suivi.rapports ? [] : ["Aucun rapport de pilotage produit cette année : produisez le rapport mensuel depuis le pilotage."]),
      ],
      attendue: null,
    },
  ];
  return brut.map((x) => {
    const versees = c.versees[x.code] ?? 0;
    return { ...x, intitule: INTITULES_GBT[x.code]!, versees, pret: x.manque.length === 0 };
  });
}

/** Indicateur 39 de l'offre : indicateurs ciblés disposant d'une preuve produite par SIRI. */
export function preuvesProduites(l: readonly Indicateur[]): { prets: number; total: number } {
  return { prets: l.filter((x) => x.pret).length, total: l.length };
}
