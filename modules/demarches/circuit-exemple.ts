import type { Definition } from "@/modules/circuits/definition";
import type { FonctionDemarche } from "@/modules/demarches/regles";

// Circuits d'exemple des démarches des six autres fonctions (lot 6), d'après
// la maquette validée et les procédures de référence cartographiées
// (ref:li, ref:mc, ref:ct) : point de départ d'un premier paramétrage
// (Paramétrage → Circuits), à relire avec l'agence. Rôles génériques, délais
// en hypothèse de travail. NRS, LT et LR restent à cartographier avec
// l'ABMed : leurs circuits sont les plus simples qui tiennent. La décision
// favorable (« Délivrer ») suit le déclencheur « decision_accordee » ; le
// résultat rendu de l'analyse d'un lot, « analyse_conforme » ou
// « analyse_non_conforme ».

export const ROLES_DEMARCHES_EXEMPLE = [
  { code: "agent_licences", libelle: "Agent des licences et autorisations", profil: "agent" },
  { code: "agent_marche", libelle: "Agent de la surveillance du marché", profil: "agent" },
  { code: "agent_laboratoire", libelle: "Agent du laboratoire", profil: "agent" },
  { code: "agent_essais", libelle: "Agent des essais cliniques", profil: "agent" },
  { code: "agent_lots", libelle: "Agent de la libération des lots", profil: "agent" },
  { code: "agent_reglementation", libelle: "Agent de la réglementation", profil: "agent" },
  { code: "signataire", libelle: "Signataire", profil: "signataire" },
] as const;

type E = Definition["etapes"][number];
type T = Definition["transitions"][number];
const jo = (jours: number) => ({ jours, unite: "ouvres" as const });
const jc = (jours: number) => ({ jours, unite: "calendaires" as const });
const agence = (code: string, libelle: string, role: string, delai?: E["delai"], relances: number[] = []): E =>
  ({ code, libelle, acteur: "agence", role, ...(delai ? { delai } : {}), relances, finale: false });
const demandeur = (code: string, libelle: string, delai?: E["delai"], relances: number[] = []): E =>
  ({ code, libelle, acteur: "demandeur", ...(delai ? { delai } : {}), relances, finale: false });
const fin = (code: string, libelle: string, issue: "clos" | "abandonne" = "clos"): E => ({ code, libelle, acteur: "systeme", relances: [], finale: true, issue });
const suite = (de: string, vers: string, action: string, libelle: string, motif: T["motif"] = "interdit", declencheur?: string): T =>
  ({ de, vers, action, libelle, motif, documents: [], ...(declencheur ? { declencheur } : {}) });
const deposer = (vers: string): T => suite("soumission", vers, "deposer", "Déposer la démarche", "interdit", "demarche_deposee");
const abandonner = (de: string): T => suite(de, "abandonnee", "abandonner", "Abandonner la démarche", "facultatif");
const ABANDONNEE = fin("abandonnee", "Démarche abandonnée", "abandonne");

/** Ouverture, transfert, fermeture d'établissement ; licence du pharmacien responsable (LI). */
const LICENCE: Definition = {
  initiale: "soumission",
  delai_global: jo(90),
  etapes: [
    demandeur("soumission", "Dépôt de la demande"),
    agence("recevabilite", "Recevabilité", "agent_licences", jo(10), [3]),
    demandeur("complements", "Compléments à la demande", jc(30), [7]),
    agence("avis_ordre", "Avis de l'Ordre des pharmaciens", "agent_licences", jc(30), [7]),
    agence("conformite", "Inspection de conformité des locaux", "agent_licences", jc(30), [7]),
    agence("arrete", "Arrêté ou décision", "signataire", jo(15), [3]),
    fin("accordee", "Autorisation délivrée"),
    fin("refusee", "Demande refusée"),
    ABANDONNEE,
  ],
  transitions: [
    deposer("recevabilite"),
    abandonner("soumission"),
    suite("recevabilite", "avis_ordre", "recevable", "Recevable"),
    suite("recevabilite", "complements", "demander_complements", "Demander des compléments", "obligatoire"),
    suite("recevabilite", "refusee", "irrecevable", "Irrecevable", "obligatoire"),
    suite("complements", "recevabilite", "complements_deposes", "Compléments déposés"),
    abandonner("complements"),
    suite("avis_ordre", "conformite", "avis_recu", "Avis reçu", "facultatif"),
    suite("conformite", "arrete", "conforme", "Locaux conformes", "facultatif"),
    suite("conformite", "refusee", "non_conforme", "Locaux non conformes", "obligatoire"),
    suite("arrete", "accordee", "signer", "Signer l'autorisation", "interdit", "decision_accordee"),
    suite("arrete", "refusee", "refuser", "Refuser", "obligatoire"),
  ],
};

