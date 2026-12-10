import { Terrain } from "@/composants/terrain/terrain";
import { exigerCompte } from "@/lib/autorisation";

// Relevé de terrain : la page ne porte aucune donnée (elle est gardée par le
// service worker pour s'ouvrir sans réseau) ; tout vient de la tablette,
// chiffré, ou des API du terrain, qui contrôlent les droits.

export const metadata = { title: "Relevé de terrain · SIRI" };

export default async function PageTerrain() {
  await exigerCompte("agents");
  return <Terrain production={process.env.NODE_ENV === "production"} />;
}
