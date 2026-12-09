import { PageDossier } from "@/composants/dossier/page-dossier";

export async function generateMetadata({ params }: { params: Promise<{ numero: string }> }) {
  return { title: `${(await params).numero} · SIRI` };
}

export default async function MonDossier({ params }: { params: Promise<{ numero: string }> }) {
  const { numero } = await params;
  return <PageDossier vue="usager" numero={numero} />;
}
