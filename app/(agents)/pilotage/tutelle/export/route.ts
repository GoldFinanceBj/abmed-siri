import { reponse } from "@/lib/api";
import { compteCourant, peutVoirTutelle } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { PAYS } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { exporterVue } from "@/modules/pilotage/pilotage";

// Export tableur des tableaux de la tutelle : ni objet de dossier, ni nom d'agent.
export async function GET(requete: Request) {
  const p = paysDeLaRequete(requete);
  const compte = await compteCourant();
  if (!p || !compte || compte.pays !== p.pays || !peutVoirTutelle(compte)) return reponse(404, "Introuvable.");
  return exporterVue(base(p.pays), compte, {
    params: new URL(requete.url).searchParams,
    tutelle: true,
    agence: PAYS[p.pays].agence,
    fuseau: PAYS[p.pays].fuseau,
    adresseIp: adresseIp(requete.headers),
  });
}
