import { compteCourant, peutVoirTutelle } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { configPays, PAYS } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { pageMessage, reponsePdf } from "@/lib/reponse-pdf";
import { gotenberg } from "@/modules/documents/gotenberg";
import { produireRapport } from "@/modules/pilotage/rapport";

// Rapport trimestriel de la tutelle : le dernier trimestre terminé, ou la
// période demandée (?per=trimestre:2026-3). Ni agent ni dossier n'y figure.
export async function GET(requete: Request) {
  const p = paysDeLaRequete(requete);
  const compte = await compteCourant();
  if (!p || !compte || compte.pays !== p.pays) return pageMessage(401, "Votre session a expiré : reconnectez-vous, puis rouvrez les tableaux.", "/connexion");
  if (!peutVoirTutelle(compte)) return pageMessage(404, "Introuvable.", "/aujourdhui");
  const adresse = configPays(p.pays).gotenberg;
  if (!adresse) return pageMessage(503, "Le service de production des PDF n'est pas configuré : les tableaux restent consultables à l'écran.", "/pilotage/tutelle");
  try {
    const r = await produireRapport(base(p.pays), compte, {
      nature: "trimestriel",
      per: new URL(requete.url).searchParams.get("per"),
      pays: PAYS[p.pays],
      convertir: gotenberg(adresse),
      adresseIp: adresseIp(requete.headers),
    });
    return reponsePdf(r.pdf, r.nom);
  } catch (e) {
    console.error("[pilotage] rapport trimestriel", e);
    return pageMessage(503, "Le rapport n'a pas pu être produit : réessayez dans un instant.", "/pilotage/tutelle");
  }
}