/** Autorisation d'importation (visa) : examen des lignes au regard des AMM (LI). */
const IMPORTATION: Definition = {
  initiale: "soumission",
  delai_global: jo(10),
  etapes: [
    demandeur("soumission", "Dépôt de la demande"),
    agence("examen", "Examen des lignes au regard des AMM", "agent_licences", jo(5), [2]),
    demandeur("complements", "Compléments à la demande", jc(15), [5]),
    agence("visa", "Visa de l'autorisation", "signataire", jo(2), [1]),
    fin("accordee", "Autorisation d'importation délivrée"),
    fin("refusee", "Demande refusée"),
    ABANDONNEE,
  ],
  transitions: [
    deposer("examen"),
    abandonner("soumission"),
    suite("examen", "visa", "conforme", "Lignes conformes"),
    suite("examen", "complements", "demander_complements", "Demander des compléments", "obligatoire"),
    suite("examen", "refusee", "refuser", "Refuser", "obligatoire"),
    suite("complements", "examen", "complements_deposes", "Compléments déposés"),
    abandonner("complements"),
    suite("visa", "accordee", "viser", "Viser l'autorisation", "interdit", "decision_accordee"),
    suite("visa", "examen", "renvoyer", "Renvoyer à l'examen", "obligatoire"),
  ],
};

/** Campagne de prélèvement, ouverte d'office (MC). */
const PRELEVEMENT: Definition = {
  initiale: "plan",
  delai_global: jc(120),
  etapes: [
    agence("plan", "Plan de prélèvement", "agent_marche", jo(10)),
    agence("prelevements", "Prélèvements sur le terrain", "agent_marche", jc(30), [7]),
    agence("analyses", "Analyses au laboratoire", "agent_marche", jc(45), [7]),
    agence("conclusions", "Conclusions de la campagne", "agent_marche", jo(10), [3]),
    agence("mesures", "Mesures (retraits, rappels)", "signataire", jo(15), [3]),
    fin("close", "Campagne close"),
    fin("annulee", "Campagne annulée", "abandonne"),
  ],
  transitions: [
    suite("plan", "prelevements", "lancer", "Lancer la campagne"),
    suite("plan", "annulee", "annuler", "Annuler la campagne", "obligatoire"),
    suite("prelevements", "analyses", "prelevements_faits", "Prélèvements faits", "interdit", "prelevements_confies"),
    suite("analyses", "conclusions", "resultats_recus", "Résultats reçus", "interdit", "analyses_rendues"),
    suite("conclusions", "mesures", "mesures_requises", "Des mesures sont requises", "facultatif"),
    suite("conclusions", "close", "conforme", "Aucune mesure requise", "facultatif"),
    suite("mesures", "close", "mesures_prises", "Mesures prises", "facultatif"),
  ],
};

/** Plainte qualité d'un professionnel ou d'un établissement (MC). */
const PLAINTE: Definition = {
  initiale: "soumission",
  delai_global: jc(60),
  etapes: [
    demandeur("soumission", "Dépôt de la plainte"),
    agence("investigation", "Investigation", "agent_marche", jc(30), [7]),
    agence("mesure", "Mesure", "signataire", jo(10), [3]),
    fin("close", "Plainte close"),
    ABANDONNEE,
  ],
  transitions: [
    deposer("investigation"),
    abandonner("soumission"),
    suite("investigation", "mesure", "mesure_requise", "Une mesure est requise", "facultatif"),
    suite("investigation", "close", "sans_suite", "Classer sans suite", "obligatoire"),
    suite("mesure", "close", "mesure_prise", "Mesure prise", "facultatif"),
  ],
};

/** Demande d'analyse au laboratoire, ouverte d'office par une autre fonction (LT). */
const ANALYSE: Definition = {
  initiale: "reception",
  delai_global: jc(30),
  etapes: [
    agence("reception", "Réception des échantillons", "agent_laboratoire", jo(2), [1]),
    agence("analyse", "Analyse", "agent_laboratoire", jc(20), [5]),
    agence("certificat", "Certificat d'analyse", "agent_laboratoire", jo(5), [2]),
    fin("rendue", "Résultat rendu"),
    fin("impossible", "Analyse impossible"),
  ],
  transitions: [
    suite("reception", "analyse", "recus", "Échantillons reçus"),
    suite("reception", "impossible", "non_recevables", "Échantillons non recevables", "obligatoire"),
    suite("analyse", "certificat", "analyse_faite", "Analyse faite", "interdit", "resultat_inscrit"),
    suite("analyse", "impossible", "impossible", "Analyse impossible", "interdit", "analyse_impossible"),
    suite("certificat", "rendue", "rendre", "Rendre le résultat", "interdit", "resultat_rendu"),
  ],
};

