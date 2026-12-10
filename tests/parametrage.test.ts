import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "@/lib/base";
import { Introuvable } from "@/lib/erreurs";
import { estDateIso } from "@/lib/format";
import { verifierJournal } from "@/lib/journal";
import {
  ajouterFerie,
  anneeSuivante,
  anneesRenseignees,
  codeDe,
  elementsDe,
  enregistrerElement,
  joursFeries,
  reprendreFeries,
  retirerFerie,
  schemaElement,
  schemaFerie,
} from "@/modules/parametrage/listes";
import { nomenclatures } from "@/modules/referentiels/referentiels";
import { enregistrerEtablissement, enregistrerProduit, valider, type Auteur } from "@/modules/referentiels/saisie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";

// Paramétrage des listes et du calendrier : un code qui ne change plus, un
// élément retiré qui reste sur les fiches qui l'emploient mais n'est plus
// proposé, un calendrier repris d'une année sur l'autre sans 29 février ni
// doublon, et chaque geste au journal.

describe("contrôles du paramétrage", () => {
  it("tire un code d'un libellé", () => {
    expect(codeDe("Comprimé effervescent")).toBe("COMPRIME_EFFERVESCENT");
    expect(codeDe("  Poudre (sachet) — 5 g ")).toBe("POUDRE_SACHET_5_G");
    expect(codeDe("—")).toBe("");
    expect(codeDe("x".repeat(50) + " y")).toHaveLength(40);
  });

  it("reconnaît les dates qui existent", () => {
    expect(estDateIso("2028-02-29")).toBe(true);
    expect(estDateIso("2027-02-29")).toBe(false);
    expect(estDateIso("2027-02-30")).toBe(false);
    expect(estDateIso("01/05/2027")).toBe(false);
    expect(anneeSuivante("2026-12-25")).toBe("2027-12-25");
    expect(anneeSuivante("2028-02-29")).toBeNull();
  });

  it("renvoie une phrase qui dit quoi corriger", () => {
    const e = { code: "", libelle: "Gel", ordre: "", actif: true };
    expect(valider(schemaElement, e)).toMatchObject({ code: "", ordre: 0 });
    expect(valider(schemaElement, { ...e, code: " gel_buccal " }).code).toBe("GEL_BUCCAL");
    expect(() => valider(schemaElement, { ...e, code: "gel buccal" })).toThrow(/lettres sans accent/);
    expect(() => valider(schemaElement, { ...e, libelle: " " })).toThrow(/Renseigner le libellé/);
    expect(() => valider(schemaElement, { ...e, ordre: "2,5" })).toThrow(/nombre entier/);
    expect(() => valider(schemaFerie, { jour: "", libelle: "Noël" })).toThrow(/Renseigner la date/);
    expect(() => valider(schemaFerie, { jour: "2027-02-30", libelle: "X" })).toThrow(/JJ\/MM\/AAAA/);
    expect(() => valider(schemaFerie, { jour: "1999-12-25", libelle: "Noël" })).toThrow(/entre 2000 et 2100/);
    expect(() => valider(schemaFerie, { jour: "2027-12-25", libelle: "" })).toThrow(/nom du jour férié/);
  });
});

