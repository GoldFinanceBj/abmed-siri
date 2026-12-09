import { NextResponse } from "next/server";
import { z } from "zod";
import { contexteApi } from "@/lib/api";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { originePublique } from "@/lib/pays";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { preparerTelechargementDocument } from "@/modules/documents/gestes";

// Téléchargement d'un document produit par SIRI : droits contrôlés, lecture
// journalisée, puis renvoi vers une URL signée de 60 secondes. Ouvert par un
// lien : un refus s'affiche en page, avec un retour au dossier.

const echapper = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function page(status: number, message: string, retour: string) {
  return new NextResponse(
    `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Téléchargement</title>` +
      `<body style="font:16px/1.5 system-ui,sans-serif;padding:48px 24px;max-width:560px;margin:auto;color:#1d2422">` +
      `<p>${echapper(message)}</p><p><a href="${echapper(retour)}">Revenir</a></p></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

export async function GET(requete: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await contexteApi(requete, false);
  if (ctx instanceof Response) return page(ctx.status, "Votre session a expiré : reconnectez-vous, puis rouvrez le dossier.", "/connexion");
  const accueil = ctx.compte.espace === "agents" ? "/dossiers" : "/mon-espace";
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return page(404, "Ce document n'existe pas ou ne vous est pas accessible.", accueil);
  try {
    const { pays } = paysDeLaRequete(requete)!;
    const { url } = await preparerTelechargementDocument({ ...ctx, pays, origine: originePublique(pays) }, id.data);
    return NextResponse.redirect(url, { status: 303, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  } catch (e) {
    if (e instanceof Introuvable) return page(404, "Ce document n'existe pas ou ne vous est pas accessible.", accueil);
    if (e instanceof ErreurMetier) return page(409, e.message, accueil);
    throw e;
  }
}
