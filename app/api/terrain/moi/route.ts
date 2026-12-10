import { contexteApi } from "@/lib/api";
import { peut } from "@/lib/autorisation";

// Qui tient la tablette : la page du terrain, gardée hors connexion, ne porte
// aucune donnée personnelle ; elle la demande ici quand le réseau est là.
export async function GET(requete: Request) {
  const ctx = await contexteApi(requete, false);
  if (ctx instanceof Response) return ctx;
  const c = ctx.compte;
  return Response.json(
    { id: c.id, nom: [c.prenom, c.nom].filter(Boolean).join(" "), inspecteur: c.espace === "agents" && peut(c, "inspection.inspecter") },
    { headers: { "cache-control": "no-store" } },
  );
}