/** Autorisation d'essai clinique, modification substantielle, urgence (CT). */
const ESSAI: Definition = {
  initiale: "soumission",
  delai_global: jc(120),
  etapes: [
    demandeur("soumission", "Dépôt de la demande"),
    agence("recevabilite", "Recevabilité", "agent_essais", jo(10), [3]),
    demandeur("complements", "Compléments à la demande", jc(30), [7]),
    agence("avis_ethique", "Avis du comité d'éthique", "agent_essais", jc(45), [7]),
    agence("evaluation", "Évaluation scientifique", "agent_essais", jc(45), [7]),
    agence("autorisation", "Autorisation", "signataire", jo(10), [3]),
    fin("autorise", "Essai autorisé"),
    fin("refuse", "Demande refusée"),
    ABANDONNEE,
  ],
  transitions: [
    deposer("recevabilite"),
    abandonner("soumission"),
    suite("recevabilite", "avis_ethique", "recevable", "Recevable"),
    suite("recevabilite", "complements", "demander_complements", "Demander des compléments", "obligatoire"),
    suite("complements", "recevabilite", "complements_deposes", "Compléments déposés"),
    abandonner("complements"),
    suite("avis_ethique", "evaluation", "avis_favorable", "Avis éthique favorable", "facultatif"),
    suite("avis_ethique", "refuse", "avis_defavorable", "Avis éthique défavorable", "obligatoire"),
    suite("evaluation", "autorisation", "evaluation_favorable", "Évaluation favorable", "facultatif"),
    suite("evaluation", "complements", "questions", "Questions au promoteur", "obligatoire"),
    suite("evaluation", "refuse", "evaluation_defavorable", "Évaluation défavorable", "obligatoire"),
    suite("autorisation", "autorise", "autoriser", "Signer l'autorisation", "interdit", "decision_accordee"),
    suite("autorisation", "refuse", "refuser", "Refuser", "obligatoire"),
  ],
};

/** Autorisation d'essai en urgence (épidémie, urgence de santé publique) : instruction resserrée (CT). */
const URGENCE: Definition = {
  initiale: "soumission",
  delai_global: jo(10),
  etapes: [
    demandeur("soumission", "Dépôt de la demande"),
    agence("evaluation", "Évaluation accélérée (scientifique et éthique)", "agent_essais", jo(5), [2]),
    demandeur("complements", "Réponses du promoteur", jc(5), [2]),
    agence("autorisation", "Autorisation en urgence", "signataire", jo(2), [1]),
    fin("autorise", "Essai autorisé en urgence"),
    fin("refuse", "Demande refusée"),
    ABANDONNEE,
  ],
  transitions: [
    deposer("evaluation"),
    abandonner("soumission"),
    suite("evaluation", "autorisation", "evaluation_favorable", "Évaluation favorable", "facultatif"),
    suite("evaluation", "complements", "questions", "Questions au promoteur", "obligatoire"),
    suite("evaluation", "refuse", "evaluation_defavorable", "Évaluation défavorable", "obligatoire"),
    suite("complements", "evaluation", "complements_deposes", "Réponses déposées"),
    abandonner("complements"),
    suite("autorisation", "autorise", "autoriser", "Signer l'autorisation en urgence", "interdit", "decision_accordee"),
    suite("autorisation", "refuse", "refuser", "Refuser", "obligatoire"),
  ],
};

/** Rapport final d'un essai : examen, puis archivage (CT). */
const RAPPORT_ESSAI: Definition = {
  initiale: "soumission",
  delai_global: jc(60),
  etapes: [
    demandeur("soumission", "Dépôt du rapport final"),
    agence("examen", "Examen du rapport", "agent_essais", jc(30), [7]),
    demandeur("complements", "Compléments au rapport", jc(30), [7]),
    fin("archive", "Essai terminé et archivé"),
    ABANDONNEE,
  ],
  transitions: [
    deposer("examen"),
    abandonner("soumission"),
    suite("examen", "archive", "accepter", "Accepter le rapport", "interdit", "decision_accordee"),
    suite("examen", "complements", "demander_complements", "Demander des compléments", "obligatoire"),
    suite("complements", "examen", "complements_deposes", "Compléments déposés"),
  ],
};

