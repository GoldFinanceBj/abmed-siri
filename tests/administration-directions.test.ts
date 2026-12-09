import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import {
  agentsDeDirection,
  arbre,
  basculerDirection,
  codeDirectionDe,
  creerDirection,
  descendants,
  listeDirections,
  reglerDirection,
  sigle,
  type Direction,
} from "@/modules/administration/directions";
import type { Auteur } from "@/modules/referentiels/saisie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Organigramme : directions et services rattachés les uns aux autres, sans
// boucle ; une direction se retire une fois vide ; chaque geste est journalisé.

const JOUR = "2027-01-05";

describe("organigramme, sans base", () => {
  it("tire le code et le sigle du nom", () => {
    expect(codeDirectionDe("Direction de la pharmacie et du médicament")).toBe("dpm");
    expect(codeDirectionDe("Inspection")).toBe("insp");
    expect(sigle({ code: "dpm", libelle: "…" })).toBe("DPM");
    expect(sigle({ code: "service-amm-et-variations", libelle: "Service des AMM et des variations" })).toBe("SAV");
  });

  it("range l'arbre par niveaux et trouve les descendants", () => {
    const d = (id: string, parent: string | null): Direction => ({ id, code: id, libelle: id, parent_id: parent, actif: true, agents: 0 });
    const liste = [d("b", "a"), d("a", null), d("c", "b"), d("x", null), d("y", "x")];
    const a = arbre(liste);
    expect(a.map((n) => n.code)).toEqual(["a", "x"]);
    expect(a[0]!.enfants[0]!.enfants[0]).toMatchObject({ code: "c", niveau: 2 });
    expect([...descendants(liste, "a")].sort()).toEqual(["b", "c"]);
    expect([a[0]!.rang, a[0]!.enfants[0]!.rang, a[0]!.enfants[0]!.enfants[0]!.rang, a[1]!.rang]).toEqual([0, 1, 2, 3]);
  });
});

