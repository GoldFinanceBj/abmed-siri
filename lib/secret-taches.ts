import "server-only";
import { timingSafeEqual } from "node:crypto";
import type { CodePays } from "@/lib/pays";

// Secret des tâches de fond d'un pays ({PAYS}_CRON_SECRET, 32 caractères au
// moins), envoyé en « Authorization: Bearer … » par la cron et par SIRI
// lui-même (production des PDF, lib/produire-apres.ts). Sans secret
// configuré, les routes qui l'exigent n'existent pas.

export function secretTaches(pays: CodePays): string | null {
  const s = process.env[`${pays.toUpperCase()}_CRON_SECRET`];
  return s && s.length >= 32 ? s : null;
}

export function tachesAutorisees(requete: Request, pays: CodePays): boolean {
  const secret = secretTaches(pays);
  if (!secret) return false;
  const a = Buffer.from(requete.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}
