import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { executerTaches } from "@/modules/echeancier/taches";

// Point d'entrée de la cron (Vercel Cron, puis cron système une fois hébergé
// dans le pays) : relances et dépassements, analyses antivirus en attente,
// envois abandonnés. Sans session : protégé par un secret propre au pays
// (BJ_CRON_SECRET), envoyé en « Authorization: Bearer … ». Sans secret
// configuré, la route n'existe pas.

export const maxDuration = 300;

function secretValable(recu: string | null, attendu: string): boolean {
  const a = Buffer.from(recu ?? "");
  const b = Buffer.from(`Bearer ${attendu}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(requete: Request) {
  const p = paysDeLaRequete(requete);
  const secret = p ? process.env[`${p.pays.toUpperCase()}_CRON_SECRET`] : undefined;
  if (!p || !secret || secret.length < 32) return new NextResponse(null, { status: 404 });
  if (!secretValable(requete.headers.get("authorization"), secret)) return new NextResponse(null, { status: 404 });
  const bilan = await executerTaches(p.pays);
  return NextResponse.json(bilan, { headers: { "cache-control": "no-store" } });
}
