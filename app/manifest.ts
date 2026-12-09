import type { MetadataRoute } from "next";

// Application installable sur la tablette de l'inspecteur : elle s'ouvre sur
// le relevé de terrain, qui fonctionne sans réseau.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "SIRI · Relevé de terrain",
    short_name: "SIRI Terrain",
    description: "Relevé d'inspection hors connexion : grilles, photos, signatures, synchronisation.",
    lang: "fr",
    start_url: "/terrain",
    scope: "/terrain",
    display: "standalone",
    orientation: "any",
    background_color: "#f3f5f2",
    theme_color: "#12505e",
    icons: [
      { src: "/icones/siri-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icones/siri-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icones/siri-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
