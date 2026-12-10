import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { PAYS } from "@/lib/pays";
import { memeOrigine } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { lireSessionPour } from "@/lib/session";
import { gabarit, lireMesure } from "@/modules/support/regles";
import { compterVue } from "@/modules/support/support";

// Mesure d'audience (TEC-16), appelée par chaque page (navigator.sendBeacon) :
// un compteur de plus pour le jour, l'espace et le gabarit de l'écran. Ni
// cookie posé, ni compte, ni adresse IP, ni navigateur gardés ; la session
// n'est lue que pour savoir si la vue vient d'un agent, d'un usager ou du
// public. Toujours 204 : la page n'attend rien.

const VIDE = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

export async function POST(requete: Request): Promise<Response> {
  const p = paysDeLaRequete(requete);
  if (!p || !memeOrigine(requete)) return VIDE();
  const longueur = Number(requete.headers.get("content-length") ?? 0);
  if (longueur > 1024) return VIDE();
  let corps: unknown;
  try {
    corps = JSON.parse((await requete.text()).slice(0, 1024));
  } catch {
    return VIDE();
  }
  const m = lireMesure(corps);
  const g = m ? gabarit(m.chemin) : null;
  if (!m || !g) return VIDE();
  try {
    const session = await lireSessionPour(p.pays);
    await compterVue(base(p.pays), aujourdhui(new Date(), PAYS[p.pays].fuseau), session?.espace ?? "public", g, m.duree);
  } catch (e) {
    console.error("[usages]", e);
  }
  return VIDE();
}
