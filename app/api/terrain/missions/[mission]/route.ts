import { contexteApi, enReponse, reponse } from "@/lib/api";
import { referenceDeSlug } from "@/modules/inspection/programmation";
import { paquetMission } from "@/modules/inspection/releve";

// Préchargement : tout ce qu'il faut pour relever hors connexion (journalisé).
export async function GET(requete: Request, { params }: { params: Promise<{ mission: string }> }) {
  const ctx = await contexteApi(requete, false);
  if (ctx instanceof Response) return ctx;
  const reference = referenceDeSlug((await params).mission);
  if (!reference) return reponse(404, "Introuvable.");
  try {
    return Response.json(await paquetMission(ctx, reference), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
