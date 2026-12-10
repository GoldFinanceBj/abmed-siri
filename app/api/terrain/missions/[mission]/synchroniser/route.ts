import { contexteApi, enReponse, reponse } from "@/lib/api";
import { PAYS } from "@/lib/pays";
import { produireApres } from "@/lib/produire-apres";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { referenceDeSlug } from "@/modules/inspection/programmation";
import { synchroniser } from "@/modules/inspection/releve";

// Jalons, constats, signatures, alertes et mesures conservatoires de la
// tablette, en une fois ; les conflits reviennent à la tablette pour être
// tranchés. Les procès-verbaux des mesures se produisent après la réponse.
export async function POST(requete: Request, { params }: { params: Promise<{ mission: string }> }) {
  const ctx = await contexteApi(requete, true);
  if (ctx instanceof Response) return ctx;
  const p = paysDeLaRequete(requete);
  if (!p) return reponse(404, "Introuvable.");
  const reference = referenceDeSlug((await params).mission);
  if (!reference) return reponse(404, "Introuvable.");
  let corps: unknown;
  try {
    corps = await requete.json();
  } catch {
    return reponse(422, "Relevé illisible : rechargez la page en ligne.");
  }
  try {
    const { documents, ...bilan } = await synchroniser({ ...ctx, pays: p.pays, origine: p.origine, fuseau: PAYS[p.pays].fuseau }, reference, corps);
    produireApres(p.pays, documents);
    return Response.json(bilan, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
