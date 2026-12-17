import { NextResponse } from "next/server";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { tachesAutorisees } from "@/lib/secret-taches";
import { executerTaches } from "@/modules/echeancier/taches";

// Point d'entrée de la cron (GitHub Actions en préproduction, cron système
// une fois hébergé dans le pays) : relances et dépassements, analyses
// antivirus en attente, envois abandonnés, documents en préparation. Sans
// session : protégé par un secret propre au pays (BJ_CRON_SECRET), envoyé en
// « Authorization: Bearer … ». Sans secret configuré, la route n'existe pas.

export const maxDuration = 300;

export async function GET(requete: Request) {
  const p = paysDeLaRequete(requete);
  if (!p || !tachesAutorisees(requete, p.pays)) return new NextResponse(null, { status: 404 });
  const bilan = await executerTaches(p.pays);
  return NextResponse.json(bilan, { headers: { "cache-control": "no-store" } });
}
