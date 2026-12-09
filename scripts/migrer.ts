// Applique les migrations SQL numérotées (migrations/NNNN_nom.sql) à la base
// d'un pays, dans l'ordre, chacune dans sa transaction. Une migration déjà
// appliquée ne se modifie plus : son empreinte est vérifiée à chaque passage.
//
//   pnpm migrer -- --pays bj          (lit BJ_BASE_URL)
//   pnpm migrer -- --url postgres://… (base désignée directement : tests, CI)
//   pnpm migrer -- --pays bj --essai  (liste ce qui serait appliqué, sans rien faire)

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";

const DOSSIER = join(import.meta.dirname, "..", "migrations");

export type Migration = { nom: string; sql: string; empreinte: string };

export function lireMigrations(dossier = DOSSIER): Migration[] {
  return readdirSync(dossier)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((nom) => {
      const sql = readFileSync(join(dossier, nom), "utf8");
      return { nom, sql, empreinte: createHash("sha256").update(sql).digest("hex") };
    });
}

export async function migrer(url: string, options: { essai?: boolean; journal?: (m: string) => void } = {}): Promise<string[]> {
  const dire = options.journal ?? (() => {});
  const sql = postgres(url, { max: 1, onnotice: () => {}, prepare: false });
  const appliquees: string[] = [];
  try {
    await sql`select pg_advisory_lock(hashtext('siri.migrations'))`;
    await sql`create table if not exists migration_appliquee (
      nom text primary key,
      empreinte text not null,
      appliquee_le timestamptz not null default now())`;
    await sql`alter table migration_appliquee enable row level security`;
    const faites = new Map((await sql<{ nom: string; empreinte: string }[]>`select nom, empreinte from migration_appliquee`).map((r) => [r.nom, r.empreinte]));
    for (const m of lireMigrations()) {
      const deja = faites.get(m.nom);
      if (deja) {
        if (deja !== m.empreinte) {
          throw new Error(`${m.nom} a été modifiée après avoir été appliquée : écrire une nouvelle migration.`);
        }
        continue;
      }
      if (options.essai) {
        dire(`à appliquer : ${m.nom}`);
        appliquees.push(m.nom);
        continue;
      }
      await sql.begin(async (tx) => {
        await tx.unsafe(m.sql);
        await tx`insert into migration_appliquee (nom, empreinte) values (${m.nom}, ${m.empreinte})`;
      });
      dire(`appliquée : ${m.nom}`);
      appliquees.push(m.nom);
    }
    await sql`select pg_advisory_unlock(hashtext('siri.migrations'))`;
  } finally {
    await sql.end();
  }
  return appliquees;
}

if (import.meta.main) {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const valeur = (nom: string) => {
    const i = args.indexOf(nom);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const pays = valeur("--pays");
  const url = valeur("--url") ?? (pays ? process.env[`${pays.toUpperCase()}_BASE_URL`] : undefined);
  if (!url) {
    console.error("Indiquer --pays bj (avec BJ_BASE_URL) ou --url postgres://…");
    process.exit(2);
  }
  migrer(url, { essai: args.includes("--essai"), journal: (m) => console.log(m) })
    .then((l) => console.log(l.length ? `${l.length} migration(s).` : "Base à jour."))
    .catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
