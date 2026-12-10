import { PageNouvelleDemande } from "@/composants/support/pages";

export const metadata = { title: "Nouvelle demande · SIRI" };

export default async function NouvelleDemandeAgent({ searchParams }: { searchParams: Promise<{ depuis?: string }> }) {
  return <PageNouvelleDemande espace="agents" depuis={(await searchParams).depuis} />;
}
