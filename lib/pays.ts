import { z } from "zod";

// Un code, plusieurs pays. Chaque pays a sa base, son stockage, son Keycloak
// et son secret de session ; le nom d'hôte de la requête désigne le pays.
// Les seules portes vers les données d'un pays sont base(pays) (lib/base.ts)
// et stockage(pays) (lib/stockage.ts), qui lisent cette configuration-ci.
// Aucun code ne reçoit deux pays à la fois : un traitement ouvert pour un
// pays n'a pas de quoi atteindre l'autre.

export const CODES_PAYS = ["bj", "ga"] as const;
export type CodePays = (typeof CODES_PAYS)[number];

export type Pays = {
  code: CodePays;
  nom: string;
  agence: string;
  nomAgence: string;
  /** Fuseau d'affichage des heures (les horodatages restent en timestamptz). */
  fuseau: string;
};

export const PAYS: Record<CodePays, Pays> = {
  bj: {
    code: "bj",
    nom: "Bénin",
    agence: "ABMed",
    nomAgence: "Agence Béninoise du Médicament et des autres produits de santé",
    fuseau: "Africa/Porto-Novo",
  },
  ga: {
    code: "ga",
    nom: "Gabon",
    agence: "ANMAPS",
    nomAgence: "Agence Nationale du Médicament et des Produits de Santé",
    fuseau: "Africa/Libreville",
  },
};

export const ESPACES = ["agents", "usagers"] as const;
export type Espace = (typeof ESPACES)[number];

const schemaOidc = z.object({
  emetteur: z.url(),
  client: z.string().min(1),
  secret: z.string().min(8),
  /** Niveau d'authentification exigé (acr), pour imposer le double facteur côté SIRI. */
  acr: z.string().min(1).optional(),
});

