import "server-only";

// Pilotage : données lues en base (trajets, catalogue des procédures, jours
// fériés) et export tableur de la vue. Les droits se vérifient avant
// (lib/autorisation.ts : peutPiloter, peutVoirTutelle).

import type { Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { csv } from "@/lib/csv";
import { aujourdhui, formatDate } from "@/lib/format";
import { journaliser } from "@/lib/journal";
import { feriesDuPays } from "@/modules/circuits/corbeille";
import { lireFiltres, type Contexte, type Procedure, type Trajet } from "@/modules/pilotage/regles";
import { catalogue, trajets } from "@/modules/pilotage/sources";
import { construireVue, lignesExport } from "@/modules/pilotage/vue";

export async function donneesPilotage(sql: Sql, fuseau: string, maintenant = new Date()): Promise<{ trajets: Trajet[]; catalogue: Procedure[]; contexte: Contexte }> {
  const [l, cat, feries] = await Promise.all([trajets(sql, fuseau), catalogue(sql), feriesDuPays(sql)]);
  return { trajets: l, catalogue: cat, contexte: { jour: aujourdhui(maintenant, fuseau), maintenant: maintenant.getTime(), feries } };
}

/**
 * La vue filtrée en tableur (CSV pour Excel) : un dossier par ligne, ou un
 * passage par ligne quand la vue porte sur des étapes. Journalisé (export).
 */
export async function exporterVue(
  sql: Sql,
  compte: Compte,
  o: { params: URLSearchParams; tutelle: boolean; agence: string; fuseau: string; adresseIp: string | null },
): Promise<Response> {
  const { trajets: l, catalogue: cat, contexte } = await donneesPilotage(sql, o.fuseau);
  const f = lireFiltres(Object.fromEntries(o.params), o.tutelle);
  const v = construireVue(l, cat, f, contexte, { tutelle: o.tutelle, agence: o.agence });
  const { entete, lignes } = lignesExport(v, contexte, formatDate);
  const nom = ["pilotage", o.tutelle ? "tutelle" : "", v.f.fn, v.f.pr, v.f.et, v.per.code.replace(":", "-"), contexte.jour]
    .filter(Boolean)
    .join("_")
    .replace(/[^a-z0-9_-]+/gi, "-");
  await journaliser(sql, {
    action: "export",
    compteId: compte.id,
    entite: "pilotage",
    adresseIp: o.adresseIp,
    details: { tutelle: o.tutelle, filtres: v.f, lignes: lignes.length, unite: v.m.unite },
  });
  return new Response(csv(entete, lignes), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${nom}.csv"`,
      "cache-control": "no-store",
    },
  });
}
