import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { z } from "zod";

// Client OpenID Connect (code d'autorisation + PKCE), face au Keycloak du pays
// (TEC-05). Keycloak porte l'identité : connexion par lien envoyé par courriel
// (extension SIRI, infra/keycloak/lien-magique), double facteur, verrouillage,
// révocation. SIRI ne voit jamais de secret d'authentification ; il reçoit
// un jeton d'identité signé, qu'il vérifie (émetteur, audience, nonce,
// signature par les clés publiées), puis ouvre sa propre session.

const schemaDecouverte = z.object({
  issuer: z.url(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  jwks_uri: z.url(),
  end_session_endpoint: z.url().optional(),
});
export type Decouverte = z.infer<typeof schemaDecouverte>;

const decouvertes = new Map<string, { valeur: Decouverte; lue: number }>();
const jeuxDeCles = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** Configuration publiée par le fournisseur d'identité, gardée une heure. */
export async function decouvrir(emetteur: string): Promise<Decouverte> {
  const cache = decouvertes.get(emetteur);
  if (cache && Date.now() - cache.lue < 3_600_000) return cache.valeur;
  const r = await fetch(`${emetteur.replace(/\/+$/, "")}/.well-known/openid-configuration`, { cache: "no-store" });
  if (!r.ok) throw new Error(`Fournisseur d'identité injoignable (${r.status}).`);
  const valeur = schemaDecouverte.parse(await r.json());
  if (valeur.issuer.replace(/\/+$/, "") !== emetteur.replace(/\/+$/, "")) {
    throw new Error("Le fournisseur d'identité annonce un autre émetteur que celui configuré.");
  }
  decouvertes.set(emetteur, { valeur, lue: Date.now() });
  return valeur;
}

const b64url = (b: Buffer) => b.toString("base64url");

export function aleatoire(octets = 32): string {
  return b64url(randomBytes(octets));
}

export function defiPkce(verificateur: string): string {
  return b64url(createHash("sha256").update(verificateur).digest());
}

export function egal(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export type Client = { emetteur: string; client: string; secret: string; acr?: string };

export function urlAutorisation(
  d: Decouverte,
  c: Client,
  p: { retour: string; etat: string; nonce: string; verificateur: string },
): string {
  const u = new URL(d.authorization_endpoint);
  u.search = new URLSearchParams({
    response_type: "code",
    client_id: c.client,
    redirect_uri: p.retour,
    scope: "openid email profile",
    state: p.etat,
    nonce: p.nonce,
    code_challenge: defiPkce(p.verificateur),
    code_challenge_method: "S256",
    ui_locales: "fr",
    ...(c.acr ? { acr_values: c.acr } : {}),
  }).toString();
  return u.toString();
}

export type Identite = {
  sub: string;
  /** Session Keycloak (claim « sid ») : la révocation par Keycloak la désigne. */
  sid: string | null;
  courriel: string;
  prenom: string | null;
  nom: string | null;
  acr: string | null;
};

const ALGORITHMES = ["RS256", "PS256", "ES256"];

function clesDe(d: Decouverte) {
  let jwks = jeuxDeCles.get(d.jwks_uri);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(d.jwks_uri));
    jeuxDeCles.set(d.jwks_uri, jwks);
  }
  return jwks;
}

/**
 * Échange le code contre les jetons et vérifie le jeton d'identité. Celui-ci
 * est rendu aussi : il désigne la session à fermer chez Keycloak à la
 * déconnexion (id_token_hint).
 */
export async function echangerCode(
  d: Decouverte,
  c: Client,
  p: { code: string; retour: string; verificateur: string; nonce: string },
): Promise<{ identite: Identite; idToken: string }> {
  const r = await fetch(d.token_endpoint, {
    method: "POST",
    cache: "no-store",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${Buffer.from(`${encodeURIComponent(c.client)}:${encodeURIComponent(c.secret)}`).toString("base64")}`,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: p.code,
      redirect_uri: p.retour,
      code_verifier: p.verificateur,
    }),
  });
  if (!r.ok) throw new Error(`Échange du code refusé (${r.status}).`);
  const jetons = z.object({ id_token: z.string().min(20) }).parse(await r.json());
  const { payload } = await jwtVerify(jetons.id_token, clesDe(d), {
    issuer: d.issuer,
    audience: c.client,
    algorithms: ALGORITHMES,
    maxTokenAge: "10 minutes",
  });
  return { identite: lireIdentite(payload, p.nonce, c.acr), idToken: jetons.id_token };
}

export function lireIdentite(payload: JWTPayload, nonce: string, acrExige?: string): Identite {
  if (typeof payload.nonce !== "string" || !egal(payload.nonce, nonce)) throw new Error("Jeton d'identité rejoué ou détourné (nonce).");
  if (typeof payload.sub !== "string" || !payload.sub) throw new Error("Jeton d'identité sans sujet.");
  const courriel = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  if (!courriel || payload.email_verified !== true) throw new Error("Adresse électronique absente ou non vérifiée.");
  const acr = typeof payload.acr === "string" ? payload.acr : null;
  if (acrExige && acr !== acrExige) throw new Error("Double facteur non présenté.");
  const texte = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return { sub: payload.sub, sid: texte(payload.sid), courriel, prenom: texte(payload.given_name), nom: texte(payload.family_name), acr };
}

/** Adresse de fin de session chez Keycloak : le jeton d'identité désigne la session, sans page de confirmation. */
export function urlFinDeSession(d: Decouverte, c: Client, p: { idToken?: string | null; retour: string }): string | null {
  if (!d.end_session_endpoint) return null;
  const u = new URL(d.end_session_endpoint);
  u.search = new URLSearchParams({
    client_id: c.client,
    post_logout_redirect_uri: p.retour,
    ...(p.idToken ? { id_token_hint: p.idToken } : {}),
  }).toString();
  return u.toString();
}

const EVENEMENT_FERMETURE = "http://schemas.openid.net/event/backchannel-logout";

/**
 * Contenu d'un jeton de fermeture (OpenID Connect Back-Channel Logout 1.0,
 * § 2.6) : l'événement de fermeture, pas de nonce, et une session (sid) ou
 * une personne (sub) désignée.
 */
export function lireFermeture(payload: JWTPayload): { sub: string | null; sid: string | null } {
  const evenements = payload.events;
  if (!evenements || typeof evenements !== "object" || !(EVENEMENT_FERMETURE in evenements)) {
    throw new Error("Jeton de fermeture sans événement de fermeture.");
  }
  if ("nonce" in payload) throw new Error("Jeton de fermeture avec un nonce : refusé.");
  const sub = typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  const sid = typeof payload.sid === "string" && payload.sid ? payload.sid : null;
  if (!sub && !sid) throw new Error("Jeton de fermeture sans session ni personne.");
  return { sub, sid };
}

/** Vérifie un jeton de fermeture envoyé par Keycloak (signature, émetteur, audience, fraîcheur). */
export async function verifierFermeture(d: Decouverte, c: Client, jeton: string): Promise<{ sub: string | null; sid: string | null }> {
  const { payload } = await jwtVerify(jeton, clesDe(d), {
    issuer: d.issuer,
    audience: c.client,
    algorithms: ALGORITHMES,
    maxTokenAge: "5 minutes",
  });
  return lireFermeture(payload);
}
