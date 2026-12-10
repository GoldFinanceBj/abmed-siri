import { NextResponse } from "next/server";
import { reponse } from "@/lib/api";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { adresseIp } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { stockage } from "@/lib/stockage";
import { sourceDuLot } from "@/modules/reprise/reprise";

// Fichier source d'un lot de reprise : lien signé d'une minute, journalisé.
export async function GET(requete: Request, { params }: { params: Promise<{ lot: string }> }) {
  const p = paysDeLaRequete(requete);
  const compte = await compteCourant();
  if (!p || !compte || compte.pays !== p.pays) return reponse(404, "Introuvable.");
  try {
    const url = await sourceDuLot(base(p.pays), stockage(p.pays), { compte, adresseIp: adresseIp(requete.headers) }, (await params).lot);
    return NextResponse.redirect(url, { status: 303, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  } catch (e) {
    if (e instanceof Introuvable) return reponse(404, "Introuvable.");
    throw e;
  }
}
