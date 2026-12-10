// Domaines Keycloak de production d'un pays, tirés de ceux du développement
// (infra/keycloak/{pays}-agents.json, {pays}-usagers.json) : mêmes parcours
// (lien magique, double facteur), thème, durées et clients ; sans les comptes
// d'essai, sans adresse ni secret de développement. Les valeurs propres à une
// instance restent des repères « ${NOM} », que Keycloak remplace par les
// variables d'environnement du serveur à l'import (--import-realm) :
//
//   SIRI_ORIGINE              https://abmed-siri.amconseil.me
//   SECRET_CLIENT_AGENTS      secret du client « siri », domaine des agents
//   SECRET_CLIENT_USAGERS     secret du client « siri », domaine des usagers
//   SECRET_CLIENT_COMPTES     secret du client de service « siri-comptes »
//   SMTP_HOTE, SMTP_PORT, SMTP_UTILISATEUR, SMTP_MOT_DE_PASSE, SMTP_EXPEDITEUR
//
// Les fichiers produits (infra/keycloak/production/) sont versionnés ; un test
// vérifie qu'ils suivent ceux du développement.
//
//   node scripts/keycloak-production.ts            (pays bj)

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DOSSIER = join(import.meta.dirname, "..", "infra", "keycloak");

type Client = {
  clientId: string;
  secret?: string;
  rootUrl?: string;
  baseUrl?: string;
  redirectUris?: string[];
  webOrigins?: string[];
  attributes?: Record<string, string>;
};
type Domaine = { realm: string; clients?: Client[]; users?: { username: string }[]; smtpServer?: Record<string, string> } & Record<string, unknown>;

/** Ce qui trahirait un fichier de développement : adresses locales, Mailpit, domaine d'essai, secrets « dev-… ». */
export const TRACES_DE_DEVELOPPEMENT = /localhost|127\.0\.0\.1|host\.docker\.internal|mailpit|\.invalid\b|"dev-[a-z0-9-]*"/i;

export function domaineDeProduction(dev: Domaine, espace: "agents" | "usagers"): Domaine {
  const d: Domaine = structuredClone(dev);
  // Seuls restent les comptes de service (rôles du client siri-comptes).
  d.users = (d.users ?? []).filter((u) => u.username.startsWith("service-account-"));
  d.clients = (d.clients ?? []).map((c) => {
    if (c.clientId === "siri") {
      const attributes = { ...c.attributes };
      if ("post.logout.redirect.uris" in attributes) attributes["post.logout.redirect.uris"] = "${SIRI_ORIGINE}/connexion";
      if ("backchannel.logout.url" in attributes) attributes["backchannel.logout.url"] = `\${SIRI_ORIGINE}/api/auth/fermeture/${espace}`;
      return {
        ...c,
        secret: espace === "agents" ? "${SECRET_CLIENT_AGENTS}" : "${SECRET_CLIENT_USAGERS}",
        ...(c.rootUrl !== undefined ? { rootUrl: "${SIRI_ORIGINE}" } : {}),
        ...(c.baseUrl !== undefined ? { baseUrl: "${SIRI_ORIGINE}" } : {}),
        redirectUris: ["${SIRI_ORIGINE}/api/auth/retour"],
        webOrigins: [],
        attributes,
      };
    }
    if (c.clientId === "siri-comptes") return { ...c, secret: "${SECRET_CLIENT_COMPTES}" };
    return c;
  });
  d.smtpServer = {
    host: "${SMTP_HOTE}",
    port: "${SMTP_PORT}",
    from: "${SMTP_EXPEDITEUR}",
    fromDisplayName: dev.smtpServer?.fromDisplayName ?? "SIRI",
    replyTo: "",
    ssl: "true",
    starttls: "false",
    auth: "true",
    user: "${SMTP_UTILISATEUR}",
    password: "${SMTP_MOT_DE_PASSE}",
  };
  const texte = JSON.stringify(d);
  const trace = texte.match(TRACES_DE_DEVELOPPEMENT);
  if (trace) throw new Error(`Domaine ${d.realm} : trace de développement restée (${trace[0]}).`);
  return d;
}

export function fichiersDeProduction(pays: string): { nom: string; contenu: string }[] {
  return (["agents", "usagers"] as const).map((espace) => {
    const nom = `${pays}-${espace}.json`;
    const dev = JSON.parse(readFileSync(join(DOSSIER, nom), "utf8")) as Domaine;
    return { nom, contenu: `${JSON.stringify(domaineDeProduction(dev, espace), null, 2)}\n` };
  });
}

if (import.meta.main) {
  const pays = process.argv.slice(2).find((a) => /^[a-z]{2}$/.test(a)) ?? "bj";
  for (const f of fichiersDeProduction(pays)) {
    writeFileSync(join(DOSSIER, "production", f.nom), f.contenu);
    console.log(`écrit : infra/keycloak/production/${f.nom}`);
  }
}
