import type { NextConfig } from "next";

const dev = process.env.NODE_ENV !== "production";

// Le navigateur ne parle qu'à SIRI : aucune autre origine n'est autorisée.
// 'unsafe-inline' pour les scripts : Next.js injecte ses données d'hydratation
// en ligne (à remplacer par des nonces, point ouvert hérité du SIRI de la mission).
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self'${dev ? " ws:" : ""}`,
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

const SECURITE = [
  { key: "Content-Security-Policy", value: CSP },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(self), payment=()" },
];

// Chromium sans serveur (PDF en préproduction, modules/documents/chromium.ts)
// et polices des gabarits : seulement dans les routes qui produisent des PDF,
// pas dans chaque page (plus de 70 Mo).
const CHROMIUM = [
  "./node_modules/@sparticuz/chromium/bin/**",
  "./node_modules/.pnpm/@sparticuz+chromium@*/node_modules/@sparticuz/chromium/bin/**",
  "./modules/documents/polices/**",
];
const ROUTES_PDF = [
  "/api/taches",
  "/api/documents/produire",
  "/api/modeles/\\[code\\]/essai",
  "/pilotage/rapport",
  "/pilotage/tutelle/rapport",
  "/pilotage/gbt/export",
];

const config: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  images: { unoptimized: true },
  outputFileTracingIncludes: Object.fromEntries(ROUTES_PDF.map((r) => [r, CHROMIUM])),
  async headers() {
    return [{ source: "/:chemin*", headers: SECURITE }];
  },
};

export default config;
