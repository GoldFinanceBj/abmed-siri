import { PageDossier } from "@/composants/dossier/page-dossier";

export async function generateMetadata({ params }: { params: Promise<{ numero: string }> }) {
  return { title: `${(await params).numero} · SIRI` };
}

export default async function Dossier({
  params,
  searchParams,
}: {
  params: Promise<{ numero: string }>;
  searchParams: Promise<{ o?: string }>;
}) {
  const [{ numero }, { o }] = await Promise.all([params, searchParams]);
  return <PageDossier vue="agent" numero={numero} onglet={o} />;
}
