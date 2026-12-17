import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, peutAgirSurEtape, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { rattacher } from "@/lib/comptes";
import { suiteSure } from "@/lib/flux-connexion";
import { lireJeton, signerJeton } from "@/lib/jeton";
import { lireFermeture, lireIdentite, urlFinDeSession, type Decouverte } from "@/lib/oidc";
import { lireConfigPays, lireHotes, modeConnexion, paysDeLHote, verifierCloisonnement } from "@/lib/pays";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

const SECRET_BJ = "secret-de-session-du-benin-pour-les-essais-0001";
const SECRET_GA = "secret-de-session-du-gabon-pour-les-essais-0002";

function environnement(code: string, base: string, bucket: string, secret: string, kc: string): Record<string, string> {
  const p = code.toUpperCase();
  return {
    [`${p}_BASE_URL`]: base,
    [`${p}_S3_ENDPOINT`]: "http://127.0.0.1:8333",
    [`${p}_S3_REGION`]: "us-east-1",
    [`${p}_S3_BUCKET`]: bucket,
    [`${p}_S3_CLE`]: "cle-essai",
    [`${p}_S3_SECRET`]: "secret-essai",
    [`${p}_SESSION_SECRET`]: secret,
    [`${p}_OIDC_AGENTS_EMETTEUR`]: `${kc}/realms/${code}-agents`,
    [`${p}_OIDC_AGENTS_CLIENT`]: "siri",
    [`${p}_OIDC_AGENTS_SECRET`]: "secret-client-essai",
    [`${p}_OIDC_USAGERS_EMETTEUR`]: `${kc}/realms/${code}-usagers`,
    [`${p}_OIDC_USAGERS_CLIENT`]: "siri",
    [`${p}_OIDC_USAGERS_SECRET`]: "secret-client-essai",
  };
}

