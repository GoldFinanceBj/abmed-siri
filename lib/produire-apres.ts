import "server-only";
import { after } from "next/server";
import { base } from "@/lib/base";
import { configPays, type CodePays } from "@/lib/pays";
import { stockage } from "@/lib/stockage";
import { produireDocument } from "@/modules/documents/documents";
import { gotenberg } from "@/modules/documents/gotenberg";

/**
 * Produit les PDF après la réponse : le geste n'attend pas Gotenberg. Ce qui
 * échoue ici (service arrêté, délai) reste « en préparation » et la cron
 * (/api/taches) le reprend.
 */
export function produireApres(pays: CodePays, ids: readonly string[]) {
  const adresse = configPays(pays).gotenberg;
  if (!ids.length || !adresse) return;
  after(async () => {
    const convertir = gotenberg(adresse);
    for (const id of ids) {
      await produireDocument(base(pays), stockage(pays), convertir, pays, id).catch((e) => console.error("[documents]", e));
    }
  });
}
