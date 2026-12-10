import { compteCourant, peutPiloter } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { aujourdhui } from "@/lib/format";
import { configPays, PAYS } from "@/lib/pays";
import { adresseIp } from "@/lib/requete";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { pageMessage, reponsePdf } from "@/lib/reponse-pdf";
import { gotenberg } from "@/modules/documents/gotenberg";
import { produirePreuves } from "@/modules/pilotage/rapport";

// Dossier de preuves GBT d'une année (?annee=2026), tous les indicateurs ou
// un seul (?i=SR03.04). Journalisé avec son empreinte.
export async function GET(requete: Request) {
  const p = paysDeLaRequete(requete);
  const compte = await compteCourant();
  if (!p || !compte || compte.pays !== p.pays) return pageMessage(401, "Votre session a expiré : reconnectez-vous, puis rouvrez les preuves GBT.", "/connexion");
  if (!peutPiloter(compte)) return pageMessage(404, "Introuvable.", "/aujourdhui");
  const q = new URL(requete.url).searchParams;
  const courante = Number(aujourdhui(new Date(), PAYS[p.pays].fuseau).slice(0, 4));
  const a = Number(q.get("annee") ?? courante);
  const annee = Number.isInteger(a) && a >= 2020 && a <= courante ? a : courante;
  const code = q.get("i");
  const adresse = configPays(p.pays).gotenberg;
  if (!adresse) return pageMessage(503, "Le service de production des PDF n'est pas configuré : les preuves restent consultables à l'écran.", "/pilotage/gbt");
  try {
    const r = await produirePreuves(base(p.pays), compte, { annee, code, pays: PAYS[p.pays], convertir: gotenberg(adresse), adresseIp: adresseIp(requete.headers) });
    if (!r) return pageMessage(404, "Cet indicateur n'existe pas.", "/pilotage/gbt");
    return reponsePdf(r.pdf, r.nom);
  } catch (e) {
    console.error("[pilotage] preuves GBT", e);
    return pageMessage(503, "Le dossier n'a pas pu être produit : réessayez dans un instant.", "/pilotage/gbt");
  }
}