describe("pays : l'hôte désigne le pays, et deux pays ne partagent rien", () => {
  const table = lireHotes("https://abmed-siri.amconseil.me=bj, https://anmaps-siri.exemple.ga=ga, http://localhost:3000=bj");

  it("rend le pays et l'origine configurée ; un hôte inconnu ne désigne rien", () => {
    expect(paysDeLHote("abmed-siri.amconseil.me", table)).toEqual({ pays: "bj", origine: "https://abmed-siri.amconseil.me" });
    expect(paysDeLHote("ANMAPS-SIRI.exemple.ga", table)?.pays).toBe("ga");
    expect(paysDeLHote("localhost:3000", table)).toEqual({ pays: "bj", origine: "http://localhost:3000" });
    expect(paysDeLHote("abmed-siri.amconseil.me.evil.com", table)).toBeNull();
    expect(paysDeLHote(null, table)).toBeNull();
    expect(() => lireHotes("https://x.exemple=fr")).toThrow(/entrée invalide/);
  });

  it("lit la configuration d'un pays et dit ce qui manque", () => {
    const env = environnement("bj", "postgres://u:p@h/siri_bj", "siri-bj", SECRET_BJ, "https://id.exemple.bj");
    expect(lireConfigPays("bj", env).s3.bucket).toBe("siri-bj");
    expect(() => lireConfigPays("bj", { ...env, BJ_SESSION_SECRET: "court" })).toThrow(/sessionSecret/);
    expect(() => lireConfigPays("ga", env)).toThrow(/pays ga incomplète/);
    // Connexions par instance : 5 par défaut (non précisé), de 1 à 20.
    expect(lireConfigPays("bj", env).baseConnexions).toBeUndefined();
    expect(lireConfigPays("bj", { ...env, BJ_BASE_CONNEXIONS: "2" }).baseConnexions).toBe(2);
    for (const x of ["0", "21", "deux", "1.5"]) expect(() => lireConfigPays("bj", { ...env, BJ_BASE_CONNEXIONS: x })).toThrow(/baseConnexions/);
  });

  it("refuse deux pays sur la même base, le même bucket, le même secret ou le même Keycloak", () => {
    const bj = lireConfigPays("bj", environnement("bj", "postgres://u:p@h/siri_bj", "siri-bj", SECRET_BJ, "https://id.exemple.bj"));
    const ga = lireConfigPays("ga", environnement("ga", "postgres://u:p@h/siri_ga", "siri-ga", SECRET_GA, "https://id.exemple.ga"));
    expect(() => verifierCloisonnement({ bj, ga })).not.toThrow();
    expect(() => verifierCloisonnement({ bj, ga: { ...ga, baseUrl: bj.baseUrl } })).toThrow(/même base/);
    expect(() => verifierCloisonnement({ bj, ga: { ...ga, s3: { ...ga.s3, bucket: "siri-bj" } } })).toThrow(/même bucket/);
    expect(() => verifierCloisonnement({ bj, ga: { ...ga, sessionSecret: SECRET_BJ } })).toThrow(/même secret/);
    expect(() => verifierCloisonnement({ bj, ga: { ...ga, oidc: { ...ga.oidc!, agents: bj.oidc!.agents } } })).toThrow(/Keycloak agents/);
  });

  it("sans Keycloak, la connexion se fait par lien et exige le courriel", () => {
    const env = environnement("bj", "postgres://u:p@h/siri_bj", "siri-bj", SECRET_BJ, "https://id.exemple.bj");
    const sansKeycloak = Object.fromEntries(Object.entries(env).filter(([k]) => !k.includes("_OIDC_")));
    expect(() => lireConfigPays("bj", sansKeycloak)).toThrow(/smtp/);
    const c = lireConfigPays("bj", { ...sansKeycloak, BJ_SMTP_URL: "smtps://resend:cle@smtp.resend.com:465", BJ_COURRIEL_EXPEDITEUR: "SIRI <siri@exemple.bj>" });
    expect(c.oidc).toBeUndefined();
    expect(modeConnexion(c)).toBe("lien");
    expect(modeConnexion(lireConfigPays("bj", env))).toBe("keycloak");
    // Un client de service Keycloak sans Keycloak est une erreur de configuration.
    expect(() => lireConfigPays("bj", { ...sansKeycloak, BJ_SMTP_URL: "smtp://127.0.0.1:25", BJ_COURRIEL_EXPEDITEUR: "x@y.z", BJ_KEYCLOAK_ADMIN_CLIENT: "siri-comptes", BJ_KEYCLOAK_ADMIN_SECRET: "secret-123" })).toThrow(/keycloakAdmin/);
    // Deux pays sans Keycloak restent cloisonnés par leur base, leur bucket et leur secret.
    const ga = lireConfigPays("ga", { ...Object.fromEntries(Object.entries(environnement("ga", "postgres://u:p@h/siri_ga", "siri-ga", SECRET_GA, "https://id.exemple.ga")).filter(([k]) => !k.includes("_OIDC_"))), GA_SMTP_URL: "smtp://127.0.0.1:25", GA_COURRIEL_EXPEDITEUR: "x@y.z" });
    expect(() => verifierCloisonnement({ bj: c, ga })).not.toThrow();
  });

  it("une session d'un pays ne vaut rien sur un autre", async () => {
    const c = { compteId: "00000000-0000-0000-0000-000000000001", pays: "bj" as const, espace: "agents" as const, connecteLe: Math.floor(Date.now() / 1000), sid: null };
    const jeton = await signerJeton(c, SECRET_BJ);
    expect(await lireJeton(jeton, SECRET_BJ, "bj")).toEqual(c);
    // La session Keycloak d'origine suit la session SIRI : c'est elle que Keycloak désigne en la fermant.
    expect(await lireJeton(await signerJeton({ ...c, sid: "kc-1" }, SECRET_BJ), SECRET_BJ, "bj")).toEqual({ ...c, sid: "kc-1" });
    expect(await lireJeton(jeton, SECRET_BJ, "ga")).toBeNull();
    expect(await lireJeton(jeton, SECRET_GA, "ga")).toBeNull();
    // Au-delà de douze heures depuis la connexion, la session est close même si elle a glissé.
    const vieux = await signerJeton({ ...c, connecteLe: c.connecteLe - 13 * 3600 }, SECRET_BJ);
    expect(await lireJeton(vieux, SECRET_BJ, "bj")).toBeNull();
  });
});

