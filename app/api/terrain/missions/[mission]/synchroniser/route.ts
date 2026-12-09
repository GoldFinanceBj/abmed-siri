import { contexteApi, enReponse, reponse } from "@/lib/api";
import { referenceDeSlug } from "@/modules/inspection/programmation";
import { synchroniser } from "@/modules/inspection/releve";

// Jalons, constats et signatures de la tablette, en une fois ; les conflits
// reviennent à la tablette pour être tranchés.
export async function POST(requete: Request, { params }: { params: Promise<{ mission: string }> }) {
  const ctx = await contexteApi(requete, true);
  if (ctx instanceof Response) return ctx;
  const reference = referenceDeSlug((await params).mission);
  if (!reference) return reponse(404, "Introuvable.");
  let corps: unknown;
  try {
    corps = await requete.json();
  } catch {
    return reponse(422, "Relevé illisible : rechargez la page en ligne.");
  }
  try {
    return Response.json(await synchroniser(ctx, reference, corps), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
