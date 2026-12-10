import { servirApi } from "@/modules/interfaces/passerelle";

export const dynamic = "force-dynamic";

export async function GET(requete: Request, { params }: { params: Promise<{ id: string }> }) {
  return servirApi(requete, "/etablissements/{id}", (await params).id);
}