describe.skipIf(!ESSAI_PG_URL)("organigramme en base", () => {
  let sql: Sql;
  let qui: Auteur;

  const journal = async () => {
    const [e] = await sql<{ details: Record<string, unknown> }[]>`
      select details from evenement where entite = 'direction' order by id desc limit 1`;
    return e!.details;
  };

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_admin_directions");
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', 'orga@essai.invalid', 'Organisatrice', 'Une') returning id`;
    qui = { compteId: c!.id, adresseIp: "192.0.2.30" };
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("crée des directions et leurs services", async () => {
    expect(await creerDirection(sql, qui, { libelle: "Direction de la pharmacie et du médicament", code: "", parent: "" })).toBe("dpm");
    expect(await journal()).toMatchObject({ operation: "creation", code: "dpm", parent: null });
    expect(await creerDirection(sql, qui, { libelle: "Service des autorisations", code: "sa", parent: "dpm" })).toBe("sa");
    expect(await creerDirection(sql, qui, { libelle: "Cellule des variations", code: "cv", parent: "sa" })).toBe("cv");
    expect(await creerDirection(sql, qui, { libelle: "Direction de l'inspection", code: "di", parent: "" })).toBe("di");
    // Même nom ailleurs : permis ; au même endroit : refusé.
    await creerDirection(sql, qui, { libelle: "Secrétariat", code: "sec-dpm", parent: "dpm" });
    await creerDirection(sql, qui, { libelle: "Secrétariat", code: "sec-di", parent: "di" });
    await expect(creerDirection(sql, qui, { libelle: "secrétariat", code: "sec2", parent: "dpm" })).rejects.toThrow(
      "Ce nom existe déjà à cet endroit de l'organigramme (code sec-dpm) : choisissez-en un autre.",
    );
    await expect(creerDirection(sql, qui, { libelle: "Autre", code: "dpm", parent: "" })).rejects.toThrow(
      "Le code « dpm » est déjà pris par « Direction de la pharmacie et du médicament » : indiquez-en un autre.",
    );
    await expect(creerDirection(sql, qui, { libelle: "Autre", code: "Un code", parent: "" })).rejects.toThrow(/Code : minuscules, chiffres et tirets/);
    await expect(creerDirection(sql, qui, { libelle: "Autre", code: "", parent: "inconnue" })).rejects.toThrow(/n'existe plus/);

    const a = arbre(await listeDirections(sql, JOUR));
    expect(a.map((n) => n.code).sort()).toEqual(["di", "dpm"]);
    expect(a.find((n) => n.code === "dpm")!.enfants.map((n) => n.code)).toEqual(["sec-dpm", "sa"]);
  });

  it("déplace un service avec les siens, sans jamais faire de boucle", async () => {
    await expect(reglerDirection(sql, qui, "sa", { libelle: "Service des autorisations", parent: "cv" })).rejects.toThrow(
      "« Cellule des variations » dépend de « Service des autorisations » : choisissez un rattachement au-dessus d'elle.",
    );
    await expect(reglerDirection(sql, qui, "dpm", { libelle: "Direction de la pharmacie et du médicament", parent: "cv" })).rejects.toThrow(/dépend de/);
    await expect(reglerDirection(sql, qui, "sa", { libelle: "Service des autorisations", parent: "sa" })).rejects.toThrow(
      "Une direction ne se rattache pas à elle-même.",
    );
    await expect(reglerDirection(sql, qui, "sa", { libelle: "Service des autorisations", parent: "dpm" })).rejects.toThrow("Rien n'a changé.");

    await reglerDirection(sql, qui, "sa", { libelle: "Service des AMM", parent: "di" });
    expect(await journal()).toMatchObject({
      operation: "reglages",
      code: "sa",
      changements: { libelle: { avant: "Service des autorisations", apres: "Service des AMM" }, parent: { avant: "dpm", apres: "di" } },
    });
    const a = arbre(await listeDirections(sql, JOUR));
    const di = a.find((n) => n.code === "di")!;
    expect(di.enfants.find((n) => n.code === "sa")!.enfants.map((n) => n.code)).toEqual(["cv"]);
    await reglerDirection(sql, qui, "sa", { libelle: "Service des AMM", parent: "dpm" });
  });

  it("ne retire qu'une direction vide, et la remet en activité sous un parent actif", async () => {
    const [r] = await sql<{ id: string }[]>`insert into role (code, libelle, profil, espace) values ('evaluateur', 'Évaluateur', 'agent', 'agents') returning id`;
    const [c] = await sql<{ id: string }[]>`insert into compte (espace, courriel, nom, prenom) values ('agents', 'eval@essai.invalid', 'Évaluateur', 'Un') returning id`;
    const [cv] = await sql<{ id: string }[]>`select id from direction where code = 'cv'`;
    await sql`insert into affectation (compte_id, role_id, direction_id, debut) values (${c!.id}, ${r!.id}, ${cv!.id}, '2026-06-01')`;
    expect(await agentsDeDirection(sql, cv!.id, JOUR)).toMatchObject([{ nom: "Un Évaluateur", role: "Évaluateur", fin: null }]);
    expect((await listeDirections(sql, JOUR)).find((d) => d.code === "cv")).toMatchObject({ agents: 1 });

    await expect(basculerDirection(sql, qui, "sa", false, JOUR)).rejects.toThrow(
      "Elle a encore un service en activité (« Cellule des variations ») : retirez-le ou rattachez-le ailleurs d'abord.",
    );
    await expect(basculerDirection(sql, qui, "cv", false, JOUR)).rejects.toThrow(
      "Un agent y est affecté : changez d'abord son affectation (Administration → Comptes).",
    );
    // Une affectation qui commence plus tard compte aussi ; une affectation finie, non.
    await sql`update affectation set debut = '2027-02-01' where compte_id = ${c!.id}`;
    await expect(basculerDirection(sql, qui, "cv", false, JOUR)).rejects.toThrow(/Un agent y est affecté/);
    await sql`update affectation set debut = '2026-06-01', fin = '2027-01-04' where compte_id = ${c!.id}`;

    await basculerDirection(sql, qui, "cv", false, JOUR);
    expect(await journal()).toMatchObject({ operation: "retrait", code: "cv" });
    await basculerDirection(sql, qui, "sa", false, JOUR);
    await expect(basculerDirection(sql, qui, "sa", false, JOUR)).rejects.toThrow("Cette direction est déjà retirée.");
    await expect(basculerDirection(sql, qui, "cv", true, JOUR)).rejects.toThrow(
      "Elle dépend de « Service des AMM », retirée : remettez d'abord celle-ci en service, ou changez le rattachement.",
    );
    await expect(creerDirection(sql, qui, { libelle: "Cellule nouvelle", code: "", parent: "sa" })).rejects.toThrow(
      "« Service des AMM » est retirée : rattachez à une direction en activité.",
    );
    await basculerDirection(sql, qui, "sa", true, JOUR);
    await basculerDirection(sql, qui, "cv", true, JOUR);
    expect(await journal()).toMatchObject({ operation: "reprise", code: "cv" });
  });

  it("laisse le journal intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
