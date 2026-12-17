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

// Premier accès d'un usager venu par un lien (instance sans Keycloak) : le
// lien est utilisé, son adresse est gardée dans un cookie signé de quinze
// minutes, le temps qu'il donne son nom.

export const NOM_COOKIE_INSCRIPTION = "siri_inscription";

export type Inscription = { courriel: string; suite: string; pays: CodePays };

export async function signerInscription(i: Inscription, secret: string): Promise<string> {
  return new SignJWT({ but: "inscription", ...i }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("15m").sign(cle(secret));
}

export async function lireInscription(jeton: string | undefined, secret: string, pays: CodePays): Promise<Inscription | null> {
  if (!jeton) return null;
  try {
    const { payload: p } = await jwtVerify(jeton, cle(secret), { algorithms: ["HS256"] });
    if (p.but !== "inscription" || p.pays !== pays || typeof p.courriel !== "string") return null;
    return { courriel: p.courriel, suite: suiteSure(p.suite), pays };
  } catch {
    return null;
  }
}

export const optionsCookieInscription = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/", maxAge: 900 };

/** Page d'accueil d'un espace, quand aucune page n'était demandée. */
export function accueilDe(espace: Espace, suite: string): string {
  return suite === "/" ? (espace === "agents" ? "/aujourdhui" : "/mon-espace") : suite;
}