describe("connexion : contrôles du jeton d'identité et de la destination", () => {
  const base = { sub: "abc", email: "Agent@Agence.BJ", email_verified: true, nonce: "n1", given_name: "Abel", family_name: "Essai" };

  it("lit l'identité, adresse en minuscules", () => {
    expect(lireIdentite(base, "n1")).toEqual({ sub: "abc", sid: null, courriel: "agent@agence.bj", prenom: "Abel", nom: "Essai", acr: null });
    expect(lireIdentite({ ...base, sid: "kc-1" }, "n1").sid).toBe("kc-1");
  });

  it("refuse un nonce différent, une adresse non vérifiée, un double facteur absent", () => {
    expect(() => lireIdentite(base, "n2")).toThrow(/nonce/);
    expect(() => lireIdentite({ ...base, email_verified: false }, "n1")).toThrow(/non vérifiée/);
    expect(() => lireIdentite(base, "n1", "mfa")).toThrow(/Double facteur/);
    expect(lireIdentite({ ...base, acr: "mfa" }, "n1", "mfa").acr).toBe("mfa");
  });

  it("ferme la session Keycloak désignée par le jeton d'identité, sans page de confirmation", () => {
    const d = { issuer: "http://kc/realms/bj", authorization_endpoint: "http://kc/a", token_endpoint: "http://kc/t", jwks_uri: "http://kc/k", end_session_endpoint: "http://kc/fin" } as Decouverte;
    const client = { emetteur: "http://kc/realms/bj", client: "siri", secret: "s" };
    const u = new URL(urlFinDeSession(d, client, { idToken: "jeton.id", retour: "http://siri/connexion" })!);
    expect(Object.fromEntries(u.searchParams)).toEqual({ client_id: "siri", post_logout_redirect_uri: "http://siri/connexion", id_token_hint: "jeton.id" });
    expect(new URL(urlFinDeSession(d, client, { retour: "http://siri/connexion" })!).searchParams.has("id_token_hint")).toBe(false);
    expect(urlFinDeSession({ ...d, end_session_endpoint: undefined }, client, { retour: "x" })).toBeNull();
  });

  it("n'accepte de Keycloak qu'un vrai jeton de fermeture", () => {
    const evenement = { "http://schemas.openid.net/event/backchannel-logout": {} };
    expect(lireFermeture({ sub: "abc", sid: "kc-1", events: evenement })).toEqual({ sub: "abc", sid: "kc-1" });
    expect(lireFermeture({ sub: "abc", events: evenement })).toEqual({ sub: "abc", sid: null });
    expect(() => lireFermeture({ sub: "abc", sid: "kc-1" })).toThrow(/événement/);
    expect(() => lireFermeture({ sub: "abc", events: { autre: {} } })).toThrow(/événement/);
    // Un jeton d'identité (avec nonce) ne passe pas pour un jeton de fermeture.
    expect(() => lireFermeture({ sub: "abc", nonce: "n", events: evenement })).toThrow(/nonce/);
    expect(() => lireFermeture({ events: evenement })).toThrow(/ni personne/);
  });

  it("ne renvoie après connexion que vers un chemin du site", () => {
    expect(suiteSure("/aujourdhui")).toBe("/aujourdhui");
    expect(suiteSure("/dossiers?f=rs")).toBe("/dossiers?f=rs");
    for (const x of ["//evil.com", "https://evil.com", "/\\evil.com", "javascript:alert(1)", "", null, 3]) expect(suiteSure(x)).toBe("/");
  });
});

describe("droits d'étape", () => {
  const agent = (roles: string[], extra: Partial<Compte> = {}): Compte => ({
    id: "a1", pays: "bj", espace: "agents", courriel: "a@x.bj", nom: "A", prenom: null, roles, supplee: [], droits: new Set(), profils: new Set(), ...extra,
  });
  const ouverte = (attribue_a: string | null) => ({ id: "e", etape_code: "x", role_code: "evaluateur", acteur: "agence", attribue_a, date_entree: "2027-01-04" });
  const etape = { code: "x", libelle: "X", acteur: "agence" as const, role: "evaluateur", relances: [], finale: false };

  it("le rôle de l'étape, et l'attribution, décident", () => {
    expect(peutAgirSurEtape(agent(["evaluateur"]), { demandeur_id: null }, etape, ouverte(null))).toBe(true);
    expect(peutAgirSurEtape(agent(["evaluateur"]), { demandeur_id: null }, etape, ouverte("a1"))).toBe(true);
    expect(peutAgirSurEtape(agent(["evaluateur"]), { demandeur_id: null }, etape, ouverte("a2"))).toBe(false);
    expect(peutAgirSurEtape(agent(["evaluateur"], { supplee: ["a2"] }), { demandeur_id: null }, etape, ouverte("a2"))).toBe(true);
    expect(peutAgirSurEtape(agent(["signataire"]), { demandeur_id: null }, etape, ouverte(null))).toBe(false);
  });

  it("une étape du demandeur n'est qu'à lui ; une étape du système à personne", () => {
    const usager = agent([], { id: "u1", espace: "usagers" });
    const dem = { ...etape, acteur: "demandeur" as const, role: undefined };
    expect(peutAgirSurEtape(usager, { demandeur_id: "u1" }, dem, ouverte(null))).toBe(true);
    expect(peutAgirSurEtape(usager, { demandeur_id: "u2" }, dem, ouverte(null))).toBe(false);
    expect(peutAgirSurEtape(agent(["evaluateur"]), { demandeur_id: "a1" }, dem, ouverte(null))).toBe(false);
    expect(peutAgirSurEtape(agent(["evaluateur"]), { demandeur_id: null }, { ...etape, acteur: "systeme" }, ouverte(null))).toBe(false);
  });
});

