import "server-only";
import { isIP } from "node:net";

// Adresse du client. Sur Vercel, x-real-ip et x-forwarded-for sont réécrits par
// la plateforme : le client ne peut pas les imposer. Hors de Vercel (hébergement
// souverain, voir docs/07), ces en-têtes ne sont fiables que si le mandataire
// frontal les écrase — sinon le verrou par IP se contourne. À revoir en cas de
// changement d'hébergeur.
export function adresseIp(entetes: Headers): string | null {
  const brute =
    entetes.get("x-real-ip") ?? entetes.get("x-forwarded-for")?.split(",")[0] ?? null;
  const ip = brute?.trim() ?? "";
  return isIP(ip) ? ip : null;
}

// Refuse les requêtes de modification venues d'une autre origine.
export function memeOrigine(requete: Request): boolean {
  const origine = requete.headers.get("origin");
  if (!origine) return false;
  const hote = requete.headers.get("x-forwarded-host") ?? requete.headers.get("host");
  try {
    return new URL(origine).host === hote;
  } catch {
    return false;
  }
}
