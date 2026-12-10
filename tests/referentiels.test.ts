import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chargerCompte, type Compte } from "@/lib/autorisation";
import type { Sql } from "@/lib/base";
import { verifierJournal } from "@/lib/journal";
import { ouvrirDossier, publierCircuit } from "@/modules/circuits/moteur";
import { dossiersLies, dossiersVisibles } from "@/modules/dossiers/liste";
import {
  etatAutorisation,
  ficheOrganisation,
  ficheProduit,
  listeEtablissements,
  listeOrganisations,
  listeProduits,
  motif,
} from "@/modules/referentiels/referentiels";
import {
  changerStatutAutorisation,
  enregistrerEtablissement,
  enregistrerOrganisation,
  enregistrerProduit,
  inscrireAutorisation,
  schemaAutorisation,
  schemaEtablissement,
  schemaOrganisation,
  schemaProduit,
  valider,
  type Auteur,
} from "@/modules/referentiels/saisie";
import { baseEssai, ESSAI_PG_URL } from "@/tests/base-essai";
import { CIRCUIT_ESSAI } from "@/tests/donnees-essai";

// Référentiels : la saisie contrôlée (une phrase qui dit quoi corriger), le
// journal de chaque création et correction (valeurs d'avant), rien d'effacé,
// et une fiche qui ne révèle pas un dossier que l'agent ne peut pas ouvrir.

const ORG = { raison_sociale: "Laboratoire fictif", sigle: "", types: ["titulaire"], pays: "bj", identifiant_national: "", adresse: "", ville: "Cotonou", courriel: "", telephone: "", actif: true };
const PRODUIT = { nom: "Produit fictif 500", categorie: "medicament", titulaire_id: "", forme: "COMPRIME", voie: "ORALE", code_atc: "j01ca04", substances: [] as { dci: string; dosage: string; unite: string }[] };
const AUTO = { type: "amm", numero: "AMM-ESSAI-001", statut: "valide", delivree_le: "2022-01-10", expire_le: "", conditions: "", organisation_id: "", produit_id: "", etablissement_id: "" };

