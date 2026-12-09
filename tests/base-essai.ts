import postgres from "postgres";
import { ouvrirBase, type Sql } from "@/lib/base";
import { migrer } from "@/scripts/migrer";

// Bases d'essai : recréées à chaque fichier de test, migrations rejouées.
// ESSAI_PG_URL désigne la base d'administration du serveur Postgres d'essai
// (docker compose : postgres://postgres:postgres@127.0.0.1:54329/postgres).
// Sans elle, les tests d'intégration sont sautés.

export const ESSAI_PG_URL = process.env.ESSAI_PG_URL;

export function urlBase(nom: string): string {
  const u = new URL(ESSAI_PG_URL!);
  u.pathname = `/${nom}`;
  return u.toString();
}

export async function baseEssai(nom: string): Promise<Sql> {
  if (!/^siri_essai_[a-z0-9_]+$/.test(nom)) throw new Error(`Nom de base d'essai refusé : ${nom}`);
  const admin = postgres(ESSAI_PG_URL!, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop database if exists ${nom} with (force)`);
    await admin.unsafe(`create database ${nom}`);
  } finally {
    await admin.end();
  }
  await migrer(urlBase(nom));
  return ouvrirBase(urlBase(nom), `essai-${nom}`, 3);
}
