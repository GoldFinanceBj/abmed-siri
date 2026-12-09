import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { DROITS, TOUS_LES_DROITS } from "@/lib/droits";
import { verifierJournal } from "@/lib/journal";
import { publierCircuit } from "@/modules/circuits/moteur";
import {
  basculerRole,
  codeRoleDe,
  creerRole,
  definirDroits,
  droitsParFamille,
  ficheRole,
  listeRoles,
  reglerRole,
} from "@/modules/administration/roles";
import type { Auteur } from "@/modules/referentiels/saisie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// Rôles et droits : un rôle se crée sans droit, reçoit ses droits par cases,
// se retire (jamais s'il agit dans un circuit en vigueur), et SIRI ne perd
// jamais son dernier administrateur des rôles. Chaque geste est journalisé.

const JOUR = "2027-01-05";

describe("rôles, sans base", () => {
  it("tire le code du nom", () => {
    expect(codeRoleDe("Chef de service")).toBe("chef_de_service");
    expect(codeRoleDe("  Évaluateur (qualité) ")).toBe("evaluateur_qualite");
  });

  it("range chaque droit dans une famille, une seule fois", () => {
    const ranges = droitsParFamille().flatMap((f) => f.droits.map((d) => d.code));
    expect(ranges.sort()).toEqual([...TOUS_LES_DROITS].sort());
    for (const f of droitsParFamille()) for (const d of f.droits) expect(d.libelle).toBe(DROITS[d.code]);
  });
});