describe("contrôle des saisies", () => {
  it("neutralise les motifs de recherche", () => {
    expect(motif("  ")).toBeNull();
    expect(motif(undefined)).toBeNull();
    expect(motif("50%_x\\")).toBe("%50\\%\\_x\\\\%");
    expect(motif("a".repeat(200))!.length).toBe(82);
  });

  it("dit l'état d'une autorisation au jour dit", () => {
    expect(etatAutorisation(null, "2027-01-05")).toBe("aucune");
    expect(etatAutorisation({ statut: "valide", expire_le: "2027-01-04" }, "2027-01-05")).toBe("expiree");
    expect(etatAutorisation({ statut: "valide", expire_le: "2027-01-05" }, "2027-01-05")).toBe("valide");
    expect(etatAutorisation({ statut: "suspendue", expire_le: "2020-01-01" }, "2027-01-05")).toBe("suspendue");
  });

  it("renvoie une phrase qui dit quoi corriger", () => {
    expect(() => valider(schemaOrganisation, { ...ORG, types: [] })).toThrow(/Cocher au moins un rôle/);
    expect(() => valider(schemaOrganisation, { ...ORG, pays: "Bénin" })).toThrow(/deux lettres/);
    expect(() => valider(schemaOrganisation, { ...ORG, types: ["inconnu"] })).toThrow(/Choisir un rôle/);
    expect(() => valider(schemaOrganisation, { ...ORG, courriel: "pas une adresse" })).toThrow(/courriel/);
    expect(valider(schemaOrganisation, { ...ORG, courriel: " Contact@Exemple.BJ " })).toMatchObject({ pays: "BJ", courriel: "contact@exemple.bj", sigle: null });

    expect(() => valider(schemaProduit, { ...PRODUIT, nom: " " })).toThrow(/Renseigner le nom/);
    expect(() => valider(schemaProduit, { ...PRODUIT, code_atc: "J1" })).toThrow(/ATC/);
    expect(() => valider(schemaProduit, { ...PRODUIT, substances: [{ dci: "", dosage: "5", unite: "mg" }] })).toThrow(/Substance 1 : renseigner la DCI/);
    expect(() => valider(schemaProduit, { ...PRODUIT, substances: [{ dci: "X", dosage: "0", unite: "" }] })).toThrow(/dosage positif/);
    const p = valider(schemaProduit, {
      ...PRODUIT,
      substances: [
        { dci: "", dosage: "", unite: "" },
        { dci: "Artéméther", dosage: "20", unite: "mg" },
        { dci: "Luméfantrine", dosage: "120,5", unite: "" },
      ],
    });
    expect(p.code_atc).toBe("J01CA04");
    expect(p.titulaire_id).toBeNull();
    expect(p.substances).toEqual([
      { rang: 1, dci: "Artéméther", dosage: "20", unite: "mg" },
      { rang: 2, dci: "Luméfantrine", dosage: "120.5", unite: null },
    ]);

    const e = { nom: "Officine fictive", categorie: "OFFICINE", organisation_id: "", adresse: "", commune: "", departement: "", latitude: "6,3654", longitude: "2,4183", responsable_nom: "", responsable_qualite: "", statut: "actif" };
    expect(valider(schemaEtablissement, e)).toMatchObject({ latitude: "6.3654", longitude: "2.4183" });
    expect(() => valider(schemaEtablissement, { ...e, latitude: "91" })).toThrow(/Latitude/);
    expect(() => valider(schemaEtablissement, { ...e, organisation_id: "pas-un-uuid" })).toThrow(/rechargez/);

    const u = "00000000-0000-4000-8000-000000000000";
    expect(() => valider(schemaAutorisation, { ...AUTO, produit_id: u, etablissement_id: u })).toThrow(/pas les deux/);
    expect(() => valider(schemaAutorisation, { ...AUTO, expire_le: "2021-01-01" })).toThrow(/précède/);
    expect(() => valider(schemaAutorisation, { ...AUTO, delivree_le: "10/01/2022" })).toThrow(/JJ\/MM\/AAAA/);
  });
});

