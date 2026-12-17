import { NextResponse } from "next/server";
import { base } from "@/lib/base";
import { paysDeLaRequete } from "@/lib/requete-pays";
import { tachesAutorisees } from "@/lib/secret-taches";
import { stockage } from "@/lib/stockage";
import { convertisseurDuPays } from "@/modules/documents/convertisseur";
import { produireDocument } from "@/modules/documents/documents";

// Production des PDF juste après un geste, quand le pays produit ses PDF avec
// Chromium dans la fonction (préproduction sur Vercel) : appelée par SIRI
// lui-même (lib/produire-apres.ts), avec le secret des tâches. Ainsi seule
// cette route, l'échéancier et les rapports embarquent Chromium, pas chaque
// page. Rejouable : un document déjà produit est laissé tel quel ; ce qui
// échoue reste « en préparation » et l'échéancier le reprend.

export const maxDuration = 300;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(requete: Request) {
  const p = paysDeLaRequete(requete);
  if (!p || !tachesAutorisees(requete, p.pays)) return new NextResponse(null, { status: 404 });
  const convertir = convertisseurDuPays(p.pays);
  if (!convertir) return new NextResponse(null, { status: 404 });
  const corps = (await requete.json().catch(() => null)) as { ids?: unknown } | null;
  const ids = Array.isArray(corps?.ids) ? corps.ids.filter((x): x is string => typeof x === "string" && ID.test(x)).slice(0, 50) : [];
  const issues: Record<string, string> = {};
  for (const id of ids) {
    issues[id] = await produireDocument(base(p.pays), stockage(p.pays), convertir, p.pays, id).catch((e) => {
      console.error("[documents]", e);
      return "erreur";
    });
  }
  return NextResponse.json({ issues }, { headers: { "cache-control": "no-store" } });
}
