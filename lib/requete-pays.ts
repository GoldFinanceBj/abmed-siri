import "server-only";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { paysDeLHote, PAYS, type CodePays, type Pays } from "@/lib/pays";

// Le pays de la requête en cours, d'après son hôte. Un hôte inconnu ne mène
// nulle part (404) : aucune donnée n'est atteinte sans pays.

export async function paysCourant(): Promise<{ pays: CodePays; infos: Pays; origine: string }> {
  const h = await headers();
  const r = paysDeLHote(h.get("host"));
  if (!r) notFound();
  return { pays: r.pays, infos: PAYS[r.pays], origine: r.origine };
}

export function paysDeLaRequete(requete: Request): { pays: CodePays; origine: string } | null {
  return paysDeLHote(requete.headers.get("host"));
}
