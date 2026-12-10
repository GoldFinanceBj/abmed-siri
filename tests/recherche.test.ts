import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { ouvrirDossier, publierCircuit } from "@/modules/circuits/moteur";
import { listeProduits } from "@/modules/referentiels/referentiels";
import { rechercher } from "@/modules/recherche/recherche";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// Recherche globale : ce qu'un agent ne peut pas ouvrir n'apparaît pas
// (dossiers selon peutLireDossier, référentiels et comptes selon les droits),
// et la casse comme les accents sont ignorés.

const JOUR = "2027-01-05";

describe.skipIf(!ESSAI_PG_URL)("recherche globale (base réelle)", () => {
  let sql: Sql;
  const c: Record<string, Compte> = {};
  let numero = "";
  let autre = "";

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_recherche");
    const ids = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'admin@essai.invalid', 'Administratrice', 'Ada'),
        ('agents', 'ev@essai.invalid', 'Hounkpè', 'Élodie'),
        ('agents', 'insp@essai.invalid', 'Inspecteur', 'Essai'),
        ('usagers', 'demandeur@essai.invalid', 'Demandeur', 'Essai')
      returning id, courriel`;
    const id = Object.fromEntries(ids.map((x) => [x.courriel.split("@")[0]!, x.id]));
    const roles = await sql<{ id: string; code: string }[]>`
      insert into role (code, libelle, profil, espace) values
        ('administrateur', 'Administrateur', 'administration', 'agents'),
        ('evaluateur', 'Évaluateur', 'agent', 'agents'),
        ('inspecteur', 'Inspecteur', 'agent', 'agents')
      returning id, code`;
    const r = Object.fromEntries(roles.map((x) => [x.code, x.id]));
    await sql`insert into role_droit (role_id, droit) values
      (${r.administrateur!}, 'administration.comptes'), (${r.administrateur!}, 'referentiels.lire'),
      (${r.evaluateur!}, 'referentiels.lire')`;
    await sql`insert into affectation (compte_id, role_id, debut) values
      (${id.admin!}, ${r.administrateur!}, '2026-01-01'), (${id.ev!}, ${r.evaluateur!}, '2026-01-01'),
      (${id.insp!}, ${r.inspecteur!}, '2026-01-01')`;
    for (const k of ["admin", "ev", "insp", "demandeur"]) c[k] = (await chargerCompte(sql, "bj", id[k]!, JOUR))!;

    const [o] = await sql<{ id: string }[]>`
      insert into organisation (raison_sociale, sigle, types, pays, ville)
      values ('SOCIÉTÉ PHARMACEUTIQUE FICTIVE', 'SPF', '{titulaire}', 'BJ', 'Cotonou') returning id`;
    const [p] = await sql<{ id: string }[]>`
      insert into produit (nom, categorie, forme, titulaire_id) values ('Paracétamol Essai 500 mg', 'medicament', 'Comprimé', ${o!.id}) returning id`;
    await sql`insert into produit_substance (produit_id, rang, dci) values (${p!.id}, 1, 'paracétamol')`;
    await sql`insert into etablissement (nom, categorie, commune, organisation_id) values ('Officine de l''Étoile', 'officine', 'Abomey-Calavi', ${o!.id})`;

    // Le circuit d'essai fait agir évaluateur, chef de service et signataire : pas l'inspecteur.
    await publierCircuit(sql, { code: "essai", fonction: "rs", libelle: "Circuit d'essai", definition: CIRCUIT_ESSAI, compteId: null });
    numero = (await ouvrirDossier(sql, { circuitCode: "essai", objet: "Paracétamol Essai : AMM", demandeurId: id.demandeur!, dateDepot: "2027-01-04", compteId: id.ev! })).numero;
    await sql`update dossier set organisation_id = ${o!.id}, produit_id = ${p!.id} where numero = ${numero}`;
    autre = (await ouvrirDossier(sql, { circuitCode: "essai", objet: "Autre demande", demandeurId: id.demandeur!, dateDepot: "2027-01-04", compteId: id.ev! })).numero;
  });

  afterAll(async () => {
    await sql?.end();
  });

  const types = async (qui: string, q: string) => (await rechercher(sql, c[qui]!, q, JOUR)).map((g) => g.type);

  it("ignore accents et casse, en base comme dans les listes", async () => {
    const [x] = await sql<{ a: boolean; b: boolean; c: boolean; d: boolean }[]>`
      select contient('SOCIÉTÉ', '%societe%') as a, contient('Élodie', '%ELO%') as b,
             contient(null, '%x%') is not true as c, contient('100%', ${"%100\\%%"}) as d`;
    expect(x).toEqual({ a: true, b: true, c: true, d: true });
    expect((await listeProduits(sql, { q: "PARACETAMOL" }, JOUR)).map((p) => p.nom)).toEqual(["Paracétamol Essai 500 mg"]);
    // Un « % » ou un « _ » tapé est un caractère, pas un joker.
    expect(await listeProduits(sql, { q: "%" }, JOUR)).toEqual([]);
  });

  it("trouve dossiers, produits, établissements et organisations d'un même mot", async () => {
    const g = await rechercher(sql, c.ev!, "paracetamol", JOUR);
    expect(g.map((x) => x.type)).toEqual(["dossier", "produit"]);
    expect(g[0]!.resultats[0]).toMatchObject({ titre: `${numero} · Paracétamol Essai : AMM`, href: `/dossiers/${numero}` });
    expect(g[1]!.resultats[0]!.href).toMatch(/^\/referentiels\/produits\?id=/);
    expect(await types("ev", "societe")).toEqual(["dossier", "produit", "etablissement", "organisation"]);
    expect(await types("ev", "etoile")).toEqual(["etablissement"]);
    // Un numéro de dossier exact passe en tête.
    const n = await rechercher(sql, c.ev!, autre.toLowerCase(), JOUR);
    expect(n[0]!.resultats[0]!.titre.startsWith(autre)).toBe(true);
  });

  it("ne montre que ce que l'agent peut ouvrir", async () => {
    // L'inspecteur n'intervient pas dans le circuit et n'a pas referentiels.lire.
    expect(await types("insp", "paracetamol")).toEqual([]);
    expect(await types("insp", "societe")).toEqual([]);
    // Les comptes ne se cherchent qu'avec administration.comptes.
    expect(await types("ev", "elodie")).toEqual([]);
    const a = await rechercher(sql, c.admin!, "hounkpe", JOUR);
    expect(a.map((x) => x.type)).toEqual(["compte"]);
    expect(a[0]!.resultats[0]).toMatchObject({ titre: "Élodie Hounkpè", detail: "ev@essai.invalid" });
    // L'administratrice n'intervient pas dans le circuit : pas de dossier, mais les référentiels.
    expect(await types("admin", "paracetamol")).toEqual(["produit"]);
    // Un usager ne cherche rien par cette voie.
    expect(await rechercher(sql, c.demandeur!, "paracetamol", JOUR)).toEqual([]);
  });

  it("ne cherche pas en dessous de deux caractères, et signale la suite", async () => {
    expect(await rechercher(sql, c.ev!, " p ", JOUR)).toEqual([]);
    // Les deux dossiers partagent le début de leur numéro.
    let k = 0;
    while (numero[k] === autre[k]) k++;
    const g = await rechercher(sql, c.ev!, numero.slice(0, k), JOUR, 1);
    const d = g.find((x) => x.type === "dossier")!;
    expect(d.resultats).toHaveLength(1);
    expect(d).toMatchObject({ plus: true, tous: null });
    const p = await rechercher(sql, c.ev!, "500 MG", JOUR, 1);
    expect(p.find((x) => x.type === "produit")).toMatchObject({ plus: false, tous: "/referentiels/produits?q=500+MG" });
  });
});
