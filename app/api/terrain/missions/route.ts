import { contexteApi, enReponse } from "@/lib/api";
import { missionsATerrain } from "@/modules/inspection/releve";

// Missions que l'agent peut précharger sur sa tablette.
export async function GET(requete: Request) {
  const ctx = await contexteApi(requete, false);
  if (ctx instanceof Response) return ctx;
  try {
    return Response.json(await missionsATerrain(ctx.sql, ctx.compte, ctx.jour), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
