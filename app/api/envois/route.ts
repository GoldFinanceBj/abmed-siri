import { z } from "zod";
import { contexteApi, enReponse, reponse } from "@/lib/api";
import { ouvrirEnvoi } from "@/modules/ged/pieces";

// Ouvre l'envoi d'un fichier (nouvelle pièce ou nouvelle version d'une pièce).
const schema = z.object({
  numero: z.string().regex(/^[A-Z]{2,10}-\d{4}-\d{5,}$/),
  pieceId: z.uuid().optional(),
  libelle: z.string().max(300).optional(),
  visibilite: z.enum(["dossier", "interne"]).optional(),
  nom: z.string().min(1).max(1000),
  taille: z.number().int().positive(),
});

export async function POST(requete: Request) {
  const ctx = await contexteApi(requete, true);
  if (ctx instanceof Response) return ctx;
  const p = schema.safeParse(await requete.json().catch(() => null));
  if (!p.success) return reponse(400, "Demande incomplète : rechargez la page, puis recommencez.");
  try {
    return Response.json(await ouvrirEnvoi(ctx, p.data), { status: 201, headers: { "cache-control": "no-store" } });
  } catch (e) {
    return enReponse(e);
  }
}
