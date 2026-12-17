import "server-only";
import { after } from "next/server";
import { base } from "@/lib/base";
import { configPays, originePublique, type CodePays } from "@/lib/pays";
import { secretTaches } from "@/lib/secret-taches";
import { stockage } from "@/lib/stockage";
import { produireDocument } from "@/modules/documents/documents";
import { gotenberg } from "@/modules/documents/gotenberg";

/**
 * Produit les PDF après la réponse : le geste n'attend pas la conversion. Ce
 * qui échoue ici (service arrêté, délai) reste « en préparation » et la cron
 * (/api/taches) le reprend.
 *
 * Avec Gotenberg, la conversion part d'ici. Avec Chromium dans la fonction
 * (préproduction sur Vercel), elle est confiée à /api/documents/produire :
 * Chromium (plus de 70 Mo) n'est embarqué que dans cette route, pas dans
 * chaque page qui produit un document.
 */
export function produireApres(pays: CodePays, ids: readonly string[]) {
  if (!ids.length) return;
  const c = configPays(pays);
  if (c.gotenberg) {
    const adresse = c.gotenberg;
    after(async () => {
      const convertir = gotenberg(adresse);
      for (const id of ids) {
        await produireDocument(base(pays), stockage(pays), convertir, pays, id).catch((e) => console.error("[documents]", e));
      }
    });
    return;
  }
  const secret = secretTaches(pays);
  if (c.pdf !== "chromium" || !secret) return;
  after(async () => {
    try {
      const r = await fetch(`${originePublique(pays)}/api/documents/produire`, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: JSON.stringify({ ids }),
        signal: AbortSignal.timeout(240_000),
      });
      if (!r.ok) console.error("[documents] production confiée :", r.status);
    } catch (e) {
      console.error("[documents] production confiée :", e instanceof Error ? e.message : e);
    }
  });
}
