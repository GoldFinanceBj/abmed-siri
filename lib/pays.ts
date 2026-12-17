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
  /**
   * Connexions à la base par instance de l'application (5 par défaut). Sur
   * Vercel avec le pooler de Supabase en mode session, qui plafonne le nombre
   * de clients, une ou deux : chaque instance en garde autant ouvertes.
   */
  baseConnexions: z.number().int().min(1).max(20).optional(),
  s3: z.object({
    endpoint: z.url(),
    region: z.string().min(1),
    bucket: z.string().min(3),
    cle: z.string().min(3),
    secret: z.string().min(8),
  }),
  sessionSecret: z.string().min(32, "Le secret de session doit faire au moins 32 caractères."),
  /**
   * Keycloak du pays (un domaine pour les agents, un pour les usagers). Sans
   * lui, la connexion se fait par un lien envoyé par courriel (préproduction
   * sur Vercel et Supabase, sans double facteur) : le courriel est alors exigé.
   */
  oidc: z.object({ agents: schemaOidc, usagers: schemaOidc }).optional(),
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
   * Sans Gotenberg : « chromium » produit les PDF avec un Chromium lancé
   * dans la fonction (préproduction sur Vercel) — PDF ordinaire, pas PDF/A.
   */
  pdf: z.literal("chromium").optional(),
  /**
   * Antivirus du pays (clamd) : « tcp://hôte:port » sur un réseau privé, ou
   * « tls-psk://identité:clé@hôte:port » par un tunnel TLS à clé partagée
   * (infra/serveur). « aucun » : instance sans antivirus (préproduction sur
   * Vercel, données fictives) — les pièces sont marquées « non analysée » et
   * restent téléchargeables. Absent : les pièces restent en attente d'analyse.
   */
  antivirus: z
    .string()
    .regex(
      /^(?:aucun|(?:tcp:\/\/|tls-psk:\/\/[A-Za-z0-9_-]{1,64}:[A-Za-z0-9]{32,128}@)[a-z0-9.-]+:\d{1,5})$/i,
      "Antivirus attendu : tcp://hôte:port, tls-psk://identité:clé@hôte:port ou « aucun ».",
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
})
  .superRefine((c, ctx) => {
    if (!c.oidc && !c.smtp) {
      ctx.addIssue({ code: "custom", path: ["smtp"], message: "Sans Keycloak, la connexion par lien exige le courriel sortant." });
    }
    if (c.gotenberg && c.pdf) {
      ctx.addIssue({ code: "custom", path: ["pdf"], message: "Gotenberg ou Chromium, pas les deux." });
    }
    if (!c.oidc && c.keycloakAdmin) {
      ctx.addIssue({ code: "custom", path: ["keycloakAdmin"], message: "Client de service Keycloak sans Keycloak." });
    }
  });

export type ConfigPays = z.infer<typeof schemaPays>;

/** Comment les comptes du pays se connectent : par Keycloak, ou par un lien envoyé par courriel. */
export function modeConnexion(c: ConfigPays): "keycloak" | "lien" {
  return c.oidc ? "keycloak" : "lien";
}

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
    baseConnexions: v("BASE_CONNEXIONS") ? Number(v("BASE_CONNEXIONS")) : undefined,
    s3: {
      endpoint: v("S3_ENDPOINT"),
      region: v("S3_REGION"),
      bucket: v("S3_BUCKET"),
      cle: v("S3_CLE"),
      secret: v("S3_SECRET"),
    },
    sessionSecret: v("SESSION_SECRET"),
    oidc: v("OIDC_AGENTS_EMETTEUR") || v("OIDC_USAGERS_EMETTEUR") ? { agents: oidc("AGENTS"), usagers: oidc("USAGERS") } : undefined,
    keycloakAdmin: v("KEYCLOAK_ADMIN_CLIENT") ? { client: v("KEYCLOAK_ADMIN_CLIENT"), secret: v("KEYCLOAK_ADMIN_SECRET") } : undefined,
    antivirus: v("ANTIVIRUS") || undefined,
    gotenberg: v("GOTENBERG") || undefined,
    pdf: v("PDF") || undefined,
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
      ...(c.oidc
        ? ([
            ["Keycloak agents", c.oidc.agents.emetteur],
            ["Keycloak usagers", c.oidc.usagers.emetteur],
          ] as const)
        : []),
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
