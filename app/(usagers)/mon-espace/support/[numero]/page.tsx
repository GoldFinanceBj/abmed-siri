import { PageDemande } from "@/composants/support/pages";

export const metadata = { title: "Demande de support · SIRI" };

export default async function DemandeUsager({ params, searchParams }: { params: Promise<{ numero: string }>; searchParams: Promise<{ fait?: string }> }) {
  return <PageDemande espace="usagers" numero={(await params).numero} fait={(await searchParams).fait} />;
}
