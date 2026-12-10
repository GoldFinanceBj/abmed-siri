import { PageNouvelleDemande } from "@/composants/support/pages";

export const metadata = { title: "Nouvelle demande · SIRI" };

export default async function NouvelleDemandeUsager({ searchParams }: { searchParams: Promise<{ depuis?: string }> }) {
  return <PageNouvelleDemande espace="usagers" depuis={(await searchParams).depuis} />;
}
