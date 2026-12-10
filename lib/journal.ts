import "server-only";
import type { Sql } from "@/lib/base";
import type postgres from "postgres";

export type Action =
  | "connexion"
  | "refus_connexion"
  | "deconnexion"
  | "creation"
  | "maj"
  | "desactivation"
  | "affectation"
  | "suppleance"
  | "droits_role"
  | "transition"
  | "attribution"
  | "message"
  | "relance"
  | "escalade"
  | "depassement"
  | "depot_fichier"
  | "telechargement"
  | "analyse_antivirus"
  | "document_genere"
  | "document_echec"
  | "document_annule"
  | "notification_courriel"
  | "parametrage"
  | "inspection"
  | "signalement"
  | "importation"
  | "homologation"
  | "commission"
  | "paiement"
  | "representation"
  | "vigilance"
  | "interface"
  | "reprise"
  | "support"
  | "demarche"
  | "essai"
  | "adoption"
  | "registre"
  | "export";

export const LIBELLES_ACTION: Record<string, string> = {
  connexion: "Connexion",
  refus_connexion: "Connexion refusée",
  deconnexion: "Déconnexion",
  creation: "Création",
  maj: "Modification",
  desactivation: "Désactivation",
  affectation: "Affectation",
  suppleance: "Suppléance",
  droits_role: "Droits d'un rôle",
  transition: "Étape franchie",
  attribution: "Attribution d'une étape",
  message: "Message",
  relance: "Relance",
  escalade: "Escalade",
  depassement: "Délai dépassé",
  depot_fichier: "Dépôt de fichier",
  telechargement: "Téléchargement",
  analyse_antivirus: "Analyse antivirus",
  document_genere: "Document produit",
  document_echec: "Document non produit",
  document_annule: "Document annulé",
  notification_courriel: "Notifications envoyées par courriel",
  parametrage: "Paramétrage",
  inspection: "Inspection (programme, missions)",
  signalement: "Signalement",
  importation: "Contrôle à l'importation",
  homologation: "Homologation (demandes)",
  commission: "Commission (instances, mandats, séances, avis)",
  paiement: "Paiement",
  representation: "Représentation d'un titulaire",
  vigilance: "Vigilance (cas)",
  interface: "Interfaces (connecteurs, jetons)",
  reprise: "Reprise des données (stock d'AMM, établissements)",
  support: "Support (demandes, engagements de service, campagnes de satisfaction)",
  demarche: "Démarches des autres fonctions (licences, marché, laboratoire, essais, lots, textes)",
  essai: "Essais cliniques (registre, événements indésirables graves)",
  adoption: "Adoption (fin du papier, volumes traités hors SIRI)",
  registre: "Registre des traitements de données personnelles",
  export: "Export",
};

export type Evenement = {
  action: Action;
  compteId?: string | null;
  entite?: string;
  entiteId?: string;
  adresseIp?: string | null;
  details?: Record<string, unknown>;
};

type Executeur = Sql | postgres.TransactionSql<{ dateSeule: string }>;

// Journal en ajout seul et chaîné (migration 0001) : numéro, heure et
// empreintes sont posés par la base. Une écriture qui échoue lève une erreur :
// une action non tracée ne doit pas aboutir. Dans une transaction, écrire le
// journal en dernier : le verrou de la chaîne est tenu jusqu'à la validation.
export async function journaliser(sql: Executeur, evenements: Evenement | Evenement[]): Promise<void> {
  const liste = Array.isArray(evenements) ? evenements : [evenements];
  for (const e of liste) {
    await sql`
      insert into evenement (compte_id, action, entite, entite_id, details, adresse_ip)
      values (${e.compteId ?? null}, ${e.action}, ${e.entite ?? null}, ${e.entiteId ?? null},
              ${sql.json((e.details ?? {}) as postgres.JSONValue)}, ${e.adresseIp ?? null})`;
  }
}

/** Événements dont le maillon ou le contenu ne correspond plus (vide : journal intact). */
export async function verifierJournal(sql: Sql): Promise<{ evenementId: string; anomalie: string }[]> {
  const r = await sql<{ evenement_id: string; anomalie: string }[]>`select evenement_id, anomalie from verifier_journal()`;
  return r.map((x) => ({ evenementId: String(x.evenement_id), anomalie: x.anomalie }));
}
