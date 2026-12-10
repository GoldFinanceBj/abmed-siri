import { notFound } from "next/navigation";
import { EcranPilotage } from "@/composants/pilotage/ecran";
import type { Params } from "@/composants/referentiels/commun";
import { exigerCompte, peutPiloter } from "@/lib/autorisation";

// Pilotage (TRA-05, TRA-06, INS-13, OF-12, GBT SR03.02) : délais, volumes et
// retards par fonction, procédure, étape, service et agent.

export const metadata = { title: "Pilotage · SIRI" };

export default async function Pilotage({ searchParams }: { searchParams: Promise<Params> }) {
  const compte = await exigerCompte("agents");
  if (!peutPiloter(compte)) notFound();
  return <EcranPilotage compte={compte} tutelle={false} params={await searchParams} />;
}
