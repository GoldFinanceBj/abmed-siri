import type { Metadata } from "next";
import { cookies } from "next/headers";
import { MesureAudience } from "@/composants/mesure-audience";
import "./styles/jetons.css";
import "./styles/systeme.css";
import "./styles/ecrans.css";
import "./styles/produit.css";

// Charte de la maquette validée (SIRI Design System), polices servies par la
// plateforme (public/polices, licence OFL) : aucune requête vers l'extérieur.

export const metadata: Metadata = {
  title: "SIRI",
  description: "Système d'information de régulation intégré",
  robots: { index: false, follow: false },
};

export default async function RacineLayout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get("siri_theme")?.value === "sombre" ? "sombre" : "clair";
  return (
    <html lang="fr" data-theme={theme}>
      <head>
        <link rel="preload" href="/polices/ibm-plex-sans-latin-400-normal.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/polices/ibm-plex-serif-latin-500-normal.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body className={theme === "sombre" ? "sombre" : undefined}>
        <div className="app" data-theme={theme}>
          {children}
        </div>
        <MesureAudience />
      </body>
    </html>
  );
}