describe.skipIf(!ESSAI_PG_URL)("paramétrage en base", () => {
  let sql: Sql;
  let qui: Auteur;

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_parametrage");
    const [c] = await sql<{ id: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values ('agents', 'param@essai.invalid', 'Paramétreur', 'Un') returning id`;
    qui = { compteId: c!.id, adresseIp: "192.0.2.7" };
  });

  afterAll(async () => {
    await sql?.end();
  });

  const dernier = async (entite: string) => {
    const [e] = await sql<{ action: string; entite_id: string; details: Record<string, unknown> }[]>`
      select action, entite_id, details from evenement where entite = ${entite} order by id desc limit 1`;
    return e!;
  };

  it("ajoute et corrige un élément de liste, au journal", async () => {
    const code = await enregistrerElement(sql, qui, "forme", null, { code: "", libelle: "Comprimé effervescent", ordre: "15", actif: true });
    expect(code).toBe("COMPRIME_EFFERVESCENT");
    let j = await dernier("nomenclature");
    expect(j).toMatchObject({ action: "parametrage", entite_id: "forme:COMPRIME_EFFERVESCENT" });
    expect(j.details).toMatchObject({ operation: "ajout", liste: "forme", valeurs: { libelle: "Comprimé effervescent", ordre: 15, actif: true } });

    await expect(enregistrerElement(sql, qui, "forme", null, { code: "", libelle: "comprimé EFFERVESCENT", ordre: "", actif: true })).rejects.toThrow(
      /contient déjà « Comprimé effervescent » \(code COMPRIME_EFFERVESCENT\)/,
    );
    await expect(enregistrerElement(sql, qui, "forme", null, { code: "gelule", libelle: "Gélule molle", ordre: "", actif: true })).rejects.toThrow(
      /code GELULE existe déjà/,
    );
    // Le même libellé dans une autre liste ne gêne pas.
    await enregistrerElement(sql, qui, "voie", null, { code: "", libelle: "Comprimé effervescent", ordre: "", actif: false });

    await enregistrerElement(sql, qui, "forme", code, { code: "AUTRE_CODE", libelle: "Comprimé effervescent sécable", ordre: "15", actif: false });
    j = await dernier("nomenclature");
    expect(j.details).toEqual({
      operation: "modification",
      liste: "forme",
      code: "COMPRIME_EFFERVESCENT",
      changements: { libelle: { avant: "Comprimé effervescent", apres: "Comprimé effervescent sécable" }, actif: { avant: true, apres: false } },
    });
    const [x] = await sql`select code from nomenclature where liste = 'forme' and libelle = 'Comprimé effervescent sécable'`;
    expect(x!.code).toBe("COMPRIME_EFFERVESCENT");

    await expect(
      enregistrerElement(sql, qui, "forme", code, { code: "", libelle: "Comprimé effervescent sécable", ordre: "15", actif: false }),
    ).rejects.toThrow(/Rien n'a changé/);
    await expect(enregistrerElement(sql, qui, "forme", "INCONNU", { code: "", libelle: "X", ordre: "", actif: true })).rejects.toBeInstanceOf(
      Introuvable,
    );
  });

  it("garde un élément retiré sur les fiches qui l'emploient, sans plus le proposer", async () => {
    const P = { nom: "Produit de paramétrage", categorie: "medicament", titulaire_id: "", forme: "SIROP", voie: "ORALE", code_atc: "", substances: [{ dci: "Paracétamol", dosage: "120", unite: "mg_ml" }] };
    const p = await enregistrerProduit(sql, qui, null, P);
    await enregistrerElement(sql, qui, "forme", "SIROP", { code: "", libelle: "Sirop", ordre: "70", actif: false });
    await enregistrerElement(sql, qui, "unite", "mg_ml", { code: "", libelle: "mg/ml", ordre: "50", actif: false });

    // La fiche se corrige sans toucher à la forme ni à l'unité retirées…
    await enregistrerProduit(sql, qui, p, { ...P, nom: "Produit de paramétrage 120" });
    // … mais un nouveau produit ne peut pas les prendre, ni un produit qui en change.
    await expect(enregistrerProduit(sql, qui, null, { ...P, nom: "Autre" })).rejects.toThrow(/Forme retirée de la liste/);
    await expect(enregistrerProduit(sql, qui, null, { ...P, nom: "Autre", forme: "GELULE" })).rejects.toThrow(/Unité retirée de la liste/);
    await expect(enregistrerProduit(sql, qui, p, { ...P, forme: "INCONNUE" })).rejects.toThrow(/Forme inconnue/);
    const q = await enregistrerProduit(sql, qui, null, { ...P, nom: "Gélule", forme: "GELULE", substances: [{ dci: "X", dosage: "5", unite: "mg" }] });
    await expect(enregistrerProduit(sql, qui, q, { ...P, nom: "Gélule", forme: "SIROP", substances: [] })).rejects.toThrow(/Forme retirée/);

    await enregistrerElement(sql, qui, "categorie_etablissement", "OFFICINE", { code: "", libelle: "Officine", ordre: "10", actif: false });
    const E = { nom: "Officine du paramétrage", categorie: "OFFICINE", organisation_id: "", adresse: "", commune: "", departement: "", latitude: "", longitude: "", responsable_nom: "", responsable_qualite: "", statut: "actif" };
    await expect(enregistrerEtablissement(sql, qui, null, E)).rejects.toThrow(/Catégorie retirée de la liste/);

    const formes = await elementsDe(sql, "forme");
    expect(formes.find((x) => x.code === "SIROP")).toMatchObject({ actif: false, usages: 1 });
    expect(formes.find((x) => x.code === "GELULE")).toMatchObject({ actif: true, usages: 1 });
    expect((await elementsDe(sql, "unite")).find((x) => x.code === "mg_ml")).toMatchObject({ actif: false, usages: 1 });
    // Les écrans reçoivent les éléments retirés, marqués, pour en garder le libellé.
    const n = await nomenclatures(sql, ["forme"]);
    expect(n.forme!.find((x) => x.code === "SIROP")).toEqual({ code: "SIROP", libelle: "Sirop", actif: false });
  });

  it("tient le calendrier des jours fériés et le reprend d'une année sur l'autre", async () => {
    for (const [jour, libelle] of [
      ["2028-01-01", "Jour de l'an"],
      ["2028-02-29", "Jour d'essai bissextile"],
      ["2028-05-01", "Fête du travail"],
      ["2028-12-25", "Noël"],
      ["2029-12-25", "Noël"],
    ] as const) {
      await ajouterFerie(sql, qui, { jour, libelle });
    }
    await expect(ajouterFerie(sql, qui, { jour: "2028-05-01", libelle: "Autre" })).rejects.toThrow(/déjà férié \(« Fête du travail »\)/);
    expect((await joursFeries(sql, 2028)).map((x) => x.jour)).toEqual(["2028-01-01", "2028-02-29", "2028-05-01", "2028-12-25"]);
    expect([...(await anneesRenseignees(sql)).entries()]).toEqual([
      [2028, 4],
      [2029, 1],
    ]);

    await expect(reprendreFeries(sql, qui, 2028, ["2027-01-01"])).rejects.toThrow(/Cocher au moins un jour/);
    await expect(reprendreFeries(sql, qui, 2028, ["2028-07-14"])).rejects.toThrow(/a changé entre-temps/);
    const r = await reprendreFeries(sql, qui, 2028, ["2028-01-01", "2028-02-29", "2028-12-25"]);
    expect(r.repris).toEqual([{ jour: "2029-01-01", libelle: "Jour de l'an" }]);
    expect(r.ecartes).toEqual([
      { jour: "2028-02-29", raison: "pas de 29 février l'année suivante" },
      { jour: "2029-12-25", raison: "déjà férié" },
    ]);
    const j = await dernier("calendrier_ferie");
    expect(j).toMatchObject({ action: "parametrage", entite_id: "2029" });
    expect(j.details).toMatchObject({ operation: "reprise", depuis: 2028, jours: r.repris });

    await retirerFerie(sql, qui, "2028-02-29");
    expect(await dernier("calendrier_ferie")).toMatchObject({ entite_id: "2028-02-29", details: { operation: "retrait", libelle: "Jour d'essai bissextile" } });
    await expect(retirerFerie(sql, qui, "2028-02-29")).rejects.toBeInstanceOf(Introuvable);
    expect((await joursFeries(sql, 2029)).map((x) => x.jour)).toEqual(["2029-01-01", "2029-12-25"]);
  });

  it("laisse le journal intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