describe.skipIf(!ESSAI_PG_URL)("rôles en base", () => {
  let sql: Sql;
  let qui: Auteur;
  let agent: string;

  const journal = async () => {
    const [e] = await sql<{ details: Record<string, unknown> }[]>`
      select details from evenement where entite = 'role' order by id desc limit 1`;
    return e!.details;
  };
  const droitsDe = async (compteId: string) => [...(await chargerCompte(sql, "bj", compteId, JOUR))!.droits].sort();

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_admin_roles");
    const [admin] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', 'roles@essai.invalid', 'Administratrice', 'Une') returning id`;
    const [a] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', 'agent@essai.invalid', 'Agent', 'Un') returning id`;
    agent = a!.id;
    const [r] = await sql<{ id: string }[]>`
      insert into role (code, libelle, profil, espace) values ('administrateur', 'Administrateur', 'administration', 'agents') returning id`;
    for (const d of TOUS_LES_DROITS) await sql`insert into role_droit (role_id, droit) values (${r!.id}, ${d})`;
    await sql`insert into affectation (compte_id, role_id, debut) values (${admin!.id}, ${r!.id}, '2026-01-01')`;
    qui = { compteId: admin!.id, adresseIp: "192.0.2.20" };
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("crée un rôle sans droit, au code tiré du nom ; l'espace suit le profil", async () => {
    expect(await creerRole(sql, qui, { libelle: "Chef de service", code: "", profil: "agent", description: " Supervise. " })).toBe("chef_de_service");
    expect(await journal()).toMatchObject({ operation: "creation", code: "chef_de_service", profil: "agent", espace: "agents" });
    expect(await creerRole(sql, qui, { libelle: "Déposant", code: "deposant", profil: "usager_pro", description: "" })).toBe("deposant");
    const l = await listeRoles(sql, JOUR);
    expect(l.find((r) => r.code === "chef_de_service")).toMatchObject({ espace: "agents", droits: [], titulaires: 0, description: "Supervise." });
    expect(l.find((r) => r.code === "deposant")).toMatchObject({ espace: "usagers", description: null });

    await expect(creerRole(sql, qui, { libelle: "chef DE service", code: "autre", profil: "agent", description: "" })).rejects.toThrow(
      "Un rôle porte déjà ce nom (code chef_de_service) : choisissez un autre nom.",
    );
    await expect(creerRole(sql, qui, { libelle: "Chef adjoint", code: "chef_de_service", profil: "agent", description: "" })).rejects.toThrow(
      "Le code « chef_de_service » est déjà pris par « Chef de service » : choisissez-en un autre.",
    );
    await expect(creerRole(sql, qui, { libelle: "Chef adjoint", code: "Chef Adjoint!", profil: "agent", description: "" })).rejects.toThrow(
      /Code : minuscules, chiffres/,
    );
    await expect(creerRole(sql, qui, { libelle: "Chef adjoint", code: "", profil: "roi", description: "" })).rejects.toThrow("Choisir le profil.");
  });

  it("donne et retire des droits ; le compte affecté les reçoit aussitôt", async () => {
    const [r] = await sql<{ id: string }[]>`select id from role where code = 'chef_de_service'`;
    await sql`insert into affectation (compte_id, role_id, debut) values (${agent}, ${r!.id}, '2026-06-01')`;
    expect(await droitsDe(agent)).toEqual([]);

    await definirDroits(sql, qui, "chef_de_service", ["pilotage.lire", "dossiers.attribuer"], JOUR);
    expect(await journal()).toMatchObject({ operation: "droits", ajoutes: ["dossiers.attribuer", "pilotage.lire"], retires: [] });
    expect(await droitsDe(agent)).toEqual(["dossiers.attribuer", "pilotage.lire"]);

    await definirDroits(sql, qui, "chef_de_service", ["pilotage.lire", "dossiers.lire_tous"], JOUR);
    expect(await journal()).toMatchObject({ ajoutes: ["dossiers.lire_tous"], retires: ["dossiers.attribuer"] });
    expect(await droitsDe(agent)).toEqual(["dossiers.lire_tous", "pilotage.lire"]);

    await expect(definirDroits(sql, qui, "chef_de_service", ["dossiers.lire_tous", "pilotage.lire"], JOUR)).rejects.toThrow("Rien n'a changé.");
    await expect(definirDroits(sql, qui, "chef_de_service", ["tout.faire"], JOUR)).rejects.toThrow("Droit inconnu : tout.faire. Rechargez la page.");
    await expect(definirDroits(sql, qui, "deposant", ["pilotage.lire"], JOUR)).rejects.toThrow(/Un rôle d'usager ne reçoit pas de droits d'agent/);
    await expect(definirDroits(sql, qui, "inconnu", [], JOUR)).rejects.toThrow();

    const f = (await ficheRole(sql, "chef_de_service", JOUR))!;
    expect(f.titulaires).toMatchObject([{ compte_id: agent, nom: "Un Agent", courriel: "agent@essai.invalid", direction: null, fin: null }]);
  });

  it("ne retire jamais à SIRI son dernier administrateur des rôles", async () => {
    const tous = TOUS_LES_DROITS.filter((d) => d !== "administration.roles");
    const dernier = /dernier administrateur des rôles/;
    await expect(definirDroits(sql, qui, "administrateur", tous, JOUR)).rejects.toThrow(dernier);
    await expect(basculerRole(sql, qui, "administrateur", false, JOUR)).rejects.toThrow(dernier);

    // Un autre rôle qui porte le droit ne suffit pas tant que personne ne le tient…
    await definirDroits(sql, qui, "chef_de_service", ["administration.roles", "dossiers.lire_tous", "pilotage.lire"], JOUR);
    const [r] = await sql<{ id: string }[]>`select id from role where code = 'chef_de_service'`;
    await sql`update affectation set fin = '2027-01-04' where compte_id = ${agent} and role_id = ${r!.id}`;
    await expect(definirDroits(sql, qui, "administrateur", tous, JOUR)).rejects.toThrow(dernier);
    // … ni un compte désactivé.
    await sql`update affectation set fin = null where compte_id = ${agent} and role_id = ${r!.id}`;
    await sql`update compte set actif = false where id = ${agent}`;
    await expect(definirDroits(sql, qui, "administrateur", tous, JOUR)).rejects.toThrow(dernier);
    await sql`update compte set actif = true where id = ${agent}`;

    // Tenu par un compte actif aujourd'hui : le geste passe.
    await definirDroits(sql, qui, "administrateur", tous, JOUR);
    expect(await journal()).toMatchObject({ code: "administrateur", ajoutes: [], retires: ["administration.roles"] });
    await expect(definirDroits(sql, qui, "chef_de_service", ["pilotage.lire"], JOUR)).rejects.toThrow(dernier);
    await definirDroits(sql, qui, "administrateur", TOUS_LES_DROITS, JOUR);
  });

  it("ne retire pas un rôle qui agit dans un circuit en vigueur, ou y reçoit l'escalade", async () => {
    await sql`
      insert into role (code, libelle, profil, espace)
      values ('evaluateur', 'Évaluateur', 'agent', 'agents'), ('signataire', 'Signataire', 'signataire', 'agents'), ('chef_service', 'Chef de division', 'agent', 'agents')`;
    await publierCircuit(sql, { code: "essai-amm", fonction: "rs", libelle: "AMM fictive", definition: CIRCUIT_ESSAI, compteId: qui.compteId });

    const f = (await ficheRole(sql, "chef_service", JOUR))!;
    expect(f.usages).toEqual([
      { role: "chef_service", circuit: "essai-amm", circuit_libelle: "AMM fictive", statut: "publiee", etape: "Recevabilité", nature: "escalade" },
    ]);
    expect((await listeRoles(sql, JOUR)).find((r) => r.code === "evaluateur")).toMatchObject({ etapes: 1, titulaires: 0 });
    expect((await ficheRole(sql, "chef_de_service", JOUR))!.usages).toEqual([]);

    await expect(basculerRole(sql, qui, "evaluateur", false, JOUR)).rejects.toThrow(
      "Ce rôle intervient dans le circuit « AMM fictive » (étape « Recevabilité ») : changez d'abord le rôle de ces étapes, puis publiez le circuit.",
    );
    await expect(basculerRole(sql, qui, "chef_service", false, JOUR)).rejects.toThrow(/intervient dans le circuit « AMM fictive »/);
  });

  it("retire un rôle libre : ses titulaires perdent ses droits ; la reprise les leur rend", async () => {
    await creerRole(sql, qui, { libelle: "Gestionnaire du pilotage", code: "", profil: "agent", description: "" });
    await definirDroits(sql, qui, "gestionnaire_du_pilotage", ["pilotage.lire", "referentiels.lire"], JOUR);
    const [r] = await sql<{ id: string }[]>`select id from role where code = 'gestionnaire_du_pilotage'`;
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom) values ('agents', 'pilote@essai.invalid', 'Pilote') returning id`;
    await sql`insert into affectation (compte_id, role_id, debut) values (${c!.id}, ${r!.id}, '2026-06-01')`;
    expect(await droitsDe(c!.id)).toEqual(["pilotage.lire", "referentiels.lire"]);

    await basculerRole(sql, qui, "gestionnaire_du_pilotage", false, JOUR);
    expect(await journal()).toMatchObject({ operation: "retrait", code: "gestionnaire_du_pilotage" });
    expect(await droitsDe(c!.id)).toEqual([]);
    await expect(basculerRole(sql, qui, "gestionnaire_du_pilotage", false, JOUR)).rejects.toThrow("Ce rôle est déjà retiré.");

    await basculerRole(sql, qui, "gestionnaire_du_pilotage", true, JOUR);
    expect(await journal()).toMatchObject({ operation: "reprise" });
    expect(await droitsDe(c!.id)).toEqual(["pilotage.lire", "referentiels.lire"]);
  });

  it("règle le nom, le profil et la description, sans changer d'espace", async () => {
    await reglerRole(sql, qui, "chef_de_service", { libelle: "Chef du service des autorisations", profil: "signataire", description: "" });
    expect(await journal()).toMatchObject({
      operation: "reglages",
      changements: {
        libelle: { avant: "Chef de service", apres: "Chef du service des autorisations" },
        profil: { avant: "agent", apres: "signataire" },
        description: { avant: "Supervise.", apres: null },
      },
    });
    await expect(reglerRole(sql, qui, "chef_de_service", { libelle: "Chef du service des autorisations", profil: "signataire", description: "" })).rejects.toThrow(
      "Rien n'a changé.",
    );
    await expect(reglerRole(sql, qui, "chef_de_service", { libelle: "évaluateur", profil: "signataire", description: "" })).rejects.toThrow(
      "Un rôle porte déjà ce nom (code evaluateur) : choisissez un autre nom.",
    );
    await expect(reglerRole(sql, qui, "chef_de_service", { libelle: "Chef", profil: "declarant", description: "" })).rejects.toThrow(
      /est celui d'un usager du portail : créez plutôt un autre rôle/,
    );
    await expect(reglerRole(sql, qui, "deposant", { libelle: "Déposant", profil: "agent", description: "" })).rejects.toThrow(
      /est celui d'un agent : créez plutôt un autre rôle/,
    );
  });

  it("laisse le journal intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
