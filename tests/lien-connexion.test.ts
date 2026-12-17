import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "@/lib/base";
import type { Courriel } from "@/lib/courriel";
import { demanderLien, inscrireUsager, jetonValide, normaliserCourriel, rendreCourrielLien, utiliserLien } from "@/lib/lien-connexion";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Connexion par lien envoyé par courriel (instance sans Keycloak, migration
// 0045) : un lien, une fois, quinze minutes, le dernier demandé seulement ;
// rien ne révèle qu'une adresse a un compte.

describe("lien de connexion : formes", () => {
  it("normalise l'adresse et refuse ce qui n'en est pas une", () => {
    expect(normaliserCourriel("  Prenom.Nom@Exemple.BJ ")).toBe("prenom.nom@exemple.bj");
    expect(normaliserCourriel("sans-arobase")).toBeNull();
    expect(normaliserCourriel("a@b")).toBeNull();
    expect(normaliserCourriel(null)).toBeNull();
  });

  it("n'accepte qu'un jeton de 32 octets en base64url", () => {
    expect(jetonValide("a".repeat(43))).toBe(true);
    expect(jetonValide("a".repeat(42))).toBe(false);
    expect(jetonValide(`${"a".repeat(42)}=`)).toBe(false);
    expect(jetonValide(undefined)).toBe(false);
  });

  it("le courriel ne contient que le lien, sans nom ni donnée", () => {
    const c = rendreCourrielLien({ agence: "ABMed", lien: "https://siri.exemple/connexion/lien?j=abc&x=<b>", nouveau: false });
    expect(c.texte).toContain("https://siri.exemple/connexion/lien?j=abc&x=<b>");
    expect(c.html).toContain("j=abc&amp;x=&lt;b&gt;");
    expect(c.html).not.toContain("<b>");
    expect(c.texte).toMatch(/15 minutes/);
  });
});

const d = ESSAI_PG_URL ? describe : describe.skip;

d("lien de connexion (base réelle)", () => {
  let sql: Sql;
  const envoyes: Courriel[] = [];
  const envoyer = async (c: Courriel) => {
    envoyes.push(c);
  };
  const ORIGINE = "https://siri.exemple";
  const demande = (espace: "agents" | "usagers", courriel: string, adresseIp: string | null = null, suite?: string) =>
    demanderLien(sql, envoyer, { espace, courriel, suite, adresseIp, origine: ORIGINE, agence: "ABMed" });
  const dernierJeton = () => {
    const m = /\/connexion\/lien\?j=([A-Za-z0-9_-]{43})/.exec(envoyes.at(-1)!.texte);
    return m![1]!;
  };
  // Le délai d'une minute entre deux liens d'une même adresse, avancé à la main.
  const vieillir = (courriel: string) =>
    sql`alter table lien_connexion disable trigger lien_connexion_controle`
      .then(() => sql`update lien_connexion set demande_le = demande_le - interval '2 minutes', expire_le = expire_le - interval '2 minutes' where courriel = ${courriel}`)
      .then(() => sql`alter table lien_connexion enable trigger lien_connexion_controle`);

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_lien");
    await sql`insert into compte (espace, courriel, nom) values ('agents', 'agent@essai.invalid', 'Agent'), ('agents', 'parti@essai.invalid', 'Parti')`;
    await sql`update compte set actif = false where courriel = 'parti@essai.invalid'`;
  });
  afterAll(async () => {
    await sql?.end();
  });

  it("un agent au compte ouvert reçoit un lien ; il le confirme et sa session s'ouvre, une fois", async () => {
    expect(await demande("agents", "Agent@Essai.invalid", "198.51.100.1", "/dossiers")).toBe("envoye");
    expect(envoyes).toHaveLength(1);
    expect(envoyes[0]!.a).toBe("agent@essai.invalid");
    const jeton = dernierJeton();
    const [l] = await sql<{ empreinte: Buffer }[]>`select empreinte from lien_connexion`;
    expect(l!.empreinte.toString("hex")).not.toContain(Buffer.from(jeton).toString("hex"));
    const r = await utiliserLien(sql, jeton, "198.51.100.1");
    expect(r).toMatchObject({ ok: true, espace: "agents", suite: "/dossiers" });
    expect(await utiliserLien(sql, jeton, null)).toEqual({ ok: false, raison: "lien" });
    const [j] = await sql<{ details: { mode: string } }[]>`select details from evenement where action = 'connexion' order by id desc limit 1`;
    expect(j!.details.mode).toBe("lien");
  });

  it("rien ne part pour un agent inconnu ou désactivé, et la réponse est la même", async () => {
    const avant = envoyes.length;
    expect(await demande("agents", "inconnu@essai.invalid")).toBe("envoye");
    expect(await demande("agents", "parti@essai.invalid")).toBe("envoye");
    expect(envoyes.length).toBe(avant);
    expect(await demande("agents", "pas une adresse")).toBe("adresse");
  });

  it("une adresse ne reçoit pas deux liens dans la minute ; seul le dernier lien vaut", async () => {
    const avant = envoyes.length;
    await vieillir("agent@essai.invalid");
    expect(await demande("agents", "agent@essai.invalid")).toBe("envoye");
    const premier = dernierJeton();
    expect(await demande("agents", "agent@essai.invalid")).toBe("envoye");
    expect(envoyes.length).toBe(avant + 1);
    await vieillir("agent@essai.invalid");
    expect(await demande("agents", "agent@essai.invalid")).toBe("envoye");
    const second = dernierJeton();
    expect(await utiliserLien(sql, premier, null)).toEqual({ ok: false, raison: "lien" });
    expect(await utiliserLien(sql, second, null)).toMatchObject({ ok: true });
  });

  it("un lien expiré ne vaut plus ; un jeton inventé non plus", async () => {
    await vieillir("agent@essai.invalid");
    expect(await demande("agents", "agent@essai.invalid")).toBe("envoye");
    const jeton = dernierJeton();
    await sql`alter table lien_connexion disable trigger lien_connexion_controle`;
    await sql`update lien_connexion set demande_le = demande_le - interval '20 minutes', expire_le = expire_le - interval '20 minutes' where utilise_le is null`;
    await sql`alter table lien_connexion enable trigger lien_connexion_controle`;
    expect(await utiliserLien(sql, jeton, null)).toEqual({ ok: false, raison: "lien" });
    expect(await utiliserLien(sql, "A".repeat(43), null)).toEqual({ ok: false, raison: "lien" });
  });

  it("un compte désactivé entre la demande et la confirmation est refusé, et le refus journalisé", async () => {
    await sql`insert into compte (espace, courriel, nom) values ('agents', 'bientot@essai.invalid', 'Bientôt')`;
    expect(await demande("agents", "bientot@essai.invalid")).toBe("envoye");
    const jeton = dernierJeton();
    await sql`update compte set actif = false where courriel = 'bientot@essai.invalid'`;
    expect(await utiliserLien(sql, jeton, null)).toEqual({ ok: false, raison: "inactif" });
    const [j] = await sql<{ details: { raison: string } }[]>`select details from evenement where action = 'refus_connexion' order by id desc limit 1`;
    expect(j!.details.raison).toBe("inactif");
  });

  it("un usager sans compte reçoit un lien, donne son nom, et son compte naît", async () => {
    expect(await demande("usagers", "nouveau@essai.invalid", null, "/mon-espace/demandes")).toBe("envoye");
    expect(envoyes.at(-1)!.texte).toMatch(/créer votre espace/);
    const r = await utiliserLien(sql, dernierJeton(), null);
    expect(r).toEqual({ ok: "inscription", courriel: "nouveau@essai.invalid", suite: "/mon-espace/demandes" });
    expect(await sql`select 1 from compte where courriel = 'nouveau@essai.invalid'`).toHaveLength(0);
    expect(await inscrireUsager(sql, { courriel: "nouveau@essai.invalid", prenom: " ", nom: "Dossou", adresseIp: null })).toEqual({ ok: false, raison: "champs" });
    const i = await inscrireUsager(sql, { courriel: "nouveau@essai.invalid", prenom: "Afiavi", nom: " Dossou ", adresseIp: null });
    expect(i).toMatchObject({ ok: true });
    // Formulaire envoyé deux fois : le même compte.
    expect(await inscrireUsager(sql, { courriel: "nouveau@essai.invalid", prenom: "Afiavi", nom: "Dossou", adresseIp: null })).toEqual(i);
    const [c] = await sql<{ espace: string; nom: string; prenom: string }[]>`select espace, nom, prenom from compte where courriel = 'nouveau@essai.invalid'`;
    expect(c).toEqual({ espace: "usagers", nom: "Dossou", prenom: "Afiavi" });
  });

  it("une connexion ne demande pas plus de dix liens par quart d'heure", async () => {
    for (let n = 0; n < 10; n++) await demande("usagers", `rafale${n}@essai.invalid`, "203.0.113.9");
    expect(await demande("usagers", "rafale10@essai.invalid", "203.0.113.9")).toBe("trop");
    expect(await demande("usagers", "rafale10@essai.invalid", "203.0.113.10")).toBe("envoye");
  });

  it("sans courriel configuré, aucun lien ne part", async () => {
    expect(await demanderLien(sql, null, { espace: "agents", courriel: "agent@essai.invalid", adresseIp: null, origine: ORIGINE, agence: "ABMed" })).toBe("indisponible");
  });

  it("un lien ne se modifie pas et ne s'efface qu'expiré depuis un jour, par la purge", async () => {
    await expect(sql`update lien_connexion set courriel = 'autre@essai.invalid'`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`update lien_connexion set utilise_le = now() + interval '1 second' where utilise_le is not null`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`delete from lien_connexion`).rejects.toThrow(/ne se modifie pas/);
    await expect(sql`truncate lien_connexion`).rejects.toThrow(/un par un/);
    const [{ n: avant } = { n: 0 }] = await sql<{ n: number }[]>`select count(*)::int as n from lien_connexion`;
    await sql`alter table lien_connexion disable trigger lien_connexion_controle`;
    await sql`update lien_connexion set demande_le = demande_le - interval '3 days', expire_le = expire_le - interval '3 days' where courriel like 'rafale%'`;
    await sql`alter table lien_connexion enable trigger lien_connexion_controle`;
    const [{ n } = { n: 0 }] = await sql<{ n: number }[]>`select purger_liens_connexion() as n`;
    expect(n).toBe(11);
    const [{ n: apres } = { n: 0 }] = await sql<{ n: number }[]>`select count(*)::int as n from lien_connexion`;
    expect(apres).toBe(avant - 11);
  });
});
