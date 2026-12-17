import "server-only";
import postgres from "postgres";
import { configPays, type CodePays } from "@/lib/pays";

// La base d'un pays, en SQL direct (Postgres standard : Supabase au départ,
// l'infrastructure du pays ensuite, par simple restauration). Seule porte vers
// les tables d'un pays, avec stockage(pays) pour les fichiers.

export type Sql = postgres.Sql<{ dateSeule: string }>;

const clients = new Map<CodePays, Sql>();

export function base(pays: CodePays): Sql {
  let c = clients.get(pays);
  if (!c) {
    const config = configPays(pays);
    c = ouvrirBase(config.baseUrl, `siri-${pays}`, config.baseConnexions);
    clients.set(pays, c);
  }
  return c;
}

/** Ouvre une connexion (aussi utilisé par les scripts et les tests, hors de Next). */
export function ouvrirBase(url: string, application: string, max = 5): Sql {
  return postgres(url, {
    max,
    idle_timeout: 20,
    connect_timeout: 10,
    // Compatible avec le pooler de Supabase en mode transaction.
    prepare: false,
    onnotice: () => {},
    connection: { application_name: application },
    transform: { undefined: null },
    types: {
      // Les dates saisies (type date) restent des chaînes AAAA-MM-JJ : pas de
      // fuseau, pas de décalage d'un jour.
      dateSeule: {
        to: 1082,
        from: [1082],
        serialize: (x: string) => x,
        parse: (x: string) => x,
      },
    },
  });
}

/**
 * Pour les scripts d'exploitation (migrations exceptées, réglages d'exemple,
 * vérification du journal) : la base d'un pays par sa seule adresse
 * ({PAYS}_BASE_URL), sans exiger le reste de la configuration (stockage,
 * Keycloak…), dont ils n'ont pas l'usage.
 */
export function baseDuScript(pays: CodePays, env: Record<string, string | undefined> = process.env): Sql {
  const url = env[`${pays.toUpperCase()}_BASE_URL`];
  if (!url) throw new Error(`${pays.toUpperCase()}_BASE_URL manquante.`);
  return ouvrirBase(url, `siri-${pays}-script`, 2);
}
