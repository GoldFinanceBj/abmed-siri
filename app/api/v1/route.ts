import { accueilApi } from "@/modules/interfaces/passerelle";

// API v1 (TEC-07) : l'accueil, sans jeton. La passerelle est dans
// modules/interfaces/passerelle.ts ; les points dans modules/interfaces/api-v1.ts.

export const dynamic = "force-dynamic";

export function GET(requete: Request) {
  return accueilApi(requete);
}
