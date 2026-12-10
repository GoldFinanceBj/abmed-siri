import { reponse } from "@/lib/api";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { aujourdhui } from "@/lib/format";
import { PAYS } from "@/lib/pays";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { disposition } from "@/lib/stockage";
import { rapportDuLot } from "@/modules/reprise/reprise";

// Rapport d'un lot de reprise (CSV) : chaque ligne, son sort et ses anomalies.
export async function GET(requete: Request, { params }: { params: Promise<{ lot: string }> }) {
  const p = paysDeLaRequete(requete);
  const compte = await compteCourant();
  if (!p || !compte || compte.pays !== p.pays) return reponse(404, "Introuvable.");
  try {
    const r = await rapportDuLot(base(p.pays), compte, (await params).lot, aujourdhui(new Date(), PAYS[p.pays].fuseau));
    return new Response(r.contenu, {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": disposition(r.nom), "cache-control": "no-store" },
    });
  } catch (e) {
    if (e instanceof Introuvable) return reponse(404, "Introuvable.");
    throw e;
  }
}
