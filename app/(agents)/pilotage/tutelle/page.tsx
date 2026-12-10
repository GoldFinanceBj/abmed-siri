import { notFound } from "next/navigation";
import { EcranPilotage } from "@/composants/pilotage/ecran";
import type { Params } from "@/composants/referentiels/commun";
import { exigerCompte, peutVoirTutelle } from "@/lib/autorisation";

// Tableaux de la tutelle (ACC-12, OF-12, STR-03) : le pilotage agrégé, en
// lecture seule, sans nom d'agent ni objet de dossier.

export const metadata = { title: "Tableaux de la tutelle · SIRI" };

export default async function Tutelle({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peutVoirTutelle(compte)) notFound();
  return <EcranPilotage compte={compte} tutelle params={await searchParams} />;
}
