import { NextResponse } from "next/server";
import { contexteApi, enReponse } from "@/lib/api";
import { fichierMessage } from "@/modules/vigilance/e2b";

// Le fichier d'un message E2B, tel qu'écrit ou reçu : le lot (?f=lot) ou son
// accusé de réception (?f=accuse). Réservé à qui échange avec VigiFlow ;
// chaque téléchargement est journalisé.

export async function GET(requete: Request, { params }: { params: Promise<{ message: string }> }) {
  const c = await contexteApi(requete, false);
  if (c instanceof NextResponse) return c;
  const quoi = new URL(requete.url).searchParams.get("f") === "accuse" ? "accuse" : "lot";
  try {
    const f = await fichierMessage(c, (await params).message, quoi);
    return new NextResponse(f.contenu, {
      headers: {
        "content-type": "application/xml; charset=utf-8",
        "content-disposition": `attachment; filename="${f.nom}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    return enReponse(e);
  }
}
