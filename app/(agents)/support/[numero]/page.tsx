import { PageDemande } from "@/composants/support/pages";

export const metadata = { title: "Demande de support · SIRI" };

export default async function DemandeAgent({ params, searchParams }: { params: Promise<{ numero: string }>; searchParams: Promise<{ fait?: string }> }) {
  return <PageDemande espace="agents" numero={(await params).numero} fait={(await searchParams).fait} />;
}
