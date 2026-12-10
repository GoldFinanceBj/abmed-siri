import { after } from "next/server";
import { contexteApi, enReponse, reponse } from "@/lib/api";
import { referenceDeSlug } from "@/modules/inspection/programmation";
import { analyserFichierReleve, deposerFichier } from "@/modules/inspection/releve";
import { TAILLE_MAX_PHOTO } from "@/modules/inspection/releve-regles";

// Une photo ou une signature de la tablette, par requête (multipart :
// « meta » en JSON, « fichier »). Idempotent : un envoi repris ne crée pas de
// doublon. Analysé par l'antivirus juste après la réponse.
export async function POST(requete: Request, { params }: { params: Promise<{ mission: string }> }) {
  const ctx = await contexteApi(requete, true);
  if (ctx instanceof Response) return ctx;
  const reference = referenceDeSlug((await params).mission);
  if (!reference) return reponse(404, "Introuvable.");
  if (Number(requete.headers.get("content-length") ?? 0) > TAILLE_MAX_PHOTO + 64 * 1024) return reponse(413, "Fichier trop lourd : 4 Mo au plus.");
  let meta: unknown, octets: Uint8Array;
  try {
    const f = await requete.formData();
    const m = f.get("meta"), x = f.get("fichier");
    if (typeof m !== "string" || !(x instanceof Blob)) return reponse(422, "Envoi incomplet : il sera repris à la prochaine synchronisation.");
    meta = JSON.parse(m);
    octets = new Uint8Array(await x.arrayBuffer());
  } catch {
    return reponse(422, "Envoi illisible : il sera repris à la prochaine synchronisation.");
  }
  try {
    const r = await deposerFichier(ctx, reference, meta, octets);
    if (!r.deja) {
      after(async () => {
        try {
          await analyserFichierReleve(ctx.sql, ctx.stockage, ctx.antivirus, r.id);
        } catch (e) {
          console.error("[antivirus]", e);
        }
      });
    }
    return Response.json(r, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
