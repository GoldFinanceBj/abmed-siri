import { reponse } from "@/lib/api";
import { compteCourant, peutPiloter } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { PAYS } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { exporterVue } from "@/modules/pilotage/pilotage";

// Export tableur de la vue de pilotage (mêmes filtres que l'écran).
export async function GET(requete: Request) {
  const p = paysDeLaRequete(requete);
  const compte = await compteCourant();
  if (!p || !compte || compte.pays !== p.pays || !peutPiloter(compte)) return reponse(404, "Introuvable.");
  return exporterVue(base(p.pays), compte, {
    params: new URL(requete.url).searchParams,
    tutelle: false,
    agence: PAYS[p.pays].agence,
    fuseau: PAYS[p.pays].fuseau,
    adresseIp: adresseIp(requete.headers),
  });
}
