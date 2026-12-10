import { notFound } from "next/navigation";
import { EcranGbt } from "@/composants/pilotage/gbt";
import type { Params } from "@/composants/referentiels/commun";
import { exigerCompte, peutPiloter } from "@/lib/autorisation";

// Preuves GBT (GBT SR02.02, SR03.02, SR03.04, SR05.07, SR09.08, offre § 2.5 et
// indicateur 39) : ce que SIRI prouve seul, ce qui manque, pièces versées.

export const metadata = { title: "Preuves GBT · SIRI" };

export default async function PreuvesGbt({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peutPiloter(compte)) notFound();
  return <EcranGbt compte={compte} params={await searchParams} />;
}
