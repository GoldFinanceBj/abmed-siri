import { configPays, type CodePays } from "@/lib/pays";
import { chromium } from "@/modules/documents/chromium";
import { gotenberg, type Convertisseur } from "@/modules/documents/gotenberg";

// Le convertisseur HTML → PDF d'un pays : Gotenberg (installé dans le pays,
// PDF/A), ou Chromium dans la fonction (préproduction sur Vercel), ou aucun
// (les documents restent en préparation). Seuls les traitements qui
// produisent eux-mêmes des PDF l'importent : les routes de rapports,
// l'échéancier et /api/documents/produire (voir lib/produire-apres.ts).

export function convertisseurDuPays(pays: CodePays, delaiMs?: number): Convertisseur | null {
  const c = configPays(pays);
  if (c.gotenberg) return gotenberg(c.gotenberg, delaiMs);
  if (c.pdf === "chromium") return chromium({ delaiMs });
  return null;
}
