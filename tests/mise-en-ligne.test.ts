import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lireConfigPays } from "@/lib/pays";
import { lireAdresseGotenberg } from "@/modules/documents/gotenberg";
import { reglageAntivirus } from "@/modules/ged/analyse";
import { lireAdresse } from "@/modules/ged/antivirus";
import { fichiersDeProduction, TRACES_DE_DEVELOPPEMENT } from "@/scripts/keycloak-production";
import { migrer } from "@/scripts/migrer";
import { ESSAI_PG_URL, urlBase } from "@/tests/base-essai";

// Mise en ligne : adresses des services joints par Internet (antivirus par un
// tunnel TLS à clé partagée, Gotenberg avec authentification), fichiers
// Keycloak de production, cohérence des fichiers du serveur, et défense en
// profondeur sur une base Supabase (migration 0044).

const RACINE = join(import.meta.dirname, "..");
const lire = (chemin: string) => readFileSync(join(RACINE, chemin), "utf8");
const CLE = "a".repeat(20) + "0123456789abcdef0123456789abcdef0123456789ab";

describe("adresse de l'antivirus", () => {
  it("lit l'adresse simple d'un réseau privé", () => {
    expect(lireAdresse("tcp://antivirus:3310")).toEqual({ hote: "antivirus", port: 3310 });
  });

  it("lit l'adresse du tunnel TLS : identité et clé partagée", () => {
    const a = lireAdresse(`tls-psk://siri:${CLE}@services.abmed-siri.amconseil.me:3311`);
    expect(a.hote).toBe("services.abmed-siri.amconseil.me");
    expect(a.port).toBe(3311);
    expect(a.psk?.identite).toBe("siri");
    expect(a.psk?.cle.equals(Buffer.from(CLE, "utf8"))).toBe(true);
  });

  it("refuse une adresse mal formée sans jamais citer la clé", () => {
    for (const mauvaise of [
      `tls-psk://siri:courte@services.exemple:3311`,
      `tls-psk://siri:${CLE}@services.exemple`,
      `tls://siri:${CLE}@services.exemple:3311`,
      `tls-psk://si ri:${CLE}@services.exemple:3311`,
    ]) {
      let message = "";
      try {
        lireAdresse(mauvaise);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/Adresse de l'antivirus invalide/);
      expect(message).not.toContain(CLE);
      expect(message).not.toContain("courte");
    }
  });
});

describe("adresse de Gotenberg", () => {
  it("sans identifiants : pas d'en-tête d'autorisation", () => {
    expect(lireAdresseGotenberg("http://127.0.0.1:3000")).toEqual({
      url: "http://127.0.0.1:3000/forms/chromium/convert/html",
      autorisation: null,
    });
  });

  it("avec identifiants : authentification de base, retirés de l'URL", () => {
    const g = lireAdresseGotenberg("https://siri:mot%2Bde%2Fpasse@services.abmed-siri.amconseil.me/");
    expect(g.url).toBe("https://services.abmed-siri.amconseil.me/forms/chromium/convert/html");
    expect(g.autorisation).toBe(`Basic ${Buffer.from("siri:mot+de/passe").toString("base64")}`);
  });
});

describe("configuration du pays en ligne", () => {
  const env = (sup: Record<string, string>) => ({
    BJ_BASE_URL: "postgres://postgres.ref:mdp@aws-1-eu-west-3.pooler.supabase.com:6543/postgres?sslmode=require",
    BJ_S3_ENDPOINT: "https://ref.storage.supabase.co/storage/v1/s3",
    BJ_S3_REGION: "eu-west-3",
    BJ_S3_BUCKET: "siri-bj",
    BJ_S3_CLE: "cle-s3",
    BJ_S3_SECRET: "secret-s3-essai",
    BJ_SESSION_SECRET: "s".repeat(48),
    BJ_OIDC_AGENTS_EMETTEUR: "https://connexion.abmed-siri.amconseil.me/realms/bj-agents",
    BJ_OIDC_AGENTS_CLIENT: "siri",
    BJ_OIDC_AGENTS_SECRET: "secret-client-agents",
    BJ_OIDC_USAGERS_EMETTEUR: "https://connexion.abmed-siri.amconseil.me/realms/bj-usagers",
    BJ_OIDC_USAGERS_CLIENT: "siri",
    BJ_OIDC_USAGERS_SECRET: "secret-client-usagers",
    ...sup,
  });

  it("accepte le tunnel de l'antivirus et Gotenberg protégé par mot de passe", () => {
    const c = lireConfigPays(
      "bj",
      env({
        BJ_ANTIVIRUS: `tls-psk://siri:${CLE}@services.abmed-siri.amconseil.me:3311`,
        BJ_GOTENBERG: "https://siri:secret@services.abmed-siri.amconseil.me",
      }),
    );
    expect(c.antivirus).toContain("tls-psk://");
    expect(c.gotenberg).toContain("https://");
  });

  it("refuse une adresse d'antivirus mal formée", () => {
    expect(() => lireConfigPays("bj", env({ BJ_ANTIVIRUS: "tls-psk://siri:courte@services:3311" }))).toThrow(/antivirus/);
  });

  it("« aucun » : instance sans antivirus, pièces marquées « non analysée », même en production", () => {
    const c = lireConfigPays("bj", env({ BJ_ANTIVIRUS: "aucun" }));
    expect(c.antivirus).toBe("aucun");
    expect(reglageAntivirus(c.antivirus, { NODE_ENV: "production" })).toEqual({ sansAntivirus: true, motif: "Aucun antivirus sur cette instance." });
    // Sans réglage, rien ne change : en production, la pièce reste en attente.
    expect(reglageAntivirus(undefined, { NODE_ENV: "production", SIRI_SANS_ANTIVIRUS: "1" }).sansAntivirus).toBe(false);
  });
});

describe("fichiers du serveur", () => {
  const fichiers = fichiersDeProduction("bj");

  it("les domaines Keycloak de production sont à jour (pnpm keycloak:production)", () => {
    for (const f of fichiers) expect(lire(`infra/keycloak/production/${f.nom}`)).toBe(f.contenu);
  });

  it("ne gardent aucune trace du développement, ni utilisateur réel, ni secret", () => {
    for (const f of fichiers) {
      expect(f.contenu).not.toMatch(TRACES_DE_DEVELOPPEMENT);
      const domaine = JSON.parse(f.contenu) as { users?: { username: string }[]; clients: { clientId: string; secret?: string }[] };
      for (const u of domaine.users ?? []) expect(u.username).toMatch(/^service-account-/);
      for (const c of domaine.clients) if (c.secret !== undefined) expect(c.secret).toMatch(/^\$\{[A-Z_]+\}$/);
    }
    expect(fichiers[0]!.contenu).toContain('"${SIRI_ORIGINE}/api/auth/retour"');
  });

  it("chaque valeur attendue par Keycloak, Caddy et les services est fournie par preparer.sh", () => {
    const compose = lire("infra/serveur/compose.yaml");
    const preparer = lire("infra/serveur/preparer.sh");
    const variables = (texte: string) => new Set([...texte.matchAll(/\$\{([A-Z_]+)/g)].map((m) => m[1]!));
    for (const v of new Set(fichiers.flatMap((f) => [...variables(f.contenu)]))) {
      expect(compose, `Keycloak attend ${v}`).toMatch(new RegExp(`^\\s+${v}:`, "m"));
    }
    for (const v of variables(compose)) {
      expect(preparer, `compose.yaml attend ${v}`).toMatch(new RegExp(`^${v}=`, "m"));
    }
  });
});

// Supabase accorde d'office aux rôles de son API (anon, authenticated,
// service_role) tous les droits sur ce que « postgres » crée dans « public ».
// La base d'essai reproduit ces défauts avant les migrations. Les rôles,
// communs à tout le serveur d'essai, n'ont pas de connexion et sont gardés.
const ROLES_API = ["anon", "authenticated", "service_role"];
const NOM = "siri_essai_supabase";

describe.skipIf(!ESSAI_PG_URL)("défense en profondeur sur une base Supabase (0044)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    const admin = postgres(ESSAI_PG_URL!, { max: 1, onnotice: () => {} });
    try {
      for (const r of ROLES_API) {
        await admin.unsafe(`do $$ begin if not exists (select from pg_roles where rolname = '${r}') then create role ${r} nologin; end if; end $$`);
      }
      await admin.unsafe(`drop database if exists ${NOM} with (force)`);
      await admin.unsafe(`create database ${NOM}`);
    } finally {
      await admin.end();
    }
    sql = postgres(urlBase(NOM), { max: 1, onnotice: () => {} });
    const roles = ROLES_API.join(", ");
    await sql.unsafe(`grant usage on schema public to ${roles}`);
    await sql.unsafe(`alter default privileges in schema public grant all on tables to ${roles}`);
    await sql.unsafe(`alter default privileges in schema public grant all on sequences to ${roles}`);
    await sql.unsafe(`alter default privileges in schema public grant all on functions to ${roles}`);
    await migrer(urlBase(NOM));
  });

  afterAll(async () => {
    await sql?.end();
    const admin = postgres(ESSAI_PG_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`drop database if exists ${NOM} with (force)`);
    await admin.end();
  });

  const ouverts = async () => {
    const tables = await sql<{ objet: string }[]>`
      select r.rolname || ' ' || p || ' ' || c.relname as objet
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join (select rolname from pg_roles where rolname = any(${ROLES_API})) r
        cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
       where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
         and has_table_privilege(r.rolname, c.oid, p)`;
    const sequences = await sql<{ objet: string }[]>`
      select r.rolname || ' ' || p || ' ' || c.relname as objet
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join (select rolname from pg_roles where rolname = any(${ROLES_API})) r
        cross join unnest(array['USAGE', 'SELECT', 'UPDATE']) p
       where n.nspname = 'public' and c.relkind = 'S' and has_sequence_privilege(r.rolname, c.oid, p)`;
    const fonctions = await sql<{ objet: string }[]>`
      select r.rolname || ' EXECUTE ' || f.oid::regprocedure::text as objet
        from pg_proc f join pg_namespace n on n.oid = f.pronamespace
        cross join (select rolname from pg_roles where rolname = any(${ROLES_API})) r
       where n.nspname = 'public' and has_function_privilege(r.rolname, f.oid, 'EXECUTE')`;
    return [...tables, ...sequences, ...fonctions].map((o) => o.objet);
  };

  it("aucune table, vue, séquence ou fonction n'est ouverte aux rôles de l'API", async () => {
    expect(await ouverts()).toEqual([]);
  });

  it("RLS est activée sur toutes les tables, sans aucune policy", async () => {
    const sansRls = await sql<{ relname: string }[]>`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity`;
    expect(sansRls.map((t) => t.relname)).toEqual([]);
    const policies = await sql<{ n: number }[]>`select count(*)::int as n from pg_policies where schemaname = 'public'`;
    expect(policies[0]?.n).toBe(0);
  });

  it("ce qui sera créé plus tard naît fermé", async () => {
    await sql.unsafe(`create table essai_ulterieur (id int generated always as identity primary key)`);
    await sql.unsafe(`create view essai_ulterieur_vue as select id from essai_ulterieur`);
    await sql.unsafe(`create function essai_ulterieur_f() returns int language sql as 'select 1'`);
    await sql.unsafe(`create sequence essai_ulterieur_s`);
    expect((await ouverts()).filter((o) => o.includes("essai_ulterieur"))).toEqual([]);
  });
});
