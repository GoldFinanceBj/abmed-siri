import { z } from "zod";
import { contexteApi, enReponse, reponse } from "@/lib/api";
import { etatEnvoi } from "@/modules/ged/pieces";

// Où en est un envoi : morceaux déjà reçus (pour reprendre après une coupure).
export async function GET(requete: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await contexteApi(requete, false);
  if (ctx instanceof Response) return ctx;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return reponse(404, "Introuvable.");
  try {
    return Response.json(await etatEnvoi(ctx, id.data), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
