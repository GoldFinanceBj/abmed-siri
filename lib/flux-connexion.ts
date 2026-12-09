import { jwtVerify, SignJWT } from "jose";
import type { CodePays, Espace } from "@/lib/pays";

// État d'une connexion en cours (entre SIRI et Keycloak) : état, nonce,
// vérificateur PKCE, espace et page de destination, dans un cookie signé de
// dix minutes, limité aux routes /api/auth.

export const NOM_COOKIE_FLUX = "siri_flux";

export type Flux = { etat: string; nonce: string; verificateur: string; espace: Espace; suite: string; pays: CodePays };

const cle = (secret: string) => new TextEncoder().encode(secret);

export async function signerFlux(f: Flux, secret: string): Promise<string> {
  return new SignJWT({ ...f }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("10m").sign(cle(secret));
}

export async function lireFlux(jeton: string | undefined, secret: string): Promise<Flux | null> {
  if (!jeton) return null;
  try {
    const { payload: p } = await jwtVerify(jeton, cle(secret), { algorithms: ["HS256"] });
    if (typeof p.etat !== "string" || typeof p.nonce !== "string" || typeof p.verificateur !== "string") return null;
    if (p.espace !== "agents" && p.espace !== "usagers") return null;
    return { etat: p.etat, nonce: p.nonce, verificateur: p.verificateur, espace: p.espace, suite: suiteSure(p.suite), pays: p.pays as CodePays };
  } catch {
    return null;
  }
}

/** Destination après connexion : un chemin de ce site, jamais une autre adresse. */
export function suiteSure(s: unknown): string {
  return typeof s === "string" && /^\/(?![/\\])[\w\-./?=&%]*$/.test(s) ? s : "/";
}

export const optionsCookieFlux = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/api/auth", maxAge: 600 };
