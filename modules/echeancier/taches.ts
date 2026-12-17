import "server-only";
import { base } from "@/lib/base";
import { expediteurDuPays } from "@/lib/courriel";
import { aujourdhui } from "@/lib/format";
import { configPays, originePublique, PAYS, type CodePays } from "@/lib/pays";
import { stockage } from "@/lib/stockage";
import { traiterEcheancier } from "@/modules/circuits/moteur";
import { produireEnAttente } from "@/modules/documents/documents";
import { convertisseurDuPays } from "@/modules/documents/convertisseur";
import { analyserEnAttente, nettoyerEnvois, reglageAntivirus } from "@/modules/ged/analyse";
import { analyserFichiersReleveEnAttente } from "@/modules/inspection/releve";
import { escaladerImports } from "@/modules/inspection/importations";
import { escaladerSignalements } from "@/modules/inspection/signalements";
import { escaladerCas } from "@/modules/vigilance/cas";
import { escaladerInvestigations } from "@/modules/vigilance/comites";
import { relancerAccuses } from "@/modules/vigilance/alertes";
import { escaladerPsur } from "@/modules/vigilance/psur";
import { escaladerSignaux } from "@/modules/vigilance/signaux";
import { traiterEcheancesAutorisations, type BilanEcheances } from "@/modules/homologation/echeances";
import { envoyerCourriels, type BilanCourriels } from "@/modules/notifications/notifications";

// Les tâches de fond d'un pays, appelées par la cron (route /api/taches) ou
// à la main (pnpm echeancier) : relances et dépassements de délais (dossiers,
// signalements dont la recevabilité ou les résultats tardent, importations
// arrivées sans contrôle programmé, cas de vigilance dont le tri,
// l'évaluation ou l'investigation tardent), échéances des AMM (fin des suspensions,
// expiration, alertes au titulaire avant le terme), analyses
// antivirus restées en attente (pièces, photos et signatures du relevé de
// terrain), envois abandonnés, documents restés en
// préparation (Gotenberg arrêté ou trop lent au moment du geste), courriels des
// notifications non lues (ils reprennent celles des tâches précédentes),
// puis l'effacement des adresses IP de plus de douze mois et des liens de
// connexion expirés. Rejouables sans effet de bord : chaque tâche ne traite que ce
// qui reste à faire.

export type Bilan = {
  pays: CodePays;
  jour: string;
  echeancier: { faites: number; sansObjet: number };
  /** Signalements en retard signalés à la direction de l'inspection. */
  signalements: number;
  /** Contrôles à l'importation dont les produits sont arrivés sans contrôle programmé. */
  importations: number;
  /** Cas de vigilance dont le tri, l'évaluation ou l'investigation (MAPI) tardent, signalés aux trieurs. */
  vigilance: number;
  /** AMM : suspensions arrivées à leur terme, AMM échues, alertes au titulaire avant l'échéance. */
  autorisations: BilanEcheances;
  antivirus: Record<string, number>;
  /** Fichiers du relevé de terrain repris par l'antivirus. */
  releve: number;
  envoisNettoyes: number;
  documents: { prets: number; echecs: number; restants: number };
  courriels: BilanCourriels;
  /** Adresses IP de plus de douze mois effacées (journal, suivi des appels de l'API). */
  adressesIp: number;
  /** Liens de connexion expirés depuis plus d'un jour, effacés (instance sans Keycloak). */
  liensConnexion: number;
};

export async function executerTaches(pays: CodePays, maintenant = new Date()): Promise<Bilan> {
  const sql = base(pays);
  const s3 = stockage(pays);
  const jour = aujourdhui(maintenant, PAYS[pays].fuseau);
  const echeancier = await traiterEcheancier(sql, jour);
  const signalements = await escaladerSignalements(sql, jour);
  const importations = await escaladerImports(sql, jour);
  const vigilance = (await escaladerCas(sql, jour)) + (await escaladerInvestigations(sql, jour)) + (await escaladerSignaux(sql, jour)) + (await escaladerPsur(sql, jour)) + (await relancerAccuses(sql, jour));
  const autorisations = await traiterEcheancesAutorisations(sql, jour);
  const reglage = reglageAntivirus(configPays(pays).antivirus);
  const antivirus = await analyserEnAttente(sql, s3, reglage);
  const releve = await analyserFichiersReleveEnAttente(sql, s3, reglage);
  const envoisNettoyes = await nettoyerEnvois(sql, s3);
  const documents = await produireEnAttente(sql, s3, convertisseurDuPays(pays), pays);
  const courriels = await envoyerCourriels(sql, expediteurDuPays(pays), {
    agence: PAYS[pays].agence,
    origine: originePublique(pays),
    fuseau: PAYS[pays].fuseau,
  });
  const [purge] = await sql<{ n: number }[]>`select purger_adresses_ip() as n`;
  const adressesIp = purge?.n ?? 0;
  const [liens] = await sql<{ n: number }[]>`select purger_liens_connexion() as n`;
  const liensConnexion = liens?.n ?? 0;
  return { pays, jour, echeancier, signalements, importations, vigilance, autorisations, antivirus, releve, envoisNettoyes, documents, courriels, adressesIp, liensConnexion };
}
