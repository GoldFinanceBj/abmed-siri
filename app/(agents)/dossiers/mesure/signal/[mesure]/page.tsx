import { notFound, redirect } from "next/navigation";
import { exigerCompte, peutPrendreMesureAutorisation } from "@/lib/autorisation";
import { base } from "@/lib/base";
import { paysCourant } from "@/lib/requete-pays";
import { mesureATransmettre } from "@/modules/vigilance/signaux";

// Lien des notifications « suspension (ou retrait) demandée par un signal » :
// mène à « Prendre une mesure » sur l'AMM visée, la mesure du signal reprise.

export default async function MesureDuSignal({ params }: { params: Promise<{ mesure: string }> }) {
  const compte = await exigerCompte("agents");
  if (!peutPrendreMesureAutorisation(compte)) notFound();
  const { pays } = await paysCourant();
  const m = await mesureATransmettre(base(pays), (await params).mesure);
  if (!m) notFound();
  redirect(`/dossiers/mesure?autorisation=${m.autorisationId}&signal=${m.id}`);
}
