import { documentApi } from "@/modules/interfaces/passerelle";

// Le document OpenAPI 3.1 de l'API v1, sans jeton : il décrit, il ne sert aucune donnée.

export const dynamic = "force-dynamic";

export function GET(requete: Request) {
  return documentApi(requete);
}
