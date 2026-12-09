import { after } from "next/server";
import { z } from "zod";
import { contexteApi, enReponse, reponse } from "@/lib/api";
import { analyserVersion } from "@/modules/ged/analyse";
import { finaliserEnvoi } from "@/modules/ged/pieces";

// Assemblage d'un gros fichier : jusqu'à 1 Gio relu et réécrit par le serveur.
export const maxDuration = 300;

// Termine l'envoi : la version est créée, puis analysée par l'antivirus
// juste après la réponse (l'échéancier reprend ce qui n'a pas abouti).
export async function POST(requete: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await contexteApi(requete, true);
  if (ctx instanceof Response) return ctx;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return reponse(404, "Introuvable.");
  try {
    const v = await finaliserEnvoi(ctx, id.data);
    after(async () => {
      try {
        await analyserVersion(ctx.sql, ctx.stockage, ctx.antivirus, v.versionId);
      } catch (e) {
        console.error("[antivirus]", e);
      }
    });
    return Response.json(v, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
