import "server-only";
import { NextResponse } from "next/server";
import { compteCourant } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { ErreurMetier, Introuvable } from "@/lib/erreurs";
import { aujourdhui } from "@/lib/format";
import { configPays, PAYS } from "@/lib/pays";
import { adresseIp, memeOrigine } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { stockage } from "@/lib/stockage";
import { reglageAntivirus } from "@/modules/ged/analyse";
import type { Contexte } from "@/modules/ged/pieces";

// Contexte commun des routes d'API appelées par l'interface : pays de l'hôte,
// compte relu en base, contrôle d'origine sur toute écriture. Les réponses
// d'erreur sont en JSON { message }, une phrase qui dit quoi faire.

export type ContexteApi = Contexte & { antivirus: ReturnType<typeof reglageAntivirus> };

export const reponse = (status: number, message: string) =>
  NextResponse.json({ message }, { status, headers: { "cache-control": "no-store" } });

export async function contexteApi(requete: Request, ecriture: boolean): Promise<ContexteApi | NextResponse> {
  const p = paysDeLaRequete(requete);
  if (!p) return reponse(404, "Introuvable.");
  if (ecriture && !memeOrigine(requete)) return reponse(403, "Requête refusée : rechargez la page.");
  const compte = await compteCourant();
  if (!compte || compte.pays !== p.pays) return reponse(401, "Votre session a expiré. Reconnectez-vous.");
  return {
    sql: base(p.pays),
    stockage: stockage(p.pays),
    compte,
    jour: aujourdhui(new Date(), PAYS[p.pays].fuseau),
    adresseIp: adresseIp(requete.headers),
    antivirus: reglageAntivirus(configPays(p.pays).antivirus),
  };
}

/** Traduit un refus en réponse : 404 hors de ses droits (jamais 403), 422 pour un refus métier. */
export function enReponse(e: unknown): NextResponse {
  if (e instanceof Introuvable) return reponse(404, "Introuvable.");
  if (e instanceof ErreurMetier) return reponse(422, e.message);
  console.error("[api]", e);
  return reponse(500, "Une erreur est survenue : réessayez dans un instant.");
}
