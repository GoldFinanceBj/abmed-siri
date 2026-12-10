import { reponse } from "@/lib/api";
import { compteCourant, peutReprendreDonnees } from "@/lib/autorisation";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { disposition } from "@/lib/stockage";
import { modeleCsv } from "@/modules/reprise/reprise";

// Modèle de fichier de reprise (?nature=amm | etablissements) : les en-têtes
// reconnus et une ligne d'exemple fictive.
export async function GET(requete: Request) {
  const p = paysDeLaRequete(requete);
  const compte = await compteCourant();
  if (!p || !compte || compte.pays !== p.pays || !peutReprendreDonnees(compte)) return reponse(404, "Introuvable.");
  const nature = new URL(requete.url).searchParams.get("nature") === "etablissements" ? "etablissements" : "amm";
  const m = modeleCsv(nature);
  return new Response(m.contenu, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": disposition(m.nom), "cache-control": "no-store" },
  });
}
