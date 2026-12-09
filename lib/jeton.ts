import { jwtVerify, SignJWT } from "jose";
import type { CodePays, Espace } from "@/lib/pays";

// Jeton de la session SIRI, signé par le secret du pays : une session ouverte
// sur un pays ne vaut rien sur un autre. Sans dépendance à Next : utilisé par
// proxy.ts, lib/session.ts et les tests. Le jeton ne porte que l'identité ;
// le compte, ses rôles et ses droits sont relus en base à chaque requête.

export const NOM_COOKIE = "siri_session";
export const DUREE_SESSION_S = 8 * 60 * 60;
/** Au-delà, la session est close même si elle est active (pas de session sans fin). */
export const DUREE_MAX_S = 12 * 60 * 60;

export type ContenuJeton = {
  compteId: string;
  pays: CodePays;
  espace: Espace;
  /** Horodatage de la connexion d'origine (secondes), conservé au renouvellement. */
  connecteLe: number;
  /** Session Keycloak d'origine : fermée par Keycloak, la session SIRI l'est aussi. */
  sid: string | null;
};

const cle = (secret: string) => new TextEncoder().encode(secret);

export async function signerJeton(c: ContenuJeton, secret: string): Promise<string> {
  return new SignJWT({ pays: c.pays, esp: c.espace, cnx: c.connecteLe, ...(c.sid ? { sid: c.sid } : {}) })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(c.compteId)
    .setIssuedAt()
    .setExpirationTime(`${DUREE_SESSION_S}s`)
    .sign(cle(secret));
}

export async function lireJeton(jeton: string | undefined, secret: string, pays: CodePays): Promise<ContenuJeton | null> {
  if (!jeton) return null;
  try {
    const { payload } = await jwtVerify(jeton, cle(secret), { algorithms: ["HS256"] });
    if (typeof payload.sub !== "string" || typeof payload.cnx !== "number") return null;
    if (payload.pays !== pays) return null;
    if (payload.esp !== "agents" && payload.esp !== "usagers") return null;
    if (Date.now() / 1000 - payload.cnx > DUREE_MAX_S) return null;
    const sid = typeof payload.sid === "string" && payload.sid ? payload.sid : null;
    return { compteId: payload.sub, pays, espace: payload.esp, connecteLe: payload.cnx, sid };
  } catch {
    return null;
  }
}

/** Jeton d'identité Keycloak, gardé pour la seule déconnexion (id_token_hint) : envoyé aux routes /api/auth. */
export const NOM_COOKIE_IDT = "siri_idt";
export const optionsCookieIdt = {
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  path: "/api/auth",
  maxAge: DUREE_MAX_S,
};

export const optionsCookie = {
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  path: "/",
  maxAge: DUREE_SESSION_S,
};
