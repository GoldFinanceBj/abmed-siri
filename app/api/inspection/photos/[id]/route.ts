import { NextResponse } from "next/server";
import { z } from "zod";
import { contexteApi } from "@/lib/api";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { urlPhotoReleve } from "@/modules/inspection/releve";

// Photo du relevé de terrain : droits de l'inspection et antivirus contrôlés,
// lecture journalisée, puis renvoi vers une URL signée de 60 secondes.

const echapper = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function page(status: number, message: string) {
  return new NextResponse(
    `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Photo</title>` +
      `<body style="font:16px/1.5 system-ui,sans-serif;padding:48px 24px;max-width:560px;margin:auto;color:#1d2422">` +
      `<p>${echapper(message)}</p><p><a href="/inspection/missions">Revenir aux missions</a></p></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

export async function GET(requete: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await contexteApi(requete, false);
  if (ctx instanceof Response) return page(ctx.status, "Votre session a expiré : reconnectez-vous, puis rouvrez la mission.");
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return page(404, "Cette photo n'existe pas ou ne vous est pas accessible.");
  try {
    const url = await urlPhotoReleve(ctx, id.data);
    return NextResponse.redirect(url, { status: 303, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  } catch (e) {
    if (e instanceof Introuvable) return page(404, "Cette photo n'existe pas ou ne vous est pas accessible.");
    if (e instanceof ErreurMetier) return page(409, e.message);
    throw e;
  }
}
