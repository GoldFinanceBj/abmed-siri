import "server-only";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { configPays, PAYS, type CodePays } from "@/lib/pays";
import { stockage } from "@/lib/stockage";
import { traiterEcheancier } from "@/modules/circuits/moteur";
import { analyserEnAttente, nettoyerEnvois, reglageAntivirus } from "@/modules/ged/analyse";

// Les tâches de fond d'un pays, appelées par la cron (route /api/taches) ou
// à la main (pnpm echeancier) : relances et dépassements de délais, analyses
// antivirus restées en attente, envois abandonnés. Rejouables sans effet de
// bord : chaque tâche ne traite que ce qui reste à faire.

export type Bilan = {
  pays: CodePays;
  jour: string;
  echeancier: { faites: number; sansObjet: number };
  antivirus: Record<string, number>;
  envoisNettoyes: number;
};

export async function executerTaches(pays: CodePays, maintenant = new Date()): Promise<Bilan> {
  const sql = base(pays);
  const s3 = stockage(pays);
  const jour = aujourdhui(maintenant, PAYS[pays].fuseau);
  const echeancier = await traiterEcheancier(sql, jour);
  const antivirus = await analyserEnAttente(sql, s3, reglageAntivirus(configPays(pays).antivirus));
  const envoisNettoyes = await nettoyerEnvois(sql, s3);
  return { pays, jour, echeancier, antivirus, envoisNettoyes };
}
