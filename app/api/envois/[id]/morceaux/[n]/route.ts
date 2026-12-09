import { z } from "zod";
import { contexteApi, enReponse, reponse } from "@/lib/api";
import { recevoirMorceau } from "@/modules/ged/pieces";
import { TAILLE_MORCEAU } from "@/modules/ged/regles";

// Un morceau du fichier (4 Mio au plus), avec son empreinte SHA-256 en en-tête.
export async function PUT(requete: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
  const ctx = await contexteApi(requete, true);
  if (ctx instanceof Response) return ctx;
  const { id, n } = await params;
  const idOk = z.uuid().safeParse(id);
  if (!idOk.success || !/^\d{1,6}$/.test(n)) return reponse(404, "Introuvable.");
  const annonce = Number(requete.headers.get("content-length") ?? "0");
  if (annonce > TAILLE_MORCEAU) return reponse(413, "Morceau trop gros : rechargez la page, puis reprenez l'envoi.");
  const corps = new Uint8Array(await requete.arrayBuffer());
  if (corps.length > TAILLE_MORCEAU) return reponse(413, "Morceau trop gros : rechargez la page, puis reprenez l'envoi.");
  try {
    await recevoirMorceau(ctx, idOk.data, Number(n), corps, requete.headers.get("x-sha256") ?? "");
    return new Response(null, { status: 204 });
  } catch (e) {
    return enReponse(e);
  }
}