const d = ESSAI_PG_URL ? describe : describe.skip;

d("rattachement des identités Keycloak (base réelle)", () => {
  let sql: Sql;
  beforeAll(async () => {
    sql = await baseEssai("siri_essai_socle");
    await sql`insert into compte (espace, courriel, nom) values ('agents', 'agent@essai.invalid', 'Agent'), ('agents', 'parti@essai.invalid', 'Parti')`;
    await sql`update compte set actif = false where courriel = 'parti@essai.invalid'`;
  });
  afterAll(async () => {
    await sql?.end();
  });
  const id = (sub: string, courriel: string) => ({ sub, sid: null, courriel, prenom: null, nom: "Essai", acr: null });

  it("un agent inconnu de SIRI est refusé, même authentifié par Keycloak", async () => {
    expect(await rattacher(sql, "agents", id("s0", "inconnu@essai.invalid"), "198.51.100.7")).toEqual({ ok: false, raison: "inconnu" });
  });

  it("un agent ouvert par l'administration est rattaché à sa première connexion, puis seulement à cette identité", async () => {
    const r = await rattacher(sql, "agents", id("s1", "agent@essai.invalid"), null);
    expect(r).toMatchObject({ ok: true, nouveau: false });
    expect(await rattacher(sql, "agents", id("s1", "agent@essai.invalid"), null)).toMatchObject({ ok: true });
    expect(await rattacher(sql, "agents", id("s2", "agent@essai.invalid"), null)).toEqual({ ok: false, raison: "autre_identite" });
  });

  it("un compte désactivé ne se connecte plus", async () => {
    expect(await rattacher(sql, "agents", id("s3", "parti@essai.invalid"), null)).toEqual({ ok: false, raison: "inactif" });
  });

  it("un usager naît à sa première connexion, dans l'espace usagers seulement", async () => {
    const r = await rattacher(sql, "usagers", id("u1", "agent@essai.invalid"), null);
    expect(r).toMatchObject({ ok: true, nouveau: true });
    const comptes = await sql`select espace from compte where courriel = 'agent@essai.invalid' order by espace`;
    expect(comptes.map((c) => c.espace)).toEqual(["agents", "usagers"]);
    const journal = await sql`select action, details->>'raison' as raison from evenement order by id`;
    expect(journal.map((j) => j.action)).toEqual(["refus_connexion", "connexion", "connexion", "refus_connexion", "refus_connexion", "connexion"]);
  });

  it("une session fermée (déconnexion ou révocation par Keycloak) ne vaut plus, les autres si", async () => {
    const [compte] = await sql<{ id: string }[]>`select id from compte where espace = 'agents' and courriel = 'agent@essai.invalid'`;
    const compteId = compte!.id;
    const t = Math.floor(Date.now() / 1000) - 3600;
    const charger = (sid: string | null, connecteLe: number) => chargerCompte(sql, "bj", compteId, "2027-01-05", { sid, connecteLe });
    const fermer = (sid: string | null, a: number) =>
      sql`insert into fermeture_session (compte_id, sid, fermee_le, origine) values (${compteId}, ${sid}, to_timestamp(${a}), 'fournisseur')`;

    expect(await charger("kc-1", t)).not.toBeNull();
    await fermer("kc-1", t + 60);
    expect(await charger("kc-1", t)).toBeNull();
    expect(await charger("kc-2", t)).not.toBeNull(); // une autre session (autre poste) reste ouverte
    expect(await charger(null, t)).toBeNull(); // une session sans sid connu est close par toute fermeture
    expect(await charger("kc-1", t + 120)).not.toBeNull(); // reconnecté après la fermeture
    await fermer(null, t + 180); // toutes les sessions du compte
    expect(await charger("kc-2", t)).toBeNull();
    expect(await charger("kc-3", t + 240)).not.toBeNull();
    // Sans session présentée (tâches, scripts), le compte se lit comme avant.
    expect(await chargerCompte(sql, "bj", compteId, "2027-01-05")).not.toBeNull();
    await expect(sql`update fermeture_session set sid = 'x'`).rejects.toThrow(/ne se modifie/);
    await expect(sql`delete from fermeture_session`).rejects.toThrow(/ne se modifie/);
  });
});
