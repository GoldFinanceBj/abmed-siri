import { compteCourant, peutPiloter } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { configPays, PAYS } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { pageMessage, reponsePdf } from "@/lib/reponse-pdf";
import { gotenberg } from "@/modules/documents/gotenberg";
import { produireRapport } from "@/modules/pilotage/rapport";

// Rapport mensuel de pilotage (comité ad hoc) : le dernier mois terminé, ou
// la période demandée (?per=mois:2026-11). Journalisé avec son empreinte.
export async function GET(requete: Request) {
  const p = paysDeLaRequete(requete);
  const compte = await compteCourant();
  if (!p || !compte || compte.pays !== p.pays) return pageMessage(401, "Votre session a expiré : reconnectez-vous, puis rouvrez le pilotage.", "/connexion");
  if (!peutPiloter(compte)) return pageMessage(404, "Introuvable.", "/aujourdhui");
  const adresse = configPays(p.pays).gotenberg;
  if (!adresse) return pageMessage(503, "Le service de production des PDF n'est pas configuré : le tableau de pilotage reste consultable à l'écran.", "/pilotage");
  try {
    const r = await produireRapport(base(p.pays), compte, {
      nature: "mensuel",
      per: new URL(requete.url).searchParams.get("per"),
      pays: PAYS[p.pays],
      convertir: gotenberg(adresse),
      adresseIp: adresseIp(requete.headers),
    });
    return reponsePdf(r.pdf, r.nom);
  } catch (e) {
    console.error("[pilotage] rapport mensuel", e);
    return pageMessage(503, "Le rapport n'a pas pu être produit : réessayez dans un instant.", "/pilotage");
  }
}
