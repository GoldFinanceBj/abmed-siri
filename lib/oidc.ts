import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { z } from "zod";

// Client OpenID Connect (code d'autorisation + PKCE), face au Keycloak du pays
// (TEC-05). Keycloak porte l'identité : mot de passe, double facteur,
// verrouillage, révocation. SIRI ne voit jamais un mot de passe ; il reçoit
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
  courriel: string;
  prenom: string | null;
  nom: string | null;
  acr: string | null;
};

/** Échange le code contre les jetons et vérifie le jeton d'identité. */
export async function echangerCode(
  d: Decouverte,
  c: Client,
  p: { code: string; retour: string; verificateur: string; nonce: string },
): Promise<Identite> {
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
  let jwks = jeuxDeCles.get(d.jwks_uri);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(d.jwks_uri));
    jeuxDeCles.set(d.jwks_uri, jwks);
  }
  const { payload } = await jwtVerify(jetons.id_token, jwks, {
    issuer: d.issuer,
    audience: c.client,
    algorithms: ["RS256", "PS256", "ES256"],
    maxTokenAge: "10 minutes",
  });
  return lireIdentite(payload, p.nonce, c.acr);
}

export function lireIdentite(payload: JWTPayload, nonce: string, acrExige?: string): Identite {
  if (typeof payload.nonce !== "string" || !egal(payload.nonce, nonce)) throw new Error("Jeton d'identité rejoué ou détourné (nonce).");
  if (typeof payload.sub !== "string" || !payload.sub) throw new Error("Jeton d'identité sans sujet.");
  const courriel = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  if (!courriel || payload.email_verified !== true) throw new Error("Adresse électronique absente ou non vérifiée.");
  const acr = typeof payload.acr === "string" ? payload.acr : null;
  if (acrExige && acr !== acrExige) throw new Error("Double facteur non présenté.");
  const texte = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return { sub: payload.sub, courriel, prenom: texte(payload.given_name), nom: texte(payload.family_name), acr };
}
