import { servirApi } from "@/modules/interfaces/passerelle";

export const dynamic = "force-dynamic";

export function GET(requete: Request) {
  return servirApi(requete, "/etablissements");
}
