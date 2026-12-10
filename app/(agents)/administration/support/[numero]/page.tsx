import { PageDemande } from "@/composants/support/pages";

export const metadata = { title: "Demande de support · SIRI" };

export default async function DemandeSupport({ params }: { params: Promise<{ numero: string }> }) {
  return <PageDemande espace="agents" numero={(await params).numero} admin />;
}