const schemaPays = z.object({
  baseUrl: z.string().regex(/^postgres(ql)?:\/\//, "URL Postgres attendue."),
  s3: z.object({
    endpoint: z.url(),
    region: z.string().min(1),
    bucket: z.string().min(3),
    cle: z.string().min(3),
    secret: z.string().min(8),
  }),
  sessionSecret: z.string().min(32, "Le secret de session doit faire au moins 32 caractères."),
  oidc: z.object({ agents: schemaOidc, usagers: schemaOidc }),
  /**
   * Client de service du domaine des agents (droits « manage-users » et
   * « view-users » seulement) : SIRI crée, désactive et réactive l'identité
   * Keycloak d'un agent quand l'administration ouvre ou ferme son compte.
   * Sans lui, ces gestes se font à la main dans Keycloak.
   */
  keycloakAdmin: z.object({ client: z.string().min(1), secret: z.string().min(8) }).optional(),
  /**
   * Gotenberg du pays (production des PDF), « http://hôte:port », ou
   * « https://utilisateur:mot-de-passe@hôte » quand il est joint par Internet
   * (authentification de base de Gotenberg, infra/serveur). Sans lui, les
   * documents restent en préparation.
   */
  gotenberg: z.url({ protocol: /^https?$/ }).optional(),
  /**
   * Antivirus du pays (clamd) : « tcp://hôte:port » sur un réseau privé, ou
   * « tls-psk://identité:clé@hôte:port » par un tunnel TLS à clé partagée
   * (infra/serveur). Sans lui, les pièces restent en attente d'analyse.
   */
  antivirus: z
    .string()
    .regex(
      /^(?:tcp:\/\/|tls-psk:\/\/[A-Za-z0-9_-]{1,64}:[A-Za-z0-9]{32,128}@)[a-z0-9.-]+:\d{1,5}$/i,
      "Adresse de l'antivirus attendue : tcp://hôte:port ou tls-psk://identité:clé@hôte:port.",
    )
    .optional(),
  /**
   * Courriel sortant du pays (notifications) : serveur SMTP « smtp://hôte:port »
   * (STARTTLS si le serveur le propose) ou « smtps://utilisateur:mot-de-passe@hôte:465 »,
   * et adresse d'expédition. Sans lui, les notifications restent dans l'application.
   */
  smtp: z
    .object({
      url: z.string().regex(/^smtps?:\/\/\S+$/, "Serveur SMTP attendu : smtp://hôte:port ou smtps://…"),
      expediteur: z.string().min(3),
    })
    .optional(),
});

export type ConfigPays = z.infer<typeof schemaPays>;

/** Configuration d'un pays, lue dans l'environnement (variables préfixées par le code : BJ_…). */
export function lireConfigPays(code: CodePays, source: Record<string, string | undefined> = process.env): ConfigPays {
  const p = code.toUpperCase();
  const v = (nom: string) => source[`${p}_${nom}`];
  const oidc = (espace: string) => ({
    emetteur: v(`OIDC_${espace}_EMETTEUR`),
    client: v(`OIDC_${espace}_CLIENT`),
    secret: v(`OIDC_${espace}_SECRET`),
    acr: v(`OIDC_${espace}_ACR`) || undefined,
  });
  const brut = {
    baseUrl: v("BASE_URL"),
    s3: {
      endpoint: v("S3_ENDPOINT"),
      region: v("S3_REGION"),
      bucket: v("S3_BUCKET"),
      cle: v("S3_CLE"),
      secret: v("S3_SECRET"),
    },
    sessionSecret: v("SESSION_SECRET"),
    oidc: { agents: oidc("AGENTS"), usagers: oidc("USAGERS") },
    keycloakAdmin: v("KEYCLOAK_ADMIN_CLIENT") ? { client: v("KEYCLOAK_ADMIN_CLIENT"), secret: v("KEYCLOAK_ADMIN_SECRET") } : undefined,
    antivirus: v("ANTIVIRUS") || undefined,
    gotenberg: v("GOTENBERG") || undefined,
    smtp: v("SMTP_URL") ? { url: v("SMTP_URL"), expediteur: v("COURRIEL_EXPEDITEUR") } : undefined,
  };
  const r = schemaPays.safeParse(brut);
  if (!r.success) {
    const champs = r.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Configuration du pays ${code} incomplète ou invalide : ${champs}.`);
  }
  return r.data;
}

/** Pays dont la configuration est présente (au moins l'URL de la base). */
export function paysConfigures(source: Record<string, string | undefined> = process.env): CodePays[] {
  return CODES_PAYS.filter((c) => Boolean(source[`${c.toUpperCase()}_BASE_URL`]));
}

/**
 * Deux pays ne partagent jamais une base, un bucket, un secret de session ni
 * un fournisseur d'identité. Vérifié au premier accès (et par les tests).
 */
export function verifierCloisonnement(configs: Partial<Record<CodePays, ConfigPays>>): void {
  const vus = new Map<string, CodePays>();
  for (const [code, c] of Object.entries(configs) as [CodePays, ConfigPays][]) {
    const marques = [
      ["base", c.baseUrl],
      ["bucket", `${new URL(c.s3.endpoint).host}/${c.s3.bucket}`],
      ["secret de session", c.sessionSecret],
      ["Keycloak agents", c.oidc.agents.emetteur],
      ["Keycloak usagers", c.oidc.usagers.emetteur],
    ] as const;
    for (const [quoi, valeur] of marques) {
      const cle = `${quoi}:${valeur}`;
      const autre = vus.get(cle);
      if (autre && autre !== code) {
        throw new Error(`Cloisonnement rompu : ${code} et ${autre} partagent le même ${quoi}.`);
      }
      vus.set(cle, code);
    }
  }
}

let configs: Partial<Record<CodePays, ConfigPays>> | undefined;

/** Configuration du pays, contrôlée et cloisonnée. Lue à la demande (le build n'a pas besoin des secrets). */
export function configPays(code: CodePays): ConfigPays {
  if (!configs) {
    for (const nom of Object.keys(process.env)) {
      if (nom.startsWith("NEXT_PUBLIC_")) {
        throw new Error(`Variable ${nom} interdite : aucune donnée ne doit passer côté navigateur.`);
      }
    }
    const lues: Partial<Record<CodePays, ConfigPays>> = {};
    for (const c of paysConfigures()) lues[c] = lireConfigPays(c);
    verifierCloisonnement(lues);
    configs = lues;
  }
  const c = configs[code];
  if (!c) throw new Error(`Le pays ${code} n'est pas configuré sur ce serveur.`);
  return c;
}

/** Table des adresses publiques : origine → pays (SIRI_HOTES="https://abmed-siri.amconseil.me=bj,…"). */
export function lireHotes(brut: string | undefined = process.env.SIRI_HOTES): Map<string, { pays: CodePays; origine: string }> {
  const table = new Map<string, { pays: CodePays; origine: string }>();
  for (const entree of (brut ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [origine, code] = entree.split("=").map((s) => s.trim());
    if (!origine || !code || !(CODES_PAYS as readonly string[]).includes(code)) {
      throw new Error(`SIRI_HOTES : entrée invalide « ${entree} ».`);
    }
    const url = new URL(origine);
    table.set(url.host.toLowerCase(), { pays: code as CodePays, origine: url.origin });
  }
  return table;
}

/** Adresse publique d'un pays : la première déclarée pour lui dans SIRI_HOTES (liens des courriels, QR codes). */
export function originePublique(pays: CodePays, table = lireHotes()): string {
  for (const v of table.values()) if (v.pays === pays) return v.origine;
  throw new Error(`SIRI_HOTES ne déclare aucune adresse pour le pays ${pays}.`);
}

/**
 * Le pays et l'origine publique d'une requête, d'après son en-tête Host.
 * Un hôte inconnu ne désigne aucun pays : la requête n'atteint aucune donnée.
 * L'origine rendue est celle de la configuration, jamais celle de la requête
 * (les adresses de retour vers Keycloak en dépendent).
 */
export function paysDeLHote(
  hote: string | null,
  table = lireHotes(),
): { pays: CodePays; origine: string } | null {
  if (!hote) return null;
  return table.get(hote.trim().toLowerCase()) ?? null;
}