describe.skipIf(!ESSAI_PG_URL)("référentiels en base", () => {
  let sql: Sql;
  const id: Record<string, string> = {};
  const c: Record<string, Compte> = {};
  let qui: Auteur;
  const JOUR = "2027-01-05";

  beforeAll(async () => {
    sql = await baseEssai("siri_essai_referentiels");
    const comptes = await sql<{ id: string; courriel: string }[]>`
      insert into compte (espace, courriel, nom, prenom) values
        ('agents', 'ev@essai.invalid', 'Évaluateur', 'Un'),
        ('agents', 'autre@essai.invalid', 'Autre', 'Agent')
      returning id, courriel`;
    for (const x of comptes) id[x.courriel.split("@")[0]!] = x.id;
    const [r] = await sql<{ id: string }[]>`insert into role (code, libelle, profil, espace) values ('evaluateur', 'Évaluateur', 'agent', 'agents') returning id`;
    await sql`insert into affectation (compte_id, role_id, debut) values (${id.ev!}, ${r!.id}, '2026-01-01')`;
    for (const [k, v] of Object.entries(id)) c[k] = (await chargerCompte(sql, "bj", v, JOUR))!;
    qui = { compteId: id.ev!, adresseIp: "192.0.2.1" };
    await publierCircuit(sql, { code: "essai", fonction: "rs", libelle: "Circuit d'essai", definition: CIRCUIT_ESSAI, compteId: null });
  });

  afterAll(async () => {
    await sql?.end();
  });

  const dernier = async (entite: string) => {
    const [e] = await sql<{ action: string; compte_id: string; adresse_ip: string | null; details: Record<string, unknown> }[]>`
      select action, compte_id, host(adresse_ip) as adresse_ip, details from evenement where entite = ${entite} order by id desc limit 1`;
    return e!;
  };

  it("inscrit et corrige une organisation, avec la valeur d'avant au journal", async () => {
    id.org = await enregistrerOrganisation(sql, qui, null, ORG);
    let j = await dernier("organisation");
    expect(j).toMatchObject({ action: "creation", compte_id: id.ev, adresse_ip: "192.0.2.1" });
    expect(j.details).toMatchObject({ nom: "Laboratoire fictif", valeurs: { pays: "BJ", types: ["titulaire"] } });

    await enregistrerOrganisation(sql, qui, id.org, { ...ORG, ville: "Porto-Novo", types: ["titulaire", "fabricant"] });
    j = await dernier("organisation");
    expect(j.action).toBe("maj");
    expect(j.details.changements).toEqual({
      types: { avant: ["titulaire"], apres: ["titulaire", "fabricant"] },
      ville: { avant: "Cotonou", apres: "Porto-Novo" },
    });
    const l = await listeOrganisations(sql, { q: "fictif", type: "fabricant" });
    expect(l.map((x) => x.raison_sociale)).toEqual(["Laboratoire fictif"]);
    expect(await listeOrganisations(sql, { q: "%" })).toEqual([]);
  });

  it("refuse de désactiver une organisation dont un dossier est en cours", async () => {
    const o = await ouvrirDossier(sql, { circuitCode: "essai", objet: "Dossier rattaché", dateDepot: "2027-01-04", compteId: id.ev!, organisationId: id.org! });
    id.dossierOrg = o.id;
    await expect(enregistrerOrganisation(sql, qui, id.org!, { ...ORG, actif: false })).rejects.toThrow(/dossiers de cette organisation sont en cours/);
    expect((await ficheOrganisation(sql, id.org!))!.actif).toBe(true);
    await expect(enregistrerOrganisation(sql, qui, "00000000-0000-4000-8000-000000000000", ORG)).rejects.toThrow();
  });

  it("enregistre un produit et réécrit sa composition, l'ancienne restant au journal", async () => {
    id.produit = await enregistrerProduit(sql, qui, null, {
      ...PRODUIT,
      titulaire_id: id.org,
      substances: [{ dci: "Amoxicilline", dosage: "500", unite: "mg" }],
    });
    await enregistrerProduit(sql, qui, id.produit, {
      ...PRODUIT,
      titulaire_id: id.org,
      substances: [
        { dci: "Amoxicilline", dosage: "500", unite: "mg" },
        { dci: "Acide clavulanique", dosage: "62,5", unite: "mg" },
      ],
    });
    const f = (await ficheProduit(sql, id.produit))!;
    expect(f.substances.map((s) => [s.rang, s.dci, s.dosage])).toEqual([
      [1, "Amoxicilline", "500"],
      [2, "Acide clavulanique", "62.5"],
    ]);
    expect(f.titulaire).toEqual({ id: id.org, nom: "Laboratoire fictif" });
    const j = await dernier("produit");
    expect(Object.keys(j.details.changements as object)).toEqual(["substances"]);
    expect((j.details.changements as { substances: { avant: unknown[] } }).substances.avant).toHaveLength(1);
    // Un titulaire inconnu est refusé sans rien écrire.
    await expect(enregistrerProduit(sql, qui, null, { ...PRODUIT, nom: "Orphelin", titulaire_id: "00000000-0000-4000-8000-000000000000" })).rejects.toThrow(
      /n'existe plus/,
    );
    expect(await listeProduits(sql, { q: "Orphelin" }, JOUR)).toEqual([]);
  });

  it("n'accepte que les catégories d'établissement de la nomenclature", async () => {
    const e = { nom: "Officine fictive", categorie: "INCONNUE", organisation_id: id.org, adresse: "", commune: "Cotonou", departement: "Littoral", latitude: "", longitude: "", responsable_nom: "", responsable_qualite: "", statut: "actif" };
    await expect(enregistrerEtablissement(sql, qui, null, e)).rejects.toThrow(/Catégorie inconnue/);
    id.etab = await enregistrerEtablissement(sql, qui, null, { ...e, categorie: "OFFICINE" });
    const l = await listeEtablissements(sql, { categorie: "OFFICINE", statut: "actif" });
    expect(l.map((x) => [x.nom, x.organisation])).toEqual([["Officine fictive", "Laboratoire fictif"]]);
  });

  it("inscrit une AMM, refuse un numéro en double, change le statut avec un motif", async () => {
    id.amm = await inscrireAutorisation(sql, qui, { ...AUTO, organisation_id: id.org, produit_id: id.produit, expire_le: "2027-01-04" });
    await expect(inscrireAutorisation(sql, qui, { ...AUTO, etablissement_id: id.etab })).rejects.toThrow(/existe déjà/);
    // Le même numéro reste libre pour un autre type d'autorisation.
    await inscrireAutorisation(sql, qui, { ...AUTO, type: "licence", etablissement_id: id.etab });

    // Valide mais échue : comptée comme expirée.
    expect((await listeProduits(sql, { etat: "expiree" }, JOUR)).map((x) => x.nom)).toEqual(["Produit fictif 500"]);
    expect(await listeProduits(sql, { etat: "valide" }, JOUR)).toEqual([]);
    expect((await listeProduits(sql, { q: "AMM-ESSAI" }, JOUR)).map((x) => x.nom)).toEqual(["Produit fictif 500"]);
    expect((await listeProduits(sql, { q: "clavulan" }, JOUR)).map((x) => x.nom)).toEqual(["Produit fictif 500"]);

    await expect(changerStatutAutorisation(sql, qui, id.amm, { statut: "suspendue", motif: " " })).rejects.toThrow(/motif/);
    await expect(changerStatutAutorisation(sql, qui, id.amm, { statut: "valide", motif: "Sans objet" })).rejects.toThrow(/déjà ce statut/);
    await changerStatutAutorisation(sql, qui, id.amm, { statut: "suspendue", motif: "Décision fictive n° 1" });
    const j = await dernier("autorisation");
    expect(j.details).toEqual({ numero: "AMM-ESSAI-001", changements: { statut: { avant: "valide", apres: "suspendue" } }, motif: "Décision fictive n° 1" });
    expect((await listeProduits(sql, { etat: "suspendue" }, JOUR)).map((x) => x.nom)).toEqual(["Produit fictif 500"]);
    // Le changement entre dans l'histoire de l'autorisation ; l'AMM saisie est au répertoire public.
    expect(await sql`select nature, statut, motif, details from vie_autorisation where autorisation_id = ${id.amm!}`).toEqual([
      { nature: "saisie", statut: "suspendue", motif: "Décision fictive n° 1", details: { avant: "valide", apres: "suspendue" } },
    ]);
    expect(await sql`select numero, statut from repertoire_public where id = ${id.amm!}`).toEqual([{ numero: "AMM-ESSAI-001", statut: "suspendue" }]);
  });

  it("ne montre sur une fiche que les dossiers que l'agent peut ouvrir", async () => {
    const o = await ouvrirDossier(sql, { circuitCode: "essai", objet: "AMM du produit", dateDepot: "2027-01-04", compteId: id.ev!, produitId: id.produit! });
    const ev = await dossiersLies(sql, c.ev!, { produit: id.produit! });
    expect(ev.map((x) => x.numero)).toEqual([o.numero]);
    expect(await dossiersLies(sql, c.autre!, { produit: id.produit! })).toEqual([]);
    // Un agent sans aucun rôle ne voit rien (et la requête ne casse pas sur une liste de rôles vide).
    expect(c.autre!.roles).toEqual([]);
    expect(await dossiersVisibles(sql, c.autre!, "en_cours")).toEqual([]);
    expect((await dossiersLies(sql, c.ev!, { organisation: id.org! })).map((x) => x.objet)).toEqual(["Dossier rattaché"]);
    expect(await dossiersLies(sql, c.ev!, { etablissement: id.etab! })).toEqual([]);
  });

  it("laisse le journal intact", async () => {
    expect(await verifierJournal(sql)).toEqual([]);
  });
});