/** Libération d'un lot de vaccin (LR). */
const LOT: Definition = {
  initiale: "soumission",
  delai_global: jo(30),
  etapes: [
    demandeur("soumission", "Dépôt de la demande"),
    agence("revue", "Revue du protocole résumé", "agent_lots", jo(5), [2]),
    agence("analyse", "Analyse, si requise", "agent_lots", jc(20), [5]),
    agence("certificat", "Certificat de libération", "signataire", jo(3), [1]),
    fin("libere", "Lot libéré"),
    fin("refuse", "Libération refusée"),
    ABANDONNEE,
  ],
  transitions: [
    deposer("revue"),
    abandonner("soumission"),
    suite("revue", "certificat", "protocole_conforme", "Protocole conforme, sans analyse"),
    suite("revue", "analyse", "analyse_requise", "Analyse requise", "facultatif"),
    suite("revue", "refuse", "non_conforme", "Protocole non conforme", "obligatoire"),
    suite("analyse", "certificat", "analyse_conforme", "Analyse conforme", "interdit", "analyse_conforme"),
    suite("analyse", "refuse", "analyse_non_conforme", "Analyse non conforme", "interdit", "analyse_non_conforme"),
    suite("analyse", "refuse", "refuser", "Refuser la libération", "obligatoire"),
    suite("certificat", "libere", "signer", "Signer le certificat", "interdit", "decision_accordee"),
    suite("certificat", "refuse", "refuser", "Refuser la libération", "obligatoire"),
  ],
};

/** Texte réglementaire ou décision à publier, ouvert d'office (NRS). */
const TEXTE: Definition = {
  initiale: "redaction",
  etapes: [
    agence("redaction", "Rédaction et visas", "agent_reglementation", jo(20), [5]),
    agence("signature", "Signature", "signataire", jo(10), [3]),
    agence("publication", "Publication", "agent_reglementation", jo(5), [2]),
    fin("publie", "Texte publié"),
    fin("abandonne", "Projet abandonné", "abandonne"),
  ],
  transitions: [
    suite("redaction", "signature", "soumettre", "Soumettre à la signature"),
    suite("redaction", "abandonne", "abandonner", "Abandonner le projet", "obligatoire"),
    suite("signature", "publication", "signer", "Signé"),
    suite("signature", "redaction", "renvoyer", "Renvoyer au rédacteur", "obligatoire"),
    suite("publication", "publie", "publier", "Publier", "interdit", "decision_accordee"),
  ],
};

/** Réclamation d'un usager (NRS). */
const RECLAMATION: Definition = {
  initiale: "soumission",
  delai_global: jc(30),
  etapes: [
    demandeur("soumission", "Dépôt de la réclamation"),
    agence("instruction", "Instruction", "agent_reglementation", jc(15), [3]),
    agence("reponse", "Réponse", "signataire", jo(5), [2]),
    fin("close", "Réclamation close"),
    ABANDONNEE,
  ],
  transitions: [
    deposer("instruction"),
    abandonner("soumission"),
    suite("instruction", "reponse", "instruite", "Instruite"),
    suite("reponse", "close", "repondre", "Réponse envoyée", "obligatoire"),
  ],
};

export const CIRCUITS_DEMARCHES_EXEMPLE: { code: string; fonction: FonctionDemarche; libelle: string; definition: Definition }[] = [
  { code: "demarche-licence", fonction: "li", libelle: "Licences : établissements et pharmaciens responsables (exemple)", definition: LICENCE },
  { code: "demarche-importation", fonction: "li", libelle: "Licences : autorisation d'importation (exemple)", definition: IMPORTATION },
  { code: "demarche-prelevement", fonction: "mc", libelle: "Marché : campagne de prélèvement (exemple)", definition: PRELEVEMENT },
  { code: "demarche-plainte", fonction: "mc", libelle: "Marché : plainte qualité (exemple)", definition: PLAINTE },
  { code: "demarche-analyse", fonction: "lt", libelle: "Laboratoire : demande d'analyse (exemple)", definition: ANALYSE },
  { code: "demarche-essai", fonction: "ct", libelle: "Essais : autorisation et modification (exemple)", definition: ESSAI },
  { code: "demarche-essai-urgence", fonction: "ct", libelle: "Essais : autorisation en urgence (exemple)", definition: URGENCE },
  { code: "demarche-rapport-essai", fonction: "ct", libelle: "Essais : rapport final (exemple)", definition: RAPPORT_ESSAI },
  { code: "demarche-lot", fonction: "lr", libelle: "Lots : libération d'un lot (exemple)", definition: LOT },
  { code: "demarche-texte", fonction: "nrs", libelle: "Système : texte réglementaire ou décision (exemple)", definition: TEXTE },
  { code: "demarche-reclamation", fonction: "nrs", libelle: "Système : réclamation (exemple)", definition: RECLAMATION },
];
